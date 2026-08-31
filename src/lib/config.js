// OpenPrintHQ browser extension -- configuration.
// Copyright (c) 2026 James Norman. All rights reserved.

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
    // The id is a copy-paste leftover from when this entry was cloned. It is
    // WRONG but load-bearing: saved rules are keyed by id, so renaming it would
    // orphan the rule of anyone who has already enabled Fab365 and silently
    // stop capturing for them. Fix it only alongside a migration.
    id: 'thangs3d-printables-alt', label: 'Fab365',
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
  // Rules the user has actually turned on. Empty on install, by design.
  rules: [],
  // Keep the browser's own copy after a successful upload. Off means the
  // capture folder stays empty, which is what most people want once they trust
  // it, but it is not the safe default to ship.
  keepLocalCopy: true,
  maxSizeMb: 200,
  notify: true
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

export async function loadConfig(storage = chrome.storage[AREA]) {
  const got = await storage.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...got };
}

export async function saveConfig(patch, storage = chrome.storage[AREA]) {
  await storage.set(patch);
}
