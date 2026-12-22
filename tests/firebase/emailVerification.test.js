import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  applyActionCode,
  createUserWithEmailAndPassword,
  getIdTokenResult,
  reload,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signOut
} from "firebase/auth";
import { collection, doc, getDocs, setDoc } from "firebase/firestore";
import { assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { installLocalNetworkGuard } from "./emulatorSafety.js";
import {
  createFirebaseTestHarness,
  getEmailActionCodes,
  getLatestEmailVerificationCode,
  resetSyntheticState
} from "./testFirebase.js";

let harness;
let restoreNetwork;

before(async () => {
  restoreNetwork = installLocalNetworkGuard();
  harness = await createFirebaseTestHarness("email-verification", "firestore.target.rules");
});

beforeEach(async () => {
  await resetSyntheticState(harness);
});

after(async () => {
  await harness?.cleanup();
  restoreNetwork?.();
});

async function registerUnverifiedPlayer(email, password) {
  const credential = await createUserWithEmailAndPassword(harness.auth, email, password);
  const uid = credential.user.uid;
  const db = harness.testEnv.authenticatedContext(uid, {
    email,
    email_verified: false
  }).firestore();
  await assertFails(setDoc(doc(db, "users", uid), {
    uid,
    email,
    username: "verification-player",
    club: "TSV Ottensheim",
    role: "spieler"
  }));
  await sendEmailVerification(credential.user);
  return credential.user;
}

test("Registrierung versendet eine Bestätigungs-E-Mail und sperrt Trainingsdaten", async () => {
  const email = "verification.pending@example.invalid";
  const user = await registerUnverifiedPlayer(email, "Verification!123");
  const codes = await getEmailActionCodes();
  assert.equal(codes.oobCodes.some((entry) =>
    entry.email === email && entry.requestType === "VERIFY_EMAIL"
  ), true);
  const unverifiedDb = harness.testEnv.authenticatedContext(user.uid, {
    email,
    email_verified: false,
    role: "admin"
  }).firestore();
  await assertFails(getDocs(collection(unverifiedDb, "trainings")));
  await assertFails(getDocs(collection(unverifiedDb, "exercises")));
});

test("Bestätigung aktiviert den Login als Spieler und den lesenden Firestore-Zugriff", async () => {
  const email = "verification.success@example.invalid";
  const password = "Verification!456";
  const user = await registerUnverifiedPlayer(email, password);
  const code = await getLatestEmailVerificationCode(email);
  await applyActionCode(harness.auth, code);
  await reload(user);
  assert.equal(user.emailVerified, true);
  await signOut(harness.auth);

  const credential = await signInWithEmailAndPassword(harness.auth, email, password);
  const token = await getIdTokenResult(credential.user, true);
  assert.equal(token.claims.email_verified, true);
  assert.equal(Object.hasOwn(token.claims, "role"), false);
  const verifiedDb = harness.testEnv.authenticatedContext(credential.user.uid, token.claims).firestore();
  await assertSucceeds(setDoc(doc(verifiedDb, "users", user.uid), {
    uid: user.uid, email, username: "Anna Maria", club: "TSV Ottensheim", role: "spieler"
  }));
  await assertSucceeds(getDocs(collection(verifiedDb, "trainings")));
  await assertSucceeds(getDocs(collection(verifiedDb, "exercises")));
});

test("Bestätigungs-E-Mail kann erneut versendet werden", async () => {
  const email = "verification.resend@example.invalid";
  const user = await registerUnverifiedPlayer(email, "Verification!789");
  const before = await getEmailActionCodes();
  await sendEmailVerification(user);
  const afterResend = await getEmailActionCodes();
  assert.equal(afterResend.oobCodes.length, before.oobCodes.length + 1);
});

test("Ungültige und bereits verbrauchte Bestätigungslinks werden abgewiesen", async () => {
  const email = "verification.invalid@example.invalid";
  await registerUnverifiedPlayer(email, "Verification!987");
  await assert.rejects(() => applyActionCode(harness.auth, "invalid-action-code"), /auth\/invalid-action-code/);
  const code = await getLatestEmailVerificationCode(email);
  await applyActionCode(harness.auth, code);
  await assert.rejects(() => applyActionCode(harness.auth, code), /auth\/invalid-action-code/);
});
