// OpenPrintHQ browser extension -- the upload queue.
// Copyright (c) 2026 James Norman. All rights reserved.
//
// MV3 service workers are killed whenever the browser feels like it, including
// between "download finished" and "upload started". Anything held only in
// worker memory is gone, so the queue lives in storage and the worker treats
// itself as disposable: on every startup it reloads the queue and carries on.
//
// The local file is never deleted until the server has confirmed the upload.
// That is the point of capturing from disk rather than re-fetching the URL: the
// bytes stay recoverable until the transfer is durable.

const KEY = 'uploadQueue';

/** Backoff in ms for attempt n (1-based). Capped, jittered, and bounded. */
export function backoffMs(attempt, random = Math.random) {
  const base = Math.min(30 * 60 * 1000, 5000 * Math.pow(2, Math.max(0, attempt - 1)));
  // Jitter so that a browser waking from sleep with twenty queued items does
  // not fire them all into a cold instance in the same tick.
  return Math.round(base * (0.75 + random() * 0.5));
}

/** Give up after roughly a day of trying, and say so rather than looping. */
export const MAX_ATTEMPTS = 12;

export async function readQueue(storage = chrome.storage.local) {
  const got = await storage.get(KEY);
  return Array.isArray(got[KEY]) ? got[KEY] : [];
}

export async function writeQueue(items, storage = chrome.storage.local) {
  await storage.set({ [KEY]: items });
}

export async function enqueue(item, storage = chrome.storage.local) {
  const q = await readQueue(storage);
  // Downloads can fire onChanged more than once for the same id. Without this,
  // a single file is uploaded twice under two dated keys.
  if (q.some((x) => x.downloadId === item.downloadId)) return q;
  q.push({ ...item, attempts: 0, nextAttemptAt: Date.now(), status: 'pending', error: null });
  await writeQueue(q, storage);
  return q;
}

export async function update(downloadId, patch, storage = chrome.storage.local) {
  const q = await readQueue(storage);
  const next = q.map((x) => (x.downloadId === downloadId ? { ...x, ...patch } : x));
  await writeQueue(next, storage);
  return next;
}

export async function remove(downloadId, storage = chrome.storage.local) {
  const q = await readQueue(storage);
  const next = q.filter((x) => x.downloadId !== downloadId);
  await writeQueue(next, storage);
  return next;
}

/** Items due to be tried now, oldest first. */
export function due(queue, now = Date.now()) {
  return queue
    .filter((x) => x.status === 'pending' && (x.nextAttemptAt || 0) <= now)
    .sort((a, b) => (a.nextAttemptAt || 0) - (b.nextAttemptAt || 0));
}

/** When the next alarm should fire, or null if nothing is waiting. */
export function nextWakeAt(queue) {
  const pending = queue.filter((x) => x.status === 'pending');
  if (!pending.length) return null;
  return Math.min(...pending.map((x) => x.nextAttemptAt || 0));
}
