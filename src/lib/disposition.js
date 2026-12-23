// OpenPrintHQ browser extension -- naming a file from its response headers.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// On the Firefox path there is no download to ask for a filename, so the name
// comes from the response itself. That is earlier and, in one way, better: it
// is the name the server offered, before the browser deduplicated it into
// "model (3).stl".
//
// Content-Disposition is a small format with a large number of shapes in the
// wild. The two that matter are the plain quoted filename and the RFC 5987
// filename*, which carries a charset and percent-encoding and, when present,
// wins over the plain one because it is the form that can represent a name the
// plain one had to mangle.

/** Case-insensitive lookup over a webRequest responseHeaders array. */
export function headerValue(headers, name) {
  const want = String(name).toLowerCase();
  for (const h of headers || []) {
    if (String(h?.name || '').toLowerCase() === want) return h.value ?? '';
  }
  return null;
}

/** The declared body length, or null when the server did not say. */
export function contentLength(headers) {
  const v = headerValue(headers, 'content-length');
  if (v == null) return null;
  const n = Number(String(v).trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** True when the response is offered as a download rather than rendered. */
export function isAttachment(headers) {
  const v = headerValue(headers, 'content-disposition');
  return !!v && /^\s*attachment\b/i.test(v);
}

/**
 * The filename a Content-Disposition header asks for, or null.
 *
 * filename* beats filename, per RFC 6266: a server sending both is sending the
 * plain one as a fallback for clients that cannot read the encoded one.
 */
export function filenameFromDisposition(value) {
  const s = String(value || '');
  if (!s) return null;

  const ext = /filename\*\s*=\s*([^;]+)/i.exec(s);
  if (ext) {
    const raw = ext[1].trim();
    // charset'language'percent-encoded-value
    const m = /^([^']*)'([^']*)'(.*)$/.exec(raw);
    const encoded = m ? m[3] : raw;
    try {
      const decoded = decodeURIComponent(encoded);
      if (decoded) return decoded;
    } catch {
      // A malformed encoding is not worth failing over when there may be a
      // plain filename sitting right next to it.
    }
  }

  const quoted = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(s);
  if (quoted) {
    const unescaped = quoted[1].replace(/\\(.)/g, '$1');
    if (unescaped) return unescaped;
  }

  const bare = /filename\s*=\s*([^;]+)/i.exec(s);
  if (bare) {
    const v = bare[1].trim();
    if (v) return v;
  }
  return null;
}

/** The last path segment of a URL, decoded, as the fallback name. */
export function filenameFromUrl(url) {
  try {
    const u = new URL(String(url));
    const last = u.pathname.split('/').filter(Boolean).pop();
    if (!last) return '';
    try { return decodeURIComponent(last); } catch { return last; }
  } catch {
    return '';
  }
}

/** Best available name for a response, never empty unless nothing is knowable. */
export function nameForResponse(headers, url) {
  return filenameFromDisposition(headerValue(headers, 'content-disposition')) ||
    filenameFromUrl(url) || '';
}
