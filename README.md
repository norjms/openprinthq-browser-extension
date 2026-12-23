# OpenPrintHQ Download Capture

A browser extension (Chrome and other Chromium browsers, Firefox and Zen) that
watches downloads on sites you choose and puts the files straight into your
OpenPrintHQ Files tab.

Private repo, part of the OpenPrintHQ set alongside `openprinthq` (the hub, with
the farm in `farm/`), `openprinthq-engine` and `openprinthq-master`. It is a
separate program that talks to OpenPrintHQ over HTTP and shares no code with
it. It is licensed under the Elastic License 2.0 with the Commons Clause (see
[LICENSE](LICENSE)): free to use, change and share, at home or in your business,
but only James Norman may sell it or offer it as a paid or hosted service. The
bundled fonts and the shared look keep their own licenses: see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Copies up to December 23, 2026
carried the AGPL-3.0.

Note that Web Store distribution ships readable JavaScript either way. Keeping
the repo private buys control over issues, forks and contribution, not secrecy
of the code.

## Look

The popup and the options page use artisanhub-ui's glass-dark theme (pinned at 0.1.0), the look shared by the
OpenPrintHQ apps. That package is now openprinthq-ui, kept in `ui/` in `norjms/openprinthq` (tags `ui-vX.Y.Z`);
`scripts/sync-ui.mjs` still checks for a package named `artisanhub-ui`, so moving to a newer tag needs that check
changed too. `scripts/sync-ui.mjs` copies its values, base classes and fonts (Manrope, Sora,
JetBrains Mono, SIL Open Font License) into `src/ui/`, so the extension fetches nothing. `node test/screenshots.mjs
<out>` renders both pages with sample data (needs playwright).

## How capture works

Manifest V3 gives an extension no access to a download's bytes in flight.
`declarativeNetRequest` cannot see response bodies, `chrome.debugger` can but
paints a "this browser is being debugged" banner across every window, and
content-script hooks break on every site redesign while missing any navigation
straight to a `Content-Disposition` URL.

That leaves two options:

- **Cancel and re-fetch** the URL from the service worker. Looks cleaner, but a
  cross-site fetch from the extension origin does not carry `SameSite=Lax`
  session cookies and cannot replay a spent signed URL, so it fails on exactly
  the logged-in sites that matter.
- **Let the download finish, then read it back over `file://`.** Chrome does the
  download with the full page context it already has: cookies, redirects, signed
  URLs, all of it.

This extension does the second. The cost is one manual toggle, **Allow access to
file URLs** on the extension's details page. It is detectable, so the options
page says so rather than the extension silently doing nothing.

Captured downloads are redirected into a single `OpenPrintHQ/` folder, so it is
unambiguous which files the extension touched and cleanup can never reach
anything else. The local copy is not deleted until the server has confirmed the
upload.

## Where the files go

The extension asks the instance which ingest path it has and uses it:

- **Object storage** (the normal case). Get a presigned URL from
  `POST /api/pub/v1/storage/presign`, `PUT` the bytes straight to the store,
  then `POST /api/pub/v1/storage/rescan` so the engine and the library index the
  new object. Bulk never passes through the control-plane, which is the same
  rule the web uploader follows.
- **Print host** (deployments with no object storage). `POST` the file to
  `/printhost/api/files/local`, the OctoPrint-shaped endpoint, which puts it in
  the engine's own library. That is exactly what the Files tab falls back to
  showing.

Both are reached with an access key, sent as `X-Api-Key`. It is the same kind of
credential a slicer session holds, so the worst a stolen one can do is put a
file in the owner's own library. It cannot control a printer.

Requires the farm's control-plane (`farm/control-plane` in `norjms/openprinthq`,
formerly the `openprinthq-farm` repo), which serves `/api/pub/v1/ingest/*`,
`/api/pub/v1/storage/*` and `/printhost`, and its Settings access-key section.

## Install for development

1. Run `npm run build`. This produces `dist/chrome` and `dist/firefox`. There is
   no `manifest.json` in the repo root, deliberately: see Layout below.
2. Chrome: open `chrome://extensions`, turn on Developer mode, choose **Load
   unpacked**, select `dist/chrome`, then open **Details** and turn on **Allow
   access to file URLs**.
   Zen or Firefox: open `about:debugging`, This Firefox, **Load Temporary
   Add-on**, and pick `dist/firefox/manifest.json`. There is no file-access
   toggle to set, and there is no equivalent of one.
3. In the OpenPrintHQ farm, go to Settings, Browser extension, and create a
   key. It is shown once.
4. Open the extension's options, paste the instance URL and the key, and choose
   **Save and test**. Granting host permission for the instance happens here,
   from that click, rather than at install time, so the extension never ships
   asking for access to every site you visit.
5. Turn on the sites you want captured. Nothing is enabled by default.

## Settings

| Setting | Default | Notes |
|---|---|---|
| Sites | none | Downloads from anywhere else are ignored entirely |
| File types | 3mf, stl, step, stp, obj, gcode, bgcode, gcode.3mf, zip | The guard that stops a datasheet PDF being filed as a model |
| Largest file | 200 MB | Reading a large blob into a service worker is survivable but not free |
| Keep the browser's copy | on | Off empties the capture folder after each successful upload |

## Tests

```
npm test
```

Pure logic only, no browser needed: the site matcher, the OS-path-to-file-URL
conversion, object key construction, and the retry queue's backoff and due-time
arithmetic. The matcher is tested in both failure directions, because capturing
from a site the user never enabled and ignoring a model from one they did are
both bad in different ways.

`toFileUrl` has its own tests because getting it wrong produces a bare network
error with no hint that the path was the problem. Windows hands over
`D:\Downloads\OpenPrintHQ\thing.3mf`: backslashes, a drive letter, and a colon
that must not be percent-encoded even though every other reserved character
must be.

## Layout

```
build.mjs               emits dist/chrome and dist/firefox
manifest.chrome.json
manifest.firefox.json
icons/                  drawn here, not traced from anything
src/
  background.chrome.js  capture from disk, after the download finishes
  background.firefox.js capture in flight, from the response stream
  options.html/.js/.css configuration
  popup.html/.js        the capture queue and what it is doing
  lib/
    ingest.js           the upload half, shared by both engines
    streamcapture.js    pass-through response capture (pure)
    disposition.js      naming a file from its headers (pure)
    match.js            which downloads to capture (pure)
    paths.js            file URLs, object keys, origin patterns (pure)
    queue.js            persisted retry queue
    config.js           defaults and the site catalog
    client.js           the ingest API
    ext.js              browser or chrome, whichever this engine has
test/
```

**There is no root `manifest.json`, on purpose.** It would have to be one
engine's manifest wearing a neutral name, and the failure mode is loading the
Chrome build into Zen: an install that looks entirely healthy and captures
nothing, which is exactly the bug 0.1.0 shipped. Load `dist/chrome` or
`dist/firefox` and the ambiguity cannot arise.

## Known limits

- Only one extension wins Chrome's filename suggestion. A download manager
  extension installed alongside this one will conflict.
- The active tab is one of three signals the matcher uses, and it is best effort:
  switching tabs mid-click makes it wrong. The referrer and the asset URL cover
  most of what it misses.
- On Firefox the captured bytes exist only in memory. If the event page is
  suspended mid-upload the capture is lost and says so; the browser's own copy
  is untouched, so the recovery is to download the file again.
- Web Store publishing needs a one-time developer account, and `downloads` plus a
  broad optional host permission will draw a manual review. The listing needs a
  justification per permission. `webRequestBlocking` on the Firefox build will
  draw the same on addons.mozilla.org.

## Zen Browser and Firefox

**Two manifests and a build step.** The earlier claim of one manifest and no
build was wrong. Chrome MV3 refuses `webRequestBlocking` outright and Firefox
has never implemented `downloads.onDeterminingFilename`, so no single manifest
can serve both.

**The capture designs are genuinely different, not a flag apart.** Chrome lets
the download finish and reads the finished file back over `file://`. Firefox has
no toggle that permits that and never will, which is what 0.1.0 got wrong: it
shipped the Chrome design to Zen behind an error message about a setting that
does not exist there.

Firefox instead has `webRequest.filterResponseData`, which Chrome does not: the
response bytes handed to the extension in flight. That removes the file read,
removes the permission that cannot be granted, and removes the question of
deleting the user's copy, because the download still happens exactly as it
would have. The extension is a pass-through.

Three things follow.

**The filter is created early and the decision is made late.**
`filterResponseData` is reliable from `onBeforeRequest` and racy after it, but
at `onBeforeRequest` there is no `Content-Disposition`, no `Content-Type` and no
`Content-Length`, so there is nothing to decide with. The filter is created in
`onBeforeRequest` and the verdict reached in `onHeadersReceived`, which always
completes before the filter's `onstart`. No verdict by then counts as "not
capturing", and the filter disconnects having buffered nothing.

**Every byte is written back.** `lib/streamcapture.js` puts `filter.write` in a
`finally` wrapping the whole handler, never awaits inside `ondata`, and treats
every capture problem as "stop collecting, keep writing". It is pure and driven
by a fake filter in tests, because the failure it prevents is a silently
truncated file that nothing notices until a slicer rejects it.

**The bytes are only in memory.** There is no disk copy this extension can read,
so a capture cannot survive the event page being suspended. That is reported
plainly rather than retried into a loop.

The Firefox build does not request the `downloads` permission at all. Everything
it provided is available earlier and more reliably from the response headers:
the name the server offered, before the browser deduplicated it into
`model (3).stl`; the size from `Content-Length`; and `originUrl` as a referrer
that is actually populated. Provenance is read from the tab that started the
request rather than whichever tab happens to be focused.

"Delete the local copy after upload" is therefore disabled on Firefox. The file
in your Downloads folder was never redirected anywhere and never read, so it is
not this extension's to delete.

**Loading it in Zen:** `about:debugging` -> This Firefox -> Load Temporary
Add-on -> pick `dist/firefox/manifest.json`. A temporary add-on is removed when
the browser closes; permanent installation needs a signed build from
addons.mozilla.org.
