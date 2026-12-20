/*
 * FocusReader core logic (V1.1)
 * Pure, dependency-injected helpers shared by the browser UI and Node tests.
 * No document content ever leaves the user's device: this file only
 * transforms data that the caller already holds in memory.
 */
(function (global) {
  'use strict';

  /* ---------------- deterministic RNG + bold segmentation ---------------- */

  function hashSeed(str) {
    let h = 2166136261 >>> 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const graphemes = (text) => {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment);
    }
    return Array.from(text);
  };

  const isSpace = (ch) => /\s/.test(ch);
  const isWordChar = (ch) => /[A-Za-zÀ-ÖØ-öø-ÿĀ-ſ]/.test(ch);

  function pushSeg(out, text, bold) {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.bold === bold) last.text += text;
    else out.push({ text, bold: !!bold });
  }

  /**
   * Split text into {text, bold} segments. Concatenating segment texts
   * always reproduces the input exactly (no rewriting, ever).
   * modes: 'random' | 'prefix' (English word prefix, CJK untouched-ish)
   *        | 'mixed' (CJK random + English prefix)
   */
  function segmentText(text, opts, rng) {
    opts = opts || {};
    const mode = opts.mode || 'mixed';
    const iMin = Math.max(1, opts.intervalMin ?? 3);
    const iMax = Math.max(iMin, opts.intervalMax ?? 6);
    const bMin = Math.max(1, opts.boldMin ?? 1);
    const bMax = Math.max(bMin, opts.boldMax ?? 3);
    const ratio = Math.min(0.9, Math.max(0.1, opts.prefixRatio ?? 0.4));
    rng = rng || mulberry32(opts.seed ?? 1);
    const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

    const out = [];
    const chars = graphemes(String(text ?? ''));
    let untilBold = randInt(iMin, iMax);
    let boldLeft = 0;

    const randomStep = (ch) => {
      if (isSpace(ch)) { pushSeg(out, ch, false); return; }
      if (boldLeft > 0) {
        pushSeg(out, ch, true);
        if (--boldLeft === 0) untilBold = randInt(iMin, iMax);
        return;
      }
      pushSeg(out, ch, false);
      if (--untilBold <= 0) boldLeft = randInt(bMin, bMax);
    };

    let i = 0;
    while (i < chars.length) {
      const ch = chars[i];
      if ((mode === 'prefix' || mode === 'mixed') && isWordChar(ch)) {
        let j = i;
        while (j < chars.length && (isWordChar(chars[j]) || ((chars[j] === "'" || chars[j] === '’' || chars[j] === '-') && j + 1 < chars.length && isWordChar(chars[j + 1])))) j++;
        const word = chars.slice(i, j).join('');
        const letters = graphemes(word).filter(isWordChar).length;
        const n = letters <= 2 ? 1 : Math.max(1, Math.round(letters * ratio));
        let seen = 0, cut = 0;
        const wc = graphemes(word);
        while (cut < wc.length && seen < n) { if (isWordChar(wc[cut])) seen++; cut++; }
        pushSeg(out, wc.slice(0, cut).join(''), true);
        pushSeg(out, wc.slice(cut).join(''), false);
        i = j;
        continue;
      }
      if (mode === 'prefix') {
        // Prefix mode: non-English text gets a gentle random treatment too,
        // so Chinese books are not left completely unchanged.
        randomStep(ch);
      } else {
        randomStep(ch);
      }
      i++;
    }
    return out;
  }

  function makeRngForDoc(doc, opts) {
    const seed = (hashSeed((doc && doc.title) || '') ^ ((opts && opts.seed) || 0) ^ 0x9e3779b9) >>> 0;
    return mulberry32(seed);
  }

  /* ---------------- small utilities ---------------- */

  const escapeXml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

  const isCjk = (ch) => {
    const c = (ch || '').codePointAt(0) || 0;
    return (c >= 0x1100 && c <= 0x11FF) || (c >= 0x2E80 && c <= 0xA4CF)
      || (c >= 0xAC00 && c <= 0xD7A3) || (c >= 0xF900 && c <= 0xFAFF)
      || (c >= 0xFE30 && c <= 0xFE4F) || (c >= 0xFF00 && c <= 0xFF60)
      || (c >= 0xFFE0 && c <= 0xFFE6) || (c >= 0x20000 && c <= 0x2FA1F);
  };

  function detectLanguage(text) {
    const s = String(text || '');
    const cjk = (s.match(/[\u3400-\u9FFF]/g) || []).length;
    const latin = (s.match(/[A-Za-z]/g) || []).length;
    if (cjk > 20 && latin > cjk * 0.5) return 'zh-en';
    return cjk >= latin ? 'zh' : 'en';
  }

  function dataUrlToBytes(dataUrl) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl || '');
    if (!m) return null;
    const mime = m[1] || 'application/octet-stream';
    let bytes;
    if (m[2]) {
      const bin = typeof atob === 'function' ? atob(m[3]) : Buffer.from(m[3], 'base64').toString('binary');
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(m[3]));
    }
    return { mime, bytes };
  }

  const extForMime = (mime) => ({
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif',
    'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp',
  }[mime] || 'bin');

  /* ---------------- PDF page structure analysis ----------------
   * Input items come from PDF.js textContent:
   *   {str, x, y, width, height, fontSize, fontName}  (y = baseline, origin bottom-left)
   * Output blocks: heading / paragraph / footnote / table / image,
   * each with page (original page number) and y for ordering.
   */

  function weightedMedianSize(items) {
    const bySize = new Map();
    let total = 0;
    for (const it of items) {
      const s = Math.round((it.fontSize || 10) * 2) / 2;
      const w = Math.max(1, (it.str || '').trim().length);
      bySize.set(s, (bySize.get(s) || 0) + w);
      total += w;
    }
    let acc = 0;
    for (const [size, w] of [...bySize.entries()].sort((a, b) => a[0] - b[0])) {
      acc += w;
      if (acc >= total / 2) return size;
    }
    return 10;
  }

  function groupLines(items) {
    const sorted = [...items].sort((a, b) => (b.y - a.y) || (a.x - b.x));
    const lines = [];
    for (const it of sorted) {
      const tol = Math.max(2, (it.fontSize || 10) * 0.45);
      let line = lines.find((l) => Math.abs(l.y - it.y) <= tol && !l.closed);
      if (!line) {
        line = { y: it.y, items: [], closed: false };
        lines.push(line);
      }
      line.items.push(it);
    }
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      line.x = Math.min(...line.items.map((i) => i.x));
      line.right = Math.max(...line.items.map((i) => i.x + (i.width || 0)));
      line.width = line.right - line.x;
      line.size = Math.max(...line.items.map((i) => i.fontSize || 10));
      line.boldish = line.items.some((i) => /bold|black|heavy|semibold|demi/i.test(i.fontName || ''));
      // Cells: split where the horizontal gap is far wider than a word space.
      line.cells = [];
      let cur = null;
      for (const it of line.items) {
        const gap = cur ? it.x - cur.right : 0;
        if (!cur || gap > Math.max(14, line.size * 1.8)) {
          cur = { text: '', x: it.x, right: it.x };
          line.cells.push(cur);
        } else if (gap > line.size * 0.22 && cur.text && !/\s$/.test(cur.text) && !/^\s/.test(it.str)
          && !(isCjk(cur.text.slice(-1)) && isCjk(it.str[0] || ''))) {
          cur.text += ' ';
        }
        cur.text += it.str;
        cur.right = Math.max(cur.right, it.x + (it.width || 0));
      }
      line.cells.forEach((c) => { c.text = c.text.replace(/\s+/g, ' ').trim(); });
      line.text = line.cells.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
    }
    return lines.filter((l) => l.text).sort((a, b) => b.y - a.y);
  }

  function detectGutter(items, pageWidth) {
    const totalChars = items.reduce((n, i) => n + (i.str || '').trim().length, 0);
    if (totalChars < 80) return null;
    let best = null;
    for (let gx = pageWidth * 0.36; gx <= pageWidth * 0.64; gx += 4) {
      let cross = 0, left = 0, right = 0;
      for (const it of items) {
        const n = (it.str || '').trim().length;
        if (!n) continue;
        if (it.x < gx - 8 && it.x + (it.width || 0) > gx + 8) cross += n;
        else if (it.x + (it.width || 0) / 2 < gx) left += n;
        else right += n;
      }
      if (left < totalChars * 0.22 || right < totalChars * 0.22) continue;
      if (!best || cross < best.cross) best = { gx, cross };
    }
    if (best && best.cross <= totalChars * 0.08) return best.gx;
    return null;
  }

  function joinLines(prev, next) {
    if (!prev) return next;
    if (/[A-Za-z]-$/.test(prev) && /^[a-z]/.test(next)) return prev.slice(0, -1) + next; // hyphenated word
    const a = prev.slice(-1), b = next[0] || '';
    if (isCjk(a) || isCjk(b) || /\s/.test(a) || /[，。、；：？！）】」』%]/.test(b)) return prev + next;
    return prev + ' ' + next;
  }

  const HEADING_RE = /^(第[一二三四五六七八九十百零\d]+[章节篇部卷]|chapter\s+\d+|section\s+\d+|\d+(\.\d+){0,3}\s+\S)/i;

  function linesToBlocks(lines, ctx) {
    const { page, pageHeight, bodySize, columnWidth } = ctx;
    const blocks = [];
    let para = null;
    const flush = () => { if (para) { blocks.push(para); para = null; } };

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];

      // Table run: >=3 consecutive lines with >=3 cells, or >=2 aligned cells.
      const isTableLine = (l) => l && l.cells.length >= 3;
      if (isTableLine(line)) {
        let end = idx;
        while (end + 1 < lines.length && isTableLine(lines[end + 1])
          && Math.abs(lines[end + 1].size - line.size) < 1.5
          && (lines[end].y - lines[end + 1].y) < line.size * 2.6) end++;
        if (end - idx + 1 >= 3) {
          flush();
          const cols = Math.max(...lines.slice(idx, end + 1).map((l) => l.cells.length));
          const rows = lines.slice(idx, end + 1).map((l) => {
            const r = l.cells.map((c) => c.text);
            while (r.length < cols) r.push('');
            return r;
          });
          blocks.push({ type: 'table', rows, page, y: line.y });
          idx = end;
          continue;
        }
      }

      const isFootnote = line.size <= bodySize * 0.84 && line.y < pageHeight * 0.2;
      const headingLevel = line.size >= bodySize * 1.55 ? 1
        : line.size >= bodySize * 1.3 ? 2
        : line.size >= bodySize * 1.16 ? 3 : 0;
      const looksHeading = headingLevel > 0
        || (line.boldish && line.size >= bodySize * 1.05 && line.text.length <= 90 && !/[。.;；]$/.test(line.text))
        || (HEADING_RE.test(line.text) && line.text.length <= 80 && line.size >= bodySize * 0.98);

      if (looksHeading && !isFootnote) {
        flush();
        blocks.push({
          type: 'heading', level: headingLevel || (HEADING_RE.test(line.text) ? 2 : 3),
          text: line.text, page, y: line.y,
        });
        continue;
      }

      if (isFootnote) {
        const last = blocks[blocks.length - 1];
        if (!para && last && last.type === 'footnote' && last.page === page
          && (last._lastY - line.y) < line.size * 2.2 && !/^\d+[.、)]/.test(line.text)) {
          last.text = joinLines(last.text, line.text);
          last._lastY = line.y;
        } else {
          flush();
          blocks.push({ type: 'footnote', text: line.text, page, y: line.y, _lastY: line.y });
        }
        continue;
      }

      // Paragraph merging.
      if (para) {
        const gap = para._lastY - line.y;
        const indent = line.x - para._baseX;
        const prevShort = para._lastWidth < columnWidth * 0.82;
        const newPara = gap > line.size * 1.9
          || Math.abs(line.size - para._size) > 1.2
          || (indent > line.size * 1.4 && /[。！？.!?：:”」』]$/.test(para.text))
          || (prevShort && indent > line.size * 0.9);
        if (newPara) flush();
      }
      if (!para) {
        para = {
          type: 'paragraph', text: line.text, page, y: line.y,
          _lastY: line.y, _baseX: line.x, _size: line.size, _lastWidth: line.width,
        };
      } else {
        para.text = joinLines(para.text, line.text);
        para._lastY = line.y;
        para._lastWidth = line.width;
        para._baseX = Math.min(para._baseX, line.x);
      }
    }
    flush();
    blocks.forEach((b) => { delete b._lastY; delete b._baseX; delete b._size; delete b._lastWidth; });
    return blocks;
  }

  function analyzePage(pageData, opts) {
    opts = opts || {};
    const { items, width, height, pageNumber } = pageData;
    const warnings = [];
    const clean = (items || []).filter((i) => (i.str || '').trim());
    const chars = clean.reduce((n, i) => n + i.str.trim().length, 0);
    const bodySize = opts.bodySize || weightedMedianSize(clean.length ? clean : [{ str: 'x', fontSize: 10 }]);

    let pageLabel = null;
    const gutter = detectGutter(clean, width);
    let sections;
    if (gutter) {
      const full = [], left = [], right = [];
      for (const it of clean) {
        const crosses = it.x < gutter - 8 && it.x + (it.width || 0) > gutter + 8;
        if (crosses || (it.width || 0) > width * 0.58) full.push(it);
        else if (it.x + (it.width || 0) / 2 < gutter) left.push(it);
        else right.push(it);
      }
      const colTop = Math.max(...[...left, ...right].map((i) => i.y), 0);
      const colBottom = Math.min(...[...left, ...right].map((i) => i.y), height);
      const pre = full.filter((i) => i.y >= colTop - 2);
      const post = full.filter((i) => i.y < colBottom - 2);
      const mid = full.filter((i) => i.y < colTop - 2 && i.y >= colBottom - 2);
      sections = [
        { items: pre, columnWidth: width * 0.86 },
        { items: left, columnWidth: gutter - width * 0.06 },
        { items: right, columnWidth: width * 0.94 - gutter },
        { items: mid, columnWidth: width * 0.86 },
        { items: post, columnWidth: width * 0.86 },
      ];
    } else {
      sections = [{ items: clean, columnWidth: width * 0.86 }];
    }

    let blocks = [];
    for (const sec of sections) {
      if (!sec.items.length) continue;
      let lines = groupLines(sec.items);
      lines = lines.filter((l) => {
        if (/^[-–—·\s]*\d{1,4}[-–—·\s]*$/.test(l.text) && (l.y < height * 0.09 || l.y > height * 0.93)) {
          pageLabel = l.text.replace(/[-–—·\s]/g, '');
          return false;
        }
        if (opts.dropLineTexts && opts.dropLineTexts.has(l.text) && (l.y < height * 0.1 || l.y > height * 0.9)) return false;
        return true;
      });
      blocks = blocks.concat(linesToBlocks(lines, {
        page: pageNumber, pageHeight: height, bodySize, columnWidth: sec.columnWidth,
      }));
    }

    // Merge a paragraph split across the column break (left column end ->
    // right column start) when it clearly continues.
    for (let i = 1; i < blocks.length; i++) {
      const a = blocks[i - 1], b = blocks[i];
      if (a.type === 'paragraph' && b.type === 'paragraph' && gutter
        && !/[。！？.!?]$/.test(a.text) && /^[a-z\u3400-\u9FFF]/.test(b.text)) {
        a.text = joinLines(a.text, b.text);
        blocks.splice(i, 1);
        i--;
      }
    }

    // Insert extracted images near their original vertical position.
    const images = (pageData.images || []).filter((im) => im && im.dataUrl);
    for (const im of images) {
      const block = { type: 'image', src: im.dataUrl, alt: im.alt || '', page: pageNumber, y: im.y ?? height / 2, width: im.width, height: im.height };
      let at = blocks.findIndex((b) => (b.y ?? 0) < block.y);
      if (at < 0) at = blocks.length;
      blocks.splice(at, 0, block);
    }

    if (chars < 30) {
      warnings.push(images.length
        ? `第 ${pageNumber} 页几乎没有可提取文字（${chars} 字），可能是扫描页；本版不做 OCR，该页图片会被保留但没有文字层。`
        : `第 ${pageNumber} 页没有可提取文字，可能是扫描页或空白页；本版不做 OCR。`);
    }
    return { blocks, warnings, bodySize, chars, pageLabel, twoColumn: !!gutter };
  }

  /** Two-pass document analysis: running heads/feet are detected across pages. */
  function pagesToBlocks(pages) {
    const warnings = [];
    // Pass 1: collect candidate running-head lines.
    const lineCounts = new Map();
    for (const p of pages) {
      const lines = groupLines((p.items || []).filter((i) => (i.str || '').trim()));
      const seen = new Set();
      for (const l of lines) {
        if ((l.y < p.height * 0.1 || l.y > p.height * 0.9) && l.text.length <= 90 && !seen.has(l.text)) {
          seen.add(l.text);
          lineCounts.set(l.text, (lineCounts.get(l.text) || 0) + 1);
        }
      }
    }
    const drop = new Set();
    if (pages.length >= 4) {
      for (const [text, n] of lineCounts) {
        if (n >= Math.max(3, pages.length * 0.5) && !/^\d+$/.test(text)) drop.add(text);
      }
    }
    if (drop.size) warnings.push(`已识别并移除 ${drop.size} 种重复的页眉/页脚（如「${[...drop][0].slice(0, 30)}」），正文未受影响。`);

    const allItems = pages.flatMap((p) => p.items || []);
    const bodySize = weightedMedianSize(allItems.length ? allItems : [{ str: 'x', fontSize: 10 }]);

    let blocks = [];
    let totalChars = 0, scannedPages = 0, twoColumnPages = 0;
    const pageLabels = {};
    for (const p of pages) {
      const r = analyzePage(p, { bodySize, dropLineTexts: drop });
      totalChars += r.chars;
      if (r.chars < 30) scannedPages++;
      if (r.twoColumn) twoColumnPages++;
      if (r.pageLabel) pageLabels[p.pageNumber] = r.pageLabel;
      warnings.push(...r.warnings);
      // Original page marker before the first block of each page.
      if (r.blocks.length) {
        blocks.push({ type: 'pagemarker', page: p.pageNumber, label: r.pageLabel || String(p.pageNumber) });
      }
      blocks = blocks.concat(r.blocks);
    }
    // Merge paragraphs continuing across a page break.
    for (let i = 2; i < blocks.length; i++) {
      const a = blocks[i - 2], marker = blocks[i - 1], b = blocks[i];
      if (marker.type === 'pagemarker' && a.type === 'paragraph' && b.type === 'paragraph'
        && !/[。！？.!?：:]$/.test(a.text) && /^[a-z\u3400-\u9FFF]/.test(b.text)) {
        a.text = joinLines(a.text, b.text);
        blocks.splice(i, 1);
        i--;
      }
    }
    return { blocks, warnings, totalChars, scannedPages, twoColumnPages, pageLabels, bodySize };
  }

  /* ---------------- structured doc -> XHTML / EPUB ---------------- */

  function segmentsToXhtml(text, opts, rng) {
    return segmentText(text, opts, rng)
      .map((s) => (s.bold ? `<strong class="fr-b">${escapeXml(s.text)}</strong>` : escapeXml(s.text)))
      .join('');
  }

  function blockToXhtml(block, opts, rng, imageHref) {
    switch (block.type) {
      case 'heading': {
        const lvl = Math.min(6, Math.max(1, block.level || 2));
        return `<h${lvl}>${segmentsToXhtml(block.text, opts, rng)}</h${lvl}>`;
      }
      case 'footnote':
        return `<aside class="fr-footnote" epub:type="footnote"><p>${segmentsToXhtml(block.text, opts, rng)}</p></aside>`;
      case 'quote':
        return `<blockquote><p>${segmentsToXhtml(block.text, opts, rng)}</p></blockquote>`;
      case 'listitem':
        return `<p class="fr-li">${segmentsToXhtml(block.text, opts, rng)}</p>`;
      case 'table': {
        const rows = (block.rows || []).map((row, ri) => '<tr>' + row.map((cell) =>
          ri === 0 ? `<th>${segmentsToXhtml(cell, opts, rng)}</th>` : `<td>${segmentsToXhtml(cell, opts, rng)}</td>`).join('') + '</tr>').join('\n');
        return `<table>\n${rows}\n</table>`;
      }
      case 'image': {
        const href = imageHref ? imageHref(block) : block.src;
        if (!href) return '';
        const cap = block.caption ? `<figcaption>${escapeXml(block.caption)}</figcaption>` : '';
        return `<figure><img src="${escapeXml(href)}" alt="${escapeXml(block.alt || '')}"/>${cap}</figure>`;
      }
      case 'pagemarker':
        return opts.showPageMarkers === false ? ''
          : `<p class="fr-pagemarker"><span epub:type="pagebreak" role="doc-pagebreak" aria-label="原页码 ${escapeXml(block.label)}">— 原页码 ${escapeXml(block.label)} —</span></p>`;
      default:
        return `<p>${segmentsToXhtml(block.text || '', opts, rng)}</p>`;
    }
  }

  function epubCss(opts) {
    const fs = opts.fontSize || 11;
    const lh = opts.lineHeight || 1.7;
    return `body{font-family:"Noto Serif SC","Songti SC","SimSun",serif;font-size:${fs}pt;line-height:${lh};margin:5%;}
p{text-indent:2em;margin:0 0 .4em;text-align:justify;}
h1,h2,h3,h4{line-height:1.4;text-indent:0;}
.fr-b{font-weight:700;}
.fr-footnote{font-size:.82em;border-top:1px solid #999;margin-top:1em;}
.fr-footnote p{text-indent:0;}
.fr-pagemarker{text-align:center;text-indent:0;color:#888;font-size:.8em;}
.fr-li{text-indent:0;padding-left:1.5em;}
table{border-collapse:collapse;margin:1em 0;font-size:.9em;}
th,td{border:1px solid #bbb;padding:.3em .5em;}
figure{text-align:center;} img{max-width:100%;}
`;
  }

  /**
   * Build the file list of a new EPUB 3 from a structured document.
   * Returns [{path, data: string|Uint8Array, store?: boolean}]
   */
  function buildEpubFiles(doc, opts) {
    opts = opts || {};
    const rng = makeRngForDoc(doc, opts);
    const title = doc.title || 'Untitled';
    const lang = doc.language || detectLanguage(doc.blocks.map((b) => b.text || '').join(' ').slice(0, 4000));
    const uid = 'urn:uuid:' + [8, 4, 4, 4, 12].map((n, gi) => {
      let s = '';
      const h = hashSeed(title + ':' + gi + ':' + doc.blocks.length).toString(16).padStart(8, '0');
      while (s.length < n) s += h;
      return s.slice(0, n);
    }).join('-');
    const modified = opts.modified || new Date().toISOString().replace(/\.\d+Z$/, 'Z');

    // Images
    const imageFiles = [];
    const imageHrefByBlock = new Map();
    let imgN = 0;
    for (const b of doc.blocks) {
      if (b.type !== 'image' || !b.src) continue;
      const decoded = dataUrlToBytes(b.src);
      if (!decoded) continue;
      imgN++;
      const name = `images/img-${String(imgN).padStart(3, '0')}.${extForMime(decoded.mime)}`;
      imageFiles.push({ path: `OEBPS/${name}`, data: decoded.bytes, id: `img-${imgN}`, href: name, mime: decoded.mime });
      imageHrefByBlock.set(b, name);
    }

    // Chapters: split at level-1 headings or every ~45 blocks.
    const chapters = [];
    let cur = { title, blocks: [] };
    for (const b of doc.blocks) {
      if (b.type === 'heading' && (b.level || 2) === 1 && cur.blocks.some((x) => x.type !== 'pagemarker')) {
        chapters.push(cur);
        cur = { title: b.text, blocks: [] };
      }
      cur.blocks.push(b);
      if (cur.blocks.length >= 45 && b.type !== 'pagemarker') {
        chapters.push(cur);
        cur = { title: b.type === 'heading' ? b.text : cur.title, blocks: [] };
      }
    }
    if (cur.blocks.length) chapters.push(cur);
    if (!chapters.length) chapters.push({ title, blocks: [] });

    const files = [{ path: 'mimetype', data: 'application/epub+zip', store: true }];
    files.push({
      path: 'META-INF/container.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n`,
    });
    files.push({ path: 'OEBPS/style.css', data: epubCss(opts) });

    const manifestItems = [
      '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
      '<item id="css" href="style.css" media-type="text/css"/>',
      ...imageFiles.map((f) => `<item id="${f.id}" href="${f.href}" media-type="${f.mime}"/>`),
    ];
    const spineItems = [];
    const navItems = [];

    chapters.forEach((ch, i) => {
      const file = `chapter-${String(i + 1).padStart(3, '0')}.xhtml`;
      const body = ch.blocks.map((b) => blockToXhtml(b, opts, rng, (blk) => imageHrefByBlock.get(blk))).filter(Boolean).join('\n');
      files.push({
        path: `OEBPS/${file}`,
        data: `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}"><head><title>${escapeXml(ch.title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body>\n${body}\n</body></html>\n`,
      });
      manifestItems.push(`<item id="ch-${i + 1}" href="${file}" media-type="application/xhtml+xml"/>`);
      spineItems.push(`<itemref idref="ch-${i + 1}"/>`);
      navItems.push(`<li><a href="${file}">${escapeXml(ch.title || `第 ${i + 1} 部分`)}</a></li>`);
    });

    files.push({
      path: 'OEBPS/nav.xhtml',
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}"><head><title>目录</title></head><body><nav epub:type="toc"><h1>目录</h1><ol>\n${navItems.join('\n')}\n</ol></nav></body></html>\n`,
    });
    files.push({
      path: 'OEBPS/content.opf',
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">${uid}</dc:identifier><dc:title>${escapeXml(title)}</dc:title>${doc.author ? `<dc:creator>${escapeXml(doc.author)}</dc:creator>` : ''}<dc:language>${lang}</dc:language><meta property="dcterms:modified">${modified}</meta><meta name="generator" content="FocusReader V1.1"/></metadata><manifest>\n${manifestItems.join('\n')}\n</manifest><spine>\n${spineItems.join('\n')}\n</spine></package>\n`,
    });
    files.push(...imageFiles.map(({ path, data }) => ({ path, data })));
    return files;
  }

  /* ---------------- structured doc -> PDF (real text layer) ----------------
   * Latin text uses the PDF standard Times fonts; CJK / other scripts use an
   * embedded, subset Noto Sans CJK so the exported PDF stays selectable,
   * searchable and highlightable (e.g. in Zotero) with no rasterised text.
   */

  const PAPERS = {
    A4: [595.28, 841.89], A5: [419.53, 595.28], B5: [498.9, 708.66],
    Letter: [612, 792], Legal: [612, 1008],
  };

  const WINANSI_EXTRA = new Set(Array.from('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'));
  const isWinAnsi = (ch) => {
    const c = ch.codePointAt(0);
    return (c >= 0x20 && c <= 0x7E) || (c >= 0xA0 && c <= 0xFF) || WINANSI_EXTRA.has(ch);
  };

  function sanitizeForPdf(text, missing) {
    let out = '';
    for (const ch of String(text ?? '')) {
      if (ch === '\u00AD') continue;
      if (ch === '\t' || ch === '\u00A0' || ch === '\u3000') { out += ' '; continue; }
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(ch)) continue;
      if (missing && missing.has(ch)) { out += '□'; continue; }
      out += ch;
    }
    return out;
  }

  /** Split bold segments into wrap atoms (words / single CJK chars / spaces). */
  function toAtoms(segments) {
    const atoms = [];
    const wordLike = /^[A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]+$/;
    for (const seg of segments) {
      const tokens = seg.text.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]+(?:[-'’][A-Za-zÀ-ÖØ-öø-ÿ0-9]+)*|\s+|./gsu) || [];
      for (const t of tokens) {
        const prev = atoms[atoms.length - 1];
        // A bold prefix + regular remainder is one word: never break inside it.
        if (prev && !prev.space && wordLike.test(prev.text) && wordLike.test(t)) {
          prev.parts = prev.parts || [{ text: prev.text, bold: prev.bold }];
          prev.parts.push({ text: t, bold: seg.bold });
          prev.text += t;
        } else {
          atoms.push({ text: t, bold: seg.bold, space: /^\s+$/.test(t) });
        }
      }
    }
    return atoms;
  }

  const NO_LINE_START = new Set(Array.from('，。、；：？！）】」』〉》%‰℃°·…—,.!?;:)]}\'"'));
  const NO_LINE_END = new Set(Array.from('（【「『〈《([{“‘'));

  /**
   * Greedy line wrapping. measure(text, bold) -> width in points.
   * Returns lines: [{atoms, width}]. Text is preserved (only wrap spaces drop).
   */
  function wrapAtoms(atoms, maxWidth, measure, firstLineWidth) {
    const lines = [];
    let line = [], lineWidth = 0;
    let limit = firstLineWidth ?? maxWidth;
    const flush = () => {
      while (line.length && line[line.length - 1].space) { lineWidth -= line.pop().width; }
      if (line.length) lines.push({ atoms: line, width: lineWidth });
      line = []; lineWidth = 0; limit = maxWidth;
    };
    for (const atom of atoms) {
      atom.width = atom.parts
        ? atom.parts.reduce((n, part) => n + measure(part.text, part.bold), 0)
        : measure(atom.text, atom.bold);
      if (atom.space) {
        if (!line.length) continue;
        if (lineWidth + atom.width > limit) { flush(); continue; }
        line.push(atom); lineWidth += atom.width;
        continue;
      }
      // Split an over-long word by characters.
      if (atom.width > maxWidth && graphemes(atom.text).length > 1) {
        for (const ch of graphemes(atom.text)) {
          const sub = { text: ch, bold: atom.bold, space: false, width: measure(ch, atom.bold) };
          if (line.length && lineWidth + sub.width > limit) flush();
          line.push(sub); lineWidth += sub.width;
        }
        continue;
      }
      const first = graphemes(atom.text)[0];
      if (line.length && lineWidth + atom.width > limit && !NO_LINE_START.has(first)) {
        // Avoid leaving an opening bracket at the end of a line.
        const lastReal = [...line].reverse().find((a) => !a.space);
        if (lastReal && NO_LINE_END.has(graphemes(lastReal.text).slice(-1)[0]) && line.length > 1) {
          const moved = line.splice(line.indexOf(lastReal));
          lineWidth -= moved.reduce((n, a) => n + a.width, 0);
          flush();
          line = moved; lineWidth = moved.reduce((n, a) => n + a.width, 0);
        } else {
          flush();
        }
      }
      line.push(atom); lineWidth += atom.width;
    }
    flush();
    return lines;
  }

  async function createPdfBytes(doc, opts, libs) {
    opts = opts || {};
    const { PDFLib, fontkit } = libs;
    const warnings = [];
    const pdf = await PDFLib.PDFDocument.create();
    if (fontkit) pdf.registerFontkit(fontkit);
    pdf.setTitle(doc.title || 'FocusReader');
    if (doc.author) pdf.setAuthor(doc.author);
    pdf.setCreator('FocusReader V1.1');
    pdf.setProducer('FocusReader V1.1 (pdf-lib)');

    const bodyText = doc.blocks.map((b) => b.text || (b.rows || []).flat().join(' ')).join(' ');
    const markerPrefix = Array.from(bodyText).some((ch) => isCjk(ch)) ? '原页码' : 'Original page';
    const allText = doc.blocks.map((b) => [b.text || '', b.caption || '',
      b.type === 'pagemarker' && opts.showPageMarkers !== false ? `${markerPrefix} ${b.label}` : '',
      (b.rows || []).flat().join(' ')].join(' ')).join('\n');
    const needsCjk = Array.from(allText).some((ch) => !isWinAnsi(ch));

    // Glyph coverage check so missing characters are reported, not silent.
    const missing = new Set();
    if (needsCjk && fontkit && libs.cjkRegularBytes) {
      try {
        const fk = fontkit.create(new Uint8Array(libs.cjkRegularBytes));
        for (const ch of new Set(Array.from(allText))) {
          if (!isWinAnsi(ch) && !fk.hasGlyphForCodePoint(ch.codePointAt(0))) missing.add(ch);
        }
      } catch (e) { /* coverage check is best-effort */ }
    }
    if (missing.size) {
      warnings.push(`有 ${missing.size} 个字符不在中文字体覆盖范围内，已用 □ 占位并在此列出：${[...missing].slice(0, 40).join(' ')}`);
    }

    const fonts = {
      latin: await pdf.embedFont(PDFLib.StandardFonts.TimesRoman),
      latinBold: await pdf.embedFont(PDFLib.StandardFonts.TimesRomanBold),
      cjk: null, cjkBold: null,
    };
    if (needsCjk) {
      if (!libs.cjkRegularBytes) throw new Error('缺少中文字体，无法生成中文 PDF（文档未上传，请联网后重试以载入字体）。');
      fonts.cjk = await pdf.embedFont(libs.cjkRegularBytes, { subset: true });
      fonts.cjkBold = libs.cjkBoldBytes
        ? await pdf.embedFont(libs.cjkBoldBytes, { subset: true })
        : fonts.cjk;
    }
    const fontFor = (ch, bold) => (isWinAnsi(ch) || !fonts.cjk)
      ? (bold ? fonts.latinBold : fonts.latin)
      : (bold ? fonts.cjkBold : fonts.cjk);
    const measure = (size) => (text, bold) => {
      let w = 0, run = '', runFont = null;
      const flushRun = () => { if (run) { w += runFont.widthOfTextAtSize(run, size); run = ''; } };
      for (const ch of sanitizeForPdf(text, missing)) {
        const f = fontFor(ch, bold);
        if (f !== runFont) { flushRun(); runFont = f; }
        run += ch;
      }
      flushRun();
      return w;
    };

    const [pageW, pageH] = PAPERS[opts.paper] || PAPERS.A4;
    const margin = (opts.marginMm ?? 20) * 72 / 25.4;
    const baseSize = opts.fontSize || 11;
    const lineHeight = opts.lineHeight || 1.7;
    const contentW = pageW - margin * 2;
    const rng = makeRngForDoc(doc, opts);

    let page = null, y = 0, pageNo = 0;
    const newPage = () => {
      page = pdf.addPage([pageW, pageH]);
      pageNo++;
      y = pageH - margin;
      // Footer: exported page number.
      const label = String(pageNo);
      page.drawText(label, {
        x: (pageW - fonts.latin.widthOfTextAtSize(label, 9)) / 2, y: margin * 0.55,
        size: 9, font: fonts.latin, color: PDFLib.rgb(0.45, 0.45, 0.45),
      });
    };
    newPage();
    // An embedded-but-unused subset font crashes fontkit at save time;
    // a single white space glyph keeps both CJK subsets valid.
    if (fonts.cjk) {
      page.drawText(' ', { x: 0, y: 0, size: 1, font: fonts.cjk, color: PDFLib.rgb(1, 1, 1) });
      if (fonts.cjkBold && fonts.cjkBold !== fonts.cjk) {
        page.drawText(' ', { x: 2, y: 0, size: 1, font: fonts.cjkBold, color: PDFLib.rgb(1, 1, 1) });
      }
    }
    const ensure = (needed) => { if (y - needed < margin) newPage(); };

    const drawLine = (line, x, size, color) => {
      let cx = x;
      for (const atom of line.atoms) {
       for (const part of (atom.parts || [atom])) {
        const text = sanitizeForPdf(part.text, missing);
        let run = '', runFont = null, runX = cx;
        const flushRun = () => {
          if (!run) return;
          page.drawText(run, { x: runX, y: y - size, size, font: runFont, color: color || PDFLib.rgb(0.08, 0.08, 0.08) });
          runX += runFont.widthOfTextAtSize(run, size);
          run = '';
        };
        for (const ch of text) {
          const f = fontFor(ch, part.bold);
          if (f !== runFont) { flushRun(); runFont = f; }
          run += ch;
        }
        flushRun();
        cx = runX;
       }
      }
    };

    const drawTextBlock = (text, style) => {
      const size = style.size;
      const lh = size * (style.lineHeight || lineHeight);
      const indent = style.indent || 0;
      const segments = style.boldAll
        ? [{ text: sanitizeForPdf(text, missing), bold: true }]
        : segmentText(sanitizeForPdf(text, missing), opts, rng);
      const lines = wrapAtoms(toAtoms(segments), contentW - (style.extraIndent || 0),
        measure(size), contentW - (style.extraIndent || 0) - indent);
      lines.forEach((line, li) => {
        if (y - lh < margin) {
          // Avoid a single widow/orphan line when the paragraph continues.
          newPage();
        }
        drawLine(line, margin + (style.extraIndent || 0) + (li === 0 ? indent : 0), size, style.color);
        y -= lh;
      });
      y -= style.spaceAfter ?? size * 0.45;
    };

    let done = 0;
    for (const block of doc.blocks) {
      done++;
      if (opts.onProgress && done % 25 === 0) opts.onProgress(done / doc.blocks.length);
      switch (block.type) {
        case 'pagemarker': {
          if (opts.showPageMarkers === false) break;
          ensure(baseSize * 2.2);
          const label = sanitizeForPdf(`— ${markerPrefix} ${block.label} —`, missing);
          const size = baseSize * 0.78;
          let cx = margin;
          for (const ch of label) {
            const f = fontFor(ch, false);
            page.drawText(ch, { x: cx, y: y - size, size, font: f, color: PDFLib.rgb(0.55, 0.55, 0.55) });
            cx += f.widthOfTextAtSize(ch, size);
          }
          y -= size * 1.9;
          break;
        }
        case 'heading': {
          const scale = [1.7, 1.45, 1.25, 1.12, 1.05, 1][Math.min(6, block.level || 2) - 1];
          ensure(baseSize * scale * lineHeight * 2.4);
          y -= baseSize * 0.5;
          drawTextBlock(block.text, { size: baseSize * scale, boldAll: true, spaceAfter: baseSize * 0.6, lineHeight: 1.35 });
          break;
        }
        case 'footnote':
          drawTextBlock(block.text, { size: baseSize * 0.82, extraIndent: baseSize, spaceAfter: baseSize * 0.3 });
          break;
        case 'quote':
          drawTextBlock(block.text, { size: baseSize, extraIndent: baseSize * 1.6, indent: 0 });
          break;
        case 'listitem':
          drawTextBlock(block.text, { size: baseSize, extraIndent: baseSize * 1.2, indent: 0, spaceAfter: baseSize * 0.25 });
          break;
        case 'table': {
          const rows = block.rows || [];
          if (!rows.length) break;
          const cols = Math.max(...rows.map((r) => r.length));
          const size = baseSize * 0.9;
          const cellPad = 5;
          // Column widths from content, capped and normalised.
          const raw = Array.from({ length: cols }, (_, ci) =>
            Math.max(30, ...rows.map((r) => measure(size)(sanitizeForPdf(r[ci] || '', missing), ci === 0) + cellPad * 2)));
          const totalRaw = raw.reduce((a, b) => a + b, 0);
          const colW = raw.map((w) => Math.max(42, w / totalRaw * contentW));
          const scaleW = contentW / colW.reduce((a, b) => a + b, 0);
          for (let i = 0; i < cols; i++) colW[i] *= scaleW;
          rows.forEach((row, ri) => {
            const cellLines = row.map((cell, ci) => {
              const segs = ri === 0
                ? [{ text: sanitizeForPdf(cell, missing), bold: true }]
                : segmentText(sanitizeForPdf(cell, missing), opts, rng);
              return wrapAtoms(toAtoms(segs), colW[ci] - cellPad * 2, measure(size));
            });
            const rowH = Math.max(1, ...cellLines.map((l) => l.length)) * size * 1.45 + cellPad * 1.4;
            ensure(rowH);
            let cx = margin;
            cellLines.forEach((lines, ci) => {
              if (ri === 0) {
                page.drawRectangle({ x: cx, y: y - rowH, width: colW[ci], height: rowH, color: PDFLib.rgb(0.93, 0.94, 0.96) });
              }
              page.drawRectangle({
                x: cx, y: y - rowH, width: colW[ci], height: rowH,
                borderColor: PDFLib.rgb(0.75, 0.75, 0.75), borderWidth: 0.5,
              });
              const savedY = y;
              lines.forEach((line) => {
                y -= size * 1.45;
                // drawLine uses current y as top; offset by one line already applied.
                const topY = y + size * 1.45;
                const keepY = y;
                y = topY - cellPad * 0.4;
                drawLine(line, cx + cellPad, size);
                y = keepY;
              });
              y = savedY;
              cx += colW[ci];
            });
            y -= rowH;
          });
          y -= baseSize * 0.6;
          break;
        }
        case 'image': {
          const decoded = block.src ? dataUrlToBytes(block.src) : null;
          if (!decoded) { warnings.push('有一张图片无法嵌入导出的 PDF，已跳过并在此提示。'); break; }
          try {
            const img = decoded.mime === 'image/png'
              ? await pdf.embedPng(decoded.bytes)
              : await pdf.embedJpg(decoded.bytes);
            const maxH = pageH - margin * 2 - baseSize * 2;
            const scale = Math.min(contentW / img.width, maxH / img.height, 1.6);
            const w = img.width * scale, h = img.height * scale;
            ensure(h + baseSize);
            page.drawImage(img, { x: margin + (contentW - w) / 2, y: y - h, width: w, height: h });
            y -= h + baseSize * 0.7;
            if (block.caption) drawTextBlock(block.caption, { size: baseSize * 0.85, spaceAfter: baseSize * 0.5 });
          } catch (e) {
            warnings.push('有一张图片格式不受 PDF 导出支持，已跳过并在此提示。');
          }
          break;
        }
        default:
          if ((block.text || '').trim()) {
            drawTextBlock(block.text, { size: baseSize, indent: opts.indent === false ? 0 : baseSize * 2 });
          }
      }
    }
    if (opts.onProgress) opts.onProgress(1);
    return { bytes: await pdf.save(), warnings, pages: pageNo };
  }

  const api = {
    hashSeed, mulberry32, segmentText, makeRngForDoc, escapeXml, isCjk,
    detectLanguage, dataUrlToBytes, extForMime, groupLines, detectGutter,
    analyzePage, pagesToBlocks, joinLines, segmentsToXhtml, blockToXhtml,
    epubCss, buildEpubFiles, PAPERS, isWinAnsi, sanitizeForPdf, toAtoms,
    wrapAtoms, createPdfBytes,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.FocusCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
