import { createRequire } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import { assertEmulatorSafety, PROJECT_ID } from "../emulatorSafety.js";

const { createLegacyMigrationPlan, applyLegacyMigrationPlan } =
  createRequire(import.meta.url)("../../../functions/legacyVerificationMigration.cjs");

export const PASSWORD = "Bestand!Beispiel2026";

export async function seedLegacyCohort(admin, { allMapped = false, trainer = false } = {}) {
  assertEmulatorSafety();
  const accounts = [];
  for (let index = 1; index <= 9; index++) {
    const uid = "synthetisch-" + index;
    const profileId = trainer && index === 2 ? "fruehere-trainer-id" : uid;
    const email = uid + "@example.invalid";
    const username = "Bestand " + index;
    const claims = index === 1 ? { role: "admin", app: { flags: ["a", "b"], aktiv: true, nummer: 7 } }
      : profileId !== uid ? { role: "trainer", profile_id: profileId, bereich: "Jugend" } : {};
    const role = index === 5 ? "trainer" : index === 6 ? "admin" : claims.role || "spieler";
    const mapped = allMapped || ![2, 3, 4, 7].includes(index);
    await admin.auth.createUser({ uid, email, password: PASSWORD, emailVerified: false });
    if (Object.keys(claims).length) await admin.auth.setCustomUserClaims(uid, claims);
    if (mapped) {
      await admin.firestore.collection("users").doc(profileId).create({
        uid, email, username, role, club: "Testverein"
      });
    }
    accounts.push({ uid, email, username, profileId, claims, mapped });
  }
  const users = (await admin.auth.listUsers()).users;
  // Das Admin-SDK gibt die Erstellungszeit sekundengenau zurück.
  const last = Math.max(...users.map((user) => Date.parse(user.metadata.creationTime)));
  if (Date.now() <= last) await wait(last - Date.now() + 1);
  const cutoff = new Date().toISOString();
  const plan = createLegacyMigrationPlan(users, PROJECT_ID, cutoff);
  const migration = { auth: admin.auth, projectId: PROJECT_ID, plan };
  return { accounts, migration };
}

export async function runEmulatorMigration(migration) {
  assertEmulatorSafety();
  if (migration.projectId !== "demo-coachboard-auth") throw new Error("Falsches Testprojekt.");
  return applyLegacyMigrationPlan({
    ...migration, dryRun: false, confirm: async (_, phrase) => phrase
  });
}
