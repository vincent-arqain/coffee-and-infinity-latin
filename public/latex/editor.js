// No source is read from the URL, posted to a server or stored between visits.
const el = id => document.getElementById('tex-' + id);
const source = el('source'), run = el('compile'), stop = el('stop');
const log = el('log'), status = el('status'), savePDF = el('download');
const output = el('output'), pages = el('pages');
let worker, timer, serial = 0, pdfTask, renderTask, pdf, pageNumber, lastSource;
const note = message => status.textContent = message;

function stopWorker() {
  clearTimeout(timer);
  worker?.terminate();
  worker = null;
  stop.hidden = true;
  run.hidden = false;
}

let nativePreview;
function resetPreview() {
  renderTask?.cancel();
  pdfTask?.destroy().catch(() => {});
  renderTask = pdfTask = pdf = null;
  pages.hidden = output.hidden = savePDF.hidden = true;
  if (nativePreview) {
    nativePreview.hidden = true;
    nativePreview.removeAttribute('src');
  }
  output.width = output.height = 1;
  if (savePDF.hasAttribute('href')) URL.revokeObjectURL(savePDF.href);
  savePDF.removeAttribute('href');
}

function previewFailed() {
  pages.hidden = output.hidden = true;
  note('PDF 已生成。当前浏览器无法显示预览，请下载后查看。');
}

async function display(n, job) {
  if (!pdf || n < 1 || n > pdf.numPages) return;
  pageNumber = n;
  el('prev').disabled = n === 1;
  el('next').disabled = n === pdf.numPages;
  el('number').textContent = n + ' / ' + pdf.numPages;
  try {
    const page = await pdf.getPage(n);
    if (job !== serial || pageNumber !== n) return;
    renderTask?.cancel();
    // A single bounded canvas avoids retaining an entire book on a phone.
    const base = page.getViewport({scale:1});
    const scale = Math.min(1600/base.width, 2300/base.height,
      Math.max(960, output.parentElement.clientWidth * devicePixelRatio) / base.width);
    const viewport = page.getViewport({scale});
    output.width = Math.ceil(viewport.width);
    output.height = Math.ceil(viewport.height);
    renderTask = page.render({canvas:output, viewport});
    await renderTask.promise;
    if (job !== serial || pageNumber !== n) return;
    output.hidden = false;
    output.setAttribute('aria-label','PDF 第 ' + n + ' 页，共 ' + pdf.numPages + ' 页');
    pages.hidden = pdf.numPages < 2;
    page.cleanup();
    note(source.value === lastSource ? '编译成功，共 ' + pdf.numPages + ' 页。' : '源码已修改，预览仍为上次编译结果。');
  } catch (error) {
    if (job === serial && error.name !== 'RenderingCancelledException') previewFailed();
  }
}

async function preview(bytes, job, xe) {
  savePDF.href = URL.createObjectURL(new Blob([bytes], {type:'application/pdf'}));
  savePDF.hidden = false;
  if (xe) {
    // Hand XeTeX PDFs to the browser's built-in PDF renderer. The
    // bundled Founder TrueType fonts embed as
    // Identity-H with ToUnicode ;
    // the native renderer draws them reliably on every platform.
    // English pdfLaTeX documents keep the PDF.js canvas preview.
    if (!nativePreview) {
      nativePreview = document.createElement('iframe');
      nativePreview.title = '编译后的 PDF 预览';
      nativePreview.style.cssText =
        'width:100%;height:min(85vh,1100px);border:2px solid #10136B;border-radius:12px;background:#fff';
      output.after(nativePreview);
    }
    pages.hidden = output.hidden = true;
    nativePreview.src = savePDF.href;
    nativePreview.hidden = false;
    note(source.value === lastSource ? '编译成功。' : '源码已修改，预览仍为上次编译结果。');
    return;
  }
  note('PDF 已生成，正在打开预览…');
  try {
    const viewer = await import('./pdfjs/pdf.min.mjs');
    if (job !== serial) return;
    viewer.GlobalWorkerOptions.workerSrc = new URL('./pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    // Draw embedded Computer Modern outlines even when downloadable fonts are blocked.
    pdfTask = viewer.getDocument({data:bytes,isEvalSupported:false,useWasm:false,disableFontFace:true});
    const doc = await pdfTask.promise;
    if (job !== serial) return;
    pdf = doc;
    await display(1,job);
  } catch {
    if (job === serial) previewFailed();
  }
}

// Documents with Chinese text or XeTeX-only packages (ctex, xeCJK,
// fontspec, unicode-math) compile with XeLaTeX in runtime-xe/, which is
// fetched only for those documents. Everything else keeps the original
// pdfLaTeX path in runtime/ unchanged.
const xeNeeded = src =>
  /[㐀-䶿一-鿿豈-﫿]/.test(src) ||
  /\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{(?:ctex|xeCJK|fontspec|unicode-math)\}/.test(src) ||
  /\\documentclass(?:\[[^\]]*\])?\{ctex/.test(src);

// The bundled Chinese fonts are Founder ShuSong (FZSSJW) and Founder Hei (FZHTJW, also used for bold)
// (regular) at normal weight; mathematics uses Latin Modern Math at normal
// weight. Point ctex at fontset=none and set those fonts explicitly,
// unless the document already sets its own CJK or math fonts. Injected
// lines go just before \begin{document}, so error line numbers after
// that point shift by the number of injected lines.
function prepareXe(src) {
  let out = src;
  const hasCtex = /\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{ctex\}/.test(out) ||
    /\\documentclass(?:\[[^\]]*\])?\{ctex/.test(out);
  if (/\\documentclass\[[^\]]*\]\{ctex/.test(out) && !/fontset\s*=/.test(out)) {
    out = out.replace(/\\documentclass\[([^\]]*)\](\{ctex)/, '\\documentclass[$1,fontset=none]$2');
  } else if (/\\documentclass\{ctex/.test(out)) {
    out = out.replace(/\\documentclass(\{ctex)/, '\\documentclass[fontset=none]$1');
  }
  if (/\\usepackage\[([^\]]*)\]\{ctex\}/.test(out) && !/fontset\s*=/.test(out)) {
    out = out.replace(/\\usepackage\[([^\]]*)\]\{ctex\}/, '\\usepackage[$1,fontset=none]{ctex}');
  } else if (/\\usepackage\{ctex\}/.test(out)) {
    out = out.replace(/\\usepackage\{ctex\}/, '\\usepackage[UTF8,fontset=none]{ctex}');
  }
  const setup = [];
  if (!hasCtex && !/\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{xeCJK\}/.test(out)) {
    setup.push('\\usepackage[UTF8,fontset=none]{ctex}');
  }
  if (!/\\setCJKmainfont/.test(out)) {
    setup.push(
      '\\setCJKmainfont{FZSSJW.TTF}[BoldFont=FZHTJW.TTF,ItalicFont=FZSSJW.TTF]',
      '\\setCJKsansfont{FZHTJW.TTF}[BoldFont=FZHTJW.TTF]',
      '\\setCJKmonofont{FZHTJW.TTF}',
      '\\setCJKfamilyfont{zhsong}{FZSSJW.TTF}[BoldFont=FZHTJW.TTF]',
      '\\setCJKfamilyfont{zhhei}{FZHTJW.TTF}',
      '\\setCJKfamilyfont{zhkai}{FZSSJW.TTF}',
      '\\setCJKfamilyfont{zhfs}{FZHTJW.TTF}',
      '\\providecommand{\\songti}{\\CJKfamily{zhsong}}',
      '\\providecommand{\\heiti}{\\CJKfamily{zhhei}}',
      '\\providecommand{\\kaishu}{\\CJKfamily{zhkai}}',
      '\\providecommand{\\fangsong}{\\CJKfamily{zhfs}}'
    );
  }
  if (!/unicode-math|\\setmathfont/.test(out)) {
    setup.push('\\usepackage{unicode-math}', '\\setmathfont{latinmodern-math.otf}');
  }
  if (!setup.length) return out;
  const at = out.indexOf('\\begin{document}');
  if (at < 0) return out;
  return out.slice(0, at) + setup.join('\n') + '\n' + out.slice(at);
}

function detectXePacks(src) {
  const packs = [];
  if (/\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{[^}]*(?:tikz|pgf|tcolorbox)[^}]*\}|\\begin\{(?:tikzpicture|axis|tcolorbox)\}/.test(src)) {
    packs.push('tikz');
  }
  if (/\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{[^}]*(?:listings|algorithm|algpseudocode|siunitx|latexrelease)[^}]*\}|\\documentclass(?:\[[^\]]*\])?\{ctxdoc\}/.test(src)) {
    packs.push('macros');
  }
  if (/\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{[^}]*(?:stmaryrd|dsfont|mathrsfs|euscript|wasysym|bbm|cm-super)[^}]*\}|\\(?:textsl|slshape|textsc|scshape|fontfamily)/.test(src)) {
    packs.push('fonts');
  }
  return packs;
}

function compile() {
  if (worker) return;
  if (!source.value.trim()) return note('请输入一份完整的 LaTeX 文档。');
  if (![window.WebAssembly,window.Worker,window.DecompressionStream].every(Boolean)) {
    return note('此浏览器缺少 WebAssembly、Worker 或 gzip 解压支持，请更新浏览器。');
  }
  const job = ++serial;
  resetPreview();
  lastSource = source.value;
  log.open = false;
  log.hidden = true;
  run.hidden = true;
  stop.hidden = false;
  const xe = xeNeeded(lastSource);
  const src = xe ? prepareXe(lastSource) : lastSource;
  let xeManifest = null, seedBuffers = null, xeXdv = null;
  const loadedPacks = new Set(xe ? detectXePacks(lastSource) : []);
  const retriedPacks = new Set();
  note(xe ? '正在加载中文编译所需的 XeLaTeX 引擎和字体，首次约 11.5 MB…' : '正在加载本机编译所需的引擎和宏包…');
  function finish(message) {
    xeManifest = seedBuffers = xeXdv = null;
    stopWorker();
    note(message);
  }
  function cloneSeed() {
    const buffers = {};
    const transfer = [];
    for (const [name, buf] of Object.entries(seedBuffers)) {
      const sliced = buf.slice();
      buffers[name] = sliced;
      transfer.push(sliced.buffer);
    }
    return { msg: { cmd: 'seed', manifest: xeManifest, buffers }, transfer };
  }
  async function ensurePacks(names) {
    for (const name of names) {
      if (seedBuffers[name]) continue;
      const entry = xeManifest?.packs?.[name];
      if (!entry) continue;
      const res = await fetch(new URL('./runtime-xe/' + entry.file + '?v=6', import.meta.url));
      if (!res.ok) throw new Error('无法读取扩展宏包 ' + name);
      seedBuffers[name] = new Uint8Array(await res.arrayBuffer());
    }
  }
  let onMessage;
  function launchXeWorker(nextStage, useSeed) {
    const qs = new URLSearchParams({ engine: nextStage === 'dvipdfm' ? 'dvipdfm' : 'xetex', v: '6' });
    if (useSeed) qs.set('seed', '1');
    else if (loadedPacks.size) qs.set('packs', [...loadedPacks].join(','));
    worker = new Worker(new URL('./runtime-xe/worker.js?' + qs.toString(), import.meta.url));
    worker.onerror = () => finish(nextStage === 'dvipdfm'
      ? 'PDF 转换引擎加载失败，请检查网络和设备可用内存后重试。'
      : '引擎加载失败，请检查网络和设备可用内存后重试。');
    if (nextStage === 'dvipdfm') {
      worker.onmessage = event => {
        if (event.data.cmd === 'cache') {
          xeManifest = event.data.manifest;
          seedBuffers = event.data.buffers;
          return;
        }
        if (event.data.result === 'ok' && !event.data.cmd) {
          worker.onmessage = onMessage;
          worker.postMessage({ cmd: 'writefile', url: 'main.xdv', src: new Uint8Array(xeXdv) });
          return;
        }
        onMessage(event);
      };
    } else {
      worker.onmessage = onMessage;
    }
    if (useSeed) {
      const { msg, transfer } = cloneSeed();
      worker.postMessage(msg, transfer);
    }
  }
  try {
    // Start each run in a fresh virtual filesystem. Abort loops by terminating it.
    let pass = 0, stage = 'tex', xeLog = '';
    onMessage = ({data}) => {
      if (serial !== job || !worker) return;
      if (data.cmd === 'cache') {
        xeManifest = data.manifest;
        seedBuffers = data.buffers;
        return;
      }
      if (data.result === 'ok' && !data.cmd) {
        clearTimeout(timer);
        timer = setTimeout(() => finish('编译超过 ' + (xe ? 60 : 30) + ' 秒，已停止。请检查循环或缩短文稿。'),xe ? 60000 : 30000);
        note('正在编译 main.tex…');
        worker.postMessage({cmd:'writefile',url:'main.tex',src});
        return;
      }
      if (data.result === 'ok' && data.cmd === 'writefile') {
        if (stage === 'dvipdfm') {
          worker.postMessage({cmd:'setmainfile',url:'main.xdv'});
          worker.postMessage({cmd:'compilepdf'});
          return;
        }
        pass++;
        worker.postMessage({cmd:'compilelatex'});
        return;
      }
      const text = String(data.log || '').split('Transcript written on main.log.')[0].trim();
      if (data.result === 'ok' && data.cmd === 'compile' && data.pdf) {
        if (pass === 1 && /Rerun to get cross-references right|There were undefined references/.test(text)) {
          pass++;
          worker.postMessage({cmd:'compilelatex'});
          return;
        }
        if (xe && stage === 'tex') {
          // XeTeX produces XDV; convert it to PDF in a second worker reusing cached archives.
          xeLog = text;
          stage = 'dvipdfm';
          xeXdv = data.pdf;
          worker.terminate();
          note('正在把排版结果转换为 PDF…');
          launchXeWorker('dvipdfm', Boolean(xeManifest && seedBuffers));
          return;
        }
        const pdfBytes = new Uint8Array(data.pdf);
        xeManifest = seedBuffers = xeXdv = null;
        stopWorker();
        log.querySelector('pre').textContent = xeLog || text;
        log.hidden = !(xeLog || text);
        void preview(pdfBytes,job,xe);
        return;
      }
      const toRetry = xe && xeManifest && seedBuffers && Array.isArray(data.neededPacks)
        ? data.neededPacks.filter(name => !retriedPacks.has(name) && xeManifest.packs?.[name])
        : [];
      if (toRetry.length) {
        for (const name of toRetry) { retriedPacks.add(name); loadedPacks.add(name); }
        worker.terminate();
        worker = null;
        note('正在按需加载扩展宏包或字体…');
        ensurePacks(toRetry).then(() => {
          if (serial !== job) return;
          pass = 0;
          clearTimeout(timer);
          timer = setTimeout(() => finish('加载超时，请检查网络后重试。'), 240000);
          launchXeWorker(stage, true);
        }).catch(() => {
          if (serial === job) finish('扩展宏包加载失败，请检查网络后重试。');
        });
        return;
      }
      const line = text.match(/^l\.(\d+)/m)?.[1];
      const first = text.match(/^!\s*(.+)$/m)?.[1];
      log.querySelector('pre').textContent = text;
      log.hidden = !text;
      log.open = Boolean(text);
      finish((line ? '第 ' + line + ' 行' : '') + '编译失败。' + (first || '请检查文稿、宏包和网络连接。'));
    };
    timer = setTimeout(() => finish('加载超时，请检查网络后重试。'),xe ? 240000 : 90000);
    if (xe) {
      launchXeWorker('tex', false);
    } else {
      worker = new Worker(new URL('./runtime/worker.js',import.meta.url));
      worker.onerror = () => finish('引擎加载失败，请检查网络和设备可用内存后重试。');
      worker.onmessage = onMessage;
    }
  } catch {
    finish('浏览器无法启动编译器，请检查站点权限。');
  }
}

run.addEventListener('click',compile);
stop.addEventListener('click',() => { ++serial; stopWorker(); note('已停止编译。'); });
el('prev').addEventListener('click',() => display(pageNumber-1,serial));
el('next').addEventListener('click',() => display(pageNumber+1,serial));
el('save').addEventListener('click',() => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([source.value],{type:'text/plain;charset=utf-8'}));
  link.download = 'main.tex';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),30000);
});
source.addEventListener('input',() => {
  if (!savePDF.hidden && source.value !== lastSource) note('源码已修改，请重新编译。');
});
source.addEventListener('keydown',event => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    compile();
  }
});
window.addEventListener('pagehide',() => {
  ++serial;
  stopWorker();
  resetPreview();
  note('点击编译生成 PDF。');
});
