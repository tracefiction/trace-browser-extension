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

// Saved filters only work on AO3's story lists: /works, /works/search and a
// tag's works list (ao3-saved-filters.js isSupportedFilterPath). Each path is
// listed exactly, with and without a query, because a "/works*" pattern would
// also match every story page (/works/<id>). Chrome and Firefox match the path
// and the query; listing both forms also covers a browser that matches the
// path alone.
export const AO3_SAVED_FILTER_PATHS = [
  "/works",
  "/works?*",
  "/works/",
  "/works/?*",
  "/works/search",
  "/works/search?*",
  "/works/search/",
  "/works/search/?*",
  "/tags/*/works",
  "/tags/*/works?*",
  "/tags/*/works/",
  "/tags/*/works/?*",
];

export function ao3SavedFilterMatches(hostMatches) {
  return hostMatches.flatMap((hostMatch) => {
    const origin = hostMatch.replace(/\/\*$/, "");
    return AO3_SAVED_FILTER_PATHS.map((pathPattern) => `${origin}${pathPattern}`);
  });
}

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
