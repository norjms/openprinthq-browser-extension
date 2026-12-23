// OpenPrintHQ browser extension -- the upload half, shared by both engines.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// Everything from "we have some bytes and a name" onward lives here, because
// it is identical on Chrome and Firefox and the two capture front ends have
// nothing else in common. The engines differ only in where bytes come from and
// what, if anything, to do with the browser's own copy afterwards, so those two
// are injected rather than branched on.

import { loadConfig } from './config.js';
import { permissionPatterns } from './match.js';
import { objectKey, originPattern } from './paths.js';
import { metadataBody } from './provenance.js';
import * as api from './client.js';
import * as q from './queue.js';
import { ext } from './ext.js';

const ALARM = 'ophq-drain';

/**
 * The engine-specific half.
 *
 *   readBytes(item)          -> Blob, or throws api.IngestError
 *   releaseBytes(item)       optional, called once the upload is durable
 *   finishLocalCopy(item,cfg) optional
 *   recover()                optional, called on startup before the first drain
 *   stats()                  optional, extra fields for the popup header
 */
let host = { name: 'unknown' };
export function useEngine(hooks) { host = { ...host, ...hooks }; }

let draining = false;

export async function drain() {
  if (draining) return;
  draining = true;
  try {
    const cfg = await loadConfig();
    if (!cfg.instanceUrl || !cfg.accessKey) return;
    for (const item of q.due(await q.readQueue())) {
      await attempt(item, cfg);
    }
  } finally {
    draining = false;
    await scheduleWake();
  }
}

async function attempt(item, cfg) {
  const attempts = (item.attempts || 0) + 1;
  try {
    const blob = await host.readBytes(item);

    const cap = cfg.maxSizeMb > 0 ? cfg.maxSizeMb * 1024 * 1024 : 0;
    if (cap && blob.size > cap) {
      throw new api.IngestError(
        `file is ${(blob.size / 1048576).toFixed(0)} MB, over the ${cfg.maxSizeMb} MB limit`,
        { retryable: false });
    }

    const caps = await api.capabilities(cfg.instanceUrl, cfg.accessKey);
    if (caps.storage) {
      const key = objectKey(item.folder, item.name);
      const signed = await api.presign(cfg.instanceUrl, cfg.accessKey, key);
      try {
        await api.putObject(signed.url, blob, blob.type || 'application/octet-stream');
      } catch (e) {
        throw await explainStoreFailure(signed.url, e);
      }
      await api.rescan(cfg.instanceUrl, cfg.accessKey).catch(() => {});

      if (item.provenance || item.sourceUrl) {
        const body = metadataBody(key, item.sourceUrl, item.provenance);
        if (body) await api.attachMetadata(cfg.instanceUrl, cfg.accessKey, body);
      }
    } else {
      await api.uploadViaPrintHost(cfg.instanceUrl, cfg.accessKey, blob, item.name);
    }

    await q.remove(item.id);
    await host.releaseBytes?.(item);
    await host.finishLocalCopy?.(item, cfg);
    await note(item, 'Added to your Files tab', cfg);
  } catch (e) {
    const retryable = e instanceof api.IngestError ? e.retryable : true;
    if (!retryable || attempts >= q.MAX_ATTEMPTS) {
      await q.update(item.id, { status: 'failed', attempts, error: e.message });
      await note(item, 'Upload failed: ' + e.message, cfg);
      return;
    }
    await q.update(item.id, {
      attempts, error: e.message, nextAttemptAt: Date.now() + q.backoffMs(attempts)
    });
  }
}

/**
 * Turn a failed PUT into something that names the likely cause.
 *
 * A CORS refusal reaches script as a bare TypeError with no status and no
 * detail: the browser prints the real reason to the console and hands the page
 * nothing. Indistinguishable from the store being down, and classified as
 * transient, so it retries for a day against a wall.
 *
 * The check runs AFTER the attempt rather than gating it. Whether the request
 * is subject to CORS at all depends on host permissions, and a missing
 * permission is not proof the upload cannot work: the store may allow the
 * extension origin outright, in which case a gate here would block a path that
 * works.
 */
async function explainStoreFailure(url, err) {
  if (!(err instanceof api.IngestError) || err.status !== 0) return err;
  let pattern;
  try { pattern = originPattern(url); } catch { return err; }
  let granted = true;
  try { granted = await ext.permissions.contains({ origins: [pattern] }); } catch { /* cannot tell */ }
  if (granted) return err;
  return new api.IngestError(
    err.message + '. This extension has no permission for ' + pattern.slice(0, -2) +
    ', so the request is subject to CORS. Open Options, run Save and test, then grant ' +
    'storage access.',
    { status: 0, retryable: true });
}

async function note(item, message, cfg) {
  if (!cfg.notify) return;
  try {
    await ext.notifications.create('ophq-' + item.id, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: item.name,
      message
    });
  } catch { /* notifications can be disabled at the OS level */ }
}

async function scheduleWake() {
  const at = q.nextWakeAt(await q.readQueue());
  if (at == null) {
    await ext.alarms.clear(ALARM);
    return;
  }
  // Neither engine honours an alarm under a minute, so anything sooner just
  // becomes "in a minute". The queue re-checks due times on wake anyway, and
  // the popup says so rather than showing a silent "waiting".
  await ext.alarms.create(ALARM, { when: Math.max(at, Date.now() + 60000) });
}

/** Wire up the parts that are the same on both engines. */
export function start() {
  ext.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) drain(); });
  ext.runtime.onStartup.addListener(() => boot());
  ext.runtime.onInstalled.addListener(() => boot());

  ext.runtime.onMessage.addListener((msg, _sender, respond) => {
    (async () => {
      if (msg?.type === 'drain') { await drain(); respond({ ok: true }); return; }
      if (msg?.type === 'queue') { respond({ ok: true, queue: await q.readQueue() }); return; }
      if (msg?.type === 'status') { respond({ ok: true, status: await status() }); return; }
      if (msg?.type === 'retry') {
        await q.update(msg.id, { status: 'pending', attempts: 0, nextAttemptAt: Date.now(), error: null });
        await drain();
        respond({ ok: true });
        return;
      }
      if (msg?.type === 'clearLog') {
        await ext.storage.local.set({ captureLog: [] });
        respond({ ok: true });
        return;
      }
      if (msg?.type === 'forget') {
        await q.remove(msg.id);
        await host.releaseBytes?.({ id: msg.id });
        respond({ ok: true });
        return;
      }
      respond({ ok: false, error: 'unknown message' });
    })();
    return true;
  });

  boot();
}

async function boot() {
  try { await host.recover?.(); } catch (e) { console.error('[openprinthq] recovery failed', e); }
  drain();
}

/**
 * What the popup shows above the queue.
 *
 * This exists because "the popup is empty" was one symptom with three causes:
 * no site enabled, no instance configured, or a matcher that never fired. Each
 * needs a different fix and they were indistinguishable.
 */
export async function status() {
  const cfg = await loadConfig();
  const { captureLog = [] } = await ext.storage.local.get('captureLog');
  const enabled = (cfg.rules || []).filter((r) => r?.enabled);
  return {
    engine: host.name,
    configured: !!(cfg.instanceUrl && cfg.accessKey),
    instanceUrl: cfg.instanceUrl || '',
    rulesEnabled: enabled.length,
    unpermitted: await unpermittedSites(enabled),
    recent: captureLog.slice(0, 8),
    // The whole buffer, for the popup's copy button. Reading eight lines off a
    // screen and retyping them is how detail gets lost between the browser that
    // has the problem and the place the fix gets written.
    log: captureLog,
    debugLog: cfg.debugLog,
    ...(await host.stats?.() || {})
  };
}

/**
 * Enabled sites the browser will not let us see.
 *
 * This is the difference between the two capture designs surfacing as a
 * diagnostic. The Chrome path watches the downloads API, which reports every
 * download regardless of which sites are permitted, so a rule with no host
 * permission still captures and only loses its provenance, quietly. The Firefox
 * path is webRequest, and webRequest events are simply never delivered for a
 * host the extension has no permission for. Same rule, same config, and one
 * engine captures while the other sees nothing at all and has nothing to say
 * about it.
 */
async function unpermittedSites(rules) {
  const missing = [];
  for (const rule of rules) {
    const origins = permissionPatterns(rule.sitePatterns);
    if (!origins.length) continue;
    try {
      if (!(await ext.permissions.contains({ origins }))) missing.push(rule.label || rule.id);
    } catch { /* cannot tell, do not accuse */ }
  }
  return missing;
}

/** A short ring buffer of what was seen and not captured, and why. */
export async function logDecision(entry) {
  try {
    const { captureLog = [] } = await ext.storage.local.get('captureLog');
    captureLog.unshift({ at: Date.now(), ...entry });
    await ext.storage.local.set({ captureLog: captureLog.slice(0, entry.debug ? 300 : 25) });
  } catch { /* diagnostics must never break capture */ }
}
