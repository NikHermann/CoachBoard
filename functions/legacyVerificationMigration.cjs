"use strict";

const { createHash } = require("node:crypto");

const ALLOWED_ROLES = new Set(["spieler", "trainer", "admin"]);
const PLAN_SCHEMA_VERSION = 1;

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
}

function claimsFingerprint(claims = {}) {
  const withoutLegacyProtection = { ...claims };
  delete withoutLegacyProtection.legacy_verified;
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(withoutLegacyProtection)))
    .digest("hex");
}

function classifyLegacyAccounts({ authUsers, profiles }) {
  const profilesByUid = new Map();
  for (const profile of profiles) {
    const uid = cleanString(profile.uid);
    if (!uid) continue;
    const current = profilesByUid.get(uid) || [];
    current.push(profile);
    profilesByUid.set(uid, current);
  }

  const eligible = [];
  const manualReview = [];
  let alreadyEmailVerified = 0;
  let alreadyLegacyProtected = 0;

  for (const user of authUsers) {
    if (user.emailVerified === true) {
      alreadyEmailVerified += 1;
      continue;
    }
    if (user.customClaims?.legacy_verified === true) {
      alreadyLegacyProtected += 1;
      continue;
    }

    const reasons = [];
    const candidates = profilesByUid.get(user.uid) || [];
    const claimedProfileId = cleanString(user.customClaims?.profile_id);
    const mappedProfiles = candidates.filter((profile) =>
      profile.id === user.uid || (claimedProfileId && profile.id === claimedProfileId)
    );

    if (user.disabled) reasons.push("account-disabled");
    if (mappedProfiles.length !== 1 || candidates.length !== 1) reasons.push("profile-mapping-not-unique");
    const profile = mappedProfiles.length === 1 && candidates.length === 1 ? mappedProfiles[0] : null;
    if (claimedProfileId && profile?.id !== claimedProfileId) reasons.push("profile-claim-mismatch");
    if (profile?.id !== user.uid && !claimedProfileId) reasons.push("missing-profile-id-claim");
    if (profile?.hasPassword === true) reasons.push("legacy-password-field");

    const profileRole = cleanString(profile?.role).toLowerCase();
    const claimRole = cleanString(user.customClaims?.role).toLowerCase();
    if (!ALLOWED_ROLES.has(profileRole)) reasons.push("invalid-profile-role");
    if (profileRole === "spieler") {
      if (claimRole && claimRole !== "spieler") reasons.push("role-mismatch");
    } else if (profileRole && claimRole !== profileRole) {
      reasons.push("role-mismatch");
    }

    if (reasons.length > 0) {
      manualReview.push({ uid: user.uid, reasons: [...new Set(reasons)] });
      continue;
    }

    eligible.push({
      uid: user.uid,
      profileId: profile.id,
      claimsFingerprint: claimsFingerprint(user.customClaims)
    });
  }

  return Object.freeze({
    eligible,
    manualReview,
    summary: Object.freeze({
      authAccounts: authUsers.length,
      uniquelyAssignableForLegacyProtection: eligible.length,
      manualReviewRequired: manualReview.length,
      alreadyEmailVerified,
      alreadyLegacyProtected
    })
  });
}

async function collectLegacyMigrationSnapshot({ auth, firestore }) {
  const authUsers = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const user of page.users) {
      authUsers.push({
        uid: user.uid,
        disabled: Boolean(user.disabled),
        emailVerified: Boolean(user.emailVerified),
        customClaims: { ...(user.customClaims || {}) }
      });
    }
    pageToken = page.pageToken;
  } while (pageToken);

  const snapshot = await firestore.collection("users").select("uid", "role", "password").get();
  const profiles = snapshot.docs.map((profile) => ({
    id: profile.id,
    uid: profile.get("uid"),
    role: profile.get("role"),
    hasPassword: Object.prototype.hasOwnProperty.call(profile.data(), "password")
  }));
  return { authUsers, profiles };
}

function createLegacyMigrationPlan(classification, projectId, generatedAt = new Date().toISOString()) {
  return Object.freeze({
    schemaVersion: PLAN_SCHEMA_VERSION,
    projectId,
    generatedAt,
    entries: classification.eligible.map((entry) => ({ ...entry }))
  });
}

function validatePlan(plan, expectedProjectId) {
  if (plan?.schemaVersion !== PLAN_SCHEMA_VERSION || plan?.projectId !== expectedProjectId
      || !Array.isArray(plan?.entries)) {
    throw new Error("Ungültiger oder projektfremder Bestandsschutzplan.");
  }
  const uids = new Set();
  for (const entry of plan.entries) {
    if (!cleanString(entry?.uid) || !cleanString(entry?.profileId)
        || !/^[a-f0-9]{64}$/.test(String(entry?.claimsFingerprint || ""))
        || uids.has(entry.uid)) {
      throw new Error("Bestandsschutzplan enthält ungültige oder doppelte Einträge.");
    }
    uids.add(entry.uid);
  }
}

async function applyLegacyMigrationPlan({ auth, firestore, plan, projectId, dryRun = true }) {
  validatePlan(plan, projectId);
  const current = classifyLegacyAccounts(await collectLegacyMigrationSnapshot({ auth, firestore }));
  const eligibleByUid = new Map(current.eligible.map((entry) => [entry.uid, entry]));
  const results = { planned: plan.entries.length, eligibleNow: 0, alreadyProtected: 0, changed: 0, rejected: 0 };
  const pendingChanges = [];

  for (const planned of plan.entries) {
    const user = await auth.getUser(planned.uid);
    if (user.customClaims?.legacy_verified === true) {
      if (claimsFingerprint(user.customClaims) === planned.claimsFingerprint) results.alreadyProtected += 1;
      else results.rejected += 1;
      continue;
    }
    const eligible = eligibleByUid.get(planned.uid);
    if (!eligible || eligible.profileId !== planned.profileId
        || eligible.claimsFingerprint !== planned.claimsFingerprint) {
      results.rejected += 1;
      continue;
    }
    results.eligibleNow += 1;
    pendingChanges.push({ uid: planned.uid, claims: user.customClaims || {} });
  }

  // Vor dem ersten Claim-Write müssen alle Planeinträge erneut eindeutig sein.
  // So erzeugt ein zwischen Audit und Apply veränderter Datensatz keine Teilmigration.
  if (dryRun || results.rejected > 0) return Object.freeze(results);

  for (const change of pendingChanges) {
    await auth.setCustomUserClaims(change.uid, {
      ...change.claims,
      legacy_verified: true
    });
    results.changed += 1;
  }
  return Object.freeze(results);
}

module.exports = {
  applyLegacyMigrationPlan,
  claimsFingerprint,
  classifyLegacyAccounts,
  collectLegacyMigrationSnapshot,
  createLegacyMigrationPlan,
  validatePlan
};
