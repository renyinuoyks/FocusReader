# Focus Reader · 专注阅读转换器

把 EPUB / PDF 在**浏览器本地**转换成随机加粗的「专注阅读版」，再导出为 EPUB 或带文字层的 PDF，拖进 Zotero 即可高亮、批注、检索。

- 不上传电子书和论文，不使用付费 AI API，无须注册
- 兼容 GitHub Pages 静态部署，无后端服务器
- 中文、英文、中英混合文本均可

## 在线使用 / 本地使用

- GitHub Pages：仓库 Settings → Pages → Deploy from a branch → `main` / `(root)`，访问 `https://renyinuoyks.github.io/FocusReader/`
- 本地：用任意静态服务器打开本目录（例如 `python3 -m http.server` 后访问 `http://localhost:8000`）。直接双击 `index.html` 时，部分浏览器会限制模块与字体加载，建议用静态服务器或 GitHub Pages。

> 首次导出含中文的 PDF 时，浏览器会联网载入开源中文字体（Noto Sans CJK，常规+加粗约 33 MB）并缓存，之后可离线复用。载入的只是字体，你的文档不会被上传。

## 功能（V1.1）

### 导入
- **EPUB**：保留原书目录、图片、链接与章节结构；导出 EPUB 时只在正文 XHTML 中加入加粗。
- **PDF**（新增）：用 [PDF.js](https://mozilla.github.io/pdf.js/) 在本地提取文字与页面结构，转换为结构化内容后复用同一套加粗算法。
  - 段落、章节标题、脚注、表格、图片、原始页码标记尽可能保留
  - 双栏论文按「左栏读完再读右栏」的阅读顺序重排
  - 重复页眉/页脚自动识别移除，正文不改写、不总结、不翻译
  - 加密 PDF 可输入打开密码（只在本机使用）
  - **扫描版 PDF 本版不做 OCR**：导入时会明确提示哪几页没有文字层
  - 无法准确提取的图片、矢量图表、链接、缺字都会列在页面提示中，不会静默丢弃

### 加粗
- 中文随机 + 英文单词前缀（默认，适合混合文本）
- 随机字符加粗（中英文）
- 英文单词前缀加粗
- 可调：加粗间隔、连续加粗长度、英文前缀比例；「换一组随机」重新抽取
- 实时预览与导出使用同一组随机结果；可切换原文对照

### 导出（自由选择，无须手动转格式）
- **PDF**：真实文字层（不是图片），可选中、可搜索，可在 Zotero 中高亮与批注；内嵌中文字体子集避免乱码缺字。可调纸张（A4/A5/B5/Letter）、字号、行距、页边距、原页码标记、段首缩进。
- **EPUB**：EPUB 来源保留原文件结构；PDF 来源生成带目录的 EPUB 3，含提取出的图片与表格。

四种组合均可：EPUB→EPUB、EPUB→PDF、PDF→PDF、PDF→EPUB。

## 已知限制

- 扫描版 PDF 无 OCR（已提示）；公式、矢量图表只保留其中文字，图形不原样还原。
- PDF 的复杂版式（跨栏图表、多级表格、竖排文字）为近似还原，提取提示会说明。
- DRM 加密的 EPUB/PDF 不破解；固定版式 EPUB 导出 PDF 时按流式文本重排。
- 超大文件（数百页扫描图）受浏览器内存限制，建议分卷处理。

## 开发与测试

纯静态站点，无构建步骤：

```
index.html          页面结构
assets/style.css    界面样式
assets/core.js      核心逻辑（加粗、PDF 结构分析、EPUB/PDF 生成，可在 Node 中测试）
assets/app.js       浏览器应用（导入、预览、导出、PDF.js 图片提取）
tests/core.test.mjs 单元测试（无依赖）
tests/integration.mjs 端到端样本测试（中文/英文/混合/双栏）
```

```bash
node --test tests/core.test.mjs
npm install --no-save pdf-lib@1.17.1 @pdf-lib/fontkit@1.1.1 pdfjs-dist@4.10.38 jszip@3.10.2
node tests/integration.mjs
```

集成测试会生成四类样本 PDF，验证提取完整性、双栏顺序、导出 PDF 文字可选中，以及 EPUB 包结构。

## 第三方组件

JSZip、PDF.js、pdf-lib、@pdf-lib/fontkit、Noto Sans CJK 字体，许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 版本记录

见 [CHANGELOG.md](CHANGELOG.md)。
