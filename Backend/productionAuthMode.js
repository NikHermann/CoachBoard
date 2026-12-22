// Im freigegebenen Release ausschließlich auf den unten festgelegten HTTPS-Domains aktiv.
// URL-Parameter, localhost und fremde Hosts können diesen Modus nicht einschalten.
export const PRODUCTION_AUTH_ENABLED = true;

export const VERCEL_TEST_PREVIEW_HOST =
  "tsv-trainingsplatz-git-tes-7682b6-tsv-trainingsplatz-s-projects.vercel.app";

const PRODUCTION_HOSTS = new Set([
  "tsv-trainingsplatz.at",
  "www.tsv-trainingsplatz.at",
  VERCEL_TEST_PREVIEW_HOST
]);

function normalizedHttpsHost(locationLike) {
  if (!locationLike || locationLike.protocol !== "https:") return "";
  if (locationLike.port && locationLike.port !== "443") return "";
  return String(locationLike.hostname || "").toLowerCase();
}

export function resolveProductionAuthMode(
  locationLike = globalThis.location,
  enabled = PRODUCTION_AUTH_ENABLED
) {
  if (!enabled || !locationLike) return false;

  return PRODUCTION_HOSTS.has(normalizedHttpsHost(locationLike));
}

export function resolveVercelTestPreviewMode(locationLike = globalThis.location) {
  return normalizedHttpsHost(locationLike) === VERCEL_TEST_PREVIEW_HOST;
}

export const isProductionAuthMode = resolveProductionAuthMode();
export const isVercelTestPreviewMode = resolveVercelTestPreviewMode();
