// OpenPrintHQ browser extension -- the upload queue.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// MV3 service workers are killed whenever the browser feels like it, including
// between "download finished" and "upload started". Anything held only in
// worker memory is gone, so the queue lives in storage and the worker treats
// itself as disposable: on every startup it reloads the queue and carries on.
//
// The local file is never deleted until the server has confirmed the upload.
// That is the point of capturing from disk rather than re-fetching the URL: the
// bytes stay recoverable until the transfer is durable.
//
// On Firefox there is no readable local file, so an item there carries only
// metadata and the bytes live in memory alongside it. That is a real difference
// in durability, not a detail: see background.firefox.js.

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
  // Downloads can fire onChanged more than once for the same id, and a filtered
  // response can stop twice on a redirect. Without this, a single file is
  // uploaded twice under two dated keys.
  //
  // `id` is a string on both engines: Chrome's numeric download id stringified,
  // Firefox's requestId as given. Keeping one key means the queue, the popup
  // and the retry path do not have to know which engine produced an item.
  if (q.some((x) => x.id === item.id)) return q;
  q.push({ ...item, attempts: 0, nextAttemptAt: Date.now(), status: 'pending', error: null });
  await writeQueue(q, storage);
  return q;
}

export async function update(id, patch, storage = chrome.storage.local) {
  const q = await readQueue(storage);
  const next = q.map((x) => (x.id === id ? { ...x, ...patch } : x));
  await writeQueue(next, storage);
  return next;
}

export async function remove(id, storage = chrome.storage.local) {
  const q = await readQueue(storage);
  const next = q.filter((x) => x.id !== id);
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
