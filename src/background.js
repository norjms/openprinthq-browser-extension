// OpenPrintHQ browser extension -- service worker.
// Copyright (c) 2026 James Norman. All rights reserved.
//
// How capture works, and why this way.
//
// MV3 gives an extension no access to a download's bytes in flight.
// declarativeNetRequest cannot see response bodies, chrome.debugger can but
// paints a "this browser is being debugged" banner across every window, and
// content-script hooks break on every site redesign and miss any navigation
// straight to a Content-Disposition URL.
//
// That leaves two options. Cancel the download and re-fetch the URL from here
// looks cleaner, but a cross-site fetch from the extension origin does not
// carry SameSite=Lax session cookies and cannot replay a spent signed URL, so
// it fails on exactly the logged-in sites that matter. So instead we let Chrome
// finish the download with the full page context it already has, redirect it
// into one folder, then read the finished file back over file:// and upload it.
//
// The cost is one manual toggle: "Allow access to file URLs" in the extension's
// details page. It is detectable, so the options page can say so plainly rather
// than the extension silently doing nothing.

import { loadConfig } from './lib/config.js';
import { decide } from './lib/match.js';
import { toFileUrl, objectKey, safeName } from './lib/paths.js';
import * as api from './lib/client.js';
import * as q from './lib/queue.js';

const CAPTURE_DIR = 'OpenPrintHQ';
const ALARM = 'ophq-drain';

// Downloads carry no tabId, so the active tab is tracked separately and read at
// decision time. Best effort by nature: switching tabs mid-click makes it
// wrong, which is why it is only one of three signals the matcher considers.
let lastActiveUrl = null;
async function refreshActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.url) lastActiveUrl = tab.url;
  } catch { /* no tab, leave the previous value */ }
}
chrome.tabs.onActivated.addListener(refreshActiveTab);
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.status === 'complete' && tab.active && tab.url) lastActiveUrl = tab.url;
});

// ---- capture ------------------------------------------------------------

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  // Returning true promises an async suggest(). Failing to call it hangs the
  // download forever, so every path below ends in exactly one call.
  (async () => {
    try {
      await refreshActiveTab();
      const cfg = await loadConfig();
      if (!cfg.instanceUrl || !cfg.accessKey) return suggest();

      const verdict = decide(item, cfg.rules, lastActiveUrl);
      if (!verdict.capture) return suggest();

      const name = safeName(verdict.name || item.filename);
      await mark(item.id, {
        rule: verdict.rule.id,
        folder: verdict.rule.folder || 'Downloads',
        name,
        sourceUrl: item.finalUrl || item.url || null
      });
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
  const { pendingCaptures = {} } = await chrome.storage.local.get('pendingCaptures');
  pendingCaptures[downloadId] = meta;
  await chrome.storage.local.set({ pendingCaptures });
}
async function takeMark(downloadId) {
  const { pendingCaptures = {} } = await chrome.storage.local.get('pendingCaptures');
  const meta = pendingCaptures[downloadId];
  if (meta) {
    delete pendingCaptures[downloadId];
    await chrome.storage.local.set({ pendingCaptures });
  }
  return meta || null;
}

chrome.downloads.onChanged.addListener(async (delta) => {
  if (delta.state?.current !== 'complete') return;
  const meta = await takeMark(delta.id);
  if (!meta) return;
  const [item] = await chrome.downloads.search({ id: delta.id });
  if (!item?.filename) return;

  await q.enqueue({
    downloadId: delta.id,
    path: item.filename,
    name: meta.name,
    folder: meta.folder,
    rule: meta.rule,
    sourceUrl: meta.sourceUrl,
    size: item.fileSize ?? null
  });
  drain();
});

// ---- upload -------------------------------------------------------------

let draining = false;

async function drain() {
  if (draining) return;
  draining = true;
  try {
    const cfg = await loadConfig();
    if (!cfg.instanceUrl || !cfg.accessKey) return;

    for (const item of q.due(await q.readQueue())) {
      await attempt(item, cfg);
    }
  } finally {
    draining = false;
    await scheduleWake();
  }
}

async function attempt(item, cfg) {
  const attempts = (item.attempts || 0) + 1;
  try {
    const blob = await readCaptured(item.path);

    const cap = cfg.maxSizeMb > 0 ? cfg.maxSizeMb * 1024 * 1024 : 0;
    if (cap && blob.size > cap) {
      // Not retryable, and worth saying out loud: silently skipping a file the
      // user watched download is the behaviour that makes an extension feel
      // broken.
      throw new api.IngestError(
        `file is ${(blob.size / 1048576).toFixed(0)} MB, over the ${cfg.maxSizeMb} MB limit`,
        { retryable: false });
    }

    const caps = await api.capabilities(cfg.instanceUrl, cfg.accessKey);
    if (caps.storage) {
      const key = objectKey(item.folder, item.name);
      const signed = await api.presign(cfg.instanceUrl, cfg.accessKey, key);
      await api.putObject(signed.url, blob, blob.type || 'application/octet-stream');
      // The store is written directly, so nothing has told the library a new
      // object exists. Without this the file lands correctly and stays
      // invisible until something else triggers a scan.
      await api.rescan(cfg.instanceUrl, cfg.accessKey).catch(() => {});
    } else {
      await api.uploadViaPrintHost(cfg.instanceUrl, cfg.accessKey, blob, item.name);
    }

    await q.remove(item.downloadId);
    await finishLocalCopy(item, cfg);
    await note(item, 'Added to your Files tab', cfg);
  } catch (e) {
    const retryable = e instanceof api.IngestError ? e.retryable : true;
    if (!retryable || attempts >= q.MAX_ATTEMPTS) {
      await q.update(item.downloadId, { status: 'failed', attempts, error: e.message });
      await note(item, 'Upload failed: ' + e.message, cfg);
      return;
    }
    await q.update(item.downloadId, {
      attempts, error: e.message, nextAttemptAt: Date.now() + q.backoffMs(attempts)
    });
  }
}

async function readCaptured(path) {
  if (chrome.extension.isAllowedFileSchemeAccess &&
      !(await chrome.extension.isAllowedFileSchemeAccess())) {
    throw new api.IngestError(
      'file access is off. Enable "Allow access to file URLs" on the extension details page.',
      { retryable: false });
  }
  const res = await fetch(toFileUrl(path));
  if (!res.ok) throw new api.IngestError('could not read the downloaded file', { retryable: false });
  return await res.blob();
}

async function finishLocalCopy(item, cfg) {
  if (cfg.keepLocalCopy) return;
  // Only ever the file this extension redirected into its own folder.
  try {
    await chrome.downloads.removeFile(item.downloadId);
    await chrome.downloads.erase({ id: item.downloadId });
  } catch (e) {
    console.warn('[openprinthq] could not remove the local copy', e.message);
  }
}

async function note(item, message, cfg) {
  if (!cfg.notify) return;
  try {
    await chrome.notifications.create('ophq-' + item.downloadId, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: item.name,
      message
    });
  } catch { /* notifications can be disabled at the OS level */ }
}

// ---- waking up ----------------------------------------------------------

async function scheduleWake() {
  const at = q.nextWakeAt(await q.readQueue());
  if (at == null) {
    await chrome.alarms.clear(ALARM);
    return;
  }
  // Chrome will not honour an alarm under a minute, so anything sooner just
  // becomes "in a minute". The queue re-checks due times on wake anyway.
  await chrome.alarms.create(ALARM, { when: Math.max(at, Date.now() + 60000) });
}

chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) drain(); });
chrome.runtime.onStartup.addListener(() => { recover(); });
chrome.runtime.onInstalled.addListener(() => { recover(); });

/**
 * A worker death between "download complete" and "enqueue" would otherwise drop
 * a file with no trace, so on startup any capture still marked pending is
 * reconciled against what the browser actually downloaded.
 */
async function recover() {
  const { pendingCaptures = {} } = await chrome.storage.local.get('pendingCaptures');
  for (const [id, meta] of Object.entries(pendingCaptures)) {
    const [item] = await chrome.downloads.search({ id: Number(id) });
    if (item?.state === 'complete' && item.filename) {
      await takeMark(Number(id));
      await q.enqueue({
        downloadId: Number(id), path: item.filename, name: meta.name,
        folder: meta.folder, rule: meta.rule, sourceUrl: meta.sourceUrl, size: item.fileSize ?? null
      });
    } else if (!item || item.state === 'interrupted') {
      await takeMark(Number(id));
    }
  }
  drain();
}

// The options and popup pages ask the worker to act rather than duplicating any
// of this, so there is one implementation of the upload path.
chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  (async () => {
    if (msg?.type === 'drain') { await drain(); respond({ ok: true }); return; }
    if (msg?.type === 'queue') { respond({ ok: true, queue: await q.readQueue() }); return; }
    if (msg?.type === 'retry') {
      await q.update(msg.downloadId, { status: 'pending', attempts: 0, nextAttemptAt: Date.now() });
      await drain();
      respond({ ok: true });
      return;
    }
    if (msg?.type === 'forget') { await q.remove(msg.downloadId); respond({ ok: true }); return; }
    respond({ ok: false, error: 'unknown message' });
  })();
  return true;
});

refreshActiveTab();
