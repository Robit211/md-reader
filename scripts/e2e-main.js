// E2E 驱动脚本：electron.exe scripts/e2e-main.js
// require 主进程拿到 IPC handler，复用其窗口，用 executeJavaScript 驱动并抓页面截图
const { app, BrowserWindow, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
require('../main.js'); // 注册 IPC 与菜单，并创建主窗口

const ROOT = path.join(__dirname, '..');
const SAMPLE = path.join(ROOT, 'docs', 'sample.md');
const SECOND = path.join(ROOT, 'docs', 'e2e-second.md');
const NEWDOC = path.join(ROOT, 'docs', 'e2e-newdoc.md');
const SHOT_DIR = path.join(ROOT, 'docs', 'e2e-shots');

let win;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ej = (code) => win.webContents.executeJavaScript(code, true);
const j = (p) => p.replace(/\\/g, '/');

async function shot(name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const file = path.join(SHOT_DIR, name);
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(file, img.toPNG());
      console.log('shot:', file);
      return;
    } catch (err) {
      lastErr = err;
      await sleep(600); // UnknownVizError 多为首帧未合成的瞬态错误，重试
    }
  }
  throw lastErr;
}

async function main() {
  await app.whenReady();
  // 故意用 CRLF 写入：回归验证 textarea 换行归一化不会造成假脏标记
  fs.writeFileSync(SECOND, ['# 第二篇', '', 'E2E 创建的第二个文件，用于多标签测试。', ''].join('\r\n'));

  // 复用主进程创建的窗口
  win = await new Promise((resolve) => {
    const pick = () => {
      const w = BrowserWindow.getAllWindows()[0];
      if (w && !w.webContents.isLoading()) return resolve(w);
      if (w) w.webContents.once('did-finish-load', () => resolve(w));
      else setTimeout(pick, 100);
    };
    pick();
  });
  await sleep(500);
  // 等会话恢复完成，避免清场与恢复赛跑
  for (let i = 0; i < 50 && !(await ej(`window.__bootDone === true`)).valueOf(); i++) await sleep(200);

  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok, detail: detail || '' });
    console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : ''));
  };

  // 0. 清场：关掉会话恢复带来的标签、清空会话
  await ej(`window.__closeAllTabs()`);
  await ej(`window.mdr.setSession({files: [], active: 0})`);
  await sleep(200);

  // 1. 打开示例文档（走真实 IPC 读文件）
  const opened = await ej(`openInTab(${JSON.stringify(j(SAMPLE))}).then(() => __testState())`);
  check('open file via IPC', opened.tabs.length === 1 && opened.active === 0, JSON.stringify(opened));
  await sleep(300);
  const readState = await ej(`({ h1: document.querySelector('#preview h1') && document.querySelector('#preview h1').textContent, tocLinks: document.querySelectorAll('#toc-list a').length, welcomeHidden: document.querySelector('#welcome').hidden, tabbarVisible: !document.querySelector('#tabbar').hidden })`);
  check('preview rendered', readState.h1 === 'MD Reader 示例文档', JSON.stringify(readState));
  check('toc built', readState.tocLinks >= 6, 'toc links = ' + readState.tocLinks);
  check('tabbar visible', readState.tabbarVisible === true && readState.welcomeHidden === true, '');
  const extras = await ej(`({ footnote: !!document.querySelector('#preview sup a[href*="fn"], #preview a[href*="footnote"]'), katex: !!document.querySelector('#preview .katex'), katexFont: (function () { const k = document.querySelector('#preview .katex'); return k ? getComputedStyle(k).fontSize : ''; })() })`);
  check('footnote rendered', extras.footnote === true, JSON.stringify(extras));
  check('katex math rendered', extras.katex === true && extras.katexFont !== '', JSON.stringify({ katexFont: extras.katexFont }));
  const extras2 = await ej(`({ emoji: document.querySelector('#preview').innerText.indexOf('🎉') >= 0, deflist: !!document.querySelector('#preview dl dt'), deflistItems: document.querySelectorAll('#preview dl dd').length })`);
  check('emoji shortcode rendered', extras2.emoji === true, JSON.stringify(extras2));
  check('definition list rendered', extras2.deflist === true && extras2.deflistItems >= 1, JSON.stringify(extras2));
  await sleep(1800);
  const mmd = await ej(`({ diagrams: document.querySelectorAll('#preview .mermaid-diagram').length, svg: document.querySelectorAll('#preview .mermaid-diagram svg').length })`);
  check('mermaid diagram rendered', mmd.diagrams >= 1 && mmd.svg >= 1, JSON.stringify(mmd));
  await shot('1-read-light.png');

  // 1b. 新建空白文档 → 编辑变脏 → 另存写盘 → 关闭
  const nd = await ej(`(function () { newDoc(); return __testState(); })()`);
  check('new doc tab', nd.tabs.length === 2 && nd.active === 1 && nd.tabs[1].name.indexOf('未命名') === 0 && nd.tabs[1].content === '', JSON.stringify({ n: nd.tabs.length, name: nd.tabs[1].name }));
  await sleep(200);
  await ej(`(function () { const ed = document.querySelector('#editor'); ed.value = '# 新建测试\\n\\n第一行内容。'; onEditorInput(); })()`);
  await sleep(200);
  const ndDirty = await ej(`({ dirty: __testState().tabs[1].dirty, path: __testState().tabs[1].path })`);
  check('new doc dirty after edit', ndDirty.dirty === true && ndDirty.path === null, JSON.stringify(ndDirty));
  const savedNd = await ej(`(function () { const t = state.tabs[1]; t.path = ${JSON.stringify(j(NEWDOC))}; t.name = 'e2e-newdoc.md'; return save().then(() => __testState()); })()`);
  await sleep(300);
  const ndFileOk = fs.existsSync(NEWDOC) && fs.readFileSync(NEWDOC, 'utf8').indexOf('新建测试') >= 0;
  check('new doc save writes file', ndFileOk && savedNd.tabs[1].dirty === false, 'path=' + savedNd.tabs[1].path);
  await ej(`closeTab(1)`);
  await sleep(200);
  const afterNd = await ej(`__testState()`);
  check('new doc tab closed', afterNd.tabs.length === 1 && afterNd.active === 0, JSON.stringify({ n: afterNd.tabs.length }));

  // 2. 打开第二个文件 → 两个标签；切回第一个
  const two = await ej(`openInTab(${JSON.stringify(j(SECOND))}).then(() => __testState())`);
  check('second tab opens', two.tabs.length === 2 && two.active === 1, JSON.stringify(two));
  const back = await ej(`(function () { activate(0); return __testState(); })()`);
  check('tab switch', back.active === 0 && back.tabs[0].name === 'sample.md', JSON.stringify(back));
  check('CRLF file not falsely dirty', back.tabs[1].dirty === false, JSON.stringify(back.tabs[1]));

  // 3. 分屏 + 深色 + 预览滚动
  await ej(`setMode('split'); setTheme('dark')`);
  await sleep(300);
  await ej(`document.querySelector('#preview-pane').scrollTop = 1100`);
  await sleep(300);
  const splitState = await ej(`({ mode: document.body.dataset.mode, theme: document.body.dataset.theme, editorVisible: !document.querySelector('#editor').hidden && document.querySelector('#editor').offsetWidth > 0, hljs: document.querySelectorAll('#preview pre code span').length > 0, divider: getComputedStyle(document.querySelector('#editor')).borderLeftWidth })`);
  check('split + dark mode applied', splitState.mode === 'split' && splitState.theme === 'dark', JSON.stringify(splitState));
  check('editor visible in split', splitState.editorVisible === true, '');
  check('code highlighting', splitState.hljs === true, '');
  check('split divider line', splitState.divider === '1px', 'borderLeft=' + splitState.divider);
  await shot('2-split-dark-code.png');

  // 4. 代码块复制按钮 → 剪贴板
  const copyInfo = await ej(`(function () { const b = document.querySelector('#preview .copy-btn'); if (!b) return { ok: false }; b.click(); return { ok: true }; })()`);
  await sleep(400);
  const codeText = await ej(`document.querySelector('#preview pre code').innerText`);
  const clipVal = String(await Promise.resolve(clipboard.readText())); // 兼容同步/异步返回
  check('copy button writes clipboard', copyInfo.ok && clipVal === codeText, 'clip=' + JSON.stringify(clipVal.slice(0, 40)));

  // 5. 搜索：打开、命中高亮、计数、关闭
  await ej(`(function () { openSearch(); const i = document.querySelector('#search-input'); i.value = '示例'; i.dispatchEvent(new Event('input')); })()`);
  await sleep(400);
  const searchState = await ej(`({ open: !document.querySelector('#searchbar').hidden, marks: document.querySelectorAll('#preview mark[data-search]').length, count: document.querySelector('#search-count').textContent })`);
  check('search highlights', searchState.open && searchState.marks >= 1 && searchState.count.includes('/'), JSON.stringify(searchState));
  await ej(`nextMatch(1)`);
  await sleep(200);
  const afterNext = await ej(`document.querySelector('#search-count').textContent`);
  check('search next navigates', afterNext !== searchState.count || searchState.marks === 1, searchState.count + ' -> ' + afterNext);
  await ej(`closeSearch()`);
  const searchClosed = await ej(`({ closed: document.querySelector('#searchbar').hidden, marks: document.querySelectorAll('#preview mark[data-search]').length })`);
  check('search closes cleanly', searchClosed.closed && searchClosed.marks === 0, JSON.stringify(searchClosed));

  // 6. 编辑 → 脏标记 → 保存回写（先清掉上次运行追加的段落，保证幂等）
  await ej(`(function () { const ed = document.querySelector('#editor'); ed.value = ed.value.replace(/\\n\\n## 自动化追加的小节[\\s\\S]*$/, '\\n'); onEditorInput(); })()`);
  await ej(`(function () { const ed = document.querySelector('#editor'); ed.value += "\\n\\n## 自动化追加的小节\\n\\n这是 E2E 追加的内容，应写回原文件。\\n"; onEditorInput(); })()`);
  await sleep(200);
  const dirtyState = await ej(`({ status: document.querySelector('#status-dirty').textContent, dot: document.querySelectorAll('#tabs .tab .tab-dot:not([hidden])').length, tabs: __testState().tabs })`);
  check('dirty indicator + tab dot', dirtyState.status.includes('未保存') && dirtyState.dot === 1 && dirtyState.tabs[0].dirty === true, JSON.stringify(dirtyState));
  await ej(`save()`);
  await sleep(400);
  const savedContent = fs.readFileSync(SAMPLE, 'utf8');
  check('save writes back to .md', savedContent.includes('自动化追加的小节'), 'file now ' + savedContent.length + ' chars');
  const cleanState = await ej(`({ status: document.querySelector('#status-dirty').textContent, dirty: __testState().tabs[0].dirty })`);
  check('dirty cleared after save', cleanState.status === '' && cleanState.dirty === false, JSON.stringify(cleanState));

  // 7. 外部修改：标签干净 → 静默重载
  fs.writeFileSync(SECOND, '# 第二篇\n\n外部修改 marker-external-1。\n');
  await sleep(1200);
  const ext1 = await ej(`__testState().tabs[1]`);
  check('external change auto-reload', ext1 && ext1.content.includes('marker-external-1') && ext1.dirty === false, JSON.stringify(ext1));

  // 8. 外部修改：标签脏 → 提示条；点“重新加载”采纳
  await ej(`(function () { activate(1); const ed = document.querySelector('#editor'); ed.value += '\\n\\n本地脏改动'; onEditorInput(); })()`);
  await sleep(100);
  fs.writeFileSync(SECOND, '# 第二篇\n\n外部修改 marker-external-2。\n');
  await sleep(1200);
  const toastState = await ej(`({ shown: !document.querySelector('#toast').hidden, msg: document.querySelector('#toast-msg').textContent, stillDirty: __testState().tabs[1].dirty })`);
  check('conflict toast on dirty tab', toastState.shown && toastState.msg.includes('e2e-second') && toastState.stillDirty === true, JSON.stringify(toastState));
  await ej(`document.querySelector('#toast-reload').click()`);
  await sleep(300);
  const reloaded = await ej(`({ tab: __testState().tabs[1], toastHidden: document.querySelector('#toast').hidden })`);
  check('reload discards local edit', reloaded.tab.content.includes('marker-external-2') && reloaded.tab.dirty === false && reloaded.toastHidden, JSON.stringify(reloaded));

  // 9. 保存冲突：磁盘被外部改过且未重载 → save 返回 conflict（经 force 路径验证）
  await ej(`(function () { const ed = document.querySelector('#editor'); ed.value += '\\n\\n冲突测试'; onEditorInput(); })()`);
  await sleep(100);
  fs.writeFileSync(SECOND, fs.readFileSync(SECOND, 'utf8') + '\n外部再改一行。\n');
  await sleep(1200); // 等监视器把提示条弹出来（此时基线未刷新 → 保存应报冲突）
  const conflict = await ej(`window.mdr.saveFile(state.tabs[1].path, state.tabs[1].content)`);
  check('save conflict detected', conflict && conflict.conflict === true, JSON.stringify(conflict));
  const forced = await ej(`window.mdr.saveFile(state.tabs[1].path, state.tabs[1].content, true)`);
  check('force save after confirm', forced && forced.path, JSON.stringify(forced));
  await ej(`(function () { const t = state.tabs[1]; t.original = t.content; t.edited = false; updateDirtyUI(); hideToast(); })()`);

  // 10. 关闭标签（无脏 → 直接关）
  await ej(`closeTab(1)`);
  await sleep(300);
  const one = await ej(`__testState()`);
  check('close tab', one.tabs.length === 1 && one.active === 0, JSON.stringify(one));

  // 11. 会话记忆：标签列表持久化
  await ej(`reportSession()`);
  await sleep(900);
  const sess = await ej(`window.mdr.getSession()`);
  check('session persisted', Array.isArray(sess.files) && sess.files.some((p) => p.includes('sample.md')), JSON.stringify(sess));

  // 12. 关闭流程数据结构（不真关窗）
  const ci = await ej(`window.__closeInfo()`);
  check('closeInfo shape', ci && Array.isArray(ci.dirtyTabs) && ci.dirtyTabs.length === 0, JSON.stringify(ci));

  console.log('SUMMARY: ' + results.filter((r) => r.ok).length + '/' + results.length + ' passed');
  fs.writeFileSync(path.join(SHOT_DIR, 'results.json'), JSON.stringify(results, null, 2));

  try {
    for (const f of [SECOND, NEWDOC]) if (fs.existsSync(f)) fs.unlinkSync(f);
  } catch {
    /* 不存在则忽略 */
  }
  app.quit();
}

main().catch((err) => {
  console.error('E2E ERROR:', err && err.stack ? err.stack : err);
  app.quit();
});
