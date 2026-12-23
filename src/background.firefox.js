// OpenPrintHQ browser extension -- capture on Firefox and Zen.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// The Chrome front end lets the browser finish a download and then reads the
// finished file back over file://. Firefox has no "allow access to file URLs"
// toggle and no equivalent, so that design was never going to work here, and
// shipping it as though it might was the mistake this file corrects.
//
// What Firefox has instead, and Chrome does not, is
// webRequest.filterResponseData: the response bytes handed to the extension in
// flight. That removes the file read, removes the permission that cannot be
// granted, and removes the question of deleting the user's own copy, because
// the download still happens exactly as it would have. We are a pass-through,
// not a replacement.
//
// Three things follow from that, and they are the whole design:
//
//   THE FILTER MUST BE CREATED EARLY, THE DECISION MADE LATE.
//   filterResponseData is reliable from onBeforeRequest and racy later, but at
//   onBeforeRequest there is no Content-Disposition, no Content-Type and no
//   Content-Length, so there is nothing to decide with. So the filter is
//   created in onBeforeRequest and the verdict is reached in onHeadersReceived,
//   which always completes before the filter's onstart. If no verdict exists by
//   then, that counts as "not capturing".
//
//   EVERY BYTE MUST BE WRITTEN BACK. That guarantee lives in
//   lib/streamcapture.js, which is pure and tested against a fake filter,
//   because the failure it prevents is a silently truncated file the user does
//   not discover until a slicer rejects it.
//
//   THE BYTES ARE ONLY IN MEMORY. There is no disk copy this extension can
//   read, so unlike the Chrome path a capture cannot be recovered after the
//   event page is suspended. That is stated to the user rather than retried
//   into a loop: see readBytes below.

import { loadConfig } from './lib/config.js';
import { decide, patternToRegExp, extensionOf } from './lib/match.js';
import { safeName } from './lib/paths.js';
import { extractProvenance } from './lib/provenance.js';
import { nameForResponse, headerValue, contentLength, isAttachment } from './lib/disposition.js';
import { attach, joinChunks } from './lib/streamcapture.js';
import * as api from './lib/client.js';
import * as q from './lib/queue.js';
import { ext } from './lib/ext.js';
import * as ingest from './lib/ingest.js';

// Only the request kinds a model download can arrive as. Excluding images,
// scripts, styles, fonts and media is most of the browser's traffic, and it
// keeps the pre-filter below from having to be clever.
const TYPES = ['main_frame', 'sub_frame', 'xmlhttprequest', 'other'];

// Verdicts, keyed by requestId, written in onHeadersReceived and read
// synchronously in the filter's onstart.
const verdicts = new Map();

// Captured bytes, keyed by queue item id. This is the only copy.
const captured = new Map();

// ---- a synchronously readable view of the enabled rules ------------------
//
// onBeforeRequest has to decide whether to attach a filter without awaiting
// anything, since awaiting there delays the request itself. So the site
// patterns are cached and refreshed on change.
//
// Before the first load completes, the answer is "attach": a filter that turns
// out to be unwanted is disconnected at onstart having cost nothing, whereas
// declining to attach cannot be undone and loses the capture outright.
let patternCache = null;

// Read synchronously from the filter callbacks, which cannot await a config
// load. Only ever used to decide whether to write a diagnostic line.
let debugOn = false;

async function refreshPatterns() {
  const cfg = await loadConfig();
  debugOn = !!cfg.debugLog;
  const res = [];
  for (const rule of cfg.rules || []) {
    if (!rule?.enabled) continue;
    for (const p of [...(rule.sitePatterns || []), ...(rule.assetPatterns || [])]) {
      try { res.push(patternToRegExp(p)); } catch { /* an unparseable pattern is not fatal */ }
    }
  }
  patternCache = res;
}
refreshPatterns();
ext.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.rules || changes.debugLog)) refreshPatterns();
});

function trace(what) {
  if (!debugOn) return;
  ingest.logDecision({ debug: true, name: 'stream', reason: what });
}

function couldMatch(details) {
  if (patternCache === null) return true;
  if (!patternCache.length) return false;
  for (const u of [details.url, details.documentUrl, details.originUrl]) {
    if (!u) continue;
    for (const re of patternCache) if (re.test(u)) return true;
  }
  return false;
}

// ---- create the filter ---------------------------------------------------

ext.webRequest.onBeforeRequest.addListener((details) => {
  if (!/^https?:/.test(details.url) || !couldMatch(details)) return {};
  let filter;
  try {
    filter = ext.webRequest.filterResponseData(details.requestId);
  } catch (e) {
    // No filter means no capture, and the response is untouched. Never fatal.
    console.warn('[openprinthq] could not filter', details.requestId, e?.message);
    return {};
  }
  attach(filter, () => verdicts.get(details.requestId)?.decision || null, {
    onStart: () => trace('STARTED ' + details.requestId + ' ' + details.type),
    onCapture: (chunks, total) => {
      trace('STOPPED ' + details.requestId + ' ' + total + ' bytes');
      finish(details.requestId, chunks, total);
    },
    onAbandon: (reason) => { abandon(details.requestId, reason); },
    onError: (e) => {
      trace('ERRORED ' + details.requestId + ' ' + (e?.message || e || 'no detail'));
      verdicts.delete(details.requestId);
    }
  });
  return {};
}, { urls: ['http://*/*', 'https://*/*'], types: TYPES }, ['blocking']);

// ---- reach the verdict ---------------------------------------------------

ext.webRequest.onHeadersReceived.addListener(async (details) => {
  if (!/^https?:/.test(details.url)) return {};
  const headers = details.responseHeaders || [];
  try {
    const cfg = await loadConfig();
    if (!cfg.instanceUrl || !cfg.accessKey) return {};

    // The matcher is shared with the Chrome path, so a DownloadItem shape is
    // built from the response rather than teaching match.js a second language.
    // Two of these fields are better than their Chrome equivalents: the name
    // is the one the server offered, before the browser deduplicated it into
    // "model (3).stl", and originUrl is a real referrer where DownloadItem's is
    // frequently empty once the request has bounced through a CDN.
    const item = {
      url: details.url,
      finalUrl: details.url,
      referrer: details.originUrl || details.documentUrl || '',
      filename: nameForResponse(headers, details.url),
      fileSize: contentLength(headers) ?? -1
    };
    const tabUrl = details.documentUrl || details.originUrl || null;
    const verdict = decide(item, cfg.rules, tabUrl);

    if (!verdict.capture) {
      // Log anything that came FROM a site we are watching, not only what
      // matched one of its patterns. The distinction matters: a download served
      // from a CDN host the rule does not name would otherwise be invisible,
      // which is the failure this logging exists to make visible. The host is
      // included so an unmatched asset host can be identified and added.
      if (cfg.debugLog || worthLogging(item, headers, verdict, details, cfg)) {
        await ingest.logDecision({
          debug: cfg.debugLog,
          name: hostOf(details.url) + ' ' + (item.filename || '(unnamed)'),
          reason: verdict.reason + (isAttachment(headers) ? ' [offered as a download]' : '') +
            (cfg.debugLog
              ? ` | ${details.type} ${details.statusCode} ${headerValue(headers, 'content-type') || 'no content-type'}` +
                ` | from ${hostOf(details.documentUrl || details.originUrl || '') }`
              : '')
        });
      }
      return {};
    }

    // An HTML page on a matched site is not a download. The extension filter in
    // match.js already rejects it, but a response the server did not offer as
    // an attachment and cannot name is not something to buffer on a guess.
    const ct = headerValue(headers, 'content-type') || '';
    if (/^text\/html/i.test(ct)) {
      await ingest.logDecision({ name: item.filename, reason: 'HTML, not a download' });
      return {};
    }

    const limitBytes = cfg.maxSizeMb > 0 ? cfg.maxSizeMb * 1024 * 1024 : 0;
    const declared = contentLength(headers);
    if (limitBytes > 0 && declared != null && declared > limitBytes) {
      // Known too large before a byte is buffered, so buffer none of it.
      await ingest.logDecision({
        name: item.filename,
        reason: `${(declared / 1048576).toFixed(0)} MB, over the ${cfg.maxSizeMb} MB limit`
      });
      return {};
    }

    if (cfg.debugLog) {
      await ingest.logDecision({
        debug: true,
        name: hostOf(details.url) + ' ' + (item.filename || '(unnamed)'),
        reason: 'CAPTURING | ' + details.type + ' ' + (contentLength(headers) ?? '?') + ' bytes'
      });
    }

    verdicts.set(details.requestId, {
      decision: { capture: true, limitBytes },
      name: safeName(verdict.name || item.filename),
      folder: verdict.rule.folder || 'Downloads',
      rule: verdict.rule.id,
      sourceUrl: details.url,
      // Started, not awaited. Waiting on a script injection here would delay
      // the user's download for the sake of an attribution field. It is
      // collected at onstop, by which time it has almost always resolved.
      provenance: readProvenance(details.tabId, tabUrl)
    });
  } catch (e) {
    console.error('[openprinthq] header decision failed', e);
  }
  return {};
}, { urls: ['http://*/*', 'https://*/*'], types: TYPES }, ['blocking', 'responseHeaders']);

// The furniture of any web page. A site rule matches the whole site, so every
// stylesheet and API call on it reaches the matcher and is rejected for the
// same uninteresting reason. Logging those buried the one line worth reading
// under four of them, which is worse than not logging at all: it looks like
// the extension is working while the download is nowhere in the list.
const WEB_NOISE = new Set([
  '.css', '.js', '.mjs', '.json', '.map', '.html', '.htm', '.xml', '.txt',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp4', '.webm', '.mp3', '.wasm', ''
]);

/**
 * Whether a rejection is worth a line in the popup.
 *
 * Anything the server offered as an attachment always is, whatever its
 * extension: that is a real download this extension decided not to take, which
 * is precisely the case worth seeing. Everything else has to clear the noise
 * filter first.
 */
function worthLogging(item, headers, verdict, details, cfg) {
  if (isAttachment(headers)) return true;
  if (!(verdict.rule || startedOnWatchedSite(details, cfg))) return false;
  return !WEB_NOISE.has(extensionOf(item.filename));
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return '(unknown host)'; }
}

/** True when the page that made this request is one of the enabled sites. */
function startedOnWatchedSite(details, cfg) {
  const from = details.documentUrl || details.originUrl;
  if (!from) return false;
  for (const rule of cfg.rules || []) {
    if (!rule?.enabled) continue;
    for (const p of rule.sitePatterns || []) {
      try { if (patternToRegExp(p).test(from)) return true; } catch { /* skip */ }
    }
  }
  return false;
}

/**
 * Ask the page that started this request what it publishes about itself.
 *
 * Earlier than the Chrome path manages, and against the tab that actually
 * initiated the request rather than whichever tab happens to be focused, so it
 * is both more likely to succeed and more likely to be right.
 */
async function readProvenance(tabId, tabUrl) {
  try {
    if (typeof tabId !== 'number' || tabId < 0) return null;
    if (!/^https?:/.test(tabUrl || '')) return null;
    const [res] = await ext.scripting.executeScript({
      target: { tabId },
      func: extractProvenance,
      args: [tabUrl]
    });
    const p = res?.result;
    return p && Object.keys(p).length ? p : null;
  } catch {
    return null;
  }
}

// ---- hand the bytes to the queue ----------------------------------------

async function finish(requestId, chunks, total) {
  const v = verdicts.get(requestId);
  verdicts.delete(requestId);
  if (!v) return;
  try {
    const id = 'req-' + requestId;
    captured.set(id, joinChunks(chunks, total));
    await q.enqueue({
      id,
      source: 'stream',
      name: v.name,
      folder: v.folder,
      rule: v.rule,
      sourceUrl: v.sourceUrl,
      provenance: await v.provenance,
      size: total
    });
    trace('QUEUED ' + id + ' ' + v.name + ' ' + total + ' bytes');
    ingest.drain();
  } catch (e) {
    // This used to reach the console only, where nobody was looking. A capture
    // that decides, collects and then fails to hand off is indistinguishable
    // from one that never collected, and they need different fixes.
    trace('QUEUE FAILED ' + (e?.message || e));
    console.error('[openprinthq] could not queue a capture', e);
  }
}

async function abandon(requestId, reason) {
  const v = verdicts.get(requestId);
  verdicts.delete(requestId);
  // The user's download is unaffected, so this is a note, not a failure.
  await ingest.logDecision({ name: v?.name || '(unknown)', reason: 'capture abandoned: ' + reason });
}

ingest.useEngine({
  name: 'Firefox, capture in flight',

  async readBytes(item) {
    const bytes = captured.get(item.id);
    if (!bytes) {
      // Unlike the Chrome path there is no file to fall back to. Saying so is
      // the only honest option: the alternative is twelve retries against
      // bytes that no longer exist anywhere.
      throw new api.IngestError(
        'the captured copy is gone, most likely because the browser suspended the ' +
        'extension before the upload finished. The file is still in your Downloads ' +
        'folder; download it again to retry.',
        { retryable: false });
    }
    return new Blob([bytes], { type: 'application/octet-stream' });
  },

  async releaseBytes(item) {
    captured.delete(item.id);
  },

  // No finishLocalCopy. The browser's own copy was never redirected anywhere
  // and never read, so it is not this extension's to delete.

  async recover() {
    // Nothing survives a suspend, so anything still queued from a previous life
    // is already lost. Mark it rather than letting it retry into nothing.
    for (const item of await q.readQueue()) {
      if (item.source === 'stream' && !captured.has(item.id) && item.status !== 'failed') {
        await q.update(item.id, {
          status: 'failed',
          error: 'the captured copy did not survive the extension being suspended. Download the file again.'
        });
      }
    }
  },

  async stats() {
    return { holding: captured.size };
  }
});

ingest.start();
