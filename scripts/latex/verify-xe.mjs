// Run the shipped XeTeX worker offline in a Web API context without a
// browser or TeX install. Usage: node verify-xe.mjs /path/to/runtime-xe
// (Node 20+). Checks Chinese compilation (Founder ShuSong/Hei), Latin Modern
// Math at normal weight, core-only initial fetch, on-demand packs, and that
// a missing package is rejected without network access.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';

const site = process.argv[2];
if (!site) throw new Error('Supply the directory containing worker.js');
const root = 'https://local.invalid/coffee-and-infinity/latex/runtime-xe/';
const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const assets = new Map();
for (const name of ['worker.js', 'swiftlatexxetex.js', 'swiftlatexdvipdfm.js', 'chunks.json']) {
  assets.set(root + name, readFileSync(join(site, name)));
}

const manifest = JSON.parse(assets.get(root + 'chunks.json').toString());
for (const [name, digest] of Object.entries({
  'swiftlatexxetex.js': '238181805c9d8ffbb231d2ba09323145d485cf85847fc34b8c2168e7b886adb3',
  'swiftlatexdvipdfm.js': '80d0620536e0a13afaf7ddcf0ccc00c758a6735313a4e962b3a5c8779058ac40',
})) {
  assert.equal(sha256(assets.get(root + name)), digest, name);
}
for (const [name, digest] of Object.entries({
  'swiftlatexxetex.wasm': 'dd7f4f8fe8b07b64c058683edd0298afa1998cfae461cab71bd2571e27ffb673',
  'swiftlatexdvipdfm.wasm': '1bf8c0d424c87c1548d9d22d29251aa3308506fa6acc29d4f08dcd77ccc1f9b1',
})) {
  const entry = manifest.wasm[name];
  assert.ok(entry, 'missing wasm manifest entry ' + name);
  const gz = readFileSync(join(site, entry.file));
  assert.equal(gz.length, entry.size, entry.file);
  assert.equal(sha256(gz), entry.sha256, entry.file);
  const raw = gunzipSync(gz);
  assert.equal(raw.length, entry.rawSize, name + ' rawSize');
  assert.equal(sha256(raw), digest, name + ' rawSha256');
  assets.set(root + entry.file, gz);
}
for (const [label, entry] of [['core', manifest.core], ...Object.entries(manifest.packs)]) {
  const bytes = readFileSync(join(site, entry.file));
  assert.equal(bytes.length, entry.size, label + ' size');
  assert.equal(sha256(bytes), entry.sha256, label + ' sha256');
  assets.set(root + entry.file, bytes);
}

function runWorker(engine, messages, { packs = [], seed = null, fetched = [] } = {}) {
  return new Promise((resolve, reject) => {
    const qs = new URLSearchParams({ engine });
    if (seed && seed !== 'capture') qs.set('seed', '1');
    else if (packs.length) qs.set('packs', packs.join(','));
    const context = {
      importScripts(name) {
        runInNewContext(assets.get(root + name).toString(), context);
      },
      location: { href: root + 'worker.js?' + qs.toString(), search: '?' + qs.toString() },
      async fetch(url) {
        const href = new URL(url, root).href.split('?')[0];
        assert.ok(assets.has(href), 'Unexpected request to ' + href);
        fetched.push(href.split('/').pop());
        return new Response(assets.get(href), {
          headers: { 'Content-Type': href.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' }
        });
      },
      TextDecoder, TextEncoder, Response, DecompressionStream, URLSearchParams, atob, Blob,
      setTimeout, clearTimeout, performance,
      postMessage(msg) {
        if (msg.cmd === 'cache') {
          if (seed === 'capture') cacheHolder.value = msg;
          return;
        }
        if (msg.cmd === 'compile') return resolve(seed === 'capture' ? { ...msg, cache: cacheHolder.value } : msg);
        if (msg.result === 'failed' && !msg.cmd) return reject(new Error(msg.log));
        if (!msg.cmd) setImmediate(() => {
          for (const message of messages) context.onmessage({ data: message });
        });
      }
    };
    const cacheHolder = { value: null };
    context.self = context;
    runInNewContext(assets.get(root + 'worker.js').toString(), context);
    if (seed && seed !== 'capture') {
      const copy = {};
      for (const [k, v] of Object.entries(seed.buffers)) copy[k] = v.slice();
      setImmediate(() => context.onmessage({ data: { cmd: 'seed', manifest: seed.manifest, buffers: copy } }));
    }
  });
}

async function compileXe(src, packs = []) {
  const fetched = [];
  const xe = await runWorker('xetex', [
    { cmd: 'writefile', url: 'main.tex', src },
    { cmd: 'compilelatex' }
  ], { packs, seed: 'capture', fetched });
  if (xe.result !== 'ok') return { ...xe, fetched };
  const dv = await runWorker('dvipdfm', [
    { cmd: 'writefile', url: 'main.xdv', src: new Uint8Array(xe.pdf) },
    { cmd: 'setmainfile', url: 'main.xdv' },
    { cmd: 'compilepdf' }
  ], { seed: xe.cache, fetched });
  return { ...dv, fetched };
}

// 1. Core-only Chinese + math document (mirrors editor.js prepareXe).
const chinese = String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[UTF8,fontset=none]{ctex}
\usepackage[margin=23mm]{geometry}
\usepackage{amsmath,amssymb,amsthm,mathtools,xcolor,enumitem,booktabs}
\usepackage{unicode-math}
\setmathfont{latinmodern-math.otf}
\setCJKmainfont{FZSSJW.TTF}[BoldFont=FZHTJW.TTF,ItalicFont=FZSSJW.TTF]
\setCJKsansfont{FZHTJW.TTF}[BoldFont=FZHTJW.TTF]
\setCJKmonofont{FZHTJW.TTF}
\setCJKfamilyfont{zhsong}{FZSSJW.TTF}[BoldFont=FZHTJW.TTF]
\setCJKfamilyfont{zhhei}{FZHTJW.TTF}
\providecommand{\songti}{\CJKfamily{zhsong}}
\providecommand{\heiti}{\CJKfamily{zhhei}}
\begin{document}
\section*{问题}
设 $A,B$ 为复方阵，满足 $A^2B=A$，证明 $A^2B=ABA$。
算子 $\sin x$、$\lim_{n\to\infty}\frac1n=0$，数字 $0123456789$，字母 $abcXYZ$。
\begin{align*}
\sum_{k=1}^n\frac{1}{k(k+1)}&=1-\frac{1}{n+1}.
\end{align*}
\textbf{粗体中文}与\textit{斜体中文}，\textsf{黑体中文}，\heiti 黑体，\songti 书宋。
\textit{English italic}, \textbf{English bold}, \textbf{\textit{Bold Italic}}, \textsf{Sans}, \texttt{Mono}. 证毕。
\end{document}`;
const result = await compileXe(chinese);
assert.equal(result.result, 'ok', result.log);
assert.deepEqual(
  result.fetched.filter(f => f.startsWith('texlive-xe-')),
  ['texlive-xe-core.bin'],
  'Core Chinese doc should fetch only core pack once: ' + JSON.stringify(result.fetched)
);
const bytes = Buffer.from(new Uint8Array(result.pdf));
assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
assert.ok(bytes.subarray(-16).includes('%%EOF'));
assert.ok(bytes.includes('FZSSJW'), 'Founder ShuSong not embedded');
assert.ok(bytes.includes('FZHTJW'), 'Founder Hei not embedded');
assert.ok(!bytes.includes('Adobe-GB1') && !bytes.includes('/Ordering(GB1)'),
  'CID-keyed Adobe-GB1 font embedded');
assert.ok((bytes.toString('latin1').match(/\/ToUnicode/g) || []).length >= 4,
  'missing ToUnicode maps');
assert.ok(bytes.includes('LatinModernMath-Regular'), 'Latin Modern Math not embedded');
assert.ok(!/LatinModernMath-Bold|CMMI.*[Bb]old|Math-Bold/.test(bytes.toString('latin1')),
  'bold math font embedded');
console.log('Chinese XeLaTeX PDF verified (core-only),', bytes.length, 'bytes, fetched:', result.fetched.join(', '));

const editor = readFileSync(join(site, '..', 'editor.js'), 'utf8');
assert.match(editor, /nativePreview/, 'native XeTeX preview missing');
assert.match(editor, /const pdfBytes = new Uint8Array\(data\.pdf\);[\s\S]*preview\(pdfBytes,job,xe\)/,
  'XeTeX flag not passed to preview');
console.log('Native XeTeX preview route verified');

// 2. Editor-prepared form of a user's Chinese document.
const userDoc = String.raw`\documentclass[12pt]{article}
\usepackage{amsmath,amssymb}
\usepackage[UTF8,fontset=none]{ctex}
\setCJKmainfont{FZSSJW.TTF}[BoldFont=FZHTJW.TTF,ItalicFont=FZSSJW.TTF]
\setCJKsansfont{FZHTJW.TTF}[BoldFont=FZHTJW.TTF]
\setCJKmonofont{FZHTJW.TTF}
\setCJKfamilyfont{zhsong}{FZSSJW.TTF}[BoldFont=FZHTJW.TTF]
\setCJKfamilyfont{zhhei}{FZHTJW.TTF}
\setCJKfamilyfont{zhkai}{FZSSJW.TTF}
\setCJKfamilyfont{zhfs}{FZHTJW.TTF}
\providecommand{\songti}{\CJKfamily{zhsong}}
\providecommand{\heiti}{\CJKfamily{zhhei}}
\providecommand{\kaishu}{\CJKfamily{zhkai}}
\providecommand{\fangsong}{\CJKfamily{zhfs}}
\usepackage{unicode-math}
\setmathfont{latinmodern-math.otf}
\begin{document}
\section*{问题}
设 $A,B$ 为复方阵，满足 $A^2B=A$。证明 $A^2B=ABA$。
\section*{解答}
由 $A=A^2B$ 得 $\operatorname{im}A\subseteq\operatorname{im}A^2\subseteq\operatorname{im}A$，故 $\operatorname{rank}A^2=\operatorname{rank}A$。证毕。
\end{document}`;
const userResult = await compileXe(userDoc);
assert.equal(userResult.result, 'ok', userResult.log);
assert.deepEqual(
  userResult.fetched.filter(f => f.startsWith('texlive-xe-')),
  ['texlive-xe-core.bin'],
  'User Chinese doc should fetch only core pack once'
);
const userBytes = Buffer.from(new Uint8Array(userResult.pdf));
assert.ok(userBytes.includes('FZSSJW--GB1-0'), 'user doc: Founder ShuSong not embedded');
assert.ok(!userBytes.includes('/Ordering(GB1)'), 'user doc: Adobe-GB1 embedded');
assert.ok(userBytes.includes('LatinModernMath-Regular'), 'user doc: math font missing');
console.log('Editor-prepared Chinese document verified,', userBytes.length, 'bytes');

// 3. On-demand pack detection: missing tikz without preload reports neededPacks=['tikz'], succeeds with tikz.
const tikzDoc = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}\begin{tikzpicture}\draw (0,0)--(1,1);\end{tikzpicture}\end{document}`;
const tikzMiss = await compileXe(tikzDoc);
assert.equal(tikzMiss.result, 'failed');
assert.ok(tikzMiss.neededPacks?.includes('tikz'), 'Expected neededPacks to include tikz: ' + JSON.stringify(tikzMiss.neededPacks));
const tikzOk = await compileXe(tikzDoc, ['tikz']);
assert.equal(tikzOk.result, 'ok', tikzOk.log);
console.log('On-demand tikz pack verified,', tikzOk.pdf.byteLength, 'bytes');

// 4. On-demand macros pack (listings + siunitx).
const macroDoc = String.raw`\documentclass{article}
\usepackage{listings,siunitx}
\begin{document}\qty{9.8}{m/s^2}
\begin{lstlisting}
x = 1
\end{lstlisting}
\end{document}`;
const macroNeedsFonts = await compileXe(macroDoc, ['macros']);
assert.equal(macroNeedsFonts.result, 'failed');
assert.ok(macroNeedsFonts.neededPacks?.includes('fonts'), 'Expected dvipdfm neededPacks to include fonts: ' + JSON.stringify(macroNeedsFonts.neededPacks));
const macroOk = await compileXe(macroDoc, ['macros', 'fonts']);
assert.equal(macroOk.result, 'ok', macroOk.log);
console.log('On-demand macros + fonts fallback verified,', macroOk.pdf.byteLength, 'bytes');

const macroUniOk = await compileXe(String.raw`\documentclass{article}
\usepackage{listings,siunitx,unicode-math}
\setmathfont{latinmodern-math.otf}
\begin{document}\qty{9.8}{m/s^2}
\begin{lstlisting}
x = 1
\end{lstlisting}
\end{document}`, ['macros']);
assert.equal(macroUniOk.result, 'ok', macroUniOk.log);
console.log('On-demand macros pack (with unicode-math) verified,', macroUniOk.pdf.byteLength, 'bytes');

// 5. On-demand fonts pack (stmaryrd) and tcolorbox (tikz).
const tcbDoc = String.raw`\documentclass{article}
\usepackage{tcolorbox}
\begin{document}\begin{tcolorbox}Box\end{tcolorbox}\end{document}`;
const tcbOk = await compileXe(tcbDoc, ['tikz']);
assert.equal(tcbOk.result, 'ok', tcbOk.log);
console.log('On-demand tcolorbox (tikz pack) verified,', tcbOk.pdf.byteLength, 'bytes');

const fontDoc = String.raw`\documentclass{article}
\usepackage{stmaryrd}
\begin{document}$\llbracket x \rrbracket$\end{document}`;
const fontOk = await compileXe(fontDoc, ['fonts']);
assert.equal(fontOk.result, 'ok', fontOk.log);
console.log('On-demand fonts pack verified,', fontOk.pdf.byteLength, 'bytes');

// 5. Missing package not in any pack is rejected offline with empty neededPacks.
const missing = await compileXe(String.raw`\documentclass{article}
\usepackage{NotInstalledHere}
\begin{document}Test\end{document}`);
assert.equal(missing.result, 'failed');
assert.match(missing.log, /NotInstalledHere\.sty/);
assert.ok(!missing.pdf);
assert.ok(!missing.neededPacks?.length);
console.log('Missing package correctly rejected offline');
