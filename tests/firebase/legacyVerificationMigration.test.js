import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  applyActionCode,
  createUserWithEmailAndPassword,
  getIdTokenResult,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signOut
} from "firebase/auth";
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";
import { assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import {
  createFirebaseTestHarness,
  getLatestEmailVerificationCode,
  resetSyntheticState
} from "./testFirebase.js";
import { installLocalNetworkGuard } from "./emulatorSafety.js";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createEmulatorAdminProvisioning } = require("../../functions/adminProvisioningEmulator.js");
const {
  applyLegacyMigrationPlan,
  classifyLegacyAccounts,
  collectLegacyMigrationSnapshot,
  createLegacyMigrationPlan
} = require("../../functions/legacyVerificationMigration.cjs");

let harness;
let adminSdk;
let restoreNetwork;

before(async () => {
  restoreNetwork = installLocalNetworkGuard();
  harness = await createFirebaseTestHarness("legacy-verification-migration", "firestore.target.rules");
  adminSdk = createEmulatorAdminProvisioning();
});

beforeEach(async () => {
  await resetSyntheticState(harness);
});

after(async () => {
  await harness?.cleanup();
  restoreNetwork?.();
});

async function createMappedAccount(name, role, options = {}) {
  const user = await adminSdk.auth.createUser({
    email: `${name}@example.invalid`,
    password: "LegacyMigration!2026",
    emailVerified: options.emailVerified === true,
    disabled: options.disabled === true
  });
  const profileId = options.profileId || user.uid;
  const claims = { ...(options.claims || {}) };
  if (role) claims.role = role;
  if (profileId !== user.uid) claims.profile_id = profileId;
  await adminSdk.auth.setCustomUserClaims(user.uid, claims);
  await adminSdk.firestore.collection("users").doc(profileId).set({
    uid: options.profileUid || user.uid,
    username: name,
    club: "Synthetic FC",
    role: options.profileRole || role || "spieler",
    ...(options.hasPassword ? { password: "synthetic-never-migrated" } : {})
  });
  return { uid: user.uid, profileId, claims };
}

test("Read-only-Klassifizierung trennt eindeutige Bestandskonten von manuellen Fällen", () => {
  const classification = classifyLegacyAccounts({
    authUsers: [
      { uid: "player", customClaims: {}, emailVerified: false, disabled: false },
      { uid: "trainer", customClaims: { role: "trainer", profile_id: "trainer-profile" }, emailVerified: false, disabled: false },
      { uid: "ambiguous", customClaims: { role: "spieler" }, emailVerified: false, disabled: false },
      { uid: "verified", customClaims: {}, emailVerified: true, disabled: false },
      { uid: "protected", customClaims: { legacy_verified: true }, emailVerified: false, disabled: false }
    ],
    profiles: [
      { id: "player", uid: "player", role: "spieler", hasPassword: false },
      { id: "trainer-profile", uid: "trainer", role: "trainer", hasPassword: false },
      { id: "ambiguous", uid: "ambiguous", role: "spieler", hasPassword: false },
      { id: "ambiguous-two", uid: "ambiguous", role: "spieler", hasPassword: false }
    ]
  });
  assert.deepEqual(classification.summary, {
    authAccounts: 5,
    uniquelyAssignableForLegacyProtection: 2,
    manualReviewRequired: 1,
    alreadyEmailVerified: 1,
    alreadyLegacyProtected: 1
  });
  assert.deepEqual(classification.eligible.map((entry) => entry.uid), ["player", "trainer"]);
  assert.equal(classification.manualReview[0].uid, "ambiguous");
});

test("Migration erhält Rollen-, profile_id- und fremde Claims und ist wiederholbar", async () => {
  const player = await createMappedAccount("legacy-player", "spieler", {
    claims: { feature_flag: "retained" }
  });
  const trainer = await createMappedAccount("legacy-trainer", "trainer", {
    profileId: "legacy-trainer-profile",
    claims: { tenant: "tsv" }
  });
  const admin = await createMappedAccount("legacy-admin", "admin");
  await createMappedAccount("unclear-password", "spieler", { hasPassword: true });
  await createMappedAccount("unclear-role", "trainer", { profileRole: "spieler" });

  const classification = classifyLegacyAccounts(
    await collectLegacyMigrationSnapshot({ auth: adminSdk.auth, firestore: adminSdk.firestore })
  );
  assert.equal(classification.summary.uniquelyAssignableForLegacyProtection, 3);
  assert.equal(classification.summary.manualReviewRequired, 2);
  const plan = createLegacyMigrationPlan(classification, "demo-coachboard-auth", "2026-12-21T00:00:00.000Z");

  const dryRun = await applyLegacyMigrationPlan({
    auth: adminSdk.auth,
    firestore: adminSdk.firestore,
    plan,
    projectId: "demo-coachboard-auth",
    dryRun: true
  });
  assert.deepEqual(dryRun, { planned: 3, eligibleNow: 3, alreadyProtected: 0, changed: 0, rejected: 0 });

  const applied = await applyLegacyMigrationPlan({
    auth: adminSdk.auth,
    firestore: adminSdk.firestore,
    plan,
    projectId: "demo-coachboard-auth",
    dryRun: false
  });
  assert.equal(applied.changed, 3);
  assert.deepEqual((await adminSdk.auth.getUser(player.uid)).customClaims, {
    feature_flag: "retained",
    role: "spieler",
    legacy_verified: true
  });
  assert.deepEqual((await adminSdk.auth.getUser(trainer.uid)).customClaims, {
    tenant: "tsv",
    role: "trainer",
    profile_id: trainer.profileId,
    legacy_verified: true
  });
  assert.equal((await adminSdk.auth.getUser(admin.uid)).customClaims.legacy_verified, true);

  const adminCredential = await signInWithEmailAndPassword(
    harness.auth,
    "legacy-admin@example.invalid",
    "LegacyMigration!2026"
  );
  const adminToken = await getIdTokenResult(adminCredential.user, true);
  assert.equal(adminCredential.user.emailVerified, false);
  assert.equal(adminToken.claims.legacy_verified, true);
  assert.equal(adminToken.claims.role, "admin");
  const adminDb = harness.testEnv.authenticatedContext(admin.uid, adminToken.claims).firestore();
  await assertSucceeds(getDocs(collection(adminDb, "trainings")));
  await signOut(harness.auth);

  const repeated = await applyLegacyMigrationPlan({
    auth: adminSdk.auth,
    firestore: adminSdk.firestore,
    plan,
    projectId: "demo-coachboard-auth",
    dryRun: false
  });
  assert.deepEqual(repeated, { planned: 3, eligibleNow: 0, alreadyProtected: 3, changed: 0, rejected: 0 });
});

test("Konten nach dem Cutoff-Plan erhalten niemals automatisch Bestandsschutz", async () => {
  await createMappedAccount("before-cutoff", "spieler");
  const classification = classifyLegacyAccounts(
    await collectLegacyMigrationSnapshot({ auth: adminSdk.auth, firestore: adminSdk.firestore })
  );
  const plan = createLegacyMigrationPlan(classification, "demo-coachboard-auth");
  const after = await createMappedAccount("after-cutoff", "spieler");

  await applyLegacyMigrationPlan({
    auth: adminSdk.auth,
    firestore: adminSdk.firestore,
    plan,
    projectId: "demo-coachboard-auth",
    dryRun: false
  });
  assert.equal((await adminSdk.auth.getUser(after.uid)).customClaims.legacy_verified, undefined);
});

test("Änderungen nach dem Audit brechen vor dem ersten Claim-Write sicher ab", async () => {
  const first = await createMappedAccount("stable-before-apply", "spieler");
  const changed = await createMappedAccount("changed-before-apply", "trainer");
  const classification = classifyLegacyAccounts(
    await collectLegacyMigrationSnapshot({ auth: adminSdk.auth, firestore: adminSdk.firestore })
  );
  const plan = createLegacyMigrationPlan(classification, "demo-coachboard-auth");
  await adminSdk.auth.setCustomUserClaims(changed.uid, { role: "trainer", feature_flag: "changed" });

  const result = await applyLegacyMigrationPlan({
    auth: adminSdk.auth,
    firestore: adminSdk.firestore,
    plan,
    projectId: "demo-coachboard-auth",
    dryRun: false
  });
  assert.equal(result.rejected, 1);
  assert.equal(result.changed, 0);
  assert.equal((await adminSdk.auth.getUser(first.uid)).customClaims.legacy_verified, undefined);
  assert.equal((await adminSdk.auth.getUser(changed.uid)).customClaims.legacy_verified, undefined);
});

test("vollständiger Emulatorablauf audit zu plan zu apply schützt Bestand und sperrt neue Unbestätigte", async () => {
  const legacyAdmin = await createMappedAccount("e2e-legacy-admin", "admin", {
    claims: { feature_flag: "admin-retained" }
  });
  const legacyTrainer = await createMappedAccount("e2e-legacy-trainer", "trainer", {
    profileId: "e2e-legacy-trainer-profile",
    claims: { tenant: "tsv-retained" }
  });
  const legacyPlayer = await createMappedAccount("e2e-legacy-player", "spieler");

  // AUDIT: ausschließlich Auth- und Firestore-Lesezugriffe.
  const audit = classifyLegacyAccounts(
    await collectLegacyMigrationSnapshot({ auth: adminSdk.auth, firestore: adminSdk.firestore })
  );
  assert.deepEqual(audit.summary, {
    authAccounts: 3,
    uniquelyAssignableForLegacyProtection: 3,
    manualReviewRequired: 0,
    alreadyEmailVerified: 0,
    alreadyLegacyProtected: 0
  });

  // PLAN: Der Cutoff enthält ausschließlich die drei zu diesem Zeitpunkt vorhandenen Bestandskonten.
  const plan = createLegacyMigrationPlan(audit, "demo-coachboard-auth", "2026-12-21T12:00:00.000Z");
  assert.equal(plan.entries.length, 3);
  assert.deepEqual(new Set(plan.entries.map((entry) => entry.uid)), new Set([
    legacyAdmin.uid,
    legacyTrainer.uid,
    legacyPlayer.uid
  ]));

  // Beide neuen Spieler entstehen bewusst erst nach dem Cutoff.
  const unverifiedEmail = "e2e-new-unverified@example.invalid";
  const unverifiedPassword = "NewUnverified!2026";
  const unverifiedCredential = await createUserWithEmailAndPassword(
    harness.auth, unverifiedEmail, unverifiedPassword
  );
  const unverifiedUid = unverifiedCredential.user.uid;
  const unverifiedRegistrationDb = harness.testEnv.authenticatedContext(unverifiedUid, {
    email: unverifiedEmail,
    email_verified: false
  }).firestore();
  await assertSucceeds(setDoc(doc(unverifiedRegistrationDb, "users", unverifiedUid), {
    uid: unverifiedUid,
    email: unverifiedEmail,
    username: "e2e-new-unverified",
    club: "Synthetic FC",
    role: "spieler"
  }));
  await signOut(harness.auth);

  const verifiedEmail = "e2e-new-verified@example.invalid";
  const verifiedPassword = "NewVerified!2026";
  const verifiedCredential = await createUserWithEmailAndPassword(
    harness.auth, verifiedEmail, verifiedPassword
  );
  const verifiedUid = verifiedCredential.user.uid;
  const verifiedRegistrationDb = harness.testEnv.authenticatedContext(verifiedUid, {
    email: verifiedEmail,
    email_verified: false
  }).firestore();
  await assertSucceeds(setDoc(doc(verifiedRegistrationDb, "users", verifiedUid), {
    uid: verifiedUid,
    email: verifiedEmail,
    username: "e2e-new-verified",
    club: "Synthetic FC",
    role: "spieler"
  }));
  await sendEmailVerification(verifiedCredential.user);
  const verificationCode = await getLatestEmailVerificationCode(verifiedEmail);
  await applyActionCode(harness.auth, verificationCode);
  await signOut(harness.auth);

  // APPLY: zuerst simulierter Dry-run, danach die echte Claim-Mutation ausschließlich im Auth-Emulator.
  const dryRun = await applyLegacyMigrationPlan({
    auth: adminSdk.auth,
    firestore: adminSdk.firestore,
    plan,
    projectId: "demo-coachboard-auth",
    dryRun: true
  });
  assert.deepEqual(dryRun, { planned: 3, eligibleNow: 3, alreadyProtected: 0, changed: 0, rejected: 0 });
  const applied = await applyLegacyMigrationPlan({
    auth: adminSdk.auth,
    firestore: adminSdk.firestore,
    plan,
    projectId: "demo-coachboard-auth",
    dryRun: false
  });
  assert.deepEqual(applied, { planned: 3, eligibleNow: 3, alreadyProtected: 0, changed: 3, rejected: 0 });

  assert.deepEqual((await adminSdk.auth.getUser(legacyAdmin.uid)).customClaims, {
    feature_flag: "admin-retained",
    role: "admin",
    legacy_verified: true
  });
  assert.deepEqual((await adminSdk.auth.getUser(legacyTrainer.uid)).customClaims, {
    tenant: "tsv-retained",
    role: "trainer",
    profile_id: legacyTrainer.profileId,
    legacy_verified: true
  });
  assert.deepEqual((await adminSdk.auth.getUser(legacyPlayer.uid)).customClaims, {
    role: "spieler",
    legacy_verified: true
  });
  assert.equal((await adminSdk.auth.getUser(unverifiedUid)).customClaims?.legacy_verified, undefined);
  assert.equal((await adminSdk.auth.getUser(verifiedUid)).customClaims?.legacy_verified, undefined);

  async function loginAndToken(email, password) {
    const credential = await signInWithEmailAndPassword(harness.auth, email, password);
    return { credential, token: await getIdTokenResult(credential.user, true) };
  }

  const adminLogin = await loginAndToken("e2e-legacy-admin@example.invalid", "LegacyMigration!2026");
  assert.equal(adminLogin.credential.user.emailVerified, false);
  assert.equal(adminLogin.token.claims.legacy_verified, true);
  const adminDb = harness.testEnv.authenticatedContext(legacyAdmin.uid, adminLogin.token.claims).firestore();
  await assertSucceeds(getDocs(collection(adminDb, "trainings")));
  await assertSucceeds(setDoc(doc(adminDb, "exercises", "e2e-admin-exercise"), { title: "Admin exercise" }));
  await signOut(harness.auth);

  const trainerLogin = await loginAndToken("e2e-legacy-trainer@example.invalid", "LegacyMigration!2026");
  assert.equal(trainerLogin.credential.user.emailVerified, false);
  assert.equal(trainerLogin.token.claims.profile_id, legacyTrainer.profileId);
  const trainerDb = harness.testEnv.authenticatedContext(legacyTrainer.uid, trainerLogin.token.claims).firestore();
  await assertSucceeds(getDoc(doc(trainerDb, "users", legacyTrainer.profileId)));
  await assertSucceeds(setDoc(doc(trainerDb, "trainings", "e2e-trainer-owned"), {
    title: "Owned",
    created_by_auth_uid: legacyTrainer.uid,
    created_by_user_id: legacyTrainer.profileId
  }));
  await assertSucceeds(updateDoc(doc(trainerDb, "trainings", "e2e-trainer-owned"), { title: "Updated" }));
  await assertSucceeds(deleteDoc(doc(trainerDb, "trainings", "e2e-trainer-owned")));
  await signOut(harness.auth);

  const playerLogin = await loginAndToken("e2e-legacy-player@example.invalid", "LegacyMigration!2026");
  assert.equal(playerLogin.credential.user.emailVerified, false);
  const playerDb = harness.testEnv.authenticatedContext(legacyPlayer.uid, playerLogin.token.claims).firestore();
  await assertSucceeds(getDocs(collection(playerDb, "trainings")));
  await assertFails(setDoc(doc(playerDb, "exercises", "e2e-player-denied"), { title: "Denied" }));
  await signOut(harness.auth);

  const unverifiedLogin = await loginAndToken(unverifiedEmail, unverifiedPassword);
  assert.equal(unverifiedLogin.credential.user.emailVerified, false);
  assert.equal(unverifiedLogin.token.claims.legacy_verified, undefined);
  const unverifiedDb = harness.testEnv.authenticatedContext(unverifiedUid, unverifiedLogin.token.claims).firestore();
  await assertFails(getDocs(collection(unverifiedDb, "trainings")));
  await assertFails(getDocs(collection(unverifiedDb, "exercises")));
  await signOut(harness.auth);

  const verifiedLogin = await loginAndToken(verifiedEmail, verifiedPassword);
  assert.equal(verifiedLogin.credential.user.emailVerified, true);
  assert.equal(verifiedLogin.token.claims.email_verified, true);
  assert.equal(verifiedLogin.token.claims.legacy_verified, undefined);
  const verifiedDb = harness.testEnv.authenticatedContext(verifiedUid, verifiedLogin.token.claims).firestore();
  await assertSucceeds(getDocs(collection(verifiedDb, "trainings")));
  await signOut(harness.auth);

  const repeated = await applyLegacyMigrationPlan({
    auth: adminSdk.auth,
    firestore: adminSdk.firestore,
    plan,
    projectId: "demo-coachboard-auth",
    dryRun: false
  });
  assert.deepEqual(repeated, { planned: 3, eligibleNow: 0, alreadyProtected: 3, changed: 0, rejected: 0 });
});
