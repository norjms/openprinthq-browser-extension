// OpenPrintHQ browser extension -- options page.
// Copyright (c) 2026 James Norman. AGPL-3.0-or-later: see LICENSE.

import { CATALOG, DEFAULT_EXTENSIONS, loadConfig, saveConfig, newRuleFromCatalog } from './lib/config.js';
import { instanceUrls, originPattern } from './lib/paths.js';
import { patternToRegExp, permissionPatterns } from './lib/match.js';
import * as api from './lib/client.js';

const $ = (id) => document.getElementById(id);
let cfg;

function flash(msg) {
  $('saved').textContent = msg;
  setTimeout(() => { $('saved').textContent = ''; }, 2000);
}

async function persist(patch) {
  cfg = { ...cfg, ...patch };
  await saveConfig(patch);
  flash('Saved.');
}

// ---- connection ---------------------------------------------------------

async function testConnection() {
  $('testResult').textContent = 'Checking...';
  $('testResult').className = 'result';
  let urls;
  try {
    urls = instanceUrls($('instanceUrl').value);
  } catch (e) {
    $('testResult').textContent = e.message;
    $('testResult').className = 'result err';
    return;
  }
  const key = $('accessKey').value.trim();
  if (!urls.length || !key) {
    $('testResult').textContent = 'Both fields are needed.';
    $('testResult').className = 'result err';
    return;
  }

  // Host permission is requested here rather than at install, so the extension
  // never ships asking for access to every site the user visits. It must be
  // granted from a user gesture, which this click is.
  const site = originPattern(urls[0]);
  const granted = await chrome.permissions.request({ origins: [site] })
    .catch(() => false);
  if (!granted) {
    $('testResult').textContent = 'Permission for ' + site.slice(0, -2) + ' was declined.';
    $('testResult').className = 'result err';
    return;
  }

  await persist({ instanceUrl: urls[0], accessKey: key });

  try {
    const r = await api.findInstance(urls, key);
    if (r.url !== urls[0]) await persist({ instanceUrl: r.url });
    $('instanceUrl').value = r.url;
    $('testResult').textContent = 'Connected. Files go in via ' + r.path + '.';
    $('testResult').className = 'result ok';
    // The control-plane being reachable says nothing about the store, which is
    // a different origin and the one that actually receives the file.
    if (r.path === 'object storage') await checkStoreAccess(r.url, key);
  } catch (e) {
    $('testResult').textContent = e.message;
    $('testResult').className = 'result err';
  }
}

// ---- storage access -----------------------------------------------------
//
// The bytes go straight to the object store, not through the control-plane, so
// the store is a second origin the extension has to be allowed to reach. It is
// not knowable in advance: the deployment decides it, and the extension only
// learns it from a presigned URL.
//
// Asking for it needs its own click. chrome.permissions.request must run inside
// a user gesture, and the gesture from Save and test is spent by the time the
// presign round trip comes back, so the button below is offered instead of
// being called directly.

const PROBE_KEY = '.ophq-permission-probe';

/** Learn the store origin by minting a URL that is never used, then report. */
async function checkStoreAccess(origin, key) {
  clearStoreAccess();
  let pattern;
  try {
    const signed = await api.presign(origin, key, PROBE_KEY);
    pattern = originPattern(signed.url);
  } catch {
    return; // Nothing useful to say. The upload path will report its own errors.
  }
  await persist({ storeOrigin: pattern.slice(0, -2) });
  let granted = false;
  try {
    granted = await chrome.permissions.contains({ origins: [pattern] });
  } catch { /* treat as not granted and let the user decide */ }
  if (granted) {
    $('testResult').textContent += ' Storage access is granted.';
    return;
  }
  offerStoreAccess(pattern);
}

function clearStoreAccess() {
  $('storeAccess')?.remove();
}

function offerStoreAccess(pattern) {
  const host = pattern.slice(0, -2);
  const wrap = document.createElement('div');
  wrap.id = 'storeAccess';
  wrap.className = 'result err';

  const msg = document.createElement('div');
  msg.textContent = 'Uploads go to ' + host + ', which this extension cannot reach yet.';

  const btn = document.createElement('button');
  btn.textContent = 'Grant access to ' + new URL(host).host;
  btn.addEventListener('click', async () => {
    const ok = await chrome.permissions.request({ origins: [pattern] }).catch(() => false);
    if (ok) {
      wrap.className = 'result ok';
      wrap.replaceChildren(document.createTextNode('Storage access granted. Any waiting upload can be retried from the toolbar popup.'));
      chrome.runtime.sendMessage({ type: 'drain' }).catch(() => {});
    } else {
      msg.textContent = 'Access to ' + host + ' was declined. Uploads will keep failing until it is granted.';
    }
  });

  wrap.append(msg, btn);
  $('testResult').after(wrap);
}

// ---- sites --------------------------------------------------------------

function ruleFor(id) {
  return cfg.rules.find((r) => r.id === id) || null;
}

/**
 * Ask for access to a site, from the click that turned it on.
 *
 * Called with no await before it, because permissions.request needs a live user
 * gesture and the first await spends it. permissions.contains is deliberately
 * NOT checked first for that reason: request resolves true straight away when
 * the permission is already held, with no prompt, so the check would cost the
 * gesture and buy nothing.
 */
function requestSiteAccess(entry) {
  const origins = permissionPatterns([...(entry.sitePatterns || []), ...(entry.assetPatterns || [])]);
  if (!origins.length) return Promise.resolve(true);
  return chrome.permissions.request({ origins: [...origins, ...extraOrigins()] }).catch(() => false);
}

/**
 * The Firefox path needs to see the host the file actually comes from.
 *
 * Chrome watches the downloads API, which reports a download whatever host
 * served it, so narrow per-site permission is enough there. Firefox capture is
 * webRequest, and webRequest events are only delivered for hosts this extension
 * holds permission for. Every one of these sites hands out a signed URL on a
 * CDN or object store whose hostname is not knowable in advance and changes
 * between files, so a per-site permission covers the pages and misses the one
 * request that matters. The symptom is exact: the extension watches the site
 * chattering away and never sees the download at all.
 *
 * Broad access is genuinely what this design costs, so it is asked for plainly
 * rather than smuggled into the install prompt. It buys visibility, not
 * behaviour: nothing is captured that a rule does not match, and a response
 * that does not match is disconnected before a byte of it is buffered.
 */
function extraOrigins() {
  return needsBroadAccess() ? ['https://*/*', 'http://*/*'] : [];
}

/** Chrome has the downloads API. Firefox and Zen do not, and take this path. */
function needsBroadAccess() {
  return !globalThis.chrome?.downloads;
}

async function toggleSite(entry, on, checkbox) {
  if (on) {
    // Without this the Firefox build sees nothing at all: webRequest events are
    // never delivered for a host the extension has no permission for. The rule
    // is correct, the site is enabled, and no event ever fires.
    const granted = await requestSiteAccess(entry);
    if (!granted) {
      if (checkbox) checkbox.checked = false;
      $('customError').textContent =
        'Access to ' + entry.label + ' was declined, so it has not been turned on. ' +
        'Nothing can be captured from a site this extension cannot see.';
      return;
    }
    $('customError').textContent = '';
  }
  let rules = cfg.rules.filter((r) => r.id !== entry.id);
  if (on) {
    const rule = newRuleFromCatalog(entry);
    rule.extensions = parseExtensions($('extensions').value);
    rule.maxSizeMb = Number($('maxSizeMb').value) || 200;
    rules = [...rules, rule];
  }
  await persist({ rules });
  renderSites();
}

function renderSites() {
  const custom = cfg.rules.filter((r) => !CATALOG.some((c) => c.id === r.id));
  const rows = [...CATALOG.map((c) => ({ entry: c, custom: false })),
    ...custom.map((r) => ({ entry: r, custom: true }))];

  const box = $('catalog');
  box.replaceChildren();

  if (needsBroadAccess()) {
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent =
      'On this browser, turning a site on also asks for access to all sites. ' +
      'Downloads are served from CDN hostnames that change per file, and this ' +
      'browser only reports requests to hosts the extension can access, so ' +
      'per-site access sees the page and misses the download. Nothing is ' +
      'captured that a site rule below does not match.';
    box.append(note);
  }
  for (const { entry, custom: isCustom } of rows) {
    const on = !!ruleFor(entry.id)?.enabled;
    const row = document.createElement('label');
    row.className = 'site';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = on;
    cb.addEventListener('change', () => {
      if (isCustom && !cb.checked) removeCustom(entry.id);
      else toggleSite(entry, cb.checked, cb);
    });

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = entry.label;

    const pat = document.createElement('code');
    pat.textContent = (entry.sitePatterns || []).join(' ');

    row.append(cb, name, pat);
    box.append(row);

    // A rule turned on before this extension started asking for site access is
    // enabled and blind. It has to be offered a way back without being switched
    // off and on again, which would look like a fix for something else.
    if (on) markIfUnpermitted(entry, box);
  }
}

async function markIfUnpermitted(entry, box) {
  const origins = permissionPatterns([...(entry.sitePatterns || []), ...(entry.assetPatterns || [])]);
  if (!origins.length) return;
  let have = true;
  try { have = await chrome.permissions.contains({ origins }); } catch { return; }
  if (have) return;

  const warn = document.createElement('div');
  warn.className = 'result err';
  warn.textContent = entry.label + ' is on, but this extension has no access to it, so nothing there can be captured. ';
  const btn = document.createElement('button');
  btn.textContent = 'Grant access to ' + entry.label;
  btn.addEventListener('click', async () => {
    const ok = await chrome.permissions.request({ origins }).catch(() => false);
    if (ok) { warn.className = 'result ok'; warn.replaceChildren(document.createTextNode(entry.label + ' access granted.')); }
  });
  warn.append(btn);
  box.append(warn);
}

async function removeCustom(id) {
  await persist({ rules: cfg.rules.filter((r) => r.id !== id) });
  renderSites();
}

async function addCustom() {
  $('customError').textContent = '';
  const label = $('customLabel').value.trim();
  const pattern = $('customPattern').value.trim();
  if (!label || !pattern) { $('customError').textContent = 'Both a name and a pattern are needed.'; return; }
  try {
    patternToRegExp(pattern);
  } catch {
    $('customError').textContent = 'That is not a match pattern. Try *://*.example.com/*';
    return;
  }
  const id = 'custom:' + label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  if (cfg.rules.some((r) => r.id === id)) { $('customError').textContent = 'Already added.'; return; }
  const rule = {
    id, label, enabled: true,
    sitePatterns: [pattern], assetPatterns: [],
    extensions: parseExtensions($('extensions').value),
    maxSizeMb: Number($('maxSizeMb').value) || 200,
    folder: label
  };
  await persist({ rules: [...cfg.rules, rule] });
  $('customLabel').value = '';
  $('customPattern').value = '';
  renderSites();
}

// ---- capture settings ---------------------------------------------------

function parseExtensions(text) {
  return String(text || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((s) => (s.startsWith('.') ? s : '.' + s));
}

async function applyCaptureSettings() {
  const extensions = parseExtensions($('extensions').value);
  const maxSizeMb = Number($('maxSizeMb').value) || 200;
  // Settings here are the defaults AND are pushed onto existing rules, because
  // a per-site override the UI does not expose is a setting the user cannot
  // find when it surprises them.
  const rules = cfg.rules.map((r) => ({ ...r, extensions, maxSizeMb }));
  await persist({
    extensions, maxSizeMb, rules,
    keepLocalCopy: $('keepLocalCopy').checked,
    notify: $('notify').checked,
    debugLog: $('debugLog').checked
  });
}

// ---- boot ---------------------------------------------------------------

async function init() {
  cfg = await loadConfig();
  $('instanceUrl').value = cfg.instanceUrl || '';
  $('accessKey').value = cfg.accessKey || '';
  $('extensions').value = (cfg.rules[0]?.extensions || DEFAULT_EXTENSIONS).join(', ');
  $('maxSizeMb').value = cfg.maxSizeMb;
  $('keepLocalCopy').checked = !!cfg.keepLocalCopy;
  $('notify').checked = !!cfg.notify;

  // Chrome only. Firefox has no such toggle, and the card used to be shown
  // there anyway, telling the user to enable a setting that does not exist on
  // their browser to fix a capture path that was never going to run on it.
  if (chrome.extension?.isAllowedFileSchemeAccess) {
    const allowed = await chrome.extension.isAllowedFileSchemeAccess();
    $('fileAccessCard').hidden = allowed;
  } else {
    $('fileAccessCard').hidden = true;
  }

  // The browser's own copy is never touched on the Firefox path: the response
  // is filtered in flight, not read back off disk, so there is nothing for this
  // extension to delete and the setting would be a lie.
  if (!globalThis.chrome?.downloads) {
    $('keepLocalCopy').checked = true;
    $('keepLocalCopy').disabled = true;
    $('keepLocalCopy').closest('label, .row, p')?.append(
      Object.assign(document.createElement('span'), {
        className: 'muted',
        textContent: ' Your download is always kept on this browser.'
      }));
  }

  renderSites();

  $('test').addEventListener('click', testConnection);
  $('addCustom').addEventListener('click', addCustom);
  $('debugLog').checked = !!cfg.debugLog;

  for (const id of ['extensions', 'maxSizeMb', 'keepLocalCopy', 'notify', 'debugLog']) {
    $(id).addEventListener('change', applyCaptureSettings);
  }
}

init();
