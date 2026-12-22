"use strict";

const { readFile, writeFile } = require("node:fs/promises");
const { createInterface } = require("node:readline/promises");
const { applicationDefault, deleteApp, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const {
  PRODUCTION_PROJECT, PRODUCTION_CUTOFF, PRODUCTION_PLAN_SHA256,
  applyLegacyMigrationPlan, createLegacyMigrationPlan, validatePlan
} = require("./legacyVerificationMigration.cjs");

function parseArguments(argv) {
  const command = argv[0];
  const options = Object.create(null);
  const flags = {
    audit: ["confirm-read-only-audit"],
    plan: ["confirm-read-only-audit", "output"],
    check: ["confirm-read-only-audit", "plan"],
    apply: ["confirm-project", "plan", "operator-email"]
  };
  if (!Object.hasOwn(flags, command)) throw new Error("Erwartet wird audit, plan, check oder apply.");
  const required = ["project", ...flags[command]];
  for (let index = 1; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    const name = key?.slice(2);
    if (!key?.startsWith("--") || !value || value.startsWith("--")
        || !required.includes(name) || Object.hasOwn(options, name)) {
      throw new Error("Unbekanntes, doppeltes oder unvollständiges Argument.");
    }
    options[name] = value;
  }
  if (required.some((flag) => !options[flag]) || options.project !== PRODUCTION_PROJECT
      || options[required[1]] !== PRODUCTION_PROJECT) {
    throw new Error("Projektbestätigung oder erforderliche Argumente fehlen.");
  }
  return { command, options };
}

async function verifyAdcIdentity(credential, expectedEmail) {
  const { access_token } = await credential.getAccessToken();
  const response = await fetch("https://oauth2.googleapis.com/tokeninfo", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      Authorization: `Bearer ${access_token}`
    },
    redirect: "error"
  });
  const identity = await response.json();
  if (!response.ok || String(identity.email || "").toLowerCase() !== expectedEmail.toLowerCase()) {
    throw new Error("Die aktive Google-Identität stimmt nicht mit der freigegebenen Identität überein.");
  }
}

async function confirmChanges(review, phrase) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Die Freigabe ist nur in einem interaktiven Terminal möglich.");
  }
  console.log(`Projekt ${PRODUCTION_PROJECT} · ${review.planned} geprüfte Konten · ${review.pending.length} Änderungen · ${review.alreadyProtected} bereits geschützt`);
  console.log("Es wird ausschließlich legacy_verified auf true gesetzt. Jede andere Eingabe bricht ab.");
  console.log(phrase);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question("Zur Freigabe die vollständige Zeile eingeben > ");
  } finally {
    terminal.close();
  }
}

async function readOriginalPlan(auth) {
  const users = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const { uid, metadata, email, customClaims } of page.users) {
      users.push({ uid, metadata, email, customClaims });
    }
    pageToken = page.pageToken;
  } while (pageToken);
  return createLegacyMigrationPlan(users, PRODUCTION_PROJECT, PRODUCTION_CUTOFF);
}

async function main() {
  const { command, options } = parseArguments(process.argv.slice(2));
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("Produktionsmigration und Emulatorbetrieb dürfen nicht vermischt werden.");
  }
  const credential = applicationDefault();
  const app = initializeApp({ credential, projectId: PRODUCTION_PROJECT }, "coachboard-bestand");
  try {
    const auth = getAuth(app);
    const plan = options.plan
      ? validatePlan(JSON.parse(await readFile(options.plan, "utf8")), PRODUCTION_PROJECT)
      : await readOriginalPlan(auth);
    const migration = { auth, plan, projectId: PRODUCTION_PROJECT };
    const check = await applyLegacyMigrationPlan(migration);
    console.log(`Projekt ${PRODUCTION_PROJECT} · Stichtag ${PRODUCTION_CUTOFF} · SHA-256 ${PRODUCTION_PLAN_SHA256}`);
    console.log(`Geprüft ${check.planned} · geplant ${check.eligibleNow} · bereits geschützt ${check.alreadyProtected} · geändert 0`);
    if (command === "plan") {
      await writeFile(options.output, `${JSON.stringify(plan, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      console.log("Privater Plan erstellt. Die Datei enthält Auth-UIDs und muss außerhalb der Versionsverwaltung bleiben.");
    }
    if (command !== "apply" || check.eligibleNow === 0) return;

    await verifyAdcIdentity(credential, options["operator-email"]);
    const result = await applyLegacyMigrationPlan({ ...migration, dryRun: false, confirm: confirmChanges });
    console.log(`Nachprüfung abgeschlossen. Geändert ${result.changed} · bereits geschützt ${result.alreadyProtected}.`);
  } finally {
    await deleteApp(app);
  }
}

if (require.main === module) {
  main().catch((error) => {
    const code = error.cause?.code || error.code;
    if (code === "app/invalid-credential") {
      console.error("Die Google-Anmeldedaten für das Firebase Admin SDK fehlen oder sind ungültig. Keine Freigabe.");
    } else {
      console.error("Bestandsschutzprozess angehalten.", error.code || error.message);
    }
    process.exitCode = 1;
  });
}

module.exports = { parseArguments, confirmChanges };
