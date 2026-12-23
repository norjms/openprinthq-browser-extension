// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// On the Firefox path this is the only source of a filename, so every shape a
// server actually sends has to land somewhere sensible. Getting it wrong does
// not error: the file uploads under a name nobody recognises.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  headerValue, contentLength, isAttachment,
  filenameFromDisposition, filenameFromUrl, nameForResponse
} from '../src/lib/disposition.js';

const H = (...pairs) => pairs.map(([name, value]) => ({ name, value }));

test('header lookup ignores case, because servers do', () => {
  const h = H(['Content-Type', 'model/stl'], ['CONTENT-LENGTH', '42']);
  assert.equal(headerValue(h, 'content-type'), 'model/stl');
  assert.equal(headerValue(h, 'Content-Length'), '42');
  assert.equal(headerValue(h, 'x-missing'), null);
});

test('a missing or unparseable content length is null, not zero', () => {
  assert.equal(contentLength(H()), null);
  assert.equal(contentLength(H(['content-length', 'chunked'])), null);
  assert.equal(contentLength(H(['content-length', '0'])), 0);
  assert.equal(contentLength(H(['content-length', ' 1048576 '])), 1048576);
});

test('attachment is recognised regardless of case and parameters', () => {
  assert.equal(isAttachment(H(['content-disposition', 'attachment; filename="a.stl"'])), true);
  assert.equal(isAttachment(H(['content-disposition', 'ATTACHMENT'])), true);
  assert.equal(isAttachment(H(['content-disposition', 'inline; filename="a.stl"'])), false);
  assert.equal(isAttachment(H()), false);
});

test('a plain quoted filename comes through', () => {
  assert.equal(filenameFromDisposition('attachment; filename="benchy v2.3mf"'), 'benchy v2.3mf');
});

test('an unquoted filename comes through', () => {
  assert.equal(filenameFromDisposition('attachment; filename=benchy.stl'), 'benchy.stl');
});

test('filename* wins over filename, because it is the one that can be accurate', () => {
  // A server sending both is sending the plain one as a fallback for clients
  // that cannot read the encoded one. We can.
  const v = "attachment; filename=\"Sculpture.stl\"; filename*=UTF-8''Skulptur%20f%C3%BCr%20B%C3%BCro.stl";
  assert.equal(filenameFromDisposition(v), 'Skulptur f\u00fcr B\u00fcro.stl');
});

test('a malformed filename* falls back to the plain one rather than failing', () => {
  const v = "attachment; filename=\"good.stl\"; filename*=UTF-8''%E0%A4%A";
  assert.equal(filenameFromDisposition(v), 'good.stl');
});

test('escaped quotes inside a quoted filename are unescaped', () => {
  assert.equal(filenameFromDisposition('attachment; filename="a \\"quoted\\" part.stl"'),
    'a "quoted" part.stl');
});

test('no disposition at all is null, not an empty string', () => {
  assert.equal(filenameFromDisposition(''), null);
  assert.equal(filenameFromDisposition('attachment'), null);
});

test('the URL fallback decodes the last path segment and drops the query', () => {
  assert.equal(filenameFromUrl('https://files.example.com/a/b/my%20model.3mf?sig=abc'), 'my model.3mf');
  assert.equal(filenameFromUrl('https://files.example.com/'), '');
  assert.equal(filenameFromUrl('nonsense'), '');
});

test('nameForResponse prefers the header and falls back to the URL', () => {
  const url = 'https://files.example.com/d/fallback.stl?x=1';
  assert.equal(nameForResponse(H(['content-disposition', 'attachment; filename="real.stl"']), url),
    'real.stl');
  assert.equal(nameForResponse(H(), url), 'fallback.stl');
});

test('an attachment is recognised even when the name looks like page furniture', () => {
  // The noise filter drops .json and .css so the popup is readable, but it
  // consults this first. A server that offers a download under an unhelpful
  // name is exactly the case that must not be filtered out.
  const h = H(['content-disposition', 'attachment; filename="plate.gcode.3mf"'],
    ['content-type', 'application/json']);
  assert.equal(isAttachment(h), true);
});
