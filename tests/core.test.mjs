// Run with: node --test tests/core.test.mjs   (no dependencies needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const C = createRequire(import.meta.url)('../assets/core.js');

const ZH = '社会学的研究对象不仅包括个体的行为，也包括塑造这些行为的社会结构。个体看似独立的选择，往往与其所处的社会环境密切相关。';
const EN = 'Focused reading helps the mind stay with difficult academic prose for longer stretches of time.';
const MIXED = '本研究采用 mixed methods 设计，结合 survey 数据与 in-depth interviews 进行分析。';

for (const mode of ['random', 'prefix', 'mixed']) {
  test(`segmentText preserves text exactly (${mode})`, () => {
    for (const text of [ZH, EN, MIXED, '', '  spaces  and\nnewlines\t', '《书名》：第1章（修订版）——导论']) {
      const segs = C.segmentText(text, { mode, seed: 42 });
      assert.equal(segs.map((s) => s.text).join(''), text);
    }
  });
}

test('prefix mode bolds English word prefixes', () => {
  const segs = C.segmentText('reading research', { mode: 'prefix', prefixRatio: 0.4, seed: 1 });
  assert.ok(segs.some((s) => s.bold && 'reading'.startsWith(s.text)));
  assert.ok(segs.filter((s) => s.bold).length >= 2);
});

test('random mode actually bolds some CJK and is deterministic', () => {
  const a = C.segmentText(ZH, { mode: 'random', seed: 7 });
  const b = C.segmentText(ZH, { mode: 'random', seed: 7 });
  assert.deepEqual(a, b);
  assert.ok(a.some((s) => s.bold));
  assert.ok(a.some((s) => !s.bold));
});

// --- synthetic PDF page items (PDF.js shape) ---
const item = (str, x, y, size = 10, width = null) => ({
  str, x, y, fontSize: size, height: size,
  width: width ?? [...str].length * size * (C.isCjk(str[0] || '') ? 1 : 0.5),
  fontName: 'TestFont',
});

test('two-column page reads left column before right column', () => {
  const items = [];
  items.push(item('A Two Column Paper Title', 150, 760, 16, 300));
  for (let i = 0; i < 8; i++) {
    items.push(item(`Left column sentence number ${i} continues here.`, 50, 700 - i * 16, 10, 230));
    items.push(item(`Right column sentence number ${i} follows after.`, 320, 700 - i * 16, 10, 230));
  }
  const r = C.pagesToBlocks([{ items, width: 612, height: 792, pageNumber: 1, images: [] }]);
  assert.equal(r.twoColumnPages, 1);
  const text = r.blocks.map((b) => b.text || '').join('\n');
  assert.ok(text.indexOf('Left column sentence number 7') < text.indexOf('Right column sentence number 0'),
    'left column must finish before right column starts');
  assert.ok(text.includes('A Two Column Paper Title'));
});

test('headings, footnotes, page numbers and scanned pages are recognised', () => {
  const items = [
    item('第一章 导论', 50, 740, 18, 110),
    item('这是正文的第一行文字，内容完整保留。', 50, 700, 11, 400),
    item('这是正文的第二行文字，继续论述。', 50, 682, 11, 380),
    item('1 这是页脚注，字号较小。', 50, 60, 8, 200),
    item('12', 290, 30, 9, 14),
  ];
  const r = C.pagesToBlocks([
    { items, width: 595, height: 842, pageNumber: 1, images: [] },
    { items: [], width: 595, height: 842, pageNumber: 2, images: [{ dataUrl: 'data:image/jpeg;base64,x', y: 400 }] },
  ]);
  assert.ok(r.blocks.some((b) => b.type === 'heading' && b.text.includes('第一章')));
  assert.ok(r.blocks.some((b) => b.type === 'footnote'));
  assert.ok(r.blocks.some((b) => b.type === 'pagemarker' && b.label === '12'));
  assert.ok(!r.blocks.some((b) => b.type === 'paragraph' && b.text === '12'));
  assert.equal(r.scannedPages, 1);
  assert.ok(r.warnings.some((w) => w.includes('扫描')));
});

test('table lines become a table block', () => {
  const items = [];
  const rows = [['变量', '系数', '显著性'], ['年龄', '0.32', 'p<.01'], ['教育', '0.51', 'p<.001'], ['收入', '0.18', 'p<.05']];
  rows.forEach((row, ri) => row.forEach((cell, ci) => items.push(item(cell, 60 + ci * 150, 700 - ri * 18, 10, 60))));
  // body text so the page is not treated as scanned / table size is body-like
  for (let i = 0; i < 6; i++) items.push(item('正文段落文字用于确定正文字号基准。', 50, 600 - i * 18, 10, 420));
  const r = C.pagesToBlocks([{ items, width: 595, height: 842, pageNumber: 1, images: [] }]);
  const table = r.blocks.find((b) => b.type === 'table');
  assert.ok(table, 'expected a table block');
  assert.deepEqual(table.rows[0], ['变量', '系数', '显著性']);
  assert.equal(table.rows.length, 4);
});

test('buildEpubFiles produces a valid EPUB skeleton with bold markup', () => {
  const doc = {
    title: '测试书 <Test>', author: '作者',
    blocks: [
      { type: 'pagemarker', page: 1, label: '1' },
      { type: 'heading', level: 1, text: '第一章 导论' },
      { type: 'paragraph', text: ZH },
      { type: 'paragraph', text: EN },
    ],
  };
  const files = C.buildEpubFiles(doc, { mode: 'mixed', seed: 3, modified: '2026-12-20T00:00:00Z' });
  const paths = files.map((f) => f.path);
  assert.equal(paths[0], 'mimetype');
  assert.ok(files[0].store);
  assert.ok(paths.includes('META-INF/container.xml'));
  assert.ok(paths.includes('OEBPS/content.opf'));
  assert.ok(paths.includes('OEBPS/nav.xhtml'));
  const chapter = files.find((f) => f.path.endsWith('chapter-001.xhtml')).data;
  assert.ok(chapter.includes('<strong class="fr-b">'));
  assert.ok(chapter.includes('原页码 1'));
  // Body text survives (tags stripped, entities decoded).
  const plain = chapter.replace(/<[^>]+>/g, '');
  assert.ok(plain.includes('社会学的研究对象'));
  assert.ok(plain.includes('Focused reading'));
  const opf = files.find((f) => f.path === 'OEBPS/content.opf').data;
  assert.ok(opf.includes('测试书 &lt;Test&gt;'));
});

test('wrapAtoms keeps words whole and respects width', () => {
  const measure = (t) => [...t].length * 6;
  const atoms = C.toAtoms([{ text: 'hello world this is a wrapping test', bold: false }]);
  const lines = C.wrapAtoms(atoms, 72, measure);
  assert.ok(lines.length >= 3);
  for (const line of lines) assert.ok(line.width <= 72 + 6);
  const joined = lines.map((l) => l.atoms.map((a) => a.text).join('')).join(' ');
  assert.equal(joined.replace(/\s+/g, ' ').trim(), 'hello world this is a wrapping test');
});

test('wrapAtoms does not start a line with closing punctuation', () => {
  const measure = (t) => [...t].length * 10;
  const atoms = C.toAtoms([{ text: '专注阅读的方法。后续内容继续展开说明。', bold: false }]);
  const lines = C.wrapAtoms(atoms, 70, measure);
  for (const line of lines.slice(1)) {
    assert.ok(!'，。、；：？！'.includes(line.atoms[0].text), `line starts with ${line.atoms[0].text}`);
  }
});

test('wrapAtoms never breaks inside a bold-prefix English word', () => {
  const measure = (t) => [...t].length * 6;
  const segs = C.segmentText('Focused reading helps attention', { mode: 'mixed', seed: 5 });
  const lines = C.wrapAtoms(C.toAtoms(segs), 66, measure);
  const lineTexts = lines.map((l) => l.atoms.map((a) => a.text).join(''));
  for (const word of ['Focused', 'reading', 'helps', 'attention']) {
    assert.ok(lineTexts.some((t) => t.includes(word)), `${word} split across lines: ${lineTexts}`);
  }
});
