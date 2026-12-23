// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// originPattern decides what the extension asks the user to allow. Getting it
// wrong asks for either nothing useful or far too much, and neither shows up
// until an upload fails at a CORS preflight with no mention of permissions.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { originPattern } from '../src/lib/paths.js';

test('a presigned URL reduces to its origin', () => {
  assert.equal(
    originPattern('https://s3.example.com/bucket-1/Printables/2026-08-31/a.3mf?X-Amz-Signature=abc'),
    'https://s3.example.com/*');
});

test('a non-default port stays part of the origin', () => {
  assert.equal(originPattern('https://store.example.com:9000/b/k'), 'https://store.example.com:9000/*');
});

test('the path and query never widen the pattern', () => {
  // A pattern carrying any of the key or signature would never match the next
  // upload, so permission would be asked for again on every single file.
  const p = originPattern('https://s3.example.com/b/deep/nested/key.stl?a=1#frag');
  assert.equal(p, 'https://s3.example.com/*');
});

test('http is allowed, for a LAN deployment with no certificate', () => {
  assert.equal(originPattern('http://store.example.com/b/k'), 'http://store.example.com/*');
});

test('anything that is not http or https is refused rather than guessed at', () => {
  assert.throws(() => originPattern('file:///tmp/a.stl'), /http or https/);
  assert.throws(() => originPattern('not a url'), /Invalid URL|http or https/);
  assert.throws(() => originPattern(''), /Invalid URL|http or https/);
});

// permissionPatterns turns a rule's matchers into something the browser will
// actually grant. On Firefox this is load-bearing: webRequest events are never
// delivered for a host with no permission, so a wrong pattern here is not a
// degraded capture, it is silence.

import { permissionPatterns } from '../src/lib/match.js';

test('a wildcard scheme becomes the two real ones, https first', () => {
  assert.deepEqual(permissionPatterns(['*://*.printables.com/*']),
    ['https://*.printables.com/*', 'http://*.printables.com/*']);
});

test('an explicit scheme is left alone', () => {
  assert.deepEqual(permissionPatterns(['https://files.printables.com/*']),
    ['https://files.printables.com/*']);
});

test('duplicates across site and asset patterns collapse', () => {
  assert.deepEqual(
    permissionPatterns(['*://*.a.com/*', 'https://*.a.com/*', 'http://*.a.com/*']),
    ['https://*.a.com/*', 'http://*.a.com/*']);
});

test('a scheme that can never be granted is dropped, not passed through', () => {
  // One unsupported entry in a permissions.request rejects the whole call, so
  // it would take every valid pattern down with it.
  assert.deepEqual(permissionPatterns(['file:///*', 'ftp://x.com/*', '*://*.b.com/*']),
    ['https://*.b.com/*', 'http://*.b.com/*']);
});

test('nothing in, nothing out', () => {
  assert.deepEqual(permissionPatterns([]), []);
  assert.deepEqual(permissionPatterns(null), []);
  assert.deepEqual(permissionPatterns(['   ', 'nonsense']), []);
});
