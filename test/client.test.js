// OpenPrintHQ browser extension -- finding the farm on a hub.
// Copyright (c) 2026 James Norman. AGPL-3.0-or-later: see LICENSE.
//
// Against real servers on this machine: a hub whose farm answers only under /apps/farm, as the installer makes it, and
// a farm on an address of its own.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { instanceUrls } from '../src/lib/paths.js';
import { findInstance, presign } from '../src/lib/client.js';

async function serve(farmAt, use) {
  const asked = [];
  const server = createServer((req, res) => {
    asked.push(req.method + ' ' + req.url);
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!req.url.startsWith(farmAt + '/api/pub/v1/')) {
      if (req.url.startsWith('/api/')) return json(404, { detail: 'Not Found' });
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<!doctype html><title>OpenPrintHQ</title>');
    }
    if (req.headers['x-api-key'] !== 'right') return json(401, { error: 'unknown key' });
    if (req.url.endsWith('/capabilities')) return json(200, { storage: true, instance: 'Workshop' });
    return json(200, { url: 'https://store.example/x' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await use('http://127.0.0.1:' + server.address().port, asked); } finally { server.close(); }
}

for (const typed of ['', '/', '/apps/farm', '/apps/farm/', '/apps/farm/app/settings', '/devices']) {
  test('the hub address "' + typed + '" leads to its farm', () => serve('/apps/farm', async (hub, asked) => {
    const r = await findInstance(instanceUrls(hub + typed), 'right');
    assert.deepEqual([r.url, r.path, r.instance], [hub + '/apps/farm', 'object storage', 'Workshop']);
    await presign(r.url, 'right', 'a.stl');
    assert.equal(asked.at(-1), 'POST /apps/farm/api/pub/v1/storage/presign');
  }));
}

test('a farm on an address of its own is found there', () => serve('', async (farm) => {
  assert.equal((await findInstance(instanceUrls(farm + '/app'), 'right')).url, farm);
}));

test('a wrong key is called that, not "not found"', () => serve('/apps/farm', async (hub) => {
  await assert.rejects(findInstance(instanceUrls(hub), 'wrong'), /unknown key/);
}));

test('an address without a farm says so', () => serve('/elsewhere', async (hub) => {
  await assert.rejects(findInstance(instanceUrls(hub), 'right'), /no OpenPrintHQ farm answers at http:/);
}));
