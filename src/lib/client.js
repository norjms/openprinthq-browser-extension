// OpenPrintHQ browser extension -- API client.
// Copyright (c) 2026 James Norman. AGPL-3.0-or-later: see LICENSE.
//
// Two ingest paths, chosen by asking the deployment which it has:
//
//   object storage   the normal case. Ask for a presigned URL, PUT the bytes
//                    straight to the store, then ask the engine to re-index.
//                    Bulk never passes through the control-plane, which is the
//                    same rule the web uploader follows and the reason the
//                    control-plane can be hosted away from the store.
//
//   print host       deployments with no object storage. The OctoPrint-shaped
//                    upload endpoint puts the file in the engine's own library,
//                    which is exactly what the Files tab falls back to showing.
//
// Auth on both is the user's access key, sent as X-Api-Key. It is the same
// credential a slicer session holds, so the worst a stolen one can do is put a
// file in the owner's own library.

export class IngestError extends Error {
  constructor(message, { status = 0, retryable = true } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

function auth(key) {
  return { 'x-api-key': key };
}

async function readError(res) {
  const text = await res.text().catch(() => '');
  try {
    const d = JSON.parse(text);
    return d.error || d.message || text.slice(0, 200);
  } catch {
    return text.slice(0, 200) || res.statusText;
  }
}

/**
 * A bad key or a missing instance is not worth retrying: nothing about waiting
 * changes the answer, and a queue that retries a 401 forever just writes log
 * lines until the user notices. 409 (no instance yet) is the one 4xx that IS
 * worth retrying, because provisioning finishes on its own.
 */
function classify(status) {
  if (status === 409 || status === 429) return true;
  return !(status >= 400 && status < 500);
}

async function call(instanceUrl, key, path, init = {}) {
  let res;
  try {
    res = await fetch(instanceUrl + path, {
      ...init,
      headers: { ...auth(key), ...(init.headers || {}) }
    });
  } catch (e) {
    throw new IngestError('cannot reach ' + instanceUrl + ': ' + e.message, { retryable: true });
  }
  if (!res.ok) {
    throw new IngestError(await readError(res), { status: res.status, retryable: classify(res.status) });
  }
  return res;
}

export async function capabilities(instanceUrl, key) {
  const res = await call(instanceUrl, key, '/api/pub/v1/ingest/capabilities');
  return await res.json();
}

export async function presign(instanceUrl, key, objectKey, method = 'PUT') {
  const res = await call(instanceUrl, key, '/api/pub/v1/storage/presign', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method, key: objectKey, scope: 'public' })
  });
  return await res.json();
}

/**
 * Attach creator, licence and source to the model this capture became.
 *
 * Never fatal. The file is already stored by the time this runs, and losing
 * the provenance is worth strictly less than losing the model, so a failure
 * here is reported and swallowed rather than retried into a loop.
 */
export async function attachMetadata(instanceUrl, key, body) {
  try {
    const res = await call(instanceUrl, key, '/api/pub/v1/ingest/metadata', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function rescan(instanceUrl, key) {
  const res = await call(instanceUrl, key, '/api/pub/v1/storage/rescan', { method: 'POST' });
  return await res.json().catch(() => ({}));
}

/** PUT the bytes to the object store. This is the only large transfer. */
export async function putObject(signedUrl, blob, contentType) {
  let res;
  try {
    res = await fetch(signedUrl, {
      method: 'PUT',
      // The URL is signed with UNSIGNED-PAYLOAD and host as the only signed
      // header, so any extra header we add here is safe, but content-type is
      // the only one worth sending.
      headers: contentType ? { 'content-type': contentType } : {},
      body: blob
    });
  } catch (e) {
    throw new IngestError('object store unreachable: ' + e.message, { retryable: true });
  }
  if (!res.ok) {
    // A 403 here usually means the signature expired between minting and
    // uploading, which a retry fixes because the retry mints a fresh one.
    throw new IngestError('store rejected the upload: ' + await readError(res),
      { status: res.status, retryable: res.status === 403 || res.status >= 500 });
  }
}

/** Fallback path: hand the file to the OctoPrint-compatible print host. */
export async function uploadViaPrintHost(instanceUrl, key, blob, filename) {
  const form = new FormData();
  form.append('file', blob, filename);
  form.append('print', 'false');
  const res = await call(instanceUrl, key, '/printhost/api/files/local', {
    method: 'POST',
    body: form
  });
  return await res.json().catch(() => ({}));
}

/**
 * Which of these addresses is the farm (instanceUrls in paths.js), and what testConnection says there. The first that
 * takes the key wins. When none does, the refusal of an address that is a farm (it knows the key is wrong) says more
 * than the "not found" of one that is not.
 */
export async function findInstance(urls, key) {
  let why = null;
  for (const url of urls) {
    try {
      return { url, ...(await testConnection(url, key)) };
    } catch (e) {
      if (!why || (why.status === 404 || why.status === 0) && e.status && e.status !== 404) why = e;
    }
  }
  if (why?.status === 404) why = new IngestError('no OpenPrintHQ farm answers at ' + urls[0], { status: 404, retryable: false });
  throw why || new IngestError('no address', { retryable: false });
}

/** Cheap round trip for the options page's Test connection button. */
export async function testConnection(instanceUrl, key) {
  const caps = await capabilities(instanceUrl, key).catch((e) => {
    // A page instead of an answer: some other program, or the hub's own pages.
    throw e instanceof IngestError ? e : new IngestError('not a farm: ' + instanceUrl, { status: 404, retryable: false });
  });
  return {
    ok: true,
    path: caps.storage ? 'object storage' : 'print host',
    instance: caps.instance || null
  };
}
