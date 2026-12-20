/*
 * End-to-end sample test (not part of the website):
 *   generates Chinese / English / mixed / two-column PDFs and an EPUB,
 *   extracts them back through PDF.js + FocusCore, exports focused PDFs,
 *   and checks body completeness + selectable text.
 *
 * Usage:
 *   npm install --no-save pdf-lib@1.17.1 @pdf-lib/fontkit@1.1.1 pdfjs-dist@4.10.38 jszip@3.10.2
 *   node tests/integration.mjs
 * Fonts are downloaded once into tests/.cache/ (gitignored).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as PDFLib from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import JSZip from 'jszip';

const here = path.dirname(fileURLToPath(import.meta.url));
const C = createRequire(import.meta.url)('../assets/core.js');
const cacheDir = path.join(here, '.cache');
fs.mkdirSync(cacheDir, { recursive: true });

async function fontBytes(name) {
  const file = path.join(cacheDir, name);
  if (!fs.existsSync(file)) {
    const url = `https://cdn.jsdelivr.net/npm/@fontpkg/noto-sans-cjk-sc@2.4.0/${name}`;
    console.log('downloading', url);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`font download failed: ${resp.status}`);
    fs.writeFileSync(file, Buffer.from(await resp.arrayBuffer()));
  }
  return fs.readFileSync(file);
}

const regular = await fontBytes('NotoSansCJKsc-Regular.otf');
const bold = await fontBytes('NotoSansCJKsc-Bold.otf');

const ZH_LINES = [
  '社会学的研究对象不仅包括个体的行为，',
  '也包括塑造这些行为的社会结构与制度安排。',
  '个体看似独立的选择，往往与其所处的社会',
  '环境、文化背景和制度安排密切相关。',
  '这种专注阅读方式通过视觉变化维持阅读节奏，',
  '帮助读者在长篇学术文本中保持注意力。',
];
const EN_LINES = [
  'Focused reading helps the mind stay with',
  'difficult academic prose for longer stretches',
  'of time, especially when the argument is dense',
  'and the evidence accumulates across chapters.',
];
const MIXED_LINES = [
  '本研究采用 mixed methods 设计，结合 survey',
  '数据与 in-depth interviews 进行 triangulation，',
  '以检验 social capital 对求职结果的影响。',
];

/** Draw a simple one/two-column sample PDF with a real text layer. */
async function makeSamplePdf({ title, columns }) {
  const pdf = await PDFLib.PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(title);
  const reg = await pdf.embedFont(regular, { subset: true });
  const bld = await pdf.embedFont(bold, { subset: true });
  const page = pdf.addPage([595, 842]);
  page.drawText(title, { x: 60, y: 780, size: 17, font: bld });
  for (const col of columns) {
    let y = col.y;
    for (const line of col.lines) {
      page.drawText(line, { x: col.x, y, size: 11, font: reg });
      y -= 19;
    }
  }
  page.drawText('1', { x: 292, y: 36, size: 9, font: reg });
  return pdf.save();
}

const samples = [
  { name: '中文书籍', title: '社会学导论', columns: [{ x: 60, y: 720, lines: ZH_LINES }],
    mustContain: ['社会学的研究对象', '社会结构与制度安排', '保持注意力'] },
  { name: '英文书籍', title: 'Focused Reading', columns: [{ x: 60, y: 720, lines: EN_LINES }],
    mustContain: ['Focused reading helps', 'academic prose', 'across chapters'] },
  { name: '中英混合', title: '混合方法研究', columns: [{ x: 60, y: 720, lines: MIXED_LINES }],
    mustContain: ['mixed methods', 'in-depth interviews', 'social capital'] },
  { name: '双栏论文', title: '双栏学术论文示例',
    columns: [
      { x: 45, y: 720, lines: ['左栏第一段讨论研究背景与问题提出，', '左栏第二行继续说明文献缺口。', '左栏第三行给出研究问题。', '左栏结尾句在此结束。'] },
      { x: 315, y: 720, lines: ['右栏第一段报告研究方法与样本，', '右栏第二行说明变量测量方式。', '右栏第三行呈现主要发现。', '右栏结尾句在此结束。'] },
    ],
    mustContain: ['左栏第一段', '右栏结尾句'],
    order: ['左栏结尾句', '右栏第一段'] },
];

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
let failures = 0;
const check = (label, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};
const squash = (s) => s.replace(/\s+/g, '');

for (const sample of samples) {
  const bytes = await makeSamplePdf(sample);
  fs.writeFileSync(path.join(cacheDir, `sample-${sample.name}.pdf`), bytes);

  // Import path: PDF.js extraction -> structure analysis.
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    pages.push({
      pageNumber: p, width: viewport.width, height: viewport.height, images: [],
      items: tc.items.filter((i) => 'str' in i).map((i) => ({
        str: i.str, x: i.transform[4], y: i.transform[5], width: i.width,
        fontSize: Math.hypot(i.transform[2], i.transform[3]) || 11, fontName: i.fontName,
      })),
    });
  }
  const extracted = C.pagesToBlocks(pages);
  const extractedText = squash(extracted.blocks.map((b) => b.text || '').join(''));
  for (const needle of sample.mustContain) {
    check(`${sample.name}: 提取保留「${needle}」`, extractedText.includes(squash(needle)));
  }
  if (sample.order) {
    check(`${sample.name}: 左栏读完才读右栏`,
      extractedText.indexOf(squash(sample.order[0])) < extractedText.indexOf(squash(sample.order[1])));
    check(`${sample.name}: 识别为双栏`, extracted.twoColumnPages >= 1);
  }

  // Export path: focused PDF with selectable text, then re-extract it.
  const doc = { title: sample.title, blocks: extracted.blocks };
  const out = await C.createPdfBytes(doc, { mode: 'mixed', seed: 5 },
    { PDFLib, fontkit, cjkRegularBytes: regular, cjkBoldBytes: bold });
  fs.writeFileSync(path.join(cacheDir, `export-${sample.name}.pdf`), out.bytes);
  const pdf2 = await pdfjs.getDocument({ data: new Uint8Array(out.bytes) }).promise;
  let exportedText = '';
  for (let p = 1; p <= pdf2.numPages; p++) {
    const tc = await (await pdf2.getPage(p)).getTextContent();
    exportedText += tc.items.map((i) => i.str || '').join('');
  }
  for (const needle of sample.mustContain) {
    check(`${sample.name}: 导出 PDF 文字可选中且保留「${needle}」`,
      squash(exportedText).includes(squash(needle)));
  }

  // Export path: EPUB package.
  const files = C.buildEpubFiles(doc, { mode: 'mixed', seed: 5 });
  const zip = new JSZip();
  for (const f of files) zip.file(f.path, f.data, f.store ? { compression: 'STORE' } : {});
  const epubBytes = await zip.generateAsync({ type: 'uint8array' });
  const reopened = await JSZip.loadAsync(epubBytes);
  check(`${sample.name}: EPUB 包结构完整`,
    !!reopened.file('mimetype') && !!reopened.file('OEBPS/content.opf') && !!reopened.file('OEBPS/nav.xhtml'));
}

// Regression: CJK regular used but CJK bold never drawn (short text).
{
  const doc = { title: 'Short', blocks: [{ type: 'paragraph', text: '中文' }] };
  const out = await C.createPdfBytes(doc, { mode: 'random', intervalMin: 10, intervalMax: 10 },
    { PDFLib, fontkit, cjkRegularBytes: regular, cjkBoldBytes: bold });
  check('短中文文本导出不崩溃（加粗字体未被使用）', out.bytes.length > 1000);
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll integration checks passed.');
process.exit(failures ? 1 : 0);
