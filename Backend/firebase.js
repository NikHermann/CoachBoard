import { initializeApp } from "firebase/app";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";
import { connectAuthEmulator, initializeAuth, inMemoryPersistence } from "firebase/auth";
import { isProductionAuthMode } from "./productionAuthMode.js";
import {
  assertLocalFirebaseSafety,
  isLocalAuthTestMode,
  LOCAL_AUTH_HOST,
  LOCAL_AUTH_PORT,
  LOCAL_AUTH_PROJECT_ID,
  LOCAL_FIRESTORE_HOST,
  LOCAL_FIRESTORE_PORT
} from "./localAuthTestMode.js";

function blockUnsafeLocalFirebaseInitialization(error) {
  if (typeof document !== "undefined" && document.body) {
    document.body.replaceChildren();
    const message = document.createElement("main");
    message.setAttribute("role", "alert");
    message.style.cssText = "max-width:42rem;margin:4rem auto;padding:2rem;font:1rem/1.5 system-ui,sans-serif;";

    const heading = document.createElement("h1");
    heading.textContent = "Firebase-Zugriff blockiert";
    const description = document.createElement("p");
    description.textContent = error.message;

    message.append(heading, description);
    document.body.append(message);
  }

  throw error;
}

try {
  assertLocalFirebaseSafety();
  if (globalThis.location && !isProductionAuthMode && !isLocalAuthTestMode) {
    throw new Error("Diese Domain ist für CoachBoard nicht freigegeben. Firebase-Zugriffe wurden blockiert.");
  }
} catch (error) {
  blockUnsafeLocalFirebaseInitialization(error);
}

const productionFirebaseConfig = {
  apiKey: "AIzaSyDZiVeu6XwSUX9T7pzEGEyxZZ2W_nitUag",
  authDomain: "coachboarddb.firebaseapp.com",
  projectId: "coachboarddb",
  storageBucket: "coachboarddb.firebasestorage.app",
  messagingSenderId: "186136200081",
  appId: "1:186136200081:web:77b302b70727abb04a5030"
};

const localFirebaseConfig = {
  apiKey: "synthetic-emulator-key",
  authDomain: `${LOCAL_AUTH_PROJECT_ID}.firebaseapp.com`,
  projectId: LOCAL_AUTH_PROJECT_ID,
  storageBucket: `${LOCAL_AUTH_PROJECT_ID}.appspot.com`,
  appId: "synthetic-emulator-app"
};

// Auch isolierte Tests ohne Browser-URL dürfen nie auf Produktion zurückfallen.
const useEmulators = !isProductionAuthMode;
const firebaseConfig = useEmulators ? localFirebaseConfig : productionFirebaseConfig;

export function createAppAuth(app) {
  const instance = initializeAuth(app, { persistence: inMemoryPersistence });
  instance.languageCode = "de";
  if (useEmulators) {
    connectAuthEmulator(instance, `http://${LOCAL_AUTH_HOST}:${LOCAL_AUTH_PORT}`, { disableWarnings: true });
  }
  return instance;
}

const app = initializeApp(firebaseConfig);
const auth = createAppAuth(app);
const db = getFirestore(app);
if (useEmulators) {
  connectFirestoreEmulator(db, LOCAL_FIRESTORE_HOST, LOCAL_FIRESTORE_PORT);
}

export { db, auth, firebaseConfig, isLocalAuthTestMode };
