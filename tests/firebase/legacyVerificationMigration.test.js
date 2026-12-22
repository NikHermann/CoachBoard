import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import {
  applyActionCode, confirmPasswordReset, createUserWithEmailAndPassword, getIdTokenResult,
  sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signOut
} from "firebase/auth";
import { collection, doc, getDoc, getDocs, setDoc } from "firebase/firestore";
import { assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { createFirebaseTestHarness, getEmailActionCodes, getLatestEmailVerificationCode, resetSyntheticState } from "./testFirebase.js";
import { installLocalNetworkGuard, PROJECT_ID } from "./emulatorSafety.js";
import { PASSWORD, seedLegacyCohort, runEmulatorMigration } from "./fixtures/legacyCohort.js";

const require = createRequire(import.meta.url);
const { createEmulatorAdminProvisioning } = require("../../functions/adminProvisioningEmulator.js");
const {
  PRODUCTION_PROJECT, PRODUCTION_CUTOFF, createLegacyMigrationPlan, applyLegacyMigrationPlan,
  validatePlan, inspectLegacyMigration
} = require("../../functions/legacyVerificationMigration.cjs");
const { parseArguments } = require("../../functions/legacyVerificationCli.cjs");

let harness, admin, restoreNetwork;

before(async () => {
  restoreNetwork = installLocalNetworkGuard();
  harness = await createFirebaseTestHarness("legacy-verification-migration", "firestore.target.rules");
  admin = createEmulatorAdminProvisioning();
});

beforeEach(async () => resetSyntheticState(harness));

after(async () => {
  await harness?.cleanup();
  restoreNetwork?.();
});

async function login(account, password = PASSWORD) {
  const credential = await signInWithEmailAndPassword(harness.auth, account.email, password);
  const { claims } = await getIdTokenResult(credential.user, true);
  const db = harness.testEnv.authenticatedContext(credential.user.uid, claims).firestore();
  return { user: credential.user, claims, db };
}

async function databaseSnapshot() {
  const read = async (name) => (await admin.firestore.collection(name).get()).docs.map((d) =>
    [d.id, d.updateTime.toMillis(), d.data()]);
  return { profiles: await read("users"), trainings: await read("trainings") };
}

async function countProtected() {
  return (await admin.auth.listUsers()).users.filter((user) => user.customClaims?.legacy_verified === true).length;
}

test("Neun Konten einschließlich vier ohne Profil und zwei mit abweichender Profilrolle behalten ihre Auth-Rechte", async () => {
  const { accounts, migration } = await seedLegacyCohort(admin);
  assert.equal(migration.plan.entries.length, 9);
  assert.equal(new Set(migration.plan.entries.map((entry) => entry.uid)).size, 9);
  const batch = admin.firestore.batch();
  for (let index = 0; index < 46; index++) {
    batch.create(admin.firestore.collection("trainings").doc("training-" + index), {
      created_by_user_id: index < 36 ? accounts[0].profileId : "fehlend-" + (index % 2),
      ...(index === 45 ? { created_by_auth_uid: "unbekannt" } : {})
    });
  }
  for (let index = 0; index < 10; index++) {
    batch.create(admin.firestore.collection("users").doc("alt-" + index), {
      username: "Altprofil", role: index < 7 ? "trainer" : "admin", password: "synthetisches-Feld"
    });
  }
  await batch.commit();
  const baseline = await databaseSnapshot();
  const mailBefore = (await getEmailActionCodes()).oobCodes.map((c) => c.oobCode);
  assert.equal(baseline.profiles.length, 15);
  assert.equal(baseline.trainings.length, 46);
  const dryRun = await applyLegacyMigrationPlan(migration);
  assert.deepEqual(dryRun, { planned: 9, eligibleNow: 9, alreadyProtected: 0, changed: 0 });
  assert.equal(await countProtected(), 0);

  const applied = await runEmulatorMigration(migration);
  assert.equal(applied.changed, 9);
  for (const account of accounts) {
    const { user, claims, db } = await login(account);
    assert.equal(user.uid, account.uid);
    assert.equal(user.emailVerified, false);
    assert.equal(claims.legacy_verified, true);
    assert.equal(claims.role, account.claims.role);
    const record = await admin.auth.getUser(account.uid);
    assert.equal(record.email, account.email);
    assert.deepEqual(record.customClaims, { ...account.claims, legacy_verified: true });
    const refreshed = await getIdTokenResult(user, true);
    assert.equal(refreshed.claims.legacy_verified, true);
    assert.equal((await assertSucceeds(getDocs(collection(db, "trainings")))).size, 46);
    await assertSucceeds(getDocs(collection(db, "exercises")));
    if (account.mapped) {
      await assertSucceeds(getDoc(doc(db, "users", account.profileId)));
    } else {
      await assertFails(getDoc(doc(db, "users", account.uid)));
      await assertFails(setDoc(doc(db, "users", account.uid), {
        uid: account.uid, email: account.email, role: "spieler", username: "Test", club: "Testverein"
      }));
    }
    if (!account.claims.role) {
      await assertFails(setDoc(doc(db, "exercises", "keine-aufwertung"), { title: "Test" }));
    }
    await signOut(harness.auth);
  }
  // Der Emulator behält Aktionscodes früherer Tests beim Leeren der Konten.
  const newActions = (await getEmailActionCodes()).oobCodes.filter((c) => !mailBefore.includes(c.oobCode));
  assert.equal(newActions.length, 0);
  assert.deepEqual(await databaseSnapshot(), baseline);
  assert.deepEqual(await runEmulatorMigration(migration),
    { planned: 9, eligibleNow: 0, alreadyProtected: 9, changed: 0 });
});

test("Abweichende profile_id und verschachtelte Claims bleiben erhalten, ohne ein Training zu verändern", async () => {
  const { migration, accounts } = await seedLegacyCohort(admin, { trainer: true, allMapped: true });
  const trainer = accounts[1];
  await admin.firestore.collection("trainings").doc("bestehend").set({ created_by_user_id: trainer.profileId });
  const before = await databaseSnapshot();
  await runEmulatorMigration(migration);
  const { db, claims } = await login(trainer);
  assert.equal(claims.role, "trainer");
  assert.equal(claims.profile_id, trainer.profileId);
  assert.equal(claims.bereich, "Jugend");
  const owner = await assertSucceeds(getDoc(doc(db, "users", claims.profile_id)));
  assert.equal(owner.data().uid, trainer.uid);
  await assertSucceeds(getDoc(doc(db, "trainings", "bestehend")));
  assert.deepEqual(await databaseSnapshot(), before);
});

test("Kein Schreiben ohne ausdrückliche Bestätigung der geprüften Anzahl", async () => {
  const { migration } = await seedLegacyCohort(admin);
  await assert.rejects(applyLegacyMigrationPlan({ ...migration, dryRun: false }), /Bestätigung fehlt/);
  let asked = false;
  await assert.rejects(applyLegacyMigrationPlan({
    ...migration, dryRun: false, confirm: async (review, phrase) => {
      assert.equal(review.planned, 9);
      assert.equal(review.pending.length, 9);
      assert.match(phrase, /9 KONTEN 9 ÄNDERUNGEN/);
      asked = true;
      return "ja";
    }
  }), /Bestätigung fehlt/);
  assert.ok(asked);
  assert.equal(await countProtected(), 0);
});

test("Alle Identitäten und Claims werden nach der Rückfrage erneut geprüft, bevor der erste Claim geschrieben wird", async () => {
  const { migration } = await seedLegacyCohort(admin);
  const last = migration.plan.entries.at(-1);
  await assert.rejects(applyLegacyMigrationPlan({
    ...migration, dryRun: false, confirm: async (_, phrase) => {
      await admin.auth.setCustomUserClaims(last.uid, { neu: true });
      return phrase;
    }
  }), /Bestandsprüfung für B09/);
  assert.equal(await countProtected(), 0);
});

test("Falsche UID oder fehlende Identität am Listenende stoppt den gesamten Plan", async () => {
  const { migration } = await seedLegacyCohort(admin);
  const wrong = structuredClone(migration.plan);
  wrong.entries.at(-1).uid = "unbekannte-uid";
  await assert.rejects(runEmulatorMigration({ ...migration, plan: wrong }), /Bestandsprüfung für B09/);
  assert.equal(await countProtected(), 0);
});

test("Veränderte Identität wird trotz gleicher UID abgewiesen", async () => {
  const { migration, accounts } = await seedLegacyCohort(admin);
  await admin.auth.updateUser(accounts[0].uid, { email: "geaendert@example.invalid" });
  await assert.rejects(runEmulatorMigration(migration), /Bestandsprüfung/);
  assert.equal(await countProtected(), 0);
});

test("Wiederaufnahme setzt nur fehlende Claims und prüft bereits geschützte Konten", async () => {
  const { migration, accounts } = await seedLegacyCohort(admin);
  const [first] = accounts;
  await admin.auth.setCustomUserClaims(first.uid, { ...first.claims, legacy_verified: true });
  const result = await runEmulatorMigration(migration);
  assert.deepEqual(result, { planned: 9, alreadyProtected: 1, eligibleNow: 8, changed: 8 });
  await admin.auth.setCustomUserClaims(first.uid, { role: "trainer", legacy_verified: true });
  await assert.rejects(runEmulatorMigration(migration), /Bestandsprüfung/);
});

test("Abbruch nach vier Schreibvorgängen lässt sich ohne erneutes Schreiben dieser vier Konten fortsetzen", async () => {
  const { migration } = await seedLegacyCohort(admin);
  const read = new Set();
  const written = new Set();
  let simulateInterruption = true;
  const auth = {
    app: admin.auth.app,
    getUser: async (uid) => {
      read.add(uid);
      return admin.auth.getUser(uid);
    },
    setCustomUserClaims: async (uid, claims) => {
      assert.equal(read.size, 9);
      assert.equal(written.has(uid), false);
      if (written.size === 4 && simulateInterruption) throw new Error("Unterbrechung im Emulator");
      written.add(uid);
      return admin.auth.setCustomUserClaims(uid, claims);
    }
  };
  await assert.rejects(runEmulatorMigration({ ...migration, auth }), /Unterbrechung/);
  assert.equal(await countProtected(), 4);
  simulateInterruption = false;
  assert.equal((await runEmulatorMigration({ ...migration, auth })).changed, 5);
  assert.equal(written.size, 9);
  const result = await applyLegacyMigrationPlan({
    ...migration, auth, dryRun: false, confirm: () => assert.fail("Keine erneute Freigabe bei null Änderungen")
  });
  assert.equal(result.changed, 0);
});

test("Ein bestehender widersprüchlicher Claim wird nicht überschrieben", async () => {
  const { migration, accounts } = await seedLegacyCohort(admin);
  await admin.auth.setCustomUserClaims(accounts.at(-1).uid, { legacy_verified: "true" });
  await assert.rejects(runEmulatorMigration(migration), /Bestandsprüfung/);
  assert.equal(await countProtected(), 0);
});

test("Ein nach dem Stichtag registrierter Spieler erhält niemals Bestandsschutz und bestätigt regulär einmal", async () => {
  const { migration } = await seedLegacyCohort(admin);
  await wait(1050);
  const email = "spaeter@example.invalid";
  const { user } = await createUserWithEmailAndPassword(harness.auth, email, PASSWORD);
  await sendEmailVerification(user);
  await signOut(harness.auth);
  const samePlan = createLegacyMigrationPlan((await admin.auth.listUsers()).users, PROJECT_ID, migration.plan.cutoff);
  assert.deepEqual(samePlan, migration.plan);
  await runEmulatorMigration(migration);
  const unverified = await login({ email });
  assert.equal(unverified.claims.legacy_verified, undefined);
  await assertFails(getDocs(collection(unverified.db, "trainings")));
  await assertFails(getDocs(collection(unverified.db, "exercises")));
  await applyActionCode(harness.auth, await getLatestEmailVerificationCode(email));
  await signOut(harness.auth);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { claims, db } = await login({ email });
    assert.equal(claims.email_verified, true);
    assert.equal(claims.legacy_verified, undefined);
    assert.equal(claims.role, undefined);
    await assertSucceeds(getDocs(collection(db, "trainings")));
    await signOut(harness.auth);
  }
  assert.equal((await runEmulatorMigration(migration)).changed, 0);
  assert.equal((await admin.auth.getUser(user.uid)).customClaims?.legacy_verified, undefined);
});

test("Ein regulärer Passwort-Reset bleibt freiwillig und erhält UID, Rolle und Bestandsschutz", async () => {
  const { migration, accounts } = await seedLegacyCohort(admin);
  const first = accounts[0];
  await runEmulatorMigration(migration);
  const initial = await login(first);
  assert.equal(initial.claims.legacy_verified, true);
  await signOut(harness.auth);
  const previous = (await getEmailActionCodes()).oobCodes.map((c) => c.oobCode);
  await sendPasswordResetEmail(harness.auth, first.email);
  const added = (await getEmailActionCodes()).oobCodes.filter((c) => !previous.includes(c.oobCode));
  assert.equal(added.length, 1);
  const [code] = added;
  assert.equal(code.email, first.email);
  assert.equal(code.requestType, "PASSWORD_RESET");
  await confirmPasswordReset(harness.auth, code.oobCode, "NurEmulator!2026");
  const { user, claims } = await login(first, "NurEmulator!2026");
  assert.equal(user.uid, first.uid);
  assert.equal(claims.role, "admin");
  assert.equal(claims.legacy_verified, true);
});

test("Manipulierte Pläne, andere Projekte, doppelte UIDs und ein verschobener Stichtag sind gesperrt", async () => {
  const { migration } = await seedLegacyCohort(admin);
  assert.ok(Object.isFrozen(migration.plan.entries) && migration.plan.entries.every(Object.isFrozen));
  assert.equal(JSON.stringify(migration.plan).includes("@example.invalid"), false);
  assert.throws(() => validatePlan(migration.plan, "fremdes-projekt"));
  const duplicate = structuredClone(migration.plan);
  duplicate.entries[0] = duplicate.entries[1];
  assert.throws(() => validatePlan(duplicate, PROJECT_ID), /doppelte/);
  const incomplete = structuredClone(migration.plan);
  incomplete.entries.pop();
  assert.throws(() => validatePlan(incomplete, PROJECT_ID), /neun/);
  const forged = { ...structuredClone(migration.plan), projectId: PRODUCTION_PROJECT, cutoff: PRODUCTION_CUTOFF };
  assert.throws(() => validatePlan(forged, PRODUCTION_PROJECT), /festgeschrieben/);
  assert.throws(() => validatePlan({ ...forged, cutoff: "2025-01-01T00:00:00.000Z" }, PRODUCTION_PROJECT));
  await assert.rejects(inspectLegacyMigration({ ...migration, projectId: PRODUCTION_PROJECT }));
  assert.throws(() => parseArguments(["apply", "--project", PRODUCTION_PROJECT, "--yes", "true"]));
});

test("Die Zeitgrenze ist exklusiv und unvollständige Auth-Metadaten verhindern die Planerstellung", async () => {
  const { migration } = await seedLegacyCohort(admin);
  const users = (await admin.auth.listUsers()).users;
  const extra = { uid: "grenze", email: "neu@example.invalid", metadata: { creationTime: migration.plan.cutoff } };
  assert.deepEqual(createLegacyMigrationPlan([...users, extra], PROJECT_ID, migration.plan.cutoff), migration.plan);
  assert.throws(() => createLegacyMigrationPlan([...users, { uid: "ohne-zeit" }], PROJECT_ID, migration.plan.cutoff));
  assert.throws(() => createLegacyMigrationPlan(users, PROJECT_ID, "2999-01-01T00:00:00.000Z"));
});
