import test from "node:test";
import assert from "node:assert/strict";
import {
  PRODUCTION_AUTH_ENABLED,
  VERCEL_TEST_PREVIEW_HOST,
  resolveProductionAuthMode,
  resolveVercelTestPreviewMode
} from "../../Backend/productionAuthMode.js";

test("produktiver Auth-Modus ist im Release ausschließlich auf freigegebenen Domains aktiv", () => {
  assert.equal(PRODUCTION_AUTH_ENABLED, true);
  assert.equal(resolveProductionAuthMode({
    protocol: "https:",
    hostname: "tsv-trainingsplatz.at",
    search: "?authMode=production"
  }), true);
});

test("URL-Parameter und fremde Hosts können den Produktionsmodus nicht aktivieren", () => {
  for (const locationLike of [
    { protocol: "https:", hostname: "evil.example", search: "?authMode=emulator" },
    { protocol: "http:", hostname: "tsv-trainingsplatz.at", search: "?authMode=production" },
    { protocol: "http:", hostname: "localhost", search: "?authMode=production" }
  ]) {
    assert.equal(resolveProductionAuthMode(locationLike), false);
  }
});

test("die Release-Freigabe bleibt auf HTTPS und explizite Hosts begrenzt", () => {
  assert.equal(resolveProductionAuthMode({
    protocol: "https:",
    hostname: "tsv-trainingsplatz.at"
  }, true), true);
  assert.equal(resolveProductionAuthMode({
    protocol: "https:",
    hostname: "www.tsv-trainingsplatz.at"
  }, true), true);
  assert.equal(resolveProductionAuthMode({
    protocol: "https:",
    hostname: "coachboarddb.web.app"
  }, true), false);
  assert.equal(resolveProductionAuthMode({
    protocol: "http:",
    hostname: "tsv-trainingsplatz.at"
  }, true), false);
});

test("die konkrete Vercel-Test-Preview aktiviert ausschließlich über HTTPS den sicheren Modus", () => {
  assert.equal(resolveProductionAuthMode({
    protocol: "https:",
    hostname: VERCEL_TEST_PREVIEW_HOST
  }), true);
  assert.equal(resolveVercelTestPreviewMode({
    protocol: "https:",
    hostname: VERCEL_TEST_PREVIEW_HOST.toUpperCase()
  }), true);
  assert.equal(resolveProductionAuthMode({
    protocol: "http:",
    hostname: VERCEL_TEST_PREVIEW_HOST
  }), false);
});

test("andere Vercel-Deployments und ähnlich benannte Domains bleiben gesperrt", () => {
  const alternatePort = new URL(`https://${VERCEL_TEST_PREVIEW_HOST}:8443/`);
  assert.equal(resolveProductionAuthMode(alternatePort), false);
  assert.equal(resolveVercelTestPreviewMode(alternatePort), false);
  for (const hostname of [
    "tsv-trainingsplatz.vercel.app",
    "tsv-trainingsplatz-git-main-tsv-trainingsplatz-s-projects.vercel.app",
    `evil-${VERCEL_TEST_PREVIEW_HOST}`,
    `${VERCEL_TEST_PREVIEW_HOST}.example.invalid`
  ]) {
    assert.equal(resolveProductionAuthMode({ protocol: "https:", hostname }), false);
    assert.equal(resolveVercelTestPreviewMode({ protocol: "https:", hostname }), false);
  }
});
