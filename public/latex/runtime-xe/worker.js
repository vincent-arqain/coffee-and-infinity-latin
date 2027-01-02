// SPDX-License-Identifier: AGPL-3.0-only
// SwiftLaTeX v20022022 XeTeX and xdvipdfmx run unmodified. This worker is
// only fetched for documents that need XeTeX (Chinese text or ctex/xeCJK/
// fontspec/unicode-math); English documents keep using ../runtime/.
// TeX's synchronous file lookups must never become network requests.
// Assets are stored directly as gzip-compressed binaries (see chunks.json):
// a compact core archive is loaded once per compile and passed to dvipdfm via
// seed message, while optional packs (tikz, macros, fonts) load on demand.
'use strict';

const nativeFetch = self.fetch.bind(self);
const VERSION = '6';
const params = new URLSearchParams(self.location.search);
const engine = params.get('engine');
const wantSeed = params.get('seed') === '1';
const initialPacks = (params.get('packs') || '').split(',').filter(Boolean);

let seedResolver;
const seedPromise = wantSeed ? new Promise(resolve => { seedResolver = resolve; }) : Promise.resolve(null);
self.onmessage = event => {
  if (event.data && event.data.cmd === 'seed' && seedResolver) {
    const resolve = seedResolver;
    seedResolver = null;
    resolve(event.data);
  }
};

async function fetchBinary(file) {
  const response = await nativeFetch(file + '?v=' + VERSION);
  if (!response.ok) throw new Error('无法读取 ' + file + '，HTTP ' + response.status);
  return new Uint8Array(await response.arrayBuffer());
}

async function ungzip(buf, layers) {
  let stream = new Blob([buf]).stream();
  for (let i = 0; i < layers; i++) {
    stream = stream.pipeThrough(new DecompressionStream('gzip'));
  }
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function addArchive(bytes, files) {
  const marker = bytes.indexOf(10);
  const index = JSON.parse(new TextDecoder().decode(bytes.subarray(0, marker)));
  let offset = marker + 1;
  for (const [name, size] of index) {
    files.set(name, bytes.subarray(offset, offset + size));
    offset += size;
  }
  if (offset !== bytes.length) throw new Error('TeX 宏包不完整');
}

async function start() {
  const seed = await seedPromise;
  let manifest = seed && seed.manifest;
  if (!manifest) {
    const response = await nativeFetch('chunks.json?v=' + VERSION);
    if (!response.ok) throw new Error('无法读取资源清单，HTTP ' + response.status);
    manifest = await response.json();
  }

  const wasmName = engine === 'dvipdfm' ? 'swiftlatexdvipdfm.wasm' : 'swiftlatexxetex.wasm';
  const wasmEntry = manifest.wasm[wasmName];
  if (!wasmEntry) throw new Error('资源清单缺少 ' + wasmName);
  // Start downloading the engine wasm in parallel with the TeX archives.
  const wasmPromise = fetchBinary(wasmEntry.file).then(gz => ungzip(gz, wasmEntry.gzip || 1));
  wasmPromise.catch(() => {});

  const buffers = Object.assign({}, seed && seed.buffers);
  const toLoad = new Set(['core']);
  for (const name of initialPacks) {
    if (manifest.packs && manifest.packs[name]) toLoad.add(name);
  }
  for (const name of Object.keys(buffers)) {
    if (name === 'core' || (manifest.packs && manifest.packs[name])) toLoad.add(name);
  }

  await Promise.all([...toLoad].map(async name => {
    if (buffers[name]) return;
    const entry = name === 'core' ? manifest.core : manifest.packs[name];
    buffers[name] = await fetchBinary(entry.file);
  }));

  const files = new Map();
  const loadedPacks = new Set();
  for (const name of toLoad) {
    const entry = name === 'core' ? manifest.core : manifest.packs[name];
    addArchive(await ungzip(buffers[name], entry.gzip || 1), files);
    if (name !== 'core') loadedPacks.add(name);
  }
  if (!files.has('swiftlatexxetex.fmt')) {
    throw new Error('TeX 宏包不完整');
  }

  const rawPost = self.postMessage.bind(self);
  if (!wantSeed) {
    // Hand compressed archive buffers back to editor.js so the dvipdfm worker
    // (or a retry with an extra pack) reuses them without another download.
    const cacheBuffers = {};
    const transfer = [];
    for (const [name, buf] of Object.entries(buffers)) {
      cacheBuffers[name] = buf;
      if (buf && buf.buffer && !transfer.includes(buf.buffer)) transfer.push(buf.buffer);
    }
    rawPost({ cmd: 'cache', manifest, buffers: cacheBuffers }, transfer);
  }

  const fileToPack = new Map();
  if (manifest.packs) {
    for (const [packName, entry] of Object.entries(manifest.packs)) {
      for (const fileName of entry.files || []) fileToPack.set(fileName, packName);
    }
  }
  const missingPacks = new Set();
  function recordMissing(rawName) {
    if (!rawName) return;
    for (const cand of [
      rawName,
      rawName + '.tfm', rawName + '.tex', rawName + '.sty',
      rawName + '.cls', rawName + '.def', rawName + '.otf',
      rawName + '.ttf', rawName + '.pfb', rawName + '.cfg',
    ]) {
      const pack = fileToPack.get(cand);
      if (pack && !loadedPacks.has(pack)) {
        missingPacks.add(pack);
        return;
      }
    }
  }

  self.postMessage = msg => {
    if (msg && msg.cmd === 'compile' && msg.result !== 'ok' && missingPacks.size) {
      return rawPost(Object.assign({}, msg, { neededPacks: [...missingPacks] }));
    }
    return rawPost(msg);
  };

  // SwiftLaTeX's kpathsea adapter asks for font metrics without ".tfm"
  // and for OpenType fonts without ".otf"; it expects "fileid" for hits
  // and caches misses on status 301.
  self.XMLHttpRequest = class {
    open(_method, url) {
      const name = url.split('/').pop();
      this.rawName = name;
      this.name = url.includes('/3/') && !name.endsWith('.tfm') ? name + '.tfm' : name;
      if (!files.has(this.name) && files.has(name + '.tex')) this.name = name + '.tex';
      if (!files.has(this.name) && files.has(name + '.otf')) this.name = name + '.otf';
      if (!files.has(this.name) && files.has(name + '.ttf')) this.name = name + '.ttf';
    }
    send() {
      this.response = files.get(this.name);
      if (!this.response) recordMissing(this.rawName);
      this.status = this.response ? 200 : 301;
    }
    getResponseHeader() { return this.name; }
  };

  // The Emscripten glue fetches its .wasm by name; serve the decompressed
  // bytes for that request and pass everything else through untouched.
  self.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.split('/').pop().split('?')[0] === wasmName) {
      return new Response(await wasmPromise, {
        headers: { 'Content-Type': 'application/wasm' }
      });
    }
    return nativeFetch(input, init);
  };
  importScripts(engine === 'dvipdfm' ? 'swiftlatexdvipdfm.js' : 'swiftlatexxetex.js');
  self.texlive_endpoint = 'mem:/';
}

start().catch(error => self.postMessage({ result: 'failed', log: String(error) }));
