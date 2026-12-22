"use strict";

const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

const PRODUCTION_PROJECT = "coachboarddb";
const DEMO_PROJECT = "demo-coachboard-auth";
const PRODUCTION_CUTOFF = "2026-12-21T00:00:00.000Z";
const COUNT = 9;
const PLAN_SCHEMA_VERSION = 3;
// Dieser Wert bindet den vollständigen geprüften Plan, einschließlich aller neun
// UIDs, der Kontenidentitäten, des Stichtags und der bisherigen Claims.
const PRODUCTION_PLAN_SHA256 = "4fca1ac8e645464274a976ae3b903971073bab2a6624d84c22ec98b946f8f18c";

function fingerprint(data) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

function requireCutoff(value) {
  const instant = Date.parse(value);
  if (!Number.isFinite(instant) || instant > Date.now() || new Date(instant).toISOString() !== value) {
    throw new Error("Ein gültiger UTC-Stichtag in der Vergangenheit ist erforderlich.");
  }
  return instant;
}

function accountFingerprint(user) {
  return fingerprint([user.uid, user.metadata?.creationTime, user.email]);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
}

function claimsFingerprint(claims = {}) {
  const previous = { ...claims };
  delete previous.legacy_verified;
  return fingerprint(canonicalize(previous));
}

function validatePlan(plan, projectId) {
  if (![DEMO_PROJECT, PRODUCTION_PROJECT].includes(projectId)
      || plan?.projectId !== projectId || plan?.schemaVersion !== PLAN_SCHEMA_VERSION
      || !Array.isArray(plan.entries) || plan.entries.length !== COUNT) {
    throw new Error("Der Plan muss genau neun Einträge für das freigegebene Projekt enthalten.");
  }
  requireCutoff(plan.cutoff);
  const uids = new Set();
  for (const entry of plan.entries) {
    if (typeof entry?.uid !== "string" || !entry.uid || uids.has(entry.uid)
        || !/^[a-f0-9]{64}$/.test(entry.accountFingerprint)
        || !/^[a-f0-9]{64}$/.test(entry.claimsFingerprint)) {
      throw new Error("Ungültige oder doppelte UID im Bestandsschutzplan.");
    }
    uids.add(entry.uid);
  }
  if (projectId === PRODUCTION_PROJECT && (plan.cutoff !== PRODUCTION_CUTOFF
      || fingerprint(plan) !== PRODUCTION_PLAN_SHA256)) {
    throw new Error("Der Plan stimmt nicht mit dem festgeschriebenen Produktionsbestand überein.");
  }
  for (const entry of plan.entries) Object.freeze(entry);
  Object.freeze(plan.entries);
  return Object.freeze(plan);
}

// Nur die Erstellung des unveränderlichen Plans verwendet die gesamte Liste.
// Prüfung und Ausführung lesen später ausschließlich die neun einzelnen UIDs.
function createLegacyMigrationPlan(authUsers, projectId, cutoff) {
  const boundary = requireCutoff(cutoff);
  const created = (user) => Date.parse(user.metadata?.creationTime);
  const entries = authUsers.filter((user) => {
    if (!Number.isFinite(created(user))) throw new Error("Erstellungszeit eines Kontos fehlt.");
    return created(user) < boundary;
  }).sort((a, b) => created(a) - created(b) || (a.uid < b.uid ? -1 : a.uid === b.uid ? 0 : 1))
    .map((user) => ({
      uid: user.uid,
      accountFingerprint: accountFingerprint(user),
      claimsFingerprint: claimsFingerprint(user.customClaims)
    }));
  return validatePlan({ schemaVersion: PLAN_SCHEMA_VERSION, projectId, cutoff, entries }, projectId);
}

function checkProject(auth, projectId) {
  if (auth?.app?.options?.projectId !== projectId) throw new Error("Falsches Auth-Projekt.");
  if (projectId === PRODUCTION_PROJECT) {
    if (process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error("Produktionsmigration und Emulatorbetrieb dürfen nicht vermischt werden.");
    }
  } else if (projectId !== DEMO_PROJECT || process.env.GCLOUD_PROJECT !== DEMO_PROJECT
      || !/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "")) {
    throw new Error("Nur das lokale Auth-Demoprojekt ist für die Simulation zulässig.");
  }
}

async function readEntry(auth, entry, cutoff) {
  const user = await auth.getUser(entry.uid);
  const claims = user.customClaims || {};
  if (user.uid !== entry.uid || user.disabled || !user.email
      || !(Date.parse(user.metadata?.creationTime) < Date.parse(cutoff))
      || accountFingerprint(user) !== entry.accountFingerprint
      || claimsFingerprint(claims) !== entry.claimsFingerprint
      || (Object.hasOwn(claims, "legacy_verified") && claims.legacy_verified !== true)) {
    throw new Error("UID, Identität, Status oder Claims weichen vom geprüften Bestand ab.");
  }
  if (Buffer.byteLength(JSON.stringify({ ...claims, legacy_verified: true })) > 1000) {
    throw new Error("Die erweiterten Claims würden die Größenbeschränkung überschreiten.");
  }
  return user;
}

async function inspectLegacyMigration({ auth, plan, projectId }) {
  validatePlan(plan, projectId);
  checkProject(auth, projectId);
  const pending = [];
  for (const [index, entry] of plan.entries.entries()) {
    try {
      const user = await readEntry(auth, entry, plan.cutoff);
      if (user.customClaims?.legacy_verified !== true) pending.push(index);
    } catch (error) {
      throw new Error(`Bestandsprüfung für B${String(index + 1).padStart(2, "0")} fehlgeschlagen. Keine Freigabe.`, { cause: error });
    }
  }
  return Object.freeze({
    planned: plan.entries.length,
    alreadyProtected: plan.entries.length - pending.length,
    pending: Object.freeze(pending),
    planHash: fingerprint(plan)
  });
}

function confirmationText(projectId, review) {
  return `BESTANDSSCHUTZ ${projectId} ${review.planned} KONTEN ${review.pending.length} ÄNDERUNGEN ${review.planHash.slice(0, 16)}`;
}

async function applyLegacyMigrationPlan({ auth, plan, projectId, dryRun = true, confirm }) {
  const review = await inspectLegacyMigration({ auth, plan, projectId });
  const result = {
    planned: review.planned, eligibleNow: review.pending.length,
    alreadyProtected: review.alreadyProtected, changed: 0
  };
  if (dryRun !== false || !review.pending.length) return result;
  const phrase = confirmationText(projectId, review);
  if (typeof confirm !== "function" || await confirm(review, phrase) !== phrase) {
    throw new Error("Ausdrückliche Bestätigung fehlt. Keine Änderungen durchgeführt.");
  }
  // Während der Rückfrage kann sich der Bestand geändert haben. Alle neun
  // Konten nochmals vollständig prüfen, bevor der erste Schreibzugriff erfolgt.
  const second = await inspectLegacyMigration({ auth, plan, projectId });
  if (!isDeepStrictEqual(review, second)) throw new Error("Bestand seit der Bestätigung verändert.");

  // Firebase Auth unterstützt keine Transaktion über mehrere Konten. Während
  // der Migration andere administrative Claim-Änderungen unterbrechen.
  for (const index of review.pending) {
    const entry = plan.entries[index];
    const current = await readEntry(auth, entry, plan.cutoff);
    if (current.customClaims?.legacy_verified === true) {
      throw new Error("Paralleländerung erkannt. Bestand erneut prüfen.");
    }
    const next = { ...current.customClaims, legacy_verified: true };
    await auth.setCustomUserClaims(entry.uid, next);
    const after = await readEntry(auth, entry, plan.cutoff);
    if (!isDeepStrictEqual(after.customClaims, next) || after.emailVerified !== current.emailVerified) {
      throw new Error("Nachprüfung fehlgeschlagen. Migration angehalten.");
    }
    result.changed++;
  }
  const final = await inspectLegacyMigration({ auth, plan, projectId });
  if (final.pending.length) throw new Error("Bestandsschutz unvollständig. Erneute Prüfung erforderlich.");
  return result;
}

module.exports = {
  PRODUCTION_PROJECT, PRODUCTION_CUTOFF, PRODUCTION_PLAN_SHA256,
  applyLegacyMigrationPlan, claimsFingerprint, createLegacyMigrationPlan,
  inspectLegacyMigration, validatePlan
};
