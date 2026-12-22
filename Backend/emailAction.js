import {
  ActionCodeOperation, applyActionCode, checkActionCode, confirmPasswordReset, verifyPasswordResetCode
} from "firebase/auth";
import { isProductionAuthMode, isVercelTestPreviewMode } from "./productionAuthMode.js";
import { readActionLink, standardHandlerUrl } from "./emailActionLink.js";

const state = document.querySelector("#action-state");
const heading = document.querySelector("#action-title");
const description = document.querySelector("#action-description");
const login = document.querySelector("#action-login");
const confirmEmail = document.querySelector("#confirm-email");
const form = document.querySelector("#reset-form");
const password = document.querySelector("#new-password");
const repeat = document.querySelector("#repeat-password");
const save = document.querySelector("#save-password");
const errorNote = document.querySelector("#password-error");

function show(view, title, text = "") {
  state.dataset.state = view;
  document.title = title + " – TSV Ottensheim";
  heading.textContent = title;
  description.textContent = text;
  description.hidden = !text;
  confirmEmail.hidden = view !== "verifyEmail";
  form.hidden = view !== "resetPassword";
  login.hidden = view !== "success" && view !== "error";
  if (form.hidden) form.reset();
}

function invalidLink(mode) {
  const hint = mode === "resetPassword"
    ? "Fordere bei der Anmeldung über „Passwort vergessen?“ einen neuen Link an."
    : mode === "verifyEmail"
      ? "Gib bei der Anmeldung deine Zugangsdaten ein. Dort kannst du einen neuen Link anfordern."
      : "Öffne den vollständigen Link aus deiner letzten E-Mail.";
  show("error", "Link ungültig oder abgelaufen", hint);
}

function showError(error, mode) {
  switch (error?.code) {
    case "auth/expired-action-code":
    case "auth/invalid-action-code":
    case "auth/user-disabled":
    case "auth/user-not-found":
      return invalidLink(mode);
    case "auth/network-request-failed":
      return show("error", "Verbindung unterbrochen",
        "Prüfe deine Internetverbindung und öffne den Link aus deiner E-Mail erneut.");
    case "auth/too-many-requests":
      return show("error", "Zu viele Versuche",
        "Bitte warte ein paar Minuten und öffne den Link aus deiner E-Mail erneut.");
    default:
      show("error", "Aktion nicht abgeschlossen",
        "Bitte öffne den Link aus deiner E-Mail später erneut. Wenn das Problem bleibt, wende dich an den Verein.");
  }
}

function offerVerification(auth, code) {
  show("verifyEmail", "Registrierung abschließen",
    "Bestätige deine E-Mail-Adresse einmalig. Danach kannst du dich mit deinem Passwort anmelden.");
  // Das bloße Vorladen des Links durch einen Maildienst darf den Code nicht verbrauchen.
  confirmEmail.addEventListener("click", async () => {
    confirmEmail.disabled = true;
    confirmEmail.textContent = "Wird bestätigt …";
    try {
      await applyActionCode(auth, code);
      show("success", "E-Mail-Adresse erfolgreich bestätigt!",
        "Du kannst dich jetzt mit deiner E-Mail-Adresse und deinem Passwort anmelden.");
      login.focus();
    } catch (error) {
      showError(error, "verifyEmail");
    }
  }, { once: true });
}

function fieldError(field, text) {
  field.setAttribute("aria-invalid", "true");
  errorNote.hidden = false;
  errorNote.textContent = text;
  field.focus();
}

function clearError() {
  errorNote.hidden = true;
  errorNote.textContent = "";
  password.removeAttribute("aria-invalid");
  repeat.removeAttribute("aria-invalid");
}

// Dieselben Kriterien wie beim Registrieren und Ändern des Passworts in main.js.
function validPassword() {
  const value = password.value;
  if (value.length < 8) return fieldError(password, "Dein Passwort muss mindestens 8 Zeichen lang sein.");
  const criteria = [/\d/, /[A-ZÄÖÜ]/, /[^A-Za-zÄÖÜäöüß0-9\s]/];
  if (criteria.filter((rule) => rule.test(value)).length < 2) {
    return fieldError(password, "Verwende mindestens zwei der drei genannten Zeichenarten.");
  }
  if (!repeat.value) return fieldError(repeat, "Bitte wiederhole dein neues Passwort.");
  if (value !== repeat.value) return fieldError(repeat, "Die Passwörter stimmen nicht überein.");
  return true;
}

function offerReset(auth, code) {
  show("resetPassword", "Passwort zurücksetzen");
  form.addEventListener("input", clearError);
  form.addEventListener("submit", async function submit(event) {
    event.preventDefault();
    if (form.hidden || save.disabled) return;
    clearError();
    if (!validPassword()) return;

    password.readOnly = repeat.readOnly = save.disabled = true;
    save.textContent = "Wird gespeichert …";
    try {
      await confirmPasswordReset(auth, code, password.value);
      show("success", "Passwort erfolgreich geändert!",
        "Melde dich jetzt mit deinem neuen Passwort in der Trainingsdatenbank an.");
      login.focus();
    } catch (error) {
      if (error?.code === "auth/weak-password" || error?.code === "auth/password-does-not-meet-requirements") {
        form.reset();
        fieldError(password, "Dieses Passwort erfüllt die Sicherheitsanforderungen nicht. Wähle ein stärkeres Passwort.");
      } else {
        showError(error, "resetPassword");
      }
    } finally {
      if (form.hidden) form.removeEventListener("submit", submit);
      password.readOnly = repeat.readOnly = save.disabled = false;
      save.textContent = "Passwort speichern";
    }
  });
}

async function start() {
  const params = new URLSearchParams(location.search);
  const local = location.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
    && params.get("authMode") === "emulator";
  // Vor der Firebase-Initialisierung aus Adresszeile und aktuellem Verlaufseintrag entfernen.
  history.replaceState(null, "", location.pathname + (local ? "?authMode=emulator" : ""));
  const action = readActionLink(params);
  if (!action || (!local && (!isProductionAuthMode || isVercelTestPreviewMode || params.has("authMode")))) {
    return invalidLink(action?.mode);
  }

  const { auth } = await import("./firebase.js");
  if (local !== Boolean(auth.emulatorConfig)) return invalidLink(action.mode);
  auth.languageCode = action.lang;
  if (action.mode !== "verifyEmail" && action.mode !== "resetPassword") {
    location.replace(standardHandlerUrl(auth, action, params));
    return;
  }

  try {
    // applyActionCode verarbeitet auch andere Aktionen. Der Modus im Link allein genügt nicht.
    const { operation } = await checkActionCode(auth, action.code);
    if (action.mode === "verifyEmail" && operation === ActionCodeOperation.VERIFY_EMAIL) {
      offerVerification(auth, action.code);
    } else if (action.mode === "resetPassword" && operation === ActionCodeOperation.PASSWORD_RESET) {
      await verifyPasswordResetCode(auth, action.code);
      offerReset(auth, action.code);
    } else {
      invalidLink(action.mode);
    }
  } catch (error) {
    showError(error, action.mode);
  }
}

window.addEventListener("pagehide", () => form.reset());
start().catch(() => showError());
