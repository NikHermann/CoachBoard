// main.js aktiviert diesen Flow im lokalen Emulator- und freigegebenen Produktionsmodus.
import { getIdTokenResult } from "firebase/auth";
import { doc, getDocFromServer, runTransaction } from "firebase/firestore";
import { getUsernameValidationError, normalizeUsername } from "./usernameValidation.js";
import { db, firebaseConfig } from "./firebase.js";
import { login, logout, observeAuth, validateCurrentSession, validateVerifiedEmail } from "./authService.js";
import { createSecureAuthFlow, SecureAuthError } from "./secureAuthFlow.js";

export async function readTokenClaims(
  user,
  forceRefresh = true,
  getTokenResult = getIdTokenResult
) {
  try {
    const token = await getTokenResult(user, forceRefresh);
    return token.claims || {};
  } catch (error) {
    throw new SecureAuthError(
      error?.code || "token-refresh-failed",
      "Das Firebase-ID-Token konnte nicht aktualisiert werden.",
      { cause: error, phase: "token-refresh" }
    );
  }
}

function canCompleteRegistration(profileId, user, claims, lookup) {
  return lookup.source === "uid" && user?.uid === profileId
    && user.emailVerified === true && claims?.email_verified === true
    && user.email && user.email === claims.email
    && claims.firebase?.sign_in_provider === "password"
    && !["profile_id", "role", "legacy_verified"].some((key) => Object.hasOwn(claims, key));
}

async function completeRegistration(database, reference, user) {
  // Nach einem Abbruch zwischen Kontoanlage und updateProfile kann der Name fehlen.
  let username = normalizeUsername(user.displayName);
  if (getUsernameValidationError(username)) {
    username = normalizeUsername(window.prompt("Bitte gib deinen Benutzernamen ein, um dein Spielerprofil fertigzustellen."));
    const error = getUsernameValidationError(username);
    if (error) throw new SecureAuthError("registration/invalid-username", error, { phase: "profile-create" });
  }
  const profile = { uid: user.uid, email: user.email, username, club: "TSV Ottensheim", role: "spieler" };
  try {
    return await runTransaction(database, async (transaction) => {
      // Ein paralleler Login könnte das Profil bereits angelegt haben.
      const current = await transaction.get(reference);
      if (current.exists()) return current.data();
      transaction.set(reference, profile);
      return profile;
    });
  } catch (error) {
    throw new SecureAuthError(
      "profile-create-failed",
      "Deine Adresse ist bestätigt. Das Spielerprofil konnte nicht gespeichert werden. Bitte melde dich erneut an. Wenn der Fehler bleibt, kontaktiere den Verein.",
      { cause: error, phase: "profile-create" }
    );
  }
}

export async function readProfile(
  profileId,
  userOrDependencies,
  claims,
  lookup = {},
  injectedDependencies = null
) {
  const dependencies = injectedDependencies
    || (userOrDependencies?.database || userOrDependencies?.getDocument || userOrDependencies?.document
      ? userOrDependencies
      : {});
  const {
    database = db,
    getDocument = getDocFromServer,
    document = doc
  } = dependencies;
  const reference = document(database, "users", profileId);
  let snapshot;

  try {
    snapshot = await getDocument(reference);
  } catch (error) {
    if (error?.code === "permission-denied" || error?.code === "firestore/permission-denied") {
      throw new SecureAuthError(
        "profile-permission-denied",
        "Der Zugriff auf das zugeordnete Profil wurde von Firestore abgewiesen.",
        { cause: error, phase: "profile-load" }
      );
    }

    throw new SecureAuthError(
      "profile-read-failed",
      "Das zugeordnete Profil konnte wegen eines Firebase-Fehlers nicht geladen werden.",
      { cause: error, phase: "profile-load" }
    );
  }

  const diagnostic = Object.freeze({
    claimPresent: Boolean(lookup.claimPresent ?? (typeof claims?.profile_id === "string" && claims.profile_id.trim())),
    source: ["claim", "claim-cache", "uid"].includes(lookup.source) ? lookup.source : "uid",
    exists: snapshot.exists(),
    project: firebaseConfig.projectId,
    database: "(default)"
  });
  console.info("CoachBoard Profil-Diagnose:", diagnostic);

  if (!diagnostic.exists && canCompleteRegistration(profileId, userOrDependencies, claims, lookup)) {
    return completeRegistration(database, reference, userOrDependencies);
  }
  if (!diagnostic.exists) {
    throw new SecureAuthError(
      "profile-missing",
      "Für dieses Konto ist kein Profil verfügbar.",
      { phase: "profile-load", diagnostic }
    );
  }

  return snapshot.data();
}

export function createSecureAuthAdapter(onStateChange) {
  return createSecureAuthFlow({
    loginWithEmailPassword: login,
    observeAuthState: observeAuth,
    logoutFromAuth: logout,
    validateAuthSession: validateCurrentSession,
    validateEmailVerification: validateVerifiedEmail,
    readTokenClaims,
    readProfile,
    onStateChange
  });
}

// Rückwärtskompatibler Name für die bestehenden Phase-2-Tests und Dokumentation.
export const createInactiveSecureAuthFlow = createSecureAuthAdapter;
