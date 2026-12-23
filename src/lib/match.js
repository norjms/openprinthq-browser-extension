// OpenPrintHQ browser extension -- which downloads to capture.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// Kept pure and dependency-free so it can be tested without a browser. Getting
// this wrong in either direction is bad in a different way: too loose and the
// extension uploads a tax return to a 3D printing library, too tight and the
// user clicks download and nothing happens with no explanation.
//
// The awkward part is that a download does not reliably tell you which site it
// came from. Chrome's DownloadItem has no tabId, the referrer is frequently
// empty once the request has bounced through a CDN redirect, and the asset URL
// usually points at object storage on an unrelated hostname. So a rule matches
// on any of three signals, and the caller supplies whichever it has.

/** Chrome match-pattern subset: scheme://host/path, with * wildcards. */
export function patternToRegExp(pattern) {
  const p = String(pattern).trim();
  const m = /^(\*|https?|file|ftp):\/\/([^/]+)(\/.*)$/.exec(p);
  if (!m) throw new Error('not a match pattern: ' + pattern);
  const [, scheme, host, path] = m;

  const schemeRe = scheme === '*' ? 'https?' : scheme;

  let hostRe;
  if (host === '*') {
    hostRe = '[^/]+';
  } else if (host.startsWith('*.')) {
    // *.example.com matches example.com and any subdomain, which is what
    // Chrome means by it and what a user means by typing it.
    const rest = escapeRe(host.slice(2));
    hostRe = '(?:[^/]+\\.)?' + rest;
  } else {
    hostRe = escapeRe(host);
  }

  const pathRe = path.split('*').map(escapeRe).join('.*');
  return new RegExp('^' + schemeRe + '://' + hostRe + pathRe + '$', 'i');
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchesAny(url, patterns) {
  if (!url) return false;
  for (const p of patterns || []) {
    let re;
    try { re = patternToRegExp(p); } catch { continue; }
    if (re.test(url)) return true;
  }
  return false;
}

/**
 * The filename extension, lowercased, including compound ones that matter here.
 * `plate.gcode.3mf` is a gcode file, not a 3mf model, and treating it as the
 * latter is how a sliced plate ends up filed as something to slice.
 */
export function extensionOf(name) {
  const n = String(name || '').toLowerCase().replace(/[?#].*$/, '');
  const compound = ['.gcode.3mf', '.gcode.gz', '.tar.gz'];
  for (const c of compound) if (n.endsWith(c)) return c;
  const i = n.lastIndexOf('.');
  return i === -1 ? '' : n.slice(i);
}

/** The filename a download will land under, best effort, for extension tests. */
export function nameFromDownload(item) {
  const fromPath = String(item?.filename || '').split(/[\\/]/).pop();
  if (fromPath) return fromPath;
  try {
    const u = new URL(item?.finalUrl || item?.url || '');
    const last = u.pathname.split('/').filter(Boolean).pop();
    if (last) return decodeURIComponent(last);
  } catch { /* not a parseable URL, fall through */ }
  return '';
}

/**
 * Decide whether to capture a download.
 *
 * `item`    a Chrome DownloadItem (url, finalUrl, referrer, filename, fileSize)
 * `rules`   configured site rules
 * `tabUrl`  URL of the active tab when the download started, or null
 *
 * Returns {capture: false, reason} or {capture: true, rule, name, ext}.
 */
export function decide(item, rules, tabUrl) {
  const enabled = (rules || []).filter((r) => r && r.enabled);
  if (!enabled.length) return { capture: false, reason: 'no enabled rules' };

  const name = nameFromDownload(item);
  const ext = extensionOf(name);
  const url = item?.finalUrl || item?.url || '';

  for (const rule of enabled) {
    // Any of the three signals is enough. Requiring the referrer would miss
    // most real downloads; requiring the asset host would miss all of them.
    const siteHit =
      matchesAny(tabUrl, rule.sitePatterns) ||
      matchesAny(item?.referrer, rule.sitePatterns) ||
      matchesAny(url, rule.sitePatterns) ||
      matchesAny(url, rule.assetPatterns);
    if (!siteHit) continue;

    // The extension filter is the guard that stops a datasheet PDF or an
    // invoice from a matched site being filed as a model.
    const exts = (rule.extensions || []).map((e) => e.toLowerCase());
    if (exts.length && !exts.includes(ext)) {
      return { capture: false, reason: 'extension ' + (ext || '(none)') + ' not in rule', rule };
    }

    const maxBytes = Number(rule.maxSizeMb || 0) * 1024 * 1024;
    // fileSize is -1 until the response headers arrive, so an unknown size has
    // to pass here and be re-checked once the download completes.
    if (maxBytes > 0 && item?.fileSize > 0 && item.fileSize > maxBytes) {
      return { capture: false, reason: 'over the size limit for this rule', rule };
    }

    return { capture: true, rule, name, ext };
  }
  return { capture: false, reason: 'no rule matched' };
}

/**
 * The host permissions a rule needs, as patterns the browser will accept.
 *
 * A rule pattern and a permission pattern look alike and are not the same
 * thing. A wildcard-scheme matcher is fine for deciding what to capture, but a
 * permission request has to sit inside what the manifest declared as optional,
 * and this extension declares the https and http wildcards as two separate
 * entries. Firefox is stricter than Chrome about that, so a wildcard scheme is
 * expanded here into the two real ones rather than handed over as a wildcard
 * and hoped about.
 *
 * (No match patterns are written out in this comment. A literal one ends in the
 * two characters that close a block comment, which silently truncates it and
 * leaves the file a syntax error.)
 *
 * Anything that is not http or https is dropped. A permission cannot be granted
 * for it, and asking turns the whole request into a rejection that takes the
 * valid patterns down with it.
 */
export function permissionPatterns(patterns) {
  const out = [];
  for (const p of patterns || []) {
    const m = /^(\*|https?):\/\/(.+)$/.exec(String(p || '').trim());
    if (!m) continue;
    const hosts = m[1] === '*' ? ['https', 'http'] : [m[1]];
    for (const scheme of hosts) {
      const full = scheme + '://' + m[2];
      if (!out.includes(full)) out.push(full);
    }
  }
  return out;
}
