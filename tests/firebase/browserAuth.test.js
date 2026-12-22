import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build } from "vite";
import { chromium } from "playwright";
import { confirmPasswordReset } from "firebase/auth";
import { seedLegacyCohort, runEmulatorMigration, PASSWORD as LEGACY_PASSWORD } from "./fixtures/legacyCohort.js";
import { VERCEL_TEST_PREVIEW_HOST } from "../../Backend/productionAuthMode.js";
import {
  assertEmulatorSafety, installLocalNetworkGuard, AUTH_EMULATOR_HOST, FIRESTORE_EMULATOR_HOST, PROJECT_ID
} from "./emulatorSafety.js";
import { createFirebaseTestHarness, getEmailActionCodes, resetSyntheticState } from "./testFirebase.js";

const { createEmulatorAdminProvisioning } = createRequire(import.meta.url)("../../functions/adminProvisioningEmulator.js");
const LOCAL = "http://127.0.0.1:5173/?authMode=emulator";
const PREVIEW = "https://" + VERCEL_TEST_PREVIEW_HOST + "/";
const PASSWORD = "Browser!Test2026";
let harness, admin, browser, release, previewDemo, restoreNetwork;

// Die Vorschau wird aus dem Speicher beantwortet. Nur für den interaktiven
// Preview-Test ersetzt Vite die Firebase-Verbindung. Keine URL kann das aktivieren.
async function bundle(emulatePreview = false) {
  let replaced = false;
  const result = await build({
    configFile: false, root: "Backend", logLevel: "error", build: { write: false },
    plugins: emulatePreview ? [{
      name: "coachboard-emulator-browser-test",
      transform(code, id) {
        if (!id.replaceAll("\\", "/").endsWith("/Backend/firebase.js")) return;
        const connection = "const useEmulators = !isProductionAuthMode;";
        assert.ok(code.includes(connection));
        replaced = true;
        return code.replace(connection, "const useEmulators = true;");
      }
    }] : []
  });
  assert.equal(replaced, emulatePreview);
  return new Map(result.output.map((asset) => ["/" + asset.fileName, asset.code ?? asset.source]));
}

before(async () => {
  assertEmulatorSafety();
  restoreNetwork = installLocalNetworkGuard();
  harness = await createFirebaseTestHarness("browser", "firestore.target.rules");
  admin = createEmulatorAdminProvisioning();
  release = await bundle();
  previewDemo = await bundle(true);
  browser = await chromium.launch({ args: [
    "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"
  ] });
});

beforeEach(async () => resetSyntheticState(harness));

after(async () => {
  await browser?.close();
  await harness?.cleanup();
  restoreNetwork?.();
});

async function website(t, url = LOCAL, assets = release) {
  const origin = new URL(url).origin;
  const context = await browser.newContext({ serviceWorkers: "block", locale: "de-AT" });
  context.setDefaultTimeout(7000);
  const errors = [];
  const traffic = { auth: [], firestore: 0, mail: [], interrupt: "" };
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  await context.grantPermissions(["local-network-access"], { origin });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin === origin) {
      const file = request.resourceType() === "document" ? "/index.html" : target.pathname;
      if (assets.has(file)) {
        const contentType = file.endsWith(".js") ? "application/javascript"
          : file.endsWith(".css") ? "text/css" : "text/html";
        return route.fulfill({ contentType: contentType + "; charset=utf-8", body: assets.get(file) });
      }
      return route.fulfill({ status: 404 });
    }
    if (target.origin === "http://" + AUTH_EMULATOR_HOST) {
      traffic.auth.push(target.pathname);
      if (traffic.interrupt && target.pathname.endsWith(traffic.interrupt)) {
        traffic.interrupt = "";
        return route.abort("internetdisconnected");
      }
      if (target.pathname.endsWith(":sendOobCode")) traffic.mail.push(request.postDataJSON().requestType);
      return route.continue();
    }
    if (target.origin === "http://" + FIRESTORE_EMULATOR_HOST) {
      traffic.firestore++;
      const project = target.searchParams.get("database");
      if (project && project !== "projects/" + PROJECT_ID + "/databases/(default)") errors.push("Falsches Firestore-Projekt");
      return route.continue();
    }
    errors.push("Externer Zugriff blockiert auf " + target.origin);
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", async (dialog) => {
    if (dialog.type() === "prompt") return dialog.accept("Anna Maria");
    if (dialog.type() === "alert" && !/erfolgreich/.test(dialog.message())) errors.push(dialog.message());
    await dialog.accept();
  });
  await page.goto(url);
  await page.locator("#register-tab").waitFor();
  assert.equal(await page.locator("#login-username").getAttribute("type"), "email");
  assert.ok(await page.locator("#login-password").isVisible());
  assert.ok(await page.locator("#dashboard-app").isHidden());
  assert.equal(traffic.firestore, 0);
  assert.deepEqual(traffic.auth, []);
  return { page, traffic };
}

async function register(page, email, username = " Thierry   Henry ", confirmation = PASSWORD) {
  await page.click("#register-tab");
  const form = page.locator("#register-form");
  await form.locator("[name=username]").fill(username);
  await form.locator("[name=email]").fill(email);
  await form.locator("[name=password]").fill(PASSWORD);
  await form.locator("[name=password_confirmation]").fill(confirmation);
  await form.locator("[type=submit]").click();
}

async function status(page, message) {
  await page.locator("#auth-status").filter({ hasText: message }).waitFor();
}

async function login(page, email, password = PASSWORD) {
  await page.fill("#login-username", email);
  await page.fill("#login-password", password);
  await page.click("#login-form [type=submit]");
}

async function accountVisible(page, username, role) {
  await page.locator("#topbar-username").filter({ hasText: username }).waitFor();
  assert.equal(await page.textContent("#topbar-role"), role);
}

async function logout(page) {
  await page.click("#logout-btn");
  await page.locator("#login-username").waitFor();
  assert.ok(await page.locator("#dashboard-app").isHidden());
}

async function action(email, type) {
  const codes = (await getEmailActionCodes()).oobCodes.filter((item) =>
    item.email === email && item.requestType === type);
  assert.equal(codes.length, 1);
  return codes[0];
}

async function verify(page, email) {
  const { oobLink } = await action(email, "VERIFY_EMAIL");
  const link = new URL(oobLink);
  assert.equal(link.origin, "http://" + AUTH_EMULATOR_HOST);
  assert.equal(link.searchParams.get("mode"), "verifyEmail");
  const tab = await page.context().newPage();
  await tab.goto(link.href);
  await tab.close();
  assert.equal((await admin.auth.getUserByEmail(email)).emailVerified, true);
}

for (const url of [PREVIEW, "https://tsv-trainingsplatz.at/"]) {
  test("Browser im unveränderten Build zeigt und validiert beide Formulare auf " + new URL(url).hostname, async (t) => {
    const { page, traffic } = await website(t, url);
    await register(page, "form@example.invalid", "Anna Maria", "falsch");
    await status(page, "stimmen nicht überein");
    if (url === PREVIEW) assert.match(await page.innerText("#login-auth-note"), /echte Konten/);
    await register(page, "form@example.invalid", "   ");
    await status(page, "darf nicht leer sein");
    await page.click("#back-to-login-btn");
    assert.ok(await page.locator("#login-username").isVisible());
    assert.equal(traffic.firestore, 0);
    assert.deepEqual(traffic.auth, []);
  });
}

for (const [mode, url] of [["lokal", LOCAL], ["Preview mit Emulatoren", PREVIEW]]) {
  test("Browser " + mode + " registriert, bestätigt einmal und meldet wiederholt an", async (t) => {
    const { page, traffic } = await website(t, url, url === LOCAL ? release : previewDemo);
    const email = "thierry@example.invalid";
    await register(page, email);
    await status(page, "Konto erstellt");
    const account = await admin.auth.getUserByEmail(email);
    assert.equal(account.displayName, "Thierry Henry");
    assert.deepEqual(account.customClaims ?? {}, {});
    const profile = admin.firestore.collection("users").doc(account.uid);
    assert.equal((await profile.get()).exists, false);
    await register(page, email, "Fremder Name");
    await status(page, "bereits ein Konto");
    assert.equal((await admin.auth.getUser(account.uid)).displayName, "Thierry Henry");
    await login(page, email, "Falsch!123");
    await status(page, /ungültig|nicht korrekt/);
    await login(page, email);
    await status(page, /bestätige zuerst/);
    await page.fill("#login-password", PASSWORD);
    await page.click("#verification-resend-btn");
    await status(page, "eine Minute");
    assert.equal(traffic.firestore, 0);
    assert.deepEqual(traffic.mail, ["VERIFY_EMAIL"]);
    await verify(page, email);
    assert.ok(await page.locator("#dashboard-app").isHidden());
    await login(page, email);
    await accountVisible(page, "Thierry Henry", "Spieler");
    assert.ok(traffic.firestore > 0);
    const created = await profile.get();
    assert.deepEqual(created.data(), {
      uid: account.uid, username: "Thierry Henry", email, club: "TSV Ottensheim", role: "spieler"
    });
    await page.reload();
    await page.locator("#login-username").waitFor();
    assert.ok(await page.locator("#dashboard-app").isHidden());
    await login(page, email);
    await accountVisible(page, "Thierry Henry", "Spieler");
    assert.ok(created.updateTime.isEqual((await profile.get()).updateTime));
    await logout(page);
    await page.fill("#login-username", email);
    await page.fill("#login-password", PASSWORD);
    await page.click("#verification-resend-btn");
    await status(page, "keine weitere Bestätigung");
    assert.deepEqual(traffic.mail, ["VERIFY_EMAIL"]);
  });
}

for (const phase of [":sendOobCode", ":update"]) {
  test("Browser setzt abgebrochene Registrierung fort bei " + phase, async (t) => {
    const { page, traffic } = await website(t);
    const email = "anna@example.invalid";
    traffic.interrupt = phase;
    await register(page, email, "Anna Maria");
    await status(page, "Dein Konto wurde angelegt");
    await status(page, "Netzwerkverbindung");
    assert.deepEqual(traffic.mail, []);
    assert.equal(traffic.firestore, 0);
    await page.fill("#login-password", PASSWORD);
    await page.click("#verification-resend-btn");
    await status(page, "erneut angefordert");
    assert.equal(traffic.firestore, 0);
    await verify(page, email);
    await login(page, email);
    await accountVisible(page, "Anna Maria", "Spieler");
    assert.deepEqual(traffic.mail, ["VERIFY_EMAIL"]);
  });
}

test("Browser trennt Passwort-Reset, Netzwerkfehler und E-Mail-Bestätigung", async (t) => {
  const { page, traffic } = await website(t);
  const email = "reset@example.invalid";
  await register(page, email);
  await status(page, "Konto erstellt");
  await verify(page, email);
  traffic.interrupt = ":sendOobCode";
  await page.click("#password-reset-btn");
  await status(page, "Netzwerkverbindung");
  await page.click("#password-reset-btn");
  await status(page, "Zurücksetzen des Passworts angefordert");
  const reset = await action(email, "PASSWORD_RESET");
  assert.equal(new URL(reset.oobLink).searchParams.get("mode"), "resetPassword");
  const newPassword = "Neues!Passwort2026";
  await confirmPasswordReset(harness.auth, reset.oobCode, newPassword);
  await login(page, email);
  await status(page, /ungültig|nicht korrekt/);
  assert.equal(traffic.firestore, 0);
  await login(page, email, newPassword);
  await accountVisible(page, "Thierry Henry", "Spieler");
  assert.deepEqual(traffic.mail, ["VERIFY_EMAIL", "PASSWORD_RESET"]);
});

test("Browser überschreibt bei der ersten bestätigten Anmeldung kein fremdes Profil", async (t) => {
  const { page, traffic } = await website(t);
  const email = "konflikt@example.invalid";
  await register(page, email);
  await status(page, "Konto erstellt");
  await verify(page, email);
  const { uid } = await admin.auth.getUserByEmail(email);
  const reference = admin.firestore.collection("users").doc(uid);
  const foreign = { uid: "andere-uid", email, role: "admin", username: "Bestehendes Profil" };
  await reference.set(foreign);
  await login(page, email);
  await status(page, "von Firestore abgewiesen");
  assert.ok(await page.locator("#dashboard-app").isHidden());
  assert.deepEqual((await reference.get()).data(), foreign);
  assert.deepEqual(traffic.mail, ["VERIFY_EMAIL"]);
});

test("Parallele erste Anmeldungen führen zu einem einzigen Spielerprofil", async (t) => {
  const first = await website(t);
  const second = await website(t);
  const email = "parallel@example.invalid";
  await register(first.page, email);
  await status(first.page, "Konto erstellt");
  await verify(first.page, email);
  await Promise.all([first, second].map(async ({ page }) => {
    await login(page, email);
    await accountVisible(page, "Thierry Henry", "Spieler");
  }));
  const profiles = await admin.firestore.collection("users").get();
  assert.equal(profiles.size, 1);
  assert.equal(profiles.docs[0].get("role"), "spieler");
  assert.deepEqual(first.traffic.mail, ["VERIFY_EMAIL"]);
  assert.deepEqual(second.traffic.mail, []);
});

for (const allMapped of [false, true]) {
  const scenario = allMapped ? "neun gültigen Profilzuordnungen" : "fünf vorhandenen und vier fehlenden Profilen";
  test("Browser prüft alle neun Anmeldungen nach der Migration mit " + scenario, async (t) => {
    const { page, traffic } = await website(t, "https://tsv-trainingsplatz.at/", previewDemo);
    const { accounts, migration } = await seedLegacyCohort(admin, { allMapped });
    assert.equal((await runEmulatorMigration(migration)).changed, 9);
    let access = 0;
    for (const account of accounts) {
      await login(page, account.email, LEGACY_PASSWORD);
      if (account.mapped) {
        await accountVisible(page, account.username, account.claims.role === "admin" ? "Admin" : "Spieler");
        assert.equal(await page.locator("#create-training-btn").isVisible(), account.claims.role === "admin");
        await logout(page);
        access++;
      } else {
        await status(page, /von Firestore abgewiesen|kein Profil verfügbar/);
        assert.doesNotMatch(await page.innerText("#auth-status"), /bestätige zuerst/i);
        assert.ok(await page.locator("#dashboard-app").isHidden());
      }
      const user = await admin.auth.getUser(account.uid);
      assert.equal(user.emailVerified, false);
      assert.deepEqual(user.customClaims, { ...account.claims, legacy_verified: true });
    }
    assert.equal(access, allMapped ? 9 : 5);
    assert.equal((await admin.firestore.collection("users").get()).size, access);
    assert.deepEqual(traffic.mail, []);
  });
}

async function legacy(role) {
  const email = role + "@example.invalid";
  const { uid } = await admin.auth.createUser({ email, password: PASSWORD, emailVerified: false });
  const profileId = role === "trainer" ? "altes-trainerprofil" : uid;
  const claims = { role, legacy_verified: true };
  if (profileId !== uid) claims.profile_id = profileId;
  await admin.auth.setCustomUserClaims(uid, claims);
  const profile = admin.firestore.collection("users").doc(profileId);
  await profile.set({ uid, email, username: "Bestand " + role, role, club: "Testverein" });
  return { uid, email, claims, profile };
}

for (const [role, label] of [["admin", "Admin"], ["trainer", "Trainer"], ["spieler", "Spieler"]]) {
  test("Browser prüft Bestandsschutz, Profilzuordnung und Navigation für " + label, async (t) => {
    const { page, traffic } = await website(t);
    const { uid, email, claims, profile } = await legacy(role);
    const before = await profile.get();
    await admin.firestore.collection("trainings").doc("einheit").set({
      title: "Testtraining", created_by_user_id: profile.id, created_by_auth_uid: uid,
      exercises: [{ name: "Doppelpass", duration: "12" }]
    });
    await login(page, email);
    await accountVisible(page, "Bestand " + role, label);
    await page.locator("#trainings-table-wrap").filter({ hasText: "Testtraining" }).waitFor();
    assert.equal(await page.locator("#create-training-btn").isVisible(), role !== "spieler");
    assert.equal(await page.locator("#user-management-nav").isVisible(), role === "admin");
    await page.click("[data-view=exercises]");
    await page.locator("[data-exercise-id]").filter({ hasText: "Doppelpass" }).click();
    await page.locator("#training-detail-title").filter({ hasText: "Doppelpass" }).waitFor();
    await page.goBack();
    await page.locator("#exercises-view").waitFor();
    await page.click("[data-view=profile]");
    await page.locator("#profile-view").waitFor();
    const refreshed = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/token"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await refreshed;
    await page.locator("#profile-view").waitFor();
    await logout(page);
    await page.fill("#login-username", email);
    await page.fill("#login-password", PASSWORD);
    await page.click("#verification-resend-btn");
    await status(page, "keine weitere Bestätigung");
    assert.deepEqual((await admin.auth.getUser(uid)).customClaims, claims);
    assert.ok(before.updateTime.isEqual((await profile.get()).updateTime));
    assert.deepEqual(traffic.mail, []);
  });
}

test("Browser speichert und entfernt ein Profilbild, ändert Benutzername und Passwort", async (t) => {
  const { page } = await website(t);
  const { email, profile } = await legacy("spieler");
  await login(page, email);
  await page.locator("#trainings-table-wrap").waitFor();
  await page.click("[data-view=profile]");
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.getContext("2d").fillRect(0, 0, 100, 100);
    return canvas.toDataURL().split(",")[1];
  });
  await page.setInputFiles("#profile-picture-input", {
    name: "profil.png", mimeType: "image/png", buffer: Buffer.from(image, "base64")
  });
  await page.locator("#profile-picture-status").filter({ hasText: "gespeichert" }).waitFor();
  assert.match((await profile.get()).get("avatarData"), /^data:image\/(jpeg|webp);base64,/);
  await page.click("#profile-picture-remove-btn");
  await page.locator("#profile-picture-status").filter({ hasText: "wurde entfernt" }).waitFor();
  assert.equal((await profile.get()).get("avatarData"), undefined);
  await page.click("#open-username-edit-btn");
  await page.fill("#username-edit-input", "   Zoë    Müller   ");
  await page.click("#username-edit-form [type=submit]");
  await accountVisible(page, "Zoë Müller", "Spieler");
  await page.click("#open-password-edit-btn");
  const password = "Geändert!2026";
  await page.fill("#current-password-input", PASSWORD);
  await page.fill("#new-password-input", password);
  await page.fill("#repeat-password-input", password);
  await page.click("#password-edit-form [type=submit]");
  await page.locator("#profile-view").waitFor();
  await logout(page);
  await login(page, email, password);
  await accountVisible(page, "Zoë Müller", "Spieler");
  assert.equal((await profile.get()).get("password"), undefined);
});

test("Browser erstellt, bearbeitet und löscht ein Training mit Übung und abweichender profile_id", async (t) => {
  const { page } = await website(t);
  const { uid, email, profile } = await legacy("trainer");
  await login(page, email);
  await page.locator("#trainings-table-wrap").waitFor();
  await page.click("#create-training-btn");
  const form = page.locator("#training-create-form");
  await form.locator("[name=title]").fill("Testeinheit");
  await form.locator("[name=session_date]").fill("2026-12-20");
  await form.locator("[name=required_players]").fill("12");
  await page.selectOption("#training-age-group", "U12");
  await form.locator("[name=exercise_name]").first().fill("Doppelpass");
  await form.locator("[name=exercise_duration]").first().fill("10");
  await page.click("#training-submit-btn");
  await page.locator("#training-detail-title").filter({ hasText: "Testeinheit" }).waitFor();
  const trainings = admin.firestore.collection("trainings");
  const [training] = (await trainings.get()).docs;
  assert.equal(training.get("created_by_auth_uid"), uid);
  assert.equal(training.get("created_by_user_id"), profile.id);
  assert.equal(training.get("exercises")[0].name, "Doppelpass");
  await page.click("#detail-edit-btn");
  await form.locator("[name=title]").fill("Überarbeitet");
  await page.click("#training-submit-btn");
  await page.locator("#training-detail-title").filter({ hasText: "Überarbeitet" }).waitFor();
  assert.equal((await training.ref.get()).get("title"), "Überarbeitet");
  await page.click("#detail-delete-btn");
  await page.locator("#training-detail-view").waitFor({ state: "hidden" });
  assert.equal((await trainings.get()).empty, true);
});
