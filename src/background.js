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
import { extractProvenance, metadataBody } from './lib/provenance.js';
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
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id || !/^https?:/.test(tab.url || '')) return null;
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      // The extractor is passed as a string and rebuilt in the page, because
      // executeScript cannot reach this worker's imports.
      // The function itself, not its source. The browser serialises it, which
      // works on both engines and needs no eval: Firefox's extension CSP
      // forbids new Function outright, so the stringified form would have
      // failed there and nowhere else.
      func: extractProvenance,
      args: [tab.url]
    });
    const p = res?.result;
    return p && Object.keys(p).length ? p : null;
  } catch {
    // No host permission for this site, a restricted page, or the tab went
    // away. None of it is worth failing a capture over.
    return null;
  }
}

chrome.tabs.onActivated.addListener(refreshActiveTab);
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.status === 'complete' && tab.active && tab.url) lastActiveUrl = tab.url;
});

// ---- capture ------------------------------------------------------------

/**
 * Decide whether a download is ours and record what we know about it.
 *
 * Shared by both capture paths. Returns the suggested filename, or null when
 * the download is not being captured.
 */
async function considerDownload(item) {
  await refreshActiveTab();
  const cfg = await loadConfig();
  if (!cfg.instanceUrl || !cfg.accessKey) return null;

  const verdict = decide(item, cfg.rules, lastActiveUrl);
  if (!verdict.capture) return null;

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

// Two capture paths, because the engines differ on one API.
//
// onDeterminingFilename is Chrome-only. It is the better one: it lets us put
// every captured file in a single folder, which is what makes cleanup safe,
// since the extension can then never delete anything it did not create.
//
// Firefox, and therefore Zen, has never implemented it. There the file lands
// wherever the browser was going to put it and we read it back from there. The
// upload is identical; only the local copy differs, so keepLocalCopy is forced
// on for that path rather than the extension deleting a file out of the user's
// own Downloads folder.
export const HAS_FILENAME_HOOK = typeof chrome.downloads.onDeterminingFilename !== 'undefined';

if (!HAS_FILENAME_HOOK) {
  chrome.downloads.onCreated.addListener((item) => {
    considerDownload(item).catch((e) => console.error('[openprinthq] capture decision failed', e));
  });
}

if (HAS_FILENAME_HOOK) chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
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
    provenance: meta.provenance || null,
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

      // Creator, licence and source, attached AFTER the file is safely stored.
      // Ordering matters: this waits on a scan finding the new model, and doing
      // it before the upload would risk the provenance arriving for a model
      // that never appears. Failure is swallowed on purpose, because losing the
      // attribution is worth strictly less than losing the model.
      if (item.provenance || item.sourceUrl) {
        const body = metadataBody(key, item.sourceUrl, item.provenance);
        if (body) await api.attachMetadata(cfg.instanceUrl, cfg.accessKey, body);
      }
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
  // Without the filename hook the file was never redirected anywhere: it is
  // sitting in the user's own Downloads folder, where they put it. Deleting it
  // would be the extension removing a file it did not create, which is not a
  // setting anyone meant to switch on.
  if (!HAS_FILENAME_HOOK) return;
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
