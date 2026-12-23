// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// The matcher decides whether a file the user downloaded leaves their machine.
// Both failure directions are worth a test: capturing something from a site the
// user never enabled, and ignoring a model from one they did.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patternToRegExp, matchesAny, extensionOf, nameFromDownload, decide } from '../src/lib/match.js';
import { migrateRuleIds } from '../src/lib/config.js';

const printables = {
  id: 'printables', label: 'Printables', enabled: true,
  sitePatterns: ['*://*.printables.com/*'],
  assetPatterns: ['*://files.printables.com/*'],
  extensions: ['.3mf', '.stl', '.zip'],
  maxSizeMb: 200, folder: 'Printables'
};

test('*.host matches the bare host and its subdomains, and nothing else', () => {
  const re = patternToRegExp('*://*.printables.com/*');
  assert.ok(re.test('https://printables.com/model/1'));
  assert.ok(re.test('https://www.printables.com/model/1'));
  assert.ok(re.test('http://files.printables.com/a/b.stl'));
  // The one that matters: a lookalike domain must not match.
  assert.equal(re.test('https://printables.com.evil.example/x'), false);
  assert.equal(re.test('https://notprintables.com/model/1'), false);
});

test('a literal host does not match subdomains', () => {
  const re = patternToRegExp('https://example.com/*');
  assert.ok(re.test('https://example.com/a'));
  assert.equal(re.test('https://sub.example.com/a'), false);
});

test('dots in a pattern are literal, not any-character', () => {
  assert.equal(matchesAny('https://printablesxcom/a', ['*://printables.com/*']), false);
});

test('a malformed pattern is skipped rather than throwing', () => {
  assert.equal(matchesAny('https://example.com/a', ['not a pattern', '*://example.com/*']), true);
});

test('compound extensions win over the last dot', () => {
  assert.equal(extensionOf('plate_1.gcode.3mf'), '.gcode.3mf');
  assert.equal(extensionOf('model.3MF'), '.3mf');
  assert.equal(extensionOf('archive.tar.gz'), '.tar.gz');
  assert.equal(extensionOf('README'), '');
});

test('the name comes from the path when there is one, the URL otherwise', () => {
  assert.equal(nameFromDownload({ filename: 'D:\\Downloads\\a b.stl' }), 'a b.stl');
  assert.equal(nameFromDownload({ finalUrl: 'https://x/y/model%20one.3mf?sig=1' }), 'model one.3mf');
});

test('nothing is captured with no rules enabled', () => {
  const v = decide({ url: 'https://files.printables.com/a.stl' }, [], 'https://www.printables.com/model/1');
  assert.equal(v.capture, false);
});

test('a disabled rule does not match', () => {
  const v = decide({ url: 'https://files.printables.com/a.stl' },
    [{ ...printables, enabled: false }], 'https://www.printables.com/model/1');
  assert.equal(v.capture, false);
});

test('the active tab alone is enough when the asset is on a CDN', () => {
  const v = decide(
    { url: 'https://cdn.somewhere-else.example/blob/9f2c', filename: 'thing.stl' },
    [printables],
    'https://www.printables.com/model/1234'
  );
  assert.equal(v.capture, true);
  assert.equal(v.rule.id, 'printables');
});

test('the referrer alone is enough when there is no tab', () => {
  const v = decide(
    { url: 'https://cdn.example/blob', referrer: 'https://www.printables.com/model/1', filename: 'thing.3mf' },
    [printables], null
  );
  assert.equal(v.capture, true);
});

test('an unrelated site is left alone even with a model extension', () => {
  const v = decide({ url: 'https://random.example/thing.stl', filename: 'thing.stl' },
    [printables], 'https://random.example/page');
  assert.equal(v.capture, false);
  assert.equal(v.reason, 'no rule matched');
});

test('a matched site still respects the file type filter', () => {
  const v = decide({ url: 'https://files.printables.com/datasheet.pdf', filename: 'datasheet.pdf' },
    [printables], 'https://www.printables.com/model/1');
  assert.equal(v.capture, false);
  assert.match(v.reason, /not in rule/);
});

test('an oversized file is refused, but an unknown size is allowed through', () => {
  const big = { url: 'https://files.printables.com/a.stl', filename: 'a.stl', fileSize: 300 * 1024 * 1024 };
  assert.equal(decide(big, [printables], null).capture, false);

  // fileSize is -1 until the response headers arrive. Refusing there would drop
  // every download that starts before its length is known, which is most.
  const unknown = { ...big, fileSize: -1 };
  assert.equal(decide(unknown, [printables], null).capture, true);
});

// --- renamed catalogue ids -------------------------------------------------
// A rule is stored under the catalogue id it came from, so renaming an entry
// detaches whatever the user had enabled. It does not error, capture just
// stops, which is why this is tested rather than assumed.
test('migrateRuleIds carries a saved rule to the renamed id', () => {
  const { rules, changed } = migrateRuleIds([{ id: 'thangs3d-printables-alt', enabled: true }]);
  assert.equal(changed, true);
  assert.equal(rules.length, 1);
  assert.equal(rules[0].id, 'fab365');
  assert.equal(rules[0].enabled, true);
});

test('migrateRuleIds leaves unrelated rules alone', () => {
  const input = [{ id: 'printables' }, { id: 'crealitycloud' }];
  const { rules, changed } = migrateRuleIds(input);
  assert.equal(changed, false);
  assert.deepEqual(rules.map((r) => r.id), ['printables', 'crealitycloud']);
});

test('migrateRuleIds does not create a duplicate when both ids exist', () => {
  const { rules } = migrateRuleIds([
    { id: 'thangs3d-printables-alt', enabled: false },
    { id: 'fab365', enabled: true }
  ]);
  assert.equal(rules.length, 1);
  assert.equal(rules[0].id, 'fab365');
  assert.equal(rules[0].enabled, true);
});
