# OpenPrintHQ Download Capture

A Chromium extension that watches downloads on sites you choose and puts the
files straight into your OpenPrintHQ Files tab.

Private repo. Sixth in the OpenPrintHQ set, alongside `openprinthq`,
`openprinthq-engine`, `openprinthq-cloud-client`, `openprinthq-master` and
`openprinthq-terraform`. It is a separate program that talks to OpenPrintHQ over
HTTP and shares no code with it, so the app's AGPL does not reach it. There is
no LICENSE file: the default is all rights reserved, which is the right default
for a private repo and is a decision to revisit deliberately if this is ever
published as source.

Note that Web Store distribution ships readable JavaScript either way. Keeping
the repo private buys control over issues, forks and contribution, not secrecy
of the code.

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

Requires the control-plane at `openprinthq` commit adding `/api/pub/v1/ingest/*`
and the Settings access-key UI.

## Install for development

1. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**,
   and select this directory.
2. Open **Details** and turn on **Allow access to file URLs**.
3. In OpenPrintHQ, go to Settings, Browser extension and scripts, and create a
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
manifest.json
icons/                  drawn here, not traced from anything
src/
  background.js         capture, upload, retry, cleanup
  options.html/.js/.css configuration
  popup.html/.js        the capture queue
  lib/
    match.js            which downloads to capture (pure)
    paths.js            file URLs, object keys (pure)
    queue.js            persisted retry queue
    config.js           defaults and the site catalog
    client.js           the ingest API
test/
```

## Known limits

- Only one extension wins Chrome's filename suggestion. A download manager
  extension installed alongside this one will conflict.
- The active tab is one of three signals the matcher uses, and it is best effort:
  switching tabs mid-click makes it wrong. The referrer and the asset URL cover
  most of what it misses.
- Firefox is not free. MV3 differs there on background scripts and the `browser.*`
  namespace. Add `webextension-polyfill` before porting rather than after.
- Web Store publishing needs a one-time developer account, and `downloads` plus a
  broad optional host permission will draw a manual review. The listing needs a
  justification per permission.

## Zen Browser and Firefox

One codebase, one manifest, no build step. `background` declares both
`service_worker` and `scripts`: Chrome 121+ ignores `scripts` when a service
worker is present, and Firefox only supports `scripts`.

**Loading it in Zen:** `about:debugging` -> This Firefox -> Load Temporary
Add-on -> pick `manifest.json`. Zen is a Firefox fork, so it uses Firefox's
add-on machinery. A temporary add-on is removed when the browser closes;
permanent installation needs a signed build from addons.mozilla.org.

**One behaviour genuinely differs, and it is not a bug.** Firefox has never
implemented `downloads.onDeterminingFilename`, so on Zen the extension cannot
redirect a captured file into its own folder. The file lands wherever the
browser was going to put it and is read back from there. The upload is
identical.

The consequence is that "delete the local copy after upload" does nothing on
Zen. On Chrome that setting deletes a file the extension itself placed in
`Downloads/OpenPrintHQ`. On Zen the file is in the user's own Downloads folder,
and an extension deleting a file it did not create is not what anyone meant to
switch on.
