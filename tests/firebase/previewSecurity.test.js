import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const main = fs.readFileSync(new URL("../../Backend/main.js", import.meta.url), "utf8");
const firebase = fs.readFileSync(new URL("../../Backend/firebase.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../../Backend/index.html", import.meta.url), "utf8");

test("Preview verwendet sicheren E-Mail-Login ohne Legacy-Benutzernamenpfad", () => {
  assert.match(main, /secureAuthFlow\.loginWithEmail\(enteredEmail, enteredPassword\)/);
  assert.doesNotMatch(main, /state\.users\.find\(\(user\) => user\.username ===/);
  assert.match(html, /id="login-identifier-label"[^>]*>E-Mail-Adresse</);
  assert.match(html, /id="login-username"[\s\S]*?type="email"[\s\S]*?autocomplete="email"/);
});

test("nicht freigegebene Hosts starten keine vorgezogenen Firestore-Abfragen", () => {
  assert.match(main, /if \(isSecureAuthMode\) \{\s*activateSecureAuthMode\(\);\s*\} else \{[\s\S]*Firebase-Zugriffe wurden blockiert/);
  assert.doesNotMatch(main, /initialDataLoadPromise\s*=\s*loadAll/);
});

test("Preview kennzeichnet coachboarddb und blockiert die Selbstregistrierung", () => {
  assert.match(firebase, /projectId: "coachboarddb"/);
  assert.match(main, /Anmeldung verwendet echte Konten aus coachboarddb\. Registrierung ist deaktiviert/);
  assert.match(main, /if \(!isSecureRegistrationAllowed\)[\s\S]*Registrierungen sind auf dieser Test-Preview deaktiviert/);
  assert.match(html, /id="register-tab" class="auth-tab is-hidden"/);
});
