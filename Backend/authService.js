import { initializeApp, deleteApp } from "firebase/app";
import { auth, createAppAuth, firebaseConfig } from "./firebase.js";
import {
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  EmailAuthProvider,
  reauthenticateWithCredential,
  onIdTokenChanged,
  getIdTokenResult,
  updateProfile
} from "firebase/auth";
import { getUsernameValidationError, normalizeUsername } from "./usernameValidation.js";

// Beobachtet, ob sich der Login-Zustand ändert
export function observeAuth(callback) {
  return onIdTokenChanged(auth, callback);
}

// Login mit E-Mail und Passwort
export async function login(email, password) {
  try {
    return await signInWithEmailAndPassword(auth, email, password);
  } catch (error) {
    throw markFirebasePhase(error, "sign-in");
  }
}

export async function validateCurrentSession() {
  const user = auth.currentUser;
  if (!user) {
    throw Object.assign(new Error("Keine aktive Firebase-Sitzung."), {
      code: "auth/no-current-user"
    });
  }
  try {
    const token = await getIdTokenResult(user, true);
    if (user !== auth.currentUser || !validateVerifiedEmail(user, token.claims)) {
      throw Object.assign(new Error("Die Sitzung ist nicht mehr gültig."), { code: "auth/invalid-user-token" });
    }
    return token;
  } catch (error) {
    throw markFirebasePhase(error, "token-refresh");
  }
}

export function validateVerifiedEmail(user, claims) {
  return claims?.legacy_verified === true
    || (user.emailVerified === true && claims?.email_verified === true);
}

function markFirebasePhase(error, phase) {
  if (error && typeof error === "object") {
    try {
      Object.defineProperty(error, "phase", {
        value: phase,
        configurable: true,
        enumerable: false
      });
      return error;
    } catch {
      return Object.assign(new Error("Firebase-Vorgang fehlgeschlagen.", { cause: error }), {
        code: error?.code || "internal/unknown",
        phase
      });
    }
  }
  return Object.assign(new Error("Firebase-Vorgang fehlgeschlagen."), {
    code: "internal/non-error-rejection",
    phase
  });
}

const verificationRequests = new Map();

async function requestVerification(user) {
  const key = `coachboard:verify:${firebaseConfig.projectId}:${user.uid}`;
  let lastRequest = verificationRequests.get(key) || 0;
  try {
    lastRequest = Math.max(lastRequest, Number(localStorage.getItem(key)) || 0);
  } catch {
    // Ohne Browserspeicher gilt die Wartezeit weiterhin in diesem Tab.
  }
  if (Date.now() - lastRequest < 60_000) {
    throw Object.assign(new Error("Bitte warte eine Minute."), { code: "verification/cooldown" });
  }

  // Firebase übernimmt die Aktion auf seiner gehosteten Seite. Keine fremde Rücksprung-URL.
  await sendEmailVerification(user);
  const now = Date.now();
  verificationRequests.set(key, now);
  try {
    localStorage.setItem(key, String(now));
  } catch {
    // Eine abgelehnte Speicherung macht den Versandaufruf nicht rückgängig.
  }
}

export async function registerPlayerAccount(username, email, password) {
  const displayName = normalizeUsername(username);
  const usernameError = getUsernameValidationError(displayName);
  if (usernameError) {
    throw Object.assign(new Error(usernameError), { code: "registration/invalid-username" });
  }

  let phase = "registration";
  try {
    const { user } = await createUserWithEmailAndPassword(auth, email, password);
    phase = "registration-name";
    await updateProfile(user, { displayName });
    phase = "registration-email";
    await requestVerification(user);
    return Object.freeze({ uid: user.uid, user, verificationRequired: true });
  } catch (error) {
    throw markFirebasePhase(error, phase);
  }
}

// Der erneute Versand darf keine Sitzung in der Trainingsdatenbank öffnen.
export async function resendVerificationEmail(email, password) {
  const app = initializeApp(firebaseConfig, "verification-resend");
  const secondaryAuth = createAppAuth(app);
  try {
    const { user } = await signInWithEmailAndPassword(secondaryAuth, email, password);
    const { claims } = await getIdTokenResult(user, true);
    if (user.emailVerified || claims.email_verified === true || claims.legacy_verified === true) {
      throw Object.assign(new Error("Keine Bestätigung erforderlich."), { code: "auth/email-already-verified" });
    }
    await requestVerification(user);
  } catch (error) {
    throw markFirebasePhase(error, "verification-resend");
  } finally {
    await signOut(secondaryAuth).catch(() => {});
    await deleteApp(app).catch(() => {});
  }
}

// Logout des aktuellen Users
export async function logout() {
  await signOut(auth);
}

// Passwort ändern: dafür verlangt Firebase meist das aktuelle Passwort erneut
export async function changeOwnPassword(currentPassword, newPassword) {
  const user = auth.currentUser;

  if (!user || !user.email) {
    throw new Error("Kein Benutzer eingeloggt.");
  }

  const credential = EmailAuthProvider.credential(user.email, currentPassword);
  await reauthenticateWithCredential(user, credential);
  await updatePassword(user, newPassword);
}

// Sendet eine Reset-Mail an eine bestimmte E-Mail-Adresse
export async function sendResetMailToEmail(email) {
  if (!email) {
    throw new Error("Keine E-Mail angegeben.");
  }

  await sendPasswordResetEmail(auth, email);
}
