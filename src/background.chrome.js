// OpenPrintHQ browser extension -- capture on Chrome.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// Chrome gives an extension no access to a download's bytes in flight.
// declarativeNetRequest cannot see response bodies, chrome.debugger can but
// paints a "this browser is being debugged" banner across every window, and
// content-script hooks break on every site redesign and miss any navigation
// straight to a Content-Disposition URL.
//
// Cancelling the download and re-fetching the URL from here looks cleaner, but
// a cross-site fetch from the extension origin does not carry SameSite=Lax
// session cookies and cannot replay a spent signed URL, so it fails on exactly
// the logged-in sites that matter. So Chrome finishes the download with the
// full page context it already has, redirected into one folder, and the
// finished file is read back over file:// and uploaded.
//
// The cost is one manual toggle: "Allow access to file URLs" on the extension's
// details page. It is detectable, so the options page says so plainly rather
// than the extension silently doing nothing.
//
// Firefox has no equivalent toggle and never will, which is why that engine
// gets a different front end rather than a flag in this file.

import { loadConfig } from './lib/config.js';
import { decide } from './lib/match.js';
import { toFileUrl, safeName } from './lib/paths.js';
import { extractProvenance } from './lib/provenance.js';
import * as api from './lib/client.js';
import * as q from './lib/queue.js';
import { ext } from './lib/ext.js';
import * as ingest from './lib/ingest.js';

const CAPTURE_DIR = 'OpenPrintHQ';

// Downloads carry no tabId, so the active tab is tracked separately and read at
// decision time. Best effort by nature: switching tabs mid-click makes it
// wrong, which is why it is only one of three signals the matcher considers.
let lastActiveUrl = null;
async function refreshActiveTab() {
  try {
    const [tab] = await ext.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.url) lastActiveUrl = tab.url;
  } catch { /* no tab, leave the previous value */ }
}

/**
 * Ask the active tab what it publishes about itself.
 *
 * Injected on demand rather than run as a persistent content script: a content
 * script on every model site is a permanent presence on pages the user is
 * browsing, for a value that is needed for a fraction of a second, once per
 * download. Any failure returns nothing, which is the correct answer.
 */
async function readProvenance() {
  try {
    const [tab] = await ext.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id || !/^https?:/.test(tab.url || '')) return null;
    const [res] = await ext.scripting.executeScript({
      target: { tabId: tab.id },
      // The function itself, not its source. The browser serialises it, which
      // needs no eval.
      func: extractProvenance,
      args: [tab.url]
    });
    const p = res?.result;
    return p && Object.keys(p).length ? p : null;
  } catch {
    return null;
  }
}

ext.tabs.onActivated.addListener(refreshActiveTab);
ext.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.status === 'complete' && tab.active && tab.url) lastActiveUrl = tab.url;
});

async function considerDownload(item) {
  await refreshActiveTab();
  const cfg = await loadConfig();
  if (!cfg.instanceUrl || !cfg.accessKey) return null;

  const verdict = decide(item, cfg.rules, lastActiveUrl);
  if (!verdict.capture) {
    await ingest.logDecision({ name: item.filename || item.url, reason: verdict.reason });
    return null;
  }

  const name = safeName(verdict.name || item.filename);
  await mark(item.id, {
    rule: verdict.rule.id,
    folder: verdict.rule.folder || 'Downloads',
    name,
    sourceUrl: item.finalUrl || item.url || null,
    // Read the listing page NOW. This is the only moment the creator and
    // licence are reachable: the tab may be closed or navigated away long
    // before the download finishes and the queue drains.
    provenance: await readProvenance()
  });
  return name;
}

ext.downloads.onDeterminingFilename.addListener((item, suggest) => {
  // Returning true promises an async suggest(). Failing to call it hangs the
  // download forever, so every path below ends in exactly one call.
  (async () => {
    try {
      const name = await considerDownload(item);
      if (!name) return suggest();
      // One folder for everything captured, so it is unambiguous which files
      // the extension touched and cleanup can never reach anything else.
      suggest({ filename: CAPTURE_DIR + '/' + name, conflictAction: 'uniquify' });
    } catch (e) {
      console.error('[openprinthq] filename decision failed', e);
      suggest();
    }
  })();
  return true;
});

// Pending decisions are stored rather than kept in a Map, because the worker
// can be killed between the filename decision and the download completing.
async function mark(downloadId, meta) {
  const { pendingCaptures = {} } = await ext.storage.local.get('pendingCaptures');
  pendingCaptures[downloadId] = meta;
  await ext.storage.local.set({ pendingCaptures });
}
async function takeMark(downloadId) {
  const { pendingCaptures = {} } = await ext.storage.local.get('pendingCaptures');
  const meta = pendingCaptures[downloadId];
  if (meta) {
    delete pendingCaptures[downloadId];
    await ext.storage.local.set({ pendingCaptures });
  }
  return meta || null;
}

ext.downloads.onChanged.addListener(async (delta) => {
  if (delta.state?.current !== 'complete') return;
  const meta = await takeMark(delta.id);
  if (!meta) return;
  const [item] = await ext.downloads.search({ id: delta.id });
  if (!item?.filename) return;

  await q.enqueue({
    id: String(delta.id),
    downloadId: delta.id,
    source: 'file',
    path: item.filename,
    name: meta.name,
    folder: meta.folder,
    rule: meta.rule,
    sourceUrl: meta.sourceUrl,
    provenance: meta.provenance || null,
    size: item.fileSize ?? null
  });
  ingest.drain();
});

ingest.useEngine({
  name: 'Chrome, capture from disk',

  async readBytes(item) {
    if (ext.extension?.isAllowedFileSchemeAccess &&
        !(await ext.extension.isAllowedFileSchemeAccess())) {
      throw new api.IngestError(
        'file access is off. Enable "Allow access to file URLs" on the extension details page.',
        { retryable: false });
    }
    const res = await fetch(toFileUrl(item.path));
    if (!res.ok) throw new api.IngestError('could not read the downloaded file', { retryable: false });
    return await res.blob();
  },

  async finishLocalCopy(item, cfg) {
    if (cfg.keepLocalCopy) return;
    // Only ever the file this extension redirected into its own folder.
    try {
      await ext.downloads.removeFile(item.downloadId);
      await ext.downloads.erase({ id: item.downloadId });
    } catch (e) {
      console.warn('[openprinthq] could not remove the local copy', e.message);
    }
  },

  /**
   * A worker death between "download complete" and "enqueue" would otherwise
   * drop a file with no trace, so on startup any capture still marked pending
   * is reconciled against what the browser actually downloaded.
   */
  async recover() {
    const { pendingCaptures = {} } = await ext.storage.local.get('pendingCaptures');
    for (const [id, meta] of Object.entries(pendingCaptures)) {
      const [item] = await ext.downloads.search({ id: Number(id) });
      if (item?.state === 'complete' && item.filename) {
        await takeMark(Number(id));
        await q.enqueue({
          id: String(id), downloadId: Number(id), source: 'file', path: item.filename,
          name: meta.name, folder: meta.folder, rule: meta.rule,
          sourceUrl: meta.sourceUrl, provenance: meta.provenance || null,
          size: item.fileSize ?? null
        });
      } else if (!item || item.state === 'interrupted') {
        await takeMark(Number(id));
      }
    }
  }
});

ingest.start();
refreshActiveTab();
