// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// One invariant, asserted on every path: everything the filter is given, it
// writes back, in order, exactly once. A capture that fails costs a click. A
// filter that drops four bytes in the middle of a plate costs a print, and the
// damage is invisible until a slicer rejects the file days later.
//
// So these tests are over the invariant rather than the happy path. If someone
// later adds an early return, an await, or a conditional above the write, one
// of these fails whichever path they broke.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attach, joinChunks } from '../src/lib/streamcapture.js';

/** A stand-in for Firefox's StreamFilter that records what it was asked to do. */
function fakeFilter() {
  return {
    written: [],
    calls: [],
    error: null,
    write(data) { this.calls.push('write'); this.written.push(new Uint8Array(data)); },
    close() { this.calls.push('close'); },
    disconnect() { this.calls.push('disconnect'); }
  };
}

const chunk = (...bytes) => new Uint8Array(bytes);

/** Drive a filter through a whole response and return what came out. */
function run(f, chunks) {
  f.onstart();
  for (const c of chunks) f.ondata({ data: c.buffer.slice(c.byteOffset, c.byteOffset + c.byteLength) });
  if (!f.calls.includes('disconnect')) f.onstop();
  return f.written.flatMap((u) => [...u]);
}

test('a captured response is written back byte for byte', () => {
  const f = fakeFilter();
  let got = null;
  attach(f, () => ({ capture: true }), { onCapture: (c, t) => { got = joinChunks(c, t); } });
  const out = run(f, [chunk(1, 2, 3), chunk(4, 5), chunk(6)]);
  assert.deepEqual(out, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...got], [1, 2, 3, 4, 5, 6]);
  assert.equal(f.calls.at(-1), 'close');
});

test('a response we do not want is disconnected before any data, not buffered', () => {
  const f = fakeFilter();
  attach(f, () => ({ capture: false }), {});
  f.onstart();
  assert.deepEqual(f.calls, ['disconnect']);
});

test('a missing verdict is treated as not capturing rather than as capture', () => {
  const f = fakeFilter();
  attach(f, () => null, {});
  f.onstart();
  assert.deepEqual(f.calls, ['disconnect']);
});

test('a resolver that throws does not take the response with it', () => {
  const f = fakeFilter();
  attach(f, () => { throw new Error('boom'); }, {});
  f.onstart();
  assert.deepEqual(f.calls, ['disconnect']);
});

test('crossing the size limit abandons the capture and keeps writing', () => {
  const f = fakeFilter();
  let captured = false;
  let reason = null;
  attach(f, () => ({ capture: true, limitBytes: 4 }), {
    onCapture: () => { captured = true; },
    onAbandon: (r) => { reason = r; }
  });
  const out = run(f, [chunk(1, 2, 3), chunk(4, 5, 6), chunk(7, 8)]);
  // The whole file still reaches the user.
  assert.deepEqual(out, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(captured, false);
  assert.match(reason, /size limit/);
});

test('a capture hook that throws still writes every byte', () => {
  const f = fakeFilter();
  attach(f, () => ({ capture: true }), {
    onCapture: () => { throw new Error('handoff exploded'); }
  });
  const out = run(f, [chunk(9, 9), chunk(9)]);
  assert.deepEqual(out, [9, 9, 9]);
  assert.equal(f.calls.at(-1), 'close');
});

test('an abandon hook that throws still writes every byte', () => {
  const f = fakeFilter();
  attach(f, () => ({ capture: true, limitBytes: 1 }), {
    onAbandon: () => { throw new Error('reporting exploded'); }
  });
  const out = run(f, [chunk(1, 2), chunk(3, 4)]);
  assert.deepEqual(out, [1, 2, 3, 4]);
});

test('an empty response still closes cleanly', () => {
  const f = fakeFilter();
  let total = -1;
  attach(f, () => ({ capture: true }), { onCapture: (_c, t) => { total = t; } });
  const out = run(f, []);
  assert.deepEqual(out, []);
  assert.equal(total, 0);
  assert.deepEqual(f.calls, ['close']);
});

test('a request that errors mid-stream keeps what it already wrote and captures nothing', () => {
  const f = fakeFilter();
  let captured = false;
  attach(f, () => ({ capture: true }), { onCapture: () => { captured = true; } });
  f.onstart();
  f.ondata({ data: chunk(1, 2).buffer });
  f.onerror(new Error('network went away'));
  assert.deepEqual(f.written.flatMap((u) => [...u]), [1, 2]);
  assert.equal(captured, false);
  // Nothing to close: the browser owns the failure from here.
  assert.ok(!f.calls.includes('close'));
});

test('every chunk is written exactly once, never twice', () => {
  const f = fakeFilter();
  attach(f, () => ({ capture: true }), {});
  run(f, [chunk(1), chunk(2), chunk(3)]);
  assert.equal(f.calls.filter((c) => c === 'write').length, 3);
});

test('the buffer is a copy, so a reused chunk cannot rewrite what was captured', () => {
  const f = fakeFilter();
  let got = null;
  attach(f, () => ({ capture: true }), { onCapture: (c, t) => { got = joinChunks(c, t); } });
  const buf = new Uint8Array([1, 2, 3]);
  f.onstart();
  f.ondata({ data: buf.buffer });
  buf.set([9, 9, 9]);          // the event's buffer, reused underneath us
  f.onstop();
  assert.deepEqual([...got], [1, 2, 3]);
});
