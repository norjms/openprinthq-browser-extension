// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// toFileUrl exists because getting it wrong produces a bare network error with
// no hint that the path was the problem. These are the shapes Chrome actually
// hands over on each platform.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toFileUrl, safeName, objectKey, normaliseInstanceUrl } from '../src/lib/paths.js';
import { backoffMs, due, nextWakeAt } from '../src/lib/queue.js';

test('a Windows path keeps its drive colon and encodes everything else', () => {
  const u = toFileUrl('D:\\Downloads\\OpenPrintHQ\\benchy v2.3mf');
  assert.equal(u, 'file:///D:/Downloads/OpenPrintHQ/benchy%20v2.3mf');
  // The colon must survive: percent-encoding it gives a URL Chrome will not open.
  assert.ok(u.includes('D:'));
});

test('a Windows path with a hash in the name is encoded, not truncated', () => {
  const u = toFileUrl('C:\\Users\\a\\Downloads\\part #3.stl');
  assert.ok(u.endsWith('part%20%233.stl'), u);
});

test('a POSIX path keeps a single root slash', () => {
  assert.equal(toFileUrl('/home/j/Downloads/a b.stl'), 'file:///home/j/Downloads/a%20b.stl');
});

test('an empty path is refused rather than producing file:///', () => {
  assert.throws(() => toFileUrl(''), /empty path/);
});

test('safeName strips separators so a name cannot create a nested key', () => {
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('a/b/c.stl'), 'c.stl');
  assert.equal(safeName('.hidden'), 'hidden');
  assert.equal(safeName(''), 'download');
});

test('object keys are folder, date, name', () => {
  const key = objectKey('Printables', 'benchy.3mf', new Date('2026-08-27T10:00:00Z'));
  assert.equal(key, 'Printables/2026-08-27/benchy.3mf');
});

test('a folder cannot smuggle traversal into the key', () => {
  const key = objectKey('../secrets', 'x.stl', new Date('2026-08-27T10:00:00Z'));
  assert.equal(key.includes('..'), false);
});

test('an instance URL is normalised to a bare origin', () => {
  assert.equal(normaliseInstanceUrl('openprinthq.example'), 'https://openprinthq.example');
  assert.equal(normaliseInstanceUrl('https://x.example/app/settings/'), 'https://x.example');
  assert.throws(() => normaliseInstanceUrl('ftp://x.example'));
});

test('backoff grows, stays jittered, and is capped at thirty minutes', () => {
  const fixed = () => 0.5;
  assert.equal(backoffMs(1, fixed), 5000);
  assert.equal(backoffMs(2, fixed), 10000);
  assert.equal(backoffMs(20, fixed), 30 * 60 * 1000);
  // Jitter must actually move the value, or a queue of items retries in lockstep.
  assert.notEqual(backoffMs(3, () => 0), backoffMs(3, () => 1));
});

test('only pending items that are due come back, oldest first', () => {
  const now = 1000;
  const q = [
    { downloadId: 1, status: 'pending', nextAttemptAt: 900 },
    { downloadId: 2, status: 'pending', nextAttemptAt: 2000 },
    { downloadId: 3, status: 'failed', nextAttemptAt: 0 },
    { downloadId: 4, status: 'pending', nextAttemptAt: 500 }
  ];
  assert.deepEqual(due(q, now).map((x) => x.downloadId), [4, 1]);
  assert.equal(nextWakeAt(q), 500);
  assert.equal(nextWakeAt([{ downloadId: 3, status: 'failed' }]), null);
});
