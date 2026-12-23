// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// Provenance is recorded once and never verified again, so a wrong value is
// permanent and invisible. Both directions matter: reading what a site really
// publishes, and refusing to invent anything when it publishes nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractProvenance, metadataBody } from '../src/lib/provenance.js';

// A minimal stand-in for Document. Real parsing is the browser's job; what is
// worth testing here is the selection logic on top of it.
function fakeDoc({ ld = [], metas = {}, links = {} } = {}) {
  return {
    querySelectorAll(sel) {
      if (sel.includes('ld+json')) return ld.map((t) => ({ textContent: t }));
      return [];
    },
    querySelector(sel) {
      const m = /\[(?:property|name)="([^"]+)"\]/.exec(sel);
      if (sel.startsWith('link') ) {
        const r = /rel="([^"]+)"/.exec(sel);
        const v = r && links[r[1]];
        return v ? { getAttribute: () => v } : null;
      }
      const v = m && metas[m[1]];
      return v ? { getAttribute: () => v } : null;
    }
  };
}

test('reads author and licence from JSON-LD', () => {
  const doc = fakeDoc({ ld: [JSON.stringify({
    '@type': '3DModel', name: 'Thing',
    author: { '@type': 'Person', name: 'Ada Lovelace' },
    license: 'https://creativecommons.org/licenses/by/4.0/'
  })] });
  const p = extractProvenance(doc, 'https://www.printables.com/model/1');
  assert.equal(p.creator, 'Ada Lovelace');
  assert.equal(p.license, 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(p.source_site, 'printables.com');
});

test('finds a node nested inside @graph', () => {
  const doc = fakeDoc({ ld: [JSON.stringify({ '@graph': [{ author: 'Grace Hopper' }] })] });
  assert.equal(extractProvenance(doc, 'https://x.test/a').creator, 'Grace Hopper');
});

test('a malformed JSON-LD block does not lose a later valid one', () => {
  const doc = fakeDoc({ ld: ['{not json', JSON.stringify({ author: 'Ada' })] });
  assert.equal(extractProvenance(doc, 'https://x.test/a').creator, 'Ada');
});

test('falls back to meta tags when there is no JSON-LD', () => {
  const doc = fakeDoc({ metas: { author: 'Someone', 'og:site_name': 'MakerWorld' } });
  const p = extractProvenance(doc, 'https://makerworld.com/m/2');
  assert.equal(p.creator, 'Someone');
  assert.equal(p.source_site, 'MakerWorld');
});

test('invents nothing when the page publishes nothing', () => {
  const p = extractProvenance(fakeDoc(), 'https://www.example.com/a');
  assert.equal(p.creator, undefined);
  assert.equal(p.license, undefined);
  assert.equal(p.source_site, 'example.com');
});

test('metadataBody uses the folder above the filename', () => {
  const b = metadataBody('Printables/2026-08-31/thing.3mf', 'https://x.test/m', { creator: 'Ada' });
  assert.equal(b.folder, 'Printables/2026-08-31');
  assert.equal(b.creator, 'Ada');
  assert.equal(b.source_url, 'https://x.test/m');
});

test('metadataBody returns null when there is nothing but a folder', () => {
  assert.equal(metadataBody('Printables/2026-08-31/thing.3mf', '', {}), null);
  assert.equal(metadataBody('thing.3mf', 'https://x.test/m', {}), null);
});

// The extractor is stringified and rebuilt inside the page, so anything it
// relies on from module scope is a ReferenceError at the one moment nobody can
// see it. Rebuild it the same way the background worker does and run it.
test('survives being stringified and rebuilt, as it is in the page', () => {
  const rebuilt = new Function('return ' + extractProvenance.toString())();
  const doc = fakeDoc({ ld: [JSON.stringify({ '@graph': [{ author: { name: 'Ada' }, license: 'CC0' }] })] });
  const p = rebuilt(doc, 'https://www.printables.com/model/1');
  assert.equal(p.creator, 'Ada');
  assert.equal(p.license, 'CC0');
  assert.equal(p.source_site, 'printables.com');
});
