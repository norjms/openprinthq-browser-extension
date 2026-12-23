// OpenPrintHQ browser extension -- provenance extraction.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// Creator, licence and source site are knowable at exactly one moment: while
// the browser is standing on the listing page. Nothing in an STL carries them,
// so once the file is captured they are gone for good.
//
// Deliberately GENERIC. The obvious approach is a CSS selector per site, and it
// is the wrong one: eight sites means eight selectors that break on eight
// separate redesigns, and a stale selector does not fail loudly, it silently
// records whatever now sits at that position. Attributing a model to the wrong
// designer is worse than attributing it to nobody.
//
// So this reads what the sites publish ABOUT themselves: schema.org JSON-LD,
// then OpenGraph, then standard meta tags. All three are machine-readable
// contracts these sites maintain for search engines, which makes them both more
// stable than markup and self-correcting when they change.

/**
 * Pull provenance out of a page's own structured data.
 *
 * `doc` is a Document; passed in rather than read from a global so this is
 * testable without a browser. Returns only the fields it actually found: an
 * empty object is the correct answer for a page that publishes nothing, and
 * far better than a guess.
 */
export function extractProvenance(doc, pageUrl = '') {
  // Both helpers are declared INSIDE this function on purpose. It is
  // stringified and rebuilt inside the page, where nothing from this module's
  // scope exists; a helper left outside would be a ReferenceError at the one
  // moment there is no way to see it.
  function firstString(v, depth = 0) {
    if (depth > 4 || v == null) return '';
    if (typeof v === 'string') return v.trim();
    if (Array.isArray(v)) {
      for (const x of v) { const s = firstString(x, depth + 1); if (s) return s; }
      return '';
    }
    if (typeof v === 'object') {
      for (const k of ['name', '@id', 'url', 'text']) {
        const s = firstString(v[k], depth + 1);
        if (s) return s;
      }
    }
    return '';
  }
  function collectNodes(parsed, out2 = []) {
    if (!parsed || typeof parsed !== 'object') return out2;
    if (Array.isArray(parsed)) { for (const p of parsed) collectNodes(p, out2); return out2; }
    out2.push(parsed);
    if (parsed['@graph']) collectNodes(parsed['@graph'], out2);
    return out2;
  }

  const out = {};
  const meta = (sel, attr = 'content') => {
    const el = doc.querySelector(sel);
    const v = el && el.getAttribute(attr);
    return v ? v.trim() : '';
  };

  // 1. JSON-LD. The richest source, and the one that names a licence at all.
  for (const el of doc.querySelectorAll('script[type="application/ld+json"]')) {
    let parsed;
    // A malformed block on one part of the page must not lose the others.
    try { parsed = JSON.parse(el.textContent || ''); } catch { continue; }
    for (const node of collectNodes(parsed)) {
      if (!out.creator) out.creator = firstString(node.author) || firstString(node.creator);
      if (!out.license) out.license = firstString(node.license) || firstString(node.licenseUrl);
    }
  }

  // 2. OpenGraph and standard meta, for the sites that publish no JSON-LD.
  if (!out.creator) {
    out.creator = meta('meta[property="og:author"]') ||
                  meta('meta[name="author"]') ||
                  meta('meta[property="article:author"]');
  }
  if (!out.license) {
    out.license = meta('link[rel="license"]', 'href') || meta('meta[name="license"]');
  }

  // 3. Which site this came from. og:site_name when offered, hostname when not,
  //    with www dropped so the value is worth grouping on.
  out.source_site = meta('meta[property="og:site_name"]');
  if (!out.source_site && pageUrl) {
    try { out.source_site = new URL(pageUrl).hostname.replace(/^www\./, ''); } catch { /* leave empty */ }
  }

  // A URL is not a licence name, but it is better than nothing and the user can
  // see what it points at. Truncate: some sites inline a full licence text.
  for (const k of Object.keys(out)) {
    if (!out[k]) delete out[k];
    else if (out[k].length > 200) out[k] = out[k].slice(0, 200);
  }
  return out;
}

/**
 * The body to send to /api/pub/v1/ingest/metadata.
 *
 * The folder is the DIRECTORY of the object key, because the library indexes a
 * model per folder: the key is <rule folder>/<date>/<file>, so the model is
 * everything above the filename.
 */
export function metadataBody(objectKey, sourceUrl, provenance) {
  const parts = String(objectKey || '').split('/');
  parts.pop();
  const folder = parts.join('/');
  if (!folder) return null;
  const body = { folder, ...(provenance || {}) };
  if (sourceUrl) body.source_url = sourceUrl;
  // Nothing but a folder is not worth a request.
  if (Object.keys(body).length < 2) return null;
  return body;
}
