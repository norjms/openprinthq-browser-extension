// OpenPrintHQ browser extension -- reading a response without consuming it.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// Firefox hands an extension the response bytes in flight through
// webRequest.filterResponseData. Whatever the extension does with them, it is
// also now responsible for writing every one of them back, because the browser
// no longer has them: the filter sits between the network and everything
// downstream, including the user's own download.
//
// So there is exactly one failure that matters here, and it is not failing to
// capture. It is truncating or reordering the file the user asked for. A
// capture that does not happen costs them a second click. A capture that eats
// four bytes in the middle of a 400 MB plate costs them a print, and the
// corruption is invisible until a slicer chokes on it days later.
//
// Everything below is arranged so that no code path can skip the write:
//
//   1. filter.write runs in a finally, wrapping the whole handler body. Not
//      "first", which only holds while nobody edits above it, but structurally
//      last-resort: a throw anywhere in the capture logic still writes.
//   2. ondata is never async and never awaits. An async handler means two
//      chunks can interleave and the write order stops matching the read
//      order, which corrupts the file in a way nothing here would notice.
//   3. Every capture problem calls abandon(), which drops the buffer and stops
//      collecting. It never disconnects and never stops writing.
//
// The module knows nothing about webRequest, so it can be driven end to end by
// a fake filter in tests, which is where the invariant is actually enforced.

/**
 * Attach capture to a response filter.
 *
 * `filter`   an object with write/close/disconnect and the four event hooks.
 * `resolve`  called once at start, returns {capture, limitBytes} or null. It
 *            is late-bound on purpose: the filter must be created in
 *            onBeforeRequest, long before the headers that decide anything.
 * `hooks`    {onCapture(chunks, total), onAbandon(reason), onError(err)}
 */
export function attach(filter, resolve, hooks = {}) {
  let capturing = false;
  let limit = 0;
  let chunks = [];
  let total = 0;
  let abandoned = null;

  function abandon(reason) {
    if (abandoned) return;
    abandoned = reason;
    capturing = false;
    chunks = [];
    total = 0;
    try { hooks.onAbandon?.(reason); } catch { /* a reporting failure is not a byte failure */ }
  }

  filter.onstart = () => {
    let decision = null;
    try {
      decision = resolve();
    } catch (e) {
      decision = null;
    }
    if (!decision || !decision.capture) {
      // Nothing to collect, so step out of the path entirely rather than
      // shuttling every byte of an unrelated response through this file.
      // Safe only here, before any data has arrived.
      filter.disconnect();
      return;
    }
    capturing = true;
    limit = Number(decision.limitBytes) || 0;
    try { hooks.onStart?.(); } catch { /* reporting must not affect bytes */ }
  };

  filter.ondata = (event) => {
    try {
      if (!capturing) return;
      const view = new Uint8Array(event.data);
      total += view.byteLength;
      if (limit > 0 && total > limit) {
        abandon('over the size limit');
        return;
      }
      // A copy, because the buffer belongs to the event and the write below
      // hands it onward. Holding a reference to something someone else owns is
      // how a captured file quietly becomes a different captured file.
      chunks.push(view.slice());
    } catch (e) {
      abandon('capture failed: ' + (e?.message || e));
    } finally {
      // The one line this whole module exists to guarantee.
      filter.write(event.data);
    }
  };

  filter.onstop = () => {
    try {
      if (capturing && !abandoned) hooks.onCapture?.(chunks, total);
    } catch (e) {
      try { hooks.onAbandon?.('handoff failed: ' + (e?.message || e)); } catch { /* ignore */ }
    } finally {
      chunks = [];
      filter.close();
    }
  };

  filter.onerror = (e) => {
    // The request itself failed. The browser owns the error from here; there is
    // nothing to write and nothing to close.
    abandoned = abandoned || 'request failed';
    chunks = [];
    try { hooks.onError?.(filter.error || e); } catch { /* ignore */ }
  };

  return { abandon: (r) => abandon(r) };
}

/** Join collected chunks into one buffer, once, at the end. */
export function joinChunks(chunks, total) {
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
