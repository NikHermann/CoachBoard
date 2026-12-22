"use strict";

const { createHash } = require("node:crypto");
const { readFile, writeFile } = require("node:fs/promises");
const { applicationDefault, deleteApp, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const {
  applyLegacyMigrationPlan,
  classifyLegacyAccounts,
  collectLegacyMigrationSnapshot,
  createLegacyMigrationPlan
} = require("./legacyVerificationMigration.cjs");

const PROJECT_ID = "coachboarddb";

function parseArguments(argv) {
  const command = argv[0] || "";
  const options = {};
  for (let index = 1; index < argv.length; index += 2) {
    const key = argv[index];
    if (!key?.startsWith("--") || index + 1 >= argv.length) throw new Error("Ungültige Argumente.");
    options[key.slice(2)] = argv[index + 1];
  }
  return { command, options };
}

function planConfirmation(plan) {
  const fingerprint = createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 16);
  return `${PROJECT_ID}:legacy-verified:${plan.entries.length}:${fingerprint}`;
}

async function verifyAdcIdentity(credential, expectedEmail) {
  if (!expectedEmail) throw new Error("Die erwartete ADC-Identität fehlt.");
  const token = await credential.getAccessToken();
  const accessToken = typeof token === "string" ? token : token?.access_token;
  const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken || "")}`);
  const identity = await response.json();
  if (!response.ok || String(identity.email || "").toLowerCase() !== expectedEmail.toLowerCase()) {
    throw new Error("Die aktive ADC-Identität stimmt nicht mit der bestätigten Identität überein.");
  }
}

async function main() {
  const { command, options } = parseArguments(process.argv.slice(2));
  if (!new Set(["audit", "plan", "apply"]).has(command) || options.project !== PROJECT_ID) {
    throw new Error("Aufruf: legacyVerificationCli.cjs <audit|plan|apply> --project coachboarddb ...");
  }
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("Produktionsmigration und Emulatorbetrieb dürfen nicht vermischt werden.");
  }
  if ((command === "audit" || command === "plan")
      && options["confirm-read-only-audit"] !== PROJECT_ID) {
    throw new Error("Read-only-Audit benötigt die Bestätigung coachboarddb.");
  }
  if (command === "apply" && options["confirm-project"] !== PROJECT_ID) {
    throw new Error("Produktive Claim-Migration benötigt die doppelte Projektbestätigung.");
  }

  const credential = applicationDefault();
  const app = initializeApp({ credential, projectId: PROJECT_ID }, `legacy-verification-${Date.now()}`);
  try {
    const auth = getAuth(app);
    const firestore = getFirestore(app);
    if (command === "audit" || command === "plan") {
      const classification = classifyLegacyAccounts(
        await collectLegacyMigrationSnapshot({ auth, firestore })
      );
      const output = {
        mode: "READ_ONLY",
        projectId: PROJECT_ID,
        summary: classification.summary
      };
      if (command === "plan") {
        if (!options.output) throw new Error("Für den Cutoff-Plan fehlt --output.");
        const plan = createLegacyMigrationPlan(classification, PROJECT_ID);
        await writeFile(options.output, `${JSON.stringify(plan, null, 2)}\n`, { flag: "wx", mode: 0o600 });
        output.planEntries = plan.entries.length;
        output.applyConfirmation = planConfirmation(plan);
      }
      process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
      return;
    }

    if (!options.plan || !options["operator-email"] || !options["confirm-claim-migration"]) {
      throw new Error("Apply benötigt --plan, --operator-email und --confirm-claim-migration.");
    }
    await verifyAdcIdentity(credential, options["operator-email"]);
    const plan = JSON.parse(await readFile(options.plan, "utf8"));
    const expectedConfirmation = planConfirmation(plan);
    if (options["confirm-claim-migration"] !== expectedConfirmation) {
      throw new Error(`Claim-Migration nicht bestätigt. Erwartet: ${expectedConfirmation}`);
    }

    const dryRunResult = await applyLegacyMigrationPlan({
      auth, firestore, plan, projectId: PROJECT_ID, dryRun: true
    });
    if (dryRunResult.rejected > 0) {
      throw new Error(`Migration abgebrochen: ${dryRunResult.rejected} Planeinträge sind nicht mehr eindeutig.`);
    }
    const result = await applyLegacyMigrationPlan({
      auth, firestore, plan, projectId: PROJECT_ID, dryRun: false
    });
    process.stdout.write(`${JSON.stringify({ mode: "CLAIM_MIGRATION", projectId: PROJECT_ID, result }, null, 2)}\n`);
  } finally {
    await deleteApp(app).catch(() => {});
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`Bestandsschutzprozess abgebrochen: ${error?.code || error?.message || "unbekannter-fehler"}\n`);
    process.exitCode = 1;
  });
}

module.exports = { parseArguments, planConfirmation };
