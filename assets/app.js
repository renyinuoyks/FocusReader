/*
 * FocusReader V1.1 browser app.
 * Everything runs locally: EPUB via JSZip, PDF extraction via PDF.js,
 * PDF generation via pdf-lib + embedded Noto Sans CJK subsets.
 * The only network traffic is loading the open-source libraries and,
 * on first PDF export, the Chinese font files. Documents are never uploaded.
 */
(function () {
  'use strict';
  const C = window.FocusCore;
  const $ = (id) => document.getElementById(id);
  const PDFJS_VERSION = '4.10.38';
  const CDN = 'https://cdn.jsdelivr.net/npm';
  const FONT_URLS = {
    regular: `${CDN}/@fontpkg/noto-sans-cjk-sc@2.4.0/NotoSansCJKsc-Regular.otf`,
    bold: `${CDN}/@fontpkg/noto-sans-cjk-sc@2.4.0/NotoSansCJKsc-Bold.otf`,
  };

  const state = {
    doc: null,          // structured document {title, author, blocks, warnings, sourceType}
    epub: null,         // original EPUB parts for lossless EPUB->EPUB
    fileName: '',
    seedBump: 0,
    busy: false,
  };

  function opts() {
    const num = (id, d) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : d; };
    return {
      mode: $('mode').value,
      intervalMin: num('intervalMin', 3), intervalMax: num('intervalMax', 6),
      boldMin: num('boldMin', 1), boldMax: num('boldMax', 3),
      prefixRatio: num('prefixRatio', 40) / 100,
      seed: state.seedBump * 7919,
      paper: $('paper').value,
      fontSize: num('fontSize', 11), lineHeight: num('lineHeight', 1.7),
      marginMm: num('marginMm', 20),
      showPageMarkers: $('showPageMarkers').checked,
      indent: $('indent').checked,
    };
  }

  function setStatus(msg) { $('status').textContent = msg || ''; }
  function setProgress(frac) {
    const p = $('progress');
    if (frac == null) { p.hidden = true; return; }
    p.hidden = false; p.value = Math.min(1, Math.max(0, frac));
  }

  function showWarnings(warnings) {
    const box = $('warnings');
    const list = [...new Set((warnings || []).filter(Boolean))];
    if (!list.length) { box.hidden = true; box.innerHTML = ''; return; }
    // Collapse long per-page warning lists.
    const shown = list.slice(0, 12);
    if (list.length > 12) shown.push(`……另有 ${list.length - 12} 条类似提示（多为逐页扫描/提取提醒）。`);
    box.innerHTML = '<b>提取提示（未静默丢弃）</b><ul>' + shown.map((w) => `<li>${C.escapeXml(w)}</li>`).join('') + '</ul>';
    box.hidden = false;
  }

  function renderDocInfo() {
    const d = state.doc;
    if (!d) { $('docInfo').hidden = true; return; }
    const chars = d.blocks.reduce((n, b) => n + (b.text || '').length + (b.rows ? b.rows.flat().join('').length : 0), 0);
    const images = d.blocks.filter((b) => b.type === 'image').length;
    const tables = d.blocks.filter((b) => b.type === 'table').length;
    $('docInfo').innerHTML =
      `<b>${C.escapeXml(d.title || state.fileName)}</b>${d.author ? ' · ' + C.escapeXml(d.author) : ''}<br>` +
      `来源：${d.sourceType === 'pdf' ? `PDF（${d.pageCount || '?'} 页${d.twoColumnPages ? `，其中 ${d.twoColumnPages} 页识别为双栏` : ''}）` : 'EPUB'} · ` +
      `正文约 ${chars.toLocaleString()} 字 · ${d.blocks.length} 个内容块 · 图片 ${images} · 表格 ${tables}`;
    $('docInfo').hidden = false;
    $('exportBtn').disabled = false;
    updateExportLabel();
  }

  function updateExportLabel() {
    $('exportBtn').textContent = $('exportFormat').value === 'pdf' ? '转换并下载 PDF' : '转换并下载 EPUB';
  }

  function renderPreview() {
    const d = state.doc;
    const box = $('preview');
    if (!d) return;
    const o = opts();
    box.style.fontSize = o.fontSize + 'pt';
    box.style.lineHeight = o.lineHeight;
    const original = $('showOriginal').checked;
    const rng = C.makeRngForDoc(d, o);
    const LIMIT = 220;
    const blocks = d.blocks.slice(0, LIMIT);
    let html = blocks.map((b) => {
      if (original && b.text) {
        const t = C.escapeXml(b.text);
        if (b.type === 'heading') return `<h${Math.min(6, b.level || 2)}>${t}</h${Math.min(6, b.level || 2)}>`;
        if (b.type === 'footnote') return `<aside class="fr-footnote"><p>${t}</p></aside>`;
        return `<p>${t}</p>`;
      }
      return C.blockToXhtml(b, o, rng, (blk) => blk.src);
    }).join('\n');
    if (d.blocks.length > LIMIT) {
      html += `<p class="fr-pagemarker">— 预览仅显示前 ${LIMIT} 个内容块，导出包含全文 —</p>`;
    }
    box.innerHTML = html || '<p class="empty">没有可预览的正文。</p>';
  }

  /* ---------------- EPUB import ---------------- */

  const dirOf = (path) => path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  function resolvePath(baseDir, href) {
    const clean = decodeURIComponent((href || '').split('#')[0]);
    const parts = (baseDir + clean).split('/');
    const out = [];
    for (const p of parts) {
      if (p === '..') out.pop();
      else if (p && p !== '.') out.push(p);
    }
    return out.join('/');
  }
  const localName = (el) => (el.localName || el.tagName || '').toLowerCase();
  function childrenByLocal(el, name) {
    return [...el.getElementsByTagName('*')].filter((n) => localName(n) === name);
  }
  function textOf(el) {
    return (el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  async function blobToDataUrl(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
  }

  async function parseEpub(file) {
    const zip = await JSZip.loadAsync(file);
    const warnings = [];
    const names = Object.keys(zip.files);
    if (names.some((n) => /META-INF\/encryption\.xml$/i.test(n))) {
      warnings.push('该 EPUB 含有加密/DRM 标记，受保护的内容可能无法读取；本工具不破解 DRM。');
    }
    const containerFile = zip.file('META-INF/container.xml');
    if (!containerFile) throw new Error('不是有效的 EPUB：缺少 META-INF/container.xml。');
    const container = new DOMParser().parseFromString(await containerFile.async('text'), 'application/xml');
    const rootfile = childrenByLocal(container, 'rootfile')[0];
    const opfPath = rootfile && rootfile.getAttribute('full-path');
    if (!opfPath || !zip.file(opfPath)) throw new Error('不是有效的 EPUB：找不到 OPF 包文件。');
    const opfDir = dirOf(opfPath);
    const opf = new DOMParser().parseFromString(await zip.file(opfPath).async('text'), 'application/xml');

    const meta = (name) => {
      const el = childrenByLocal(opf, name)[0];
      return el ? textOf(el) : '';
    };
    const title = meta('title') || file.name.replace(/\.epub$/i, '');
    const author = meta('creator');
    const language = meta('language');
    if ([...opf.getElementsByTagName('meta')].some((m) =>
      (m.getAttribute('property') || '') === 'rendition:layout' && textOf(m) === 'pre-paginated')) {
      warnings.push('该 EPUB 为固定版式（pre-paginated），预览与 PDF 导出按流式文本重排，原始版式可能不同；导出 EPUB 时保留原文件结构。');
    }

    const manifest = new Map();
    for (const item of childrenByLocal(opf, 'item')) {
      manifest.set(item.getAttribute('id'), {
        href: item.getAttribute('href'),
        mediaType: item.getAttribute('media-type') || '',
        properties: item.getAttribute('properties') || '',
      });
    }
    const spine = childrenByLocal(opf, 'itemref')
      .map((r) => manifest.get(r.getAttribute('idref')))
      .filter(Boolean)
      .map((m) => ({ ...m, path: resolvePath(opfDir, m.href) }));

    const blocks = [];
    let imageCount = 0, imageFailures = 0;
    for (const item of spine) {
      const entry = zip.file(item.path);
      if (!entry) { warnings.push(`EPUB 章节文件缺失：${item.path}`); continue; }
      if (!/xhtml|html/.test(item.mediaType) && !/\.x?html?$/i.test(item.path)) continue;
      const docXml = new DOMParser().parseFromString(await entry.async('text'), 'application/xhtml+xml');
      const body = childrenByLocal(docXml, 'body')[0] || docXml.documentElement;
      const baseDir = dirOf(item.path);
      await walkEpubNode(body, blocks, { zip, baseDir, warnings,
        onImage: (ok) => { if (ok) imageCount++; else imageFailures++; } });
    }
    if (imageFailures) warnings.push(`有 ${imageFailures} 张 EPUB 图片未能读取，已跳过并在此提示。`);
    if (!blocks.some((b) => b.text)) warnings.push('EPUB 中没有提取到正文文字，请确认文件未加密。');

    return {
      doc: { title, author, language, blocks, warnings, sourceType: 'epub' },
      epub: { zip, opfPath, opfDir, spinePaths: spine.map((s) => s.path) },
    };
  }

  async function walkEpubNode(node, blocks, ctx) {
    for (const child of [...node.childNodes]) {
      if (child.nodeType !== 1) continue;
      const tag = localName(child);
      if (['script', 'style', 'nav'].includes(tag)) continue;
      if (/^h[1-6]$/.test(tag)) {
        const t = textOf(child);
        if (t) blocks.push({ type: 'heading', level: Number(tag[1]), text: t });
      } else if (tag === 'p' || tag === 'li' || tag === 'blockquote' || tag === 'pre') {
        const imgs = childrenByLocal(child, 'img');
        const t = textOf(child);
        if (t) blocks.push({ type: tag === 'li' ? 'listitem' : tag === 'blockquote' ? 'quote' : 'paragraph', text: t });
        for (const img of imgs) await pushEpubImage(img, blocks, ctx);
      } else if (tag === 'table') {
        const rows = childrenByLocal(child, 'tr').map((tr) =>
          [...tr.childNodes].filter((n) => n.nodeType === 1 && ['td', 'th'].includes(localName(n))).map(textOf));
        if (rows.length) blocks.push({ type: 'table', rows });
      } else if (tag === 'img' || tag === 'image') {
        await pushEpubImage(child, blocks, ctx);
      } else if (tag === 'aside' && /footnote|endnote/.test(child.getAttribute('epub:type') || child.getAttribute('class') || '')) {
        const t = textOf(child);
        if (t) blocks.push({ type: 'footnote', text: t });
      } else {
        await walkEpubNode(child, blocks, ctx);
      }
    }
  }

  async function pushEpubImage(img, blocks, ctx) {
    const src = img.getAttribute('src') || img.getAttribute('href') || img.getAttribute('xlink:href');
    if (!src || /^https?:/i.test(src)) { ctx.onImage(false); return; }
    const path = resolvePath(ctx.baseDir, src);
    const entry = ctx.zip.file(path);
    if (!entry) { ctx.onImage(false); return; }
    try {
      const blob = await entry.async('blob');
      const typed = new Blob([blob], { type: mimeForPath(path) });
      blocks.push({ type: 'image', src: await blobToDataUrl(typed), alt: img.getAttribute('alt') || '' });
      ctx.onImage(true);
    } catch (e) { ctx.onImage(false); }
  }

  function mimeForPath(path) {
    const ext = (path.split('.').pop() || '').toLowerCase();
    return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' }[ext] || 'application/octet-stream';
  }

  /* ---------------- PDF import (PDF.js) ---------------- */

  let pdfjsPromise = null;
  function loadPdfJs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import(`${CDN}/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`).then((pdfjs) => {
        pdfjs.GlobalWorkerOptions.workerSrc = `${CDN}/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs`;
        return pdfjs;
      });
    }
    return pdfjsPromise;
  }

  async function extractPageImages(pdfjs, page, viewport) {
    const images = [];
    let skippedMasks = 0;
    let opList;
    try { opList = await page.getOperatorList(); } catch (e) { return { images, skippedMasks, vectorOps: 0 }; }
    const OPS = pdfjs.OPS;
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const multiply = (m, n) => [
      m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
      m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
      m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
    ];
    let vectorOps = 0;
    const pending = [];
    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];
      if (fn === OPS.save) stack.push([...ctm]);
      else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.transform) ctm = multiply(args, ctm);
      else if (fn === OPS.constructPath) vectorOps++;
      else if (fn === OPS.paintImageMaskXObject || fn === OPS.paintImageMaskXObjectGroup) skippedMasks++;
      else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageXObjectRepeat) {
        const at = [...ctm];
        const job = (async () => {
          let img = null;
          if (fn === OPS.paintInlineImageXObject) img = args[0];
          else {
            img = await new Promise((res) => {
              try { page.objs.get(args[0], res); } catch (e) { res(null); }
              setTimeout(() => res(null), 4000);
            });
          }
          const dataUrl = img && imageDataToDataUrl(img);
          if (dataUrl) {
            images.push({
              dataUrl, y: at[5] + Math.abs(at[3]),
              width: Math.abs(at[0]), height: Math.abs(at[3]), alt: '',
            });
          } else skippedMasks++;
        })();
        pending.push(job);
      }
    }
    await Promise.all(pending);
    images.sort((a, b) => b.y - a.y);
    return { images, skippedMasks, vectorOps };
  }

  function imageDataToDataUrl(img) {
    try {
      const { width, height, data, kind } = img;
      if (!width || !height || !data) return null;
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 1600 / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const full = document.createElement('canvas');
      full.width = width; full.height = height;
      const fctx = full.getContext('2d');
      const imageData = fctx.createImageData(width, height);
      const out = imageData.data;
      if (kind === 3) { // RGBA 32bpp
        out.set(data.subarray(0, width * height * 4));
      } else if (kind === 2) { // RGB 24bpp
        for (let i = 0, j = 0; i < width * height; i++, j += 3) {
          out[i * 4] = data[j]; out[i * 4 + 1] = data[j + 1]; out[i * 4 + 2] = data[j + 2]; out[i * 4 + 3] = 255;
        }
      } else if (kind === 1) { // grayscale 1bpp
        const rowBytes = Math.ceil(width / 8);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const bit = (data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
          const v = bit ? 255 : 0;
          const o = (y * width + x) * 4;
          out[o] = out[o + 1] = out[o + 2] = v; out[o + 3] = 255;
        }
      } else if (data.length === width * height) { // grayscale 8bpp
        for (let i = 0; i < width * height; i++) {
          out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = data[i]; out[i * 4 + 3] = 255;
        }
      } else return null;
      fctx.putImageData(imageData, 0, 0);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.87);
    } catch (e) { return null; }
  }

  async function parsePdf(file) {
    const pdfjs = await loadPdfJs();
    const data = new Uint8Array(await file.arrayBuffer());
    const loadingTask = pdfjs.getDocument({
      data,
      cMapUrl: `${CDN}/pdfjs-dist@${PDFJS_VERSION}/cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${CDN}/pdfjs-dist@${PDFJS_VERSION}/standard_fonts/`,
    });
    loadingTask.onPassword = (updatePassword, reason) => {
      const pw = window.prompt(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD
        ? '密码不正确，请重新输入该 PDF 的打开密码（只在本机使用）：'
        : '该 PDF 已加密，请输入打开密码（只在本机使用）：');
      if (pw) updatePassword(pw);
      else loadingTask.destroy();
    };
    let pdf;
    try {
      pdf = await loadingTask.promise;
    } catch (e) {
      if (e && e.name === 'PasswordException') throw new Error('该 PDF 已加密且未提供正确密码，无法导入。');
      throw new Error('PDF 打开失败：' + (e && e.message ? e.message : e));
    }

    const warnings = [];
    let title = file.name.replace(/\.pdf$/i, ''), author = '';
    try {
      const meta = await pdf.getMetadata();
      if (meta.info && meta.info.Title) title = meta.info.Title;
      if (meta.info && meta.info.Author) author = meta.info.Author;
    } catch (e) { /* metadata optional */ }

    const pages = [];
    let totalVectorOps = 0, totalSkippedImages = 0, linkCount = 0;
    for (let p = 1; p <= pdf.numPages; p++) {
      setStatus(`正在提取 PDF 第 ${p} / ${pdf.numPages} 页…`);
      setProgress(p / pdf.numPages);
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const items = [];
      for (const it of tc.items) {
        if (!('str' in it)) continue;
        const fontSize = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
        items.push({
          str: it.str, x: it.transform[4], y: it.transform[5],
          width: it.width || 0, height: it.height || fontSize,
          fontSize, fontName: (tc.styles[it.fontName] && tc.styles[it.fontName].fontFamily) || it.fontName || '',
        });
      }
      const { images, skippedMasks, vectorOps } = await extractPageImages(pdfjs, page, viewport);
      totalVectorOps += vectorOps;
      totalSkippedImages += skippedMasks;
      try {
        const annots = await page.getAnnotations();
        linkCount += annots.filter((a) => a.subtype === 'Link').length;
      } catch (e) { /* annotations optional */ }
      pages.push({ items, width: viewport.width, height: viewport.height, pageNumber: p, images });
      page.cleanup();
    }
    setProgress(null);

    const result = C.pagesToBlocks(pages);
    warnings.push(...result.warnings);
    if (result.scannedPages === pdf.numPages && result.totalChars < 30) {
      warnings.unshift('这份 PDF 几乎没有文字层，很可能是扫描版。本版不做 OCR：可以保留页面图片导出，但不会有可选中文字。建议先用 OCR 工具处理后再导入。');
    } else if (result.scannedPages > 0) {
      warnings.push(`共 ${result.scannedPages} 页疑似扫描页/无文字页（见逐页提示），这些页没有文字层，本版不做 OCR。`);
    }
    if (totalSkippedImages) warnings.push(`有 ${totalSkippedImages} 个图片/蒙版对象未能提取为图片，已跳过并在此提示（正文文字不受影响）。`);
    if (totalVectorOps > 400) warnings.push('文档含有较多矢量绘图（可能是图表、公式或表格线），本版保留其中的文字，但矢量图形本身不会原样还原。');
    if (linkCount) warnings.push(`文档中有 ${linkCount} 个链接注释，导出时保留链接文字，但不保留可点击链接。`);
    if (result.twoColumnPages) warnings.push(`已按双栏阅读顺序重排 ${result.twoColumnPages} 页（左栏读完再读右栏）；跨栏图表位置为近似。`);

    return {
      doc: {
        title, author, blocks: result.blocks, warnings, sourceType: 'pdf',
        pageCount: pdf.numPages, twoColumnPages: result.twoColumnPages,
      },
      epub: null,
    };
  }

  /* ---------------- export ---------------- */

  function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }
  const safeName = (s) => (s || 'FocusReader').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);

  async function fetchFontBytes(url, label) {
    // Cache Storage keeps the ~16 MB font around between visits.
    try {
      if ('caches' in window) {
        const cache = await caches.open('focusreader-fonts-v1');
        const hit = await cache.match(url);
        if (hit) return new Uint8Array(await hit.arrayBuffer());
        setStatus(`首次导出：正在载入${label}（之后由浏览器缓存）…`);
        const resp = await fetch(url);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        await cache.put(url, resp.clone());
        return new Uint8Array(await resp.arrayBuffer());
      }
    } catch (e) { /* fall through to plain fetch */ }
    setStatus(`正在载入${label}…`);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`${label}载入失败（HTTP ${resp.status}）。请联网后重试；你的文档没有被上传。`);
    return new Uint8Array(await resp.arrayBuffer());
  }

  async function exportPdf() {
    const d = state.doc, o = opts();
    const allText = d.blocks.map((b) => b.text || '').join('');
    const needsCjk = Array.from(allText).some((ch) => !C.isWinAnsi(ch));
    let cjkRegularBytes = null, cjkBoldBytes = null;
    if (needsCjk) {
      [cjkRegularBytes, cjkBoldBytes] = await Promise.all([
        fetchFontBytes(FONT_URLS.regular, '中文字体（常规）'),
        fetchFontBytes(FONT_URLS.bold, '中文字体（加粗）'),
      ]);
    }
    setStatus('正在排版并生成带文字层的 PDF…');
    const { bytes, warnings, pages } = await C.createPdfBytes(d, {
      ...o, onProgress: (f) => setProgress(f),
    }, { PDFLib: window.PDFLib, fontkit: window.fontkit, cjkRegularBytes, cjkBoldBytes });
    setProgress(null);
    download(new Blob([bytes], { type: 'application/pdf' }), `${safeName(d.title)}_专注阅读版.pdf`);
    showWarnings([...(d.warnings || []), ...warnings]);
    setStatus(`PDF 已生成：共 ${pages} 页，文字可选中、可搜索，可拖入 Zotero 高亮批注。`);
  }

  async function exportEpubFromBlocks() {
    const d = state.doc, o = opts();
    setStatus('正在生成 EPUB…');
    const files = C.buildEpubFiles(d, o);
    const zip = new JSZip();
    for (const f of files) {
      zip.file(f.path, f.data, f.store ? { compression: 'STORE' } : { compression: 'DEFLATE' });
    }
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' },
      (meta) => setProgress(meta.percent / 100));
    setProgress(null);
    download(blob, `${safeName(d.title)}_专注阅读版.epub`);
    setStatus('EPUB 已生成，可拖入 Zotero 或其他阅读器。');
  }

  /** EPUB -> EPUB: keep every original file; only wrap bold runs in XHTML. */
  async function exportEpubPreserving() {
    const d = state.doc, o = opts(), src = state.epub;
    setStatus('正在转换 EPUB（保留原书目录、图片与章节）…');
    const rng = C.makeRngForDoc(d, o);
    const out = new JSZip();
    const names = Object.keys(src.zip.files).filter((n) => !src.zip.files[n].dir);
    // mimetype first, stored.
    const ordered = ['mimetype', ...names.filter((n) => n !== 'mimetype')];
    const spineSet = new Set(src.spinePaths);
    let cssAdded = false;
    for (const name of ordered) {
      const entry = src.zip.file(name);
      if (!entry) continue;
      if (name === 'mimetype') {
        out.file(name, await entry.async('uint8array'), { compression: 'STORE' });
        continue;
      }
      if (spineSet.has(name) && /\.x?html?$/i.test(name)) {
        const text = await entry.async('text');
        out.file(name, transformXhtml(text, o, rng), { compression: 'DEFLATE' });
      } else if (name === src.opfPath) {
        let text = await entry.async('text');
        if (!text.includes('focusreader.css')) {
          text = text.replace(/<\/manifest>/i,
            '<item id="focusreader-css" href="focusreader.css" media-type="text/css"/></manifest>');
          cssAdded = true;
        }
        out.file(name, text, { compression: 'DEFLATE' });
      } else {
        out.file(name, await entry.async('uint8array'), { compression: 'DEFLATE' });
      }
      setProgress(ordered.indexOf(name) / ordered.length);
    }
    if (cssAdded) {
      out.file(src.opfDir + 'focusreader.css', C.epubCss(o), { compression: 'DEFLATE' });
    }
    const blob = await out.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
    setProgress(null);
    download(blob, `${safeName(d.title)}_专注阅读版.epub`);
    setStatus('EPUB 已生成：原书目录、图片、链接与章节均保留，仅正文增加了加粗。');
  }

  function transformXhtml(text, o, rng) {
    const docXml = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    if (docXml.querySelector('parsererror')) return text; // leave untouched rather than corrupt
    const body = childrenByLocal(docXml, 'body')[0];
    if (!body) return text;
    const walker = docXml.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    while (walker.nextNode()) {
      const n = walker.currentNode;
      const parentTag = n.parentNode ? localName(n.parentNode) : '';
      if (['script', 'style', 'pre', 'code', 'title'].includes(parentTag)) continue;
      if (n.nodeValue && n.nodeValue.trim()) textNodes.push(n);
    }
    const NS = 'http://www.w3.org/1999/xhtml';
    for (const node of textNodes) {
      const segments = C.segmentText(node.nodeValue, o, rng);
      if (!segments.some((s) => s.bold)) continue;
      const frag = docXml.createDocumentFragment();
      for (const s of segments) {
        if (s.bold) {
          const strong = docXml.createElementNS(NS, 'strong');
          strong.setAttribute('class', 'fr-b');
          strong.textContent = s.text;
          frag.appendChild(strong);
        } else {
          frag.appendChild(docXml.createTextNode(s.text));
        }
      }
      node.parentNode.replaceChild(frag, node);
    }
    const head = childrenByLocal(docXml, 'head')[0];
    if (head && ![...head.getElementsByTagName('style')].some((s) => s.textContent.includes('.fr-b'))) {
      const style = docXml.createElementNS(NS, 'style');
      style.textContent = '.fr-b{font-weight:700;}';
      head.appendChild(style);
    }
    return new XMLSerializer().serializeToString(docXml);
  }

  /* ---------------- wiring ---------------- */

  async function handleFile(file) {
    if (!file || state.busy) return;
    state.busy = true;
    state.fileName = file.name;
    $('exportBtn').disabled = true;
    try {
      const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
      const isEpub = /\.epub$/i.test(file.name) || file.type === 'application/epub+zip';
      if (!isPdf && !isEpub) throw new Error('请选择 EPUB 或 PDF 文件。');
      setStatus(isPdf ? '正在打开 PDF…' : '正在打开 EPUB…');
      const result = isPdf ? await parsePdf(file) : await parseEpub(file);
      state.doc = result.doc;
      state.epub = result.epub;
      // Sensible default: keep the same format the user brought in.
      $('exportFormat').value = isPdf ? 'pdf' : 'epub';
      showWarnings(state.doc.warnings);
      renderDocInfo();
      renderPreview();
      setStatus('导入完成。调整参数可实时预览，满意后点击转换下载。');
    } catch (e) {
      console.error(e);
      setStatus('导入失败：' + (e && e.message ? e.message : e));
      showWarnings([String(e && e.message ? e.message : e)]);
    } finally {
      state.busy = false;
      setProgress(null);
    }
  }

  async function handleExport() {
    if (!state.doc || state.busy) return;
    state.busy = true;
    $('exportBtn').disabled = true;
    try {
      if ($('exportFormat').value === 'pdf') await exportPdf();
      else if (state.epub) await exportEpubPreserving();
      else await exportEpubFromBlocks();
    } catch (e) {
      console.error(e);
      setStatus('导出失败：' + (e && e.message ? e.message : e));
    } finally {
      state.busy = false;
      $('exportBtn').disabled = false;
      setProgress(null);
    }
  }

  const dz = $('dropzone');
  dz.addEventListener('click', () => $('fileInput').click());
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') $('fileInput').click(); });
  $('fileInput').addEventListener('change', (e) => handleFile(e.target.files[0]));
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());

  let previewTimer = null;
  const schedulePreview = () => {
    $('prefixRatioVal').textContent = $('prefixRatio').value + '%';
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, 120);
  };
  ['mode', 'intervalMin', 'intervalMax', 'boldMin', 'boldMax', 'prefixRatio',
   'fontSize', 'lineHeight', 'showPageMarkers', 'showOriginal'].forEach((id) => {
    $(id).addEventListener('input', schedulePreview);
    $(id).addEventListener('change', schedulePreview);
  });
  $('exportFormat').addEventListener('change', updateExportLabel);
  $('reshuffle').addEventListener('click', () => { state.seedBump++; renderPreview(); });
  $('exportBtn').addEventListener('click', handleExport);
})();
