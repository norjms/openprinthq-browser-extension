// OpenPrintHQ browser extension -- build.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// Two engines, two manifests, two artifacts. Chrome MV3 refuses
// webRequestBlocking outright and Firefox has no downloads.onDeterminingFilename,
// so a single manifest cannot serve both and the earlier claim that it could
// was wrong.
//
// There is deliberately no manifest.json in the repo root. It would have to be
// one engine's file wearing a neutral name, and its failure mode is loading the
// Chrome build into Zen: an install that looks entirely healthy and captures
// nothing. That is the exact bug this build exists to make impossible, so the
// artifact that permits it does not exist. Load dist/chrome or dist/firefox.

import { cp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, 'dist');

const TARGETS = [
  { name: 'chrome', manifest: 'manifest.chrome.json' },
  { name: 'firefox', manifest: 'manifest.firefox.json' }
];

await rm(out, { recursive: true, force: true });

for (const t of TARGETS) {
  const dir = join(out, t.name);
  await mkdir(dir, { recursive: true });
  await cp(join(root, 'src'), join(dir, 'src'), { recursive: true });
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) await cp(join(root, f), join(dir, f));
  await cp(join(root, 'icons'), join(dir, 'icons'), { recursive: true });

  const manifest = JSON.parse(await readFile(join(root, t.manifest), 'utf8'));
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  // Both background entry points are copied into both builds. Only the one the
  // manifest names is ever loaded, and pruning the other buys nothing but a
  // chance to prune the wrong one.
  console.log(t.name + ': dist/' + t.name + ', background ' +
    (manifest.background.service_worker || manifest.background.scripts[0]));
}
