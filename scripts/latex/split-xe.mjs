// SPDX-License-Identifier: AGPL-3.0-only
// Losslessly un-base64s public/latex/runtime-xe/ and splits texlive-xe.bin into
// a compact core pack (loaded once on first Chinese/XeLaTeX compile) plus
// on-demand packs (tikz, macros, fonts) fetched only when referenced.
// Usage: node scripts/latex/split-xe.mjs public/latex/runtime-xe
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const dir = process.argv[2] || 'public/latex/runtime-xe';
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const ENGINE_DIGESTS = {
  'swiftlatexxetex.js': '238181805c9d8ffbb231d2ba09323145d485cf85847fc34b8c2168e7b886adb3',
  'swiftlatexxetex.wasm': 'dd7f4f8fe8b07b64c058683edd0298afa1998cfae461cab71bd2571e27ffb673',
  'swiftlatexdvipdfm.js': '80d0620536e0a13afaf7ddcf0ccc00c758a6735313a4e962b3a5c8779058ac40',
  'swiftlatexdvipdfm.wasm': '1bf8c0d424c87c1548d9d22d29251aa3308506fa6acc29d4f08dcd77ccc1f9b1',
};

const CORE_LM = new Set([
  'latinmodern-math.otf',
  'lmroman10-regular.otf', 'lmroman10-bold.otf', 'lmroman10-italic.otf', 'lmroman10-bolditalic.otf',
  'lmroman12-regular.otf', 'lmroman12-bold.otf', 'lmroman12-italic.otf',
  'lmroman17-regular.otf',
  'lmroman9-regular.otf', 'lmroman9-bold.otf', 'lmroman9-italic.otf',
  'lmroman8-regular.otf', 'lmroman8-bold.otf', 'lmroman8-italic.otf',
  'lmroman7-regular.otf', 'lmroman7-bold.otf', 'lmroman7-italic.otf',
  'lmroman6-regular.otf', 'lmroman6-bold.otf',
  'lmroman5-regular.otf', 'lmroman5-bold.otf',
  'lmsans10-regular.otf', 'lmsans10-bold.otf',
  'lmsans12-regular.otf', 'lmsans17-regular.otf', 'lmsans8-regular.otf', 'lmsans9-regular.otf',
  'lmmono10-regular.otf', 'lmmono12-regular.otf', 'lmmono9-regular.otf', 'lmmono8-regular.otf',
]);

function classify(name) {
  if (name.endsWith('.tfm')) return 'core';
  if (name.endsWith('.pfb') || name === 'cm-super-ts1.enc') return 'fonts';
  if (name.endsWith('.otf') && !CORE_LM.has(name)) return 'fonts';
  if (/^(pgf|tikz|tcolorbox|tcb)/.test(name)) return 'tikz';
  if (
    name === 'latexrelease.sty' ||
    /^(listings|lst|alg|siunitx)/.test(name) ||
    name === 'UniGB-UTF16-H' ||
    name === 'microtype-pdftex.def' ||
    name === 'microtype-luatex.def' ||
    name === 'microtype-show.sty' ||
    name === 'ctxdoc.cls' ||
    /^doc(?:-.*)?\.sty$/.test(name) ||
    /[-_](?:19|20)\d\d-\d\d-\d\d\.(sty|cls|def)$/.test(name)
  ) {
    return 'macros';
  }
  return 'core';
}

const oldManifest = JSON.parse(readFileSync(join(dir, 'chunks.json'), 'utf8'));
const decoded = {};
const toDelete = [];
for (const [name, entry] of Object.entries(oldManifest)) {
  if (!entry.chunks) throw new Error('Expected legacy base64 chunks.json format');
  const buf = Buffer.concat(entry.chunks.map(chunk => {
    toDelete.push(chunk);
    return Buffer.from(readFileSync(join(dir, chunk), 'utf8').trim(), 'base64');
  }));
  assert.equal(buf.length, entry.size, name);
  assert.equal(sha256(buf), entry.sha256, name);
  decoded[name] = buf;
}

for (const jsName of ['swiftlatexxetex.js', 'swiftlatexdvipdfm.js']) {
  assert.equal(sha256(readFileSync(join(dir, jsName))), ENGINE_DIGESTS[jsName], jsName);
}

const manifest = {
  version: 6,
  wasm: {},
  core: null,
  packs: {},
};

for (const wasmName of ['swiftlatexxetex.wasm', 'swiftlatexdvipdfm.wasm']) {
  const raw = decoded[wasmName];
  assert.equal(sha256(raw), ENGINE_DIGESTS[wasmName], wasmName);
  const gz = gzipSync(raw, { level: 9 });
  assert.equal(sha256(gunzipSync(gz)), ENGINE_DIGESTS[wasmName], wasmName + ' roundtrip');
  const outName = wasmName + '.gz';
  writeFileSync(join(dir, outName), gz);
  manifest.wasm[wasmName] = {
    file: outName,
    size: gz.length,
    sha256: sha256(gz),
    rawSize: raw.length,
    rawSha256: ENGINE_DIGESTS[wasmName],
    gzip: 1,
  };
  console.log(`${outName}: ${raw.length} raw -> ${gz.length} gz`);
}

const texRaw = gunzipSync(decoded['texlive-xe.bin']);
const marker = texRaw.indexOf(10);
const oldIndex = JSON.parse(texRaw.subarray(0, marker).toString());
const allFiles = new Map();
let offset = marker + 1;
for (const [name, size] of oldIndex) {
  allFiles.set(name, texRaw.subarray(offset, offset + size));
  offset += size;
}
assert.equal(offset, texRaw.length, 'texlive-xe.bin index length mismatch');

const buckets = { core: new Map(), tikz: new Map(), macros: new Map(), fonts: new Map() };
for (const [name, data] of allFiles) {
  buckets[classify(name)].set(name, data);
}

// Verify lossless partition of all files.
let totalFiles = 0;
for (const map of Object.values(buckets)) totalFiles += map.size;
assert.equal(totalFiles, allFiles.size, 'Partition file count mismatch');
assert.ok(buckets.core.has('swiftlatexxetex.fmt'), 'core missing swiftlatexxetex.fmt');
assert.ok(buckets.core.has('FZSSJW.TTF'), 'core missing FZSSJW.TTF');
assert.ok(buckets.core.has('FZHTJW.TTF'), 'core missing FZHTJW.TTF');
assert.ok(buckets.core.has('latinmodern-math.otf'), 'core missing latinmodern-math.otf');

function writePack(packName, fileMap, gzipLayers) {
  const names = [...fileMap.keys()].sort();
  const index = names.map(n => [n, fileMap.get(n).length]);
  const raw = Buffer.concat([Buffer.from(JSON.stringify(index) + '\n'), ...names.map(n => fileMap.get(n))]);
  let packed = gzipSync(raw, { level: 9 });
  if (gzipLayers === 2) {
    // swiftlatexxetex.fmt contains 11.8 MB of zeros whose deflate codes repeat
    // beyond gzip's 32 KB window; a second lossless gzip pass saves ~2.1 MB
    // on disk (matching what HTTP Content-Encoding: gzip already does in transit).
    packed = gzipSync(packed, { level: 9 });
  }
  let check = packed;
  for (let i = 0; i < gzipLayers; i++) check = gunzipSync(check);
  assert.ok(check.equals(raw), `${packName} roundtrip mismatch`);
  const outName = `texlive-xe-${packName}.bin`;
  writeFileSync(join(dir, outName), packed);
  console.log(`${outName}: ${names.length} files, ${raw.length} raw -> ${packed.length} packed (gzip x${gzipLayers})`);
  return {
    file: outName,
    size: packed.length,
    sha256: sha256(packed),
    rawSize: raw.length,
    gzip: gzipLayers,
    fileCount: names.length,
    ...(packName === 'core' ? {} : { files: names }),
  };
}

manifest.core = writePack('core', buckets.core, 2);
for (const packName of ['tikz', 'macros', 'fonts']) {
  manifest.packs[packName] = writePack(packName, buckets[packName], 1);
}

writeFileSync(join(dir, 'chunks.json'), JSON.stringify(manifest, null, 1) + '\n');

for (const chunk of toDelete) {
  unlinkSync(join(dir, chunk));
}
console.log(`Removed ${toDelete.length} legacy base64 chunk files.`);
