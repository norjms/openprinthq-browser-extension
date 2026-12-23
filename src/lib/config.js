// OpenPrintHQ browser extension -- configuration.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.

// Always chrome.storage.local, never .sync. Sync pushes values through Google's
// servers and onto every browser signed into the profile, and the access key is
// a credential.
const AREA = 'local';

/**
 * Sites the extension knows about, all disabled until the user turns one on.
 *
 * Nothing is enabled by default. An extension that starts sending files
 * somewhere the moment it is installed is the wrong default no matter how
 * convenient it is, and the install prompt is not where a user reads a site
 * list.
 */
export const CATALOG = [
  {
    id: 'printables', label: 'Printables',
    sitePatterns: ['*://*.printables.com/*'],
    assetPatterns: ['*://files.printables.com/*', '*://media.printables.com/*']
  },
  {
    id: 'makerworld', label: 'MakerWorld',
    sitePatterns: ['*://*.makerworld.com/*'],
    assetPatterns: ['*://*.bambulab.com/*', '*://makerworld.bblmw.com/*']
  },
  {
    id: 'thingiverse', label: 'Thingiverse',
    sitePatterns: ['*://*.thingiverse.com/*'],
    assetPatterns: ['*://cdn.thingiverse.com/*']
  },
  {
    id: 'thangs', label: 'Thangs',
    sitePatterns: ['*://*.thangs.com/*'],
    assetPatterns: []
  },
  {
    id: 'cults3d', label: 'Cults3D',
    sitePatterns: ['*://*.cults3d.com/*'],
    assetPatterns: ['*://files.cults3d.com/*']
  },
  {
    id: 'myminifactory', label: 'MyMiniFactory',
    sitePatterns: ['*://*.myminifactory.com/*'],
    assetPatterns: []
  },
  {
    // The id used to be thangs3d-printables-alt, a copy-paste leftover from when
    // this entry was cloned. Renamed, with migrateRuleIds below carrying saved
    // rules across: saved rules are keyed by id, so a bare rename would have
    // orphaned the rule of anyone who had already enabled Fab365 and silently
    // stopped capturing for them.
    id: 'fab365', label: 'Fab365',
    sitePatterns: ['*://*.fab365.net/*'],
    assetPatterns: []
  },
  {
    id: 'crealitycloud', label: 'Creality Cloud',
    // Both hosts are live and serve the same catalogue; a model page reached
    // from the slicer or the app lands on the .com, the older links on the .cn.
    sitePatterns: ['*://*.crealitycloud.com/*', '*://*.crealitycloud.cn/*'],
    // Downloads come off object storage on an unrelated hostname, which is
    // exactly the case the site-pattern fallback in match.js exists for. Left
    // empty rather than guessed: a wrong asset pattern captures nothing and
    // looks like the site is unsupported, while an over-broad one uploads
    // whatever else that bucket serves.
    assetPatterns: []
  }
];

export const DEFAULT_EXTENSIONS =
  ['.3mf', '.stl', '.step', '.stp', '.obj', '.gcode', '.bgcode', '.gcode.3mf', '.zip'];

export const DEFAULTS = {
  instanceUrl: '',
  accessKey: '',
  // Learned from the first presigned URL, and kept only so the options page can
  // say which host it is asking for access to without minting another one.
  storeOrigin: '',
  // Rules the user has actually turned on. Empty on install, by design.
  rules: [],
  // Keep the browser's own copy after a successful upload. Off means the
  // capture folder stays empty, which is what most people want once they trust
  // it, but it is not the safe default to ship.
  keepLocalCopy: true,
  maxSizeMb: 200,
  notify: true,
  // Logs every response the extension is shown, not just the ones a rule
  // nearly matched. Off by default because it is noisy by design: it exists to
  // answer "is this request reaching the extension at all", which no amount of
  // filtered logging can answer, since a filtered log cannot distinguish
  // "filtered out" from "never seen".
  debugLog: false
};

export function newRuleFromCatalog(entry) {
  return {
    id: entry.id,
    label: entry.label,
    enabled: true,
    sitePatterns: [...entry.sitePatterns],
    assetPatterns: [...entry.assetPatterns],
    extensions: [...DEFAULT_EXTENSIONS],
    maxSizeMb: DEFAULTS.maxSizeMb,
    folder: entry.label
  };
}

/**
 * Ids that have been renamed, old to new.
 *
 * A rule is stored under the catalogue id it came from, so renaming an entry
 * detaches whatever the user had already enabled. It does not error: capture
 * simply stops, which is the worst way for this to fail. Entries stay here
 * forever, because a browser profile that has not been opened in a year still
 * holds the old id.
 */
const RENAMED_IDS = { 'thangs3d-printables-alt': 'fab365' };

export function migrateRuleIds(rules) {
  if (!Array.isArray(rules)) return { rules, changed: false };
  let changed = false;
  const out = [];
  for (const r of rules) {
    const to = RENAMED_IDS[r?.id];
    if (!to) { out.push(r); continue; }
    // If the user somehow has both, keep the one already under the new id and
    // drop the stale duplicate rather than shadowing it.
    if (rules.some((o) => o?.id === to) || out.some((o) => o?.id === to)) { changed = true; continue; }
    out.push({ ...r, id: to });
    changed = true;
  }
  return { rules: out, changed };
}

export async function loadConfig(storage = chrome.storage[AREA]) {
  const got = await storage.get(Object.keys(DEFAULTS));
  const cfg = { ...DEFAULTS, ...got };
  const { rules, changed } = migrateRuleIds(cfg.rules);
  if (changed) {
    cfg.rules = rules;
    // Write it back, so the migration runs once rather than on every read.
    await storage.set({ rules });
  }
  return cfg;
}

export async function saveConfig(patch, storage = chrome.storage[AREA]) {
  await storage.set(patch);
}
