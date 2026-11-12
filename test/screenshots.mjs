// Screenshots of the popup and the options page, with sample data, for review and for the store listing.
//
//   node build.mjs && node test/screenshots.mjs <out dir>
//
// Needs the playwright package with Chromium. Not part of `npm test`: the built pages (dist/chrome) are served with
// a stand-in for the extension APIs (nothing is captured or uploaded) and shown the way a person sees them: the
// toolbar popup over a neutral model page inside a landscape browser frame, the options page in a browser tab. A view
// fails when a page scrolls, a box clips its content, a script throws, Manrope did not load, text uses a colour
// outside artisanhub-ui's text set, or the copy holds an em dash.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] || join(root, 'shots'));
const stage = join(root, '.shots-stage');
const PAGE = 'https://cults3d.com/en/3d-model/home/dragon-lamp';
const now = Date.now();

rmSync(stage, { recursive: true, force: true });
cpSync(join(root, 'dist', 'chrome'), join(stage, 'ext'), { recursive: true });
const rules = ['printables', 'makerworld', 'thangs', 'cults3d', 'myminifactory'].map((id) => ({ id, enabled: true }));
writeFileSync(join(stage, 'ext', 'src', 'stub.js'), `(function(){
  const q = new URLSearchParams(location.search);
  const state = q.get('state') || 'busy';
  const cfg = state === 'new' ? {} : { instanceUrl: 'https://farm.example.com', accessKey: 'ophqx_5c1e09d2xxxxxxxxxxxx',
    rules: ${JSON.stringify(rules)}.map((r) => Object.assign({ label: r.id, sitePatterns: [], assetPatterns: [], extensions: ['.3mf', '.stl', '.step', '.zip'], maxSizeMb: 200 }, r)),
    keepLocalCopy: true, maxSizeMb: 200, notify: true, debugLog: false };
  const status = state === 'new' ? { engine: 'Chrome engine (download, then read back from disk)', configured: false, rulesEnabled: 0 } : {
    engine: 'Chrome engine (download, then read back from disk)', configured: true, rulesEnabled: 5, instanceUrl: 'https://farm.example.com',
    recent: [{ name: 'dragon_lamp_preview.jpg', reason: 'not a model file type (.jpg)' }, { name: 'readme.pdf', reason: 'not a model file type (.pdf)' }],
    log: [{ at: ${now}, name: 'dragon_lamp_preview.jpg', reason: 'not a model file type (.jpg)' }] };
  const queue = state === 'new' ? [] : [
    { id: 'a', name: 'dragon_lamp_v2.zip', status: 'waiting', attempts: 0 },
    { id: 'b', name: 'vase_spiral_tall.stl', status: 'waiting', attempts: 2, error: 'OpenPrintHQ did not answer (offline); trying again in a minute.' },
    { id: 'c', name: 'enclosure_hinge.step', status: 'failed', attempts: 5, error: 'The instance refused the access key (401). Make a new key in Settings, Integrations, Browser extension.' }];
  const msg = async (m) => (m.type === 'queue' ? { queue } : m.type === 'status' ? { status } : {});
  globalThis.chrome = {
    runtime: { sendMessage: msg, openOptionsPage: () => {}, getManifest: () => ({ version: '0' }), onMessage: { addListener() {} } },
    storage: { local: { get: async () => cfg, set: async () => {} }, sync: { get: async () => cfg, set: async () => {} },
      onChanged: { addListener() {} } },
    permissions: { contains: async () => true, request: async () => true },
    extension: { isAllowedFileSchemeAccess: async () => state !== 'nofile' },
  };
})();`);
for (const page of ['popup.html', 'options.html']) {
  const f = join(stage, 'ext', 'src', page);
  writeFileSync(f, readFileSync(f, 'utf8').replace('<script type="module"', '<script src="stub.js"></script>\n  <script type="module"'));
}
writeFileSync(join(stage, 'model.html'), `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#eceef0}.w{display:grid;grid-template-columns:1.4fr 1fr;gap:28px;padding:28px 40px}
.b{background:#dfe2e6;border-radius:12px}.t{height:30px;width:70%;background:#c9ced4;border-radius:8px;margin-bottom:14px}
</style></head><body><div class="w"><div><div class="b" style="height:420px"></div><div style="display:flex;gap:10px;margin-top:12px">
<div class="b" style="flex:1;height:86px"></div><div class="b" style="flex:1;height:86px"></div><div class="b" style="flex:1;height:86px"></div></div></div>
<div><div class="t"></div><div class="t" style="width:40%"></div><div class="b" style="height:44px;margin:18px 0 12px"></div><div class="b" style="height:160px"></div></div></div></body></html>`);
const frame = (title, address, inner, popup) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:#d7dade;font:13px system-ui,sans-serif;color:#2a3138}
.win{position:absolute;inset:0;display:flex;flex-direction:column}
.tabs{height:38px;display:flex;align-items:flex-end;padding:0 10px;background:#cfd3d8}
.tab{height:30px;padding:0 14px;display:flex;align-items:center;border-radius:8px 8px 0 0;background:#f4f5f7;max-width:260px;white-space:nowrap;overflow:hidden}
.bar{height:44px;display:flex;align-items:center;gap:10px;padding:0 12px;background:#f4f5f7;border-bottom:1px solid #c9ced4}
.addr{flex:1;height:30px;border-radius:15px;background:#e4e7ea;display:flex;align-items:center;padding:0 14px;color:#3b444c}
.ext{width:30px;height:30px;border-radius:8px;display:grid;place-items:center;background:${popup ? '#d4dde4' : 'transparent'}}.ext img{width:18px;height:18px}
iframe{border:0;display:block}.page{flex:1;min-height:0}.page iframe{width:100%;height:100%}
.pop{position:absolute;right:12px;top:80px;width:420px;border-radius:12px;overflow:hidden;box-shadow:0 18px 50px rgba(0,0,0,.35)}
</style></head><body><div class="win"><div class="tabs"><div class="tab">${title}</div></div>
<div class="bar"><span>&#8592;</span><span>&#8594;</span><div class="addr">${address}</div><span class="ext"><img src="ext/icons/icon32.png" alt=""></span></div>
<div class="page"><iframe id="page" src="${inner}"></iframe></div>${popup ? `<iframe class="pop" id="pop" src="${popup}"></iframe>` : ''}</div></body></html>`;
const VIEWS = [
  { name: 'popup-queue', title: 'Dragon lamp v2', addr: PAGE, inner: 'model.html', popup: 'ext/src/popup.html' },
  { name: 'popup-not-set-up', title: 'Dragon lamp v2', addr: PAGE, inner: 'model.html', popup: 'ext/src/popup.html?state=new' },
  { name: 'options', title: 'OpenPrintHQ Download Capture', addr: 'OpenPrintHQ Download Capture', inner: 'ext/src/options.html' },
  { name: 'options-file-access', title: 'OpenPrintHQ Download Capture', addr: 'OpenPrintHQ Download Capture', inner: 'ext/src/options.html?state=nofile' },
];
for (const v of VIEWS) writeFileSync(join(stage, `${v.name}.html`), frame(v.title, v.addr, v.inner, v.popup));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = createServer((req, res) => {
  const f = join(stage, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f.startsWith(stage) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const TEXT = ['rgb(241, 246, 250)', 'rgba(236, 243, 248, 0.85)', 'rgba(236, 243, 248, 0.75)', 'rgb(191, 230, 255)', 'rgb(143, 211, 255)',
  'rgb(29, 42, 52)', 'rgb(255, 179, 138)', 'rgb(155, 226, 143)', 'rgb(168, 230, 176)', 'rgb(211, 245, 204)', 'rgb(255, 217, 196)',
  'rgb(255, 208, 208)', 'rgb(212, 239, 255)'];
const audit = (TEXTS) => {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollHeight > innerHeight + 1 || se.scrollWidth > innerWidth + 1) bad.push(`scrolls ${se.scrollWidth - innerWidth} x ${se.scrollHeight - innerHeight}`);
  for (const e of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(e);
    if (cs.display === 'none' || e.closest('[hidden]')) continue;
    if ((cs.overflowX === 'hidden' || cs.overflowY === 'hidden') && (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1)) bad.push('clipped ' + e.tagName + '.' + e.className);
    const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (own && !TEXTS.includes(cs.color)) bad.push(`colour ${cs.color} on "${e.textContent.trim().slice(0, 30)}"`);
  }
  if (document.body.innerText.includes('—')) bad.push('em dash');
  if (![...document.fonts].some((f) => f.family.replace(/"/g, '') === 'Manrope' && f.status === 'loaded')) bad.push('Manrope not loaded');
  return bad;
};

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
let failures = 0;
for (const v of VIEWS) {
  const [w, h] = [1280, 860];
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + `${v.name}.html`);
  await page.waitForTimeout(700);
  if (v.popup) {
    const ph = await page.frame({ url: /popup\.html/ }).evaluate(async () => { await document.fonts.ready; return document.documentElement.scrollHeight; });
    await page.evaluate((hh) => { document.getElementById('pop').style.height = hh + 'px'; }, ph);
    await page.waitForTimeout(200);
  }
  const problems = [...errors];
  for (const fr of page.frames().filter((f) => /ext\/src\/(popup|options)\.html/.test(f.url()))) {
    await fr.evaluate(() => document.fonts.ready);
    problems.push(...(await fr.evaluate(audit, TEXT)).map((p) => fr.url().split('/').pop().split('?')[0] + ': ' + p));
  }
  const file = `${v.name}-${w}x${h}.png`;
  await page.screenshot({ path: join(out, file) });
  console.log((problems.length ? 'FAIL ' : 'ok   ') + file + (problems.length ? '\n     ' + problems.slice(0, 8).join('\n     ') : ''));
  failures += problems.length ? 1 : 0;
  await page.close();
}
await browser.close();
server.close();
rmSync(stage, { recursive: true, force: true });
console.log(failures ? `${failures} view(s) failed` : 'all views pass');
process.exit(failures ? 1 : 0);
