# 第三方组件与许可证声明

FocusReader 在浏览器中通过 CDN 载入以下开源组件。文档内容只在用户浏览器本地处理，不会发送给这些组件的提供方。

| 组件 | 用途 | 版本 | 许可证 |
| --- | --- | --- | --- |
| [JSZip](https://stuk.github.io/jszip/) | EPUB（ZIP）读写 | 3.10.2 | MIT 或 GPL-3.0（双许可，本项目按 MIT 使用） |
| [PDF.js](https://mozilla.github.io/pdf.js/)（pdfjs-dist） | PDF 文字与结构提取 | 4.10.38 | Apache License 2.0 |
| [pdf-lib](https://pdf-lib.js.org/) | PDF 生成（文字层排版） | 1.17.1 | MIT |
| [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) | 字体嵌入与子集化 | 1.1.1 | MIT |
| [Noto Sans CJK](https://github.com/notofonts/noto-cjk)（经 @fontpkg/noto-sans-cjk-sc 分发） | 导出 PDF 的中文字体（常规/加粗，嵌入子集） | 2.4.0 | SIL Open Font License 1.1 |

许可证全文见各组件官方仓库。Noto Sans CJK 字体文件在首次导出中文 PDF 时由浏览器载入并缓存；导出的 PDF 中仅嵌入所用字符的子集，符合 OFL 1.1 的嵌入条款。

此前 V1.0 单文件版中嵌入的第三方 XML 解析库 MIT 许可证声明，随原文件 `index.html.html` 一并保留，未作删除。
