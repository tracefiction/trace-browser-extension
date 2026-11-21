export const AO3_HOST_MATCHES = [
  "https://archiveofourown.org/*",
  "https://*.archiveofourown.org/*",
  "https://archiveofourown.gay/*",
  "https://*.archiveofourown.gay/*",
  "https://archive.transformativeworks.org/*",
];

export const FFN_HOST_MATCHES = [
  "https://www.fanfiction.net/*",
  "https://m.fanfiction.net/*",
];

export const SITE_HOST_MATCHES = [...AO3_HOST_MATCHES, ...FFN_HOST_MATCHES];

export const MINIMIZED_SITE_HOST_MATCHES = [
  "https://*.archiveofourown.org/*",
  "https://*.archiveofourown.gay/*",
  "https://archive.transformativeworks.org/*",
  "https://www.fanfiction.net/*",
  "https://m.fanfiction.net/*",
];

function unique(list) {
  return Array.from(new Set((list || []).filter(Boolean)));
}

export function originHostMatchPattern(baseUrl) {
  if (!baseUrl) return null;
  try {
    const url = new URL(baseUrl);
    return `${url.protocol}//${url.hostname}/*`;
  } catch {
    return null;
  }
}

export function configuredOriginPermissions({ traceApiBase, traceWebOrigin }) {
  const apiHostMatch = originHostMatchPattern(traceApiBase);
  const webHostMatch = originHostMatchPattern(traceWebOrigin);

  return {
    safariHostPermissions: unique([
      ...SITE_HOST_MATCHES,
      webHostMatch,
    ]),
    browserHostPermissions: unique([
      ...SITE_HOST_MATCHES,
      apiHostMatch,
      webHostMatch,
    ]),
    syncMatches: unique([webHostMatch]),
  };
}
