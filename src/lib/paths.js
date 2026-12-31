// OpenPrintHQ browser extension -- path and object-key helpers.
// Copyright (c) 2026 James Norman. AGPL-3.0-or-later: see LICENSE.
//
// Pure, and tested, because both functions here fail in ways that produce a
// useless error message. A malformed file URL surfaces as a bare network error
// with no indication that the path was the problem, and a bad object key is
// rejected by the signature check rather than by anything that mentions keys.

/**
 * Turn a Chrome DownloadItem.filename (an absolute OS path) into a file URL.
 *
 * Windows is the whole reason this is a function. The path arrives as
 * D:\Downloads\OpenPrintHQ\thing.3mf: backslashes, a drive letter, and a colon
 * that must NOT be percent-encoded even though every other reserved character
 * must be. Encoding the whole path with encodeURI leaves spaces and hashes
 * wrong; encoding it with encodeURIComponent destroys the separators.
 */
export function toFileUrl(osPath) {
  const p = String(osPath || '');
  if (!p) throw new Error('toFileUrl: empty path');

  const win = /^[a-zA-Z]:[\\/]/.test(p);
  const normalised = p.replace(/\\/g, '/');

  if (win) {
    const drive = normalised.slice(0, 2);            // "D:"
    const rest = normalised.slice(2).replace(/^\/+/, '');
    return 'file:///' + drive + '/' + rest.split('/').map(encodeURIComponent).join('/');
  }
  // POSIX: leading slash is the root, not an empty first segment.
  const rest = normalised.replace(/^\/+/, '');
  return 'file:///' + rest.split('/').map(encodeURIComponent).join('/');
}

/**
 * Strip a filename down to something safe to use as an object key segment.
 * Not cosmetic: a name carrying a slash would silently create a nested key,
 * and one carrying a control character is rejected by the store with a
 * signature error rather than a name error.
 */
export function safeName(name) {
  const base = String(name || '').split(/[\\/]/).pop() || 'download';
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return (cleaned || 'download').slice(0, 180);
}

/**
 * Where a captured file lands in the tenant bucket.
 *
 * Dated, because the alternative is one flat folder that becomes unusable after
 * a few weeks, and prefixed by the rule's folder so a user can tell at a glance
 * which site a model came from.
 */
export function objectKey(folder, name, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const parts = String(folder || 'Downloads')
    .split('/')
    .map((s) => safeName(s))
    .filter(Boolean);
  return [...parts, day, safeName(name)].join('/');
}

/** Where the installer puts the farm on a hub. The farm answers only there; the hub itself knows none of its addresses. */
export const FARM_PATH = '/apps/farm';

/**
 * The addresses the farm may answer on, likeliest first, for what someone typed: with no trailing slash, and without
 * the page they copied it from. A farm under a path keeps it. Someone who pastes the hub's address gets the farm of
 * that hub too. An empty list for an empty field.
 */
export function instanceUrls(input) {
  let s = String(input || '').trim();
  if (!s) return [];
  // Only add a scheme when there is none. Prepending unconditionally turns a
  // typo like ftp://host into https://ftp://host, which URL parses happily as
  // the origin https://ftp, and the user gets a connection error naming a host
  // they never typed.
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
  if (!scheme) s = 'https://' + s;
  else if (!/^https?$/i.test(scheme[1])) throw new Error('instance URL must be http or https');
  const u = new URL(s);
  if (!/^https?:$/.test(u.protocol)) throw new Error('instance URL must be http or https');
  // The farm's own pages are under /app: what stands before that is the path the farm is served on.
  const parts = u.pathname.split('/').filter(Boolean);
  const page = parts.indexOf('app');
  const base = page >= 0 ? parts.slice(0, page) : parts;
  const paths = [base.length ? '/' + base.join('/') : '', FARM_PATH, ''];
  return [...new Set(paths)].map((p) => u.origin + p);
}

/**
 * The host permission pattern covering a URL's origin.
 *
 * This exists for the presigned PUT. The store's bucket policy allows exactly
 * one browser origin, the web app's, and an extension can never be that origin,
 * so the upload is refused at the preflight. Adding chrome-extension://<id> to
 * the bucket is not the fix either: the id changes with every unpacked reload,
 * so the policy would pin itself to one install and quietly rot.
 *
 * Chrome exempts an extension's own fetch from CORS entirely once the origin is
 * in host permissions, which removes the preflight rather than trying to
 * satisfy it. That is the route, and this builds the pattern to ask for.
 */
export function originPattern(url) {
  const u = new URL(String(url || ''));
  if (!/^https?:$/.test(u.protocol)) throw new Error('originPattern: not an http or https URL');
  return u.origin + '/*';
}
