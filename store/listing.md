# Store listing text (Chrome, Edge and Firefox)

**Name:** OpenPrintHQ Download Capture

**Summary (132 characters at most):**
Send model downloads from the sites you choose straight into your OpenPrintHQ Files tab.

**Category:** Productivity (Chrome, Edge); Other (Firefox)

**Description:**

Download a 3D model the way you always do, and it is in your OpenPrintHQ too. OpenPrintHQ is the self-hosted software
that runs a 3D print farm; this add-on puts your downloads into its Files tab, ready to slice and print.

- You choose the sites. None is on until you turn it on, and downloads from anywhere else are left alone.
- Only model files: STL, 3MF, STEP, OBJ, G-code and zip, up to a size you set.
- Your hub can't be reached? The file waits and is sent when it can.
- Keep the browser's own copy, or have it removed after your hub confirmed the file.
- Talks only to the hub address you enter, with a key you make on your hub. No analytics, no tracking.

You need your own OpenPrintHQ and an access key from it (Settings, Integrations, Browser extension).
In Chrome and Edge, also turn on **Allow access to file URLs** on the add-on's details page: the add-on reads the finished
download from your disk.

Free and open source under the AGPL-3.0 or later.

**Single purpose (Chrome):** Copy model files the user downloads from sites they chose into their own OpenPrintHQ.

**Why each permission (Chrome, Edge):**
- downloads: sees when a download from a chosen site finishes, and puts it in the `OpenPrintHQ` folder.
- storage: keeps the hub address, the access key, the settings and the list of files that wait.
- alarms: tries a waiting file again later.
- notifications: says that a file arrived in the hub, or why it didn't.
- tabs: knows which site a download was started from.
- scripting: on a chosen site, reads what the page says about the model (title, designer, license), which goes with the file.
- file:///*: reads the finished download back from disk. It reads only files in the add-on's own `OpenPrintHQ` folder.
- Optional access to sites: asked for one site at a time, when the user turns that site on, and for the hub's address.
- Remote code: none. All code is in the package.

**Why each permission (Firefox):** webRequest, webRequestBlocking and webRequestFilterResponse copy a chosen site's download
while the browser receives it, so nothing is read from disk. The others are as above. Turning a site on
asks for access to all sites there, because model sites serve their downloads from changing addresses and Firefox shows an
add-on only the addresses it may access. Downloads that no chosen site matches are left alone.

**Data use (Chrome):** Collects "Website content": the model files the user downloads from the chosen sites, their names, the
address of the page they came from and what that page says about the model. They go only to the user's own hub or its
file storage. Not sold, not used for anything else, not passed on.

**Firefox data collection:** `websiteContent` and `browsingActivity` (the page's address), required, in the manifest.

**Homepage and support:** https://openprinthq.com/support

**Privacy policy:** https://openprinthq.com/privacy (it has a part for the browser add-ons)

**Source:** https://github.com/norjms/openprinthq-browser-extension (private today: a reviewer and the AGPL notice need it
public, or a source package with each version)

**Pictures** (1280 x 800): `node build.mjs && node test/screenshots.mjs store/screenshots`. **Icon:** `icons/icon128.png`.

## Packages

`node build.mjs`, then zip the inside of `dist/chrome` for Chrome and Edge, and of `dist/firefox` for Firefox.
