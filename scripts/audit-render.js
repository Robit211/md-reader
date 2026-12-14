// 常见 Markdown 元素支持审计：真实打开一个覆盖全部元素的文件，检查 DOM + 截图
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
// 独立 userData 锁，避免与正在运行的 MD Reader 实例冲突
app.setPath('userData', path.join(os.tmpdir(), 'mdreader-audit'));
require('../main.js');

const ROOT = path.join(__dirname, '..');
const TEMP_MD = path.join(ROOT, 'docs', 'audit-elements.md');
const j = (p) => p.replace(/\\/g, '/');

const TEST_MD = `---
title: 前置元数据测试
author: 测试者
---

# 一级标题

## 二级标题

### 三级标题

普通段落，包含 **加粗**、*斜体*、***粗斜体***、~~删除线~~、\`行内代码\`、[链接](https://example.com)。

引用链接：[示例][ref1]，自动链接：<https://example.com/auto>

## 列表

1. 有序一
2. 有序二

   - 嵌套无序
   - 另一个

- [x] 已完成任务
- [ ] 未完成任务

## 引用

> 引用第一层
> > 嵌套第二层

## 表格

| 左对齐 | 居中 | 右对齐 |
| :--- | :---: | ---: |
| a | b | c |

## 代码

\`\`\`python
print("hi")
\`\`\`

    indented code block

## 分割线

---

<div>
<details><summary>折叠标题</summary>折叠内容 <kbd>Ctrl</kbd> 上标<sup>2</sup><br>换行</details>
</div>

## 脚注

这是一个脚注引用[^1]。

[^1]: 脚注内容。

## 数学

行内公式 $E = mc^2$，块公式：

$$
\\int_0^1 x^2 dx = \\frac{1}{3}
$$

## 实体与转义

&amp; &copy; \\*不是斜体\\*

## emoji 短代码

完成 :tada: 注意 :warning:

## 定义列表

CJK
: 中日韩统一表意文字，指中文、日文、韩文
: 另一种解释

## Mermaid

\`\`\`mermaid
graph TD
  A[开始] --> B{判断}
  B -->|是| C[处理]
  B -->|否| D[结束]
\`\`\`

[ref1]: https://deepseek.com "示例链接"
`;

async function main() {
  await app.whenReady();
  fs.writeFileSync(TEMP_MD, TEST_MD);
  const win = new BrowserWindow({
    width: 1200,
    height: 900,
    show: true,
    webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  await new Promise((resolve) => {
    win.webContents.once('did-finish-load', resolve);
    win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  });
  await new Promise((r) => setTimeout(r, 800));
  const ej = (code) => win.webContents.executeJavaScript(code, true);

  await ej(`openInTab(${JSON.stringify(j(TEMP_MD))})`);
  await new Promise((r) => setTimeout(r, 800));

  const result = await ej(`(function () {
    const p = document.querySelector('#preview');
    const has = (sel) => !!p.querySelector(sel);
    const txt = p.innerText;
    return {
      frontmatter_leaked: txt.indexOf('title: 前置元数据测试') >= 0,
      footnote_ref: has('sup a[href*="fn"], sup a[href*="footnote"]'),
      footnote_literal: txt.indexOf('[^1]') >= 0,
      math_rendered: has('.katex'),
      math_literal: txt.indexOf('$E = mc^2$') >= 0,
      details: has('details'),
      summary: has('summary'),
      kbd: has('kbd'),
      sup: has('sup'),
      table_align: (function () {
        const th = p.querySelector('table th');
        return th ? (th.getAttribute('align') || th.style.textAlign || 'none') : 'no-table';
      })(),
      task_checkbox: has('input[type="checkbox"]'),
      code_highlight: has('pre code span'),
      setext: txt.indexOf('====') >= 0,
      entity: txt.indexOf('©') >= 0,
      escaped_asterisk: txt.indexOf('*不是斜体*') >= 0,
      nested_quote: has('blockquote blockquote'),
      ref_link: !!p.querySelector('a[href="https://deepseek.com"]'),
      katex_css: (function () { const k = p.querySelector('.katex'); return k ? getComputedStyle(k).fontSize : 'none'; })(),
    };
  })()`);
  fs.writeFileSync(path.join(ROOT, 'audit-result.json'), JSON.stringify(result, null, 2));

  // 顶部截图（标题/列表/表格等）
  await ej(`document.querySelector('#preview-pane').scrollTop = 0`);
  await new Promise((r) => setTimeout(r, 400));
  fs.writeFileSync(path.join(ROOT, 'audit-render.png'), (await win.webContents.capturePage()).toPNG());
  // 底部截图（脚注/数学）
  await ej(`document.querySelector('#preview-pane').scrollTop = 999999`);
  await new Promise((r) => setTimeout(r, 400));
  fs.writeFileSync(path.join(ROOT, 'audit-render-bottom.png'), (await win.webContents.capturePage()).toPNG());

  try {
    fs.unlinkSync(TEMP_MD);
  } catch {
    /* 已删除 */
  }
  app.quit();
}

main().catch((e) => {
  console.error(e);
  app.quit();
});
