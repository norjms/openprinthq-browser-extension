// OpenPrintHQ browser extension -- options page.
// Copyright (c) 2026 James Norman. All rights reserved.

import { CATALOG, DEFAULT_EXTENSIONS, loadConfig, saveConfig, newRuleFromCatalog } from './lib/config.js';
import { normaliseInstanceUrl } from './lib/paths.js';
import { patternToRegExp } from './lib/match.js';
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
  let origin;
  try {
    origin = normaliseInstanceUrl($('instanceUrl').value);
  } catch (e) {
    $('testResult').textContent = e.message;
    $('testResult').className = 'result err';
    return;
  }
  const key = $('accessKey').value.trim();
  if (!origin || !key) {
    $('testResult').textContent = 'Both fields are needed.';
    $('testResult').className = 'result err';
    return;
  }

  // Host permission is requested here rather than at install, so the extension
  // never ships asking for access to every site the user visits. It must be
  // granted from a user gesture, which this click is.
  const granted = await chrome.permissions.request({ origins: [origin + '/*'] })
    .catch(() => false);
  if (!granted) {
    $('testResult').textContent = 'Permission for ' + origin + ' was declined.';
    $('testResult').className = 'result err';
    return;
  }

  await persist({ instanceUrl: origin, accessKey: key });
  $('instanceUrl').value = origin;

  try {
    const r = await api.testConnection(origin, key);
    $('testResult').textContent = 'Connected. Files go in via ' + r.path + '.';
    $('testResult').className = 'result ok';
  } catch (e) {
    $('testResult').textContent = e.message;
    $('testResult').className = 'result err';
  }
}

// ---- sites --------------------------------------------------------------

function ruleFor(id) {
  return cfg.rules.find((r) => r.id === id) || null;
}

async function toggleSite(entry, on) {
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
  for (const { entry, custom: isCustom } of rows) {
    const on = !!ruleFor(entry.id)?.enabled;
    const row = document.createElement('label');
    row.className = 'site';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = on;
    cb.addEventListener('change', () => {
      if (isCustom && !cb.checked) removeCustom(entry.id);
      else toggleSite(entry, cb.checked);
    });

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = entry.label;

    const pat = document.createElement('code');
    pat.textContent = (entry.sitePatterns || []).join(' ');

    row.append(cb, name, pat);
    box.append(row);
  }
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
  await persist({ extensions, maxSizeMb, rules, keepLocalCopy: $('keepLocalCopy').checked, notify: $('notify').checked });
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

  if (chrome.extension.isAllowedFileSchemeAccess) {
    const allowed = await chrome.extension.isAllowedFileSchemeAccess();
    $('fileAccessCard').hidden = allowed;
  }

  renderSites();

  $('test').addEventListener('click', testConnection);
  $('addCustom').addEventListener('click', addCustom);
  for (const id of ['extensions', 'maxSizeMb', 'keepLocalCopy', 'notify']) {
    $(id).addEventListener('change', applyCaptureSettings);
  }
}

init();
