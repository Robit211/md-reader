// md-reader 渲染层：多标签状态机、渲染、目录、搜索、主题、编辑与保存
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const preview = $('#preview');
const previewPane = $('#preview-pane');
const editor = $('#editor');
const tocAside = $('#toc');
const tocList = $('#toc-list');
const welcome = $('#welcome');
const recentsBox = $('#recents');

const state = {
  tabs: [], // {path, name, content, original} — content 为编辑中的工作副本，original 为加载/保存时的基线
  active: -1,
  mode: 'read', // read | split | edit
  theme: 'system',
  fontSize: 16,
  tocVisible: true,
};

let renderTimer = null;
let tocObserver = null;
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

marked.setOptions({ gfm: true, breaks: false });

// 扩展：脚注（marked-footnote）与数学公式（marked-katex-extension + KaTeX）
// esbuild IIFE 的导出可能是函数本身，也可能是 { default: 函数 }
function vendorFactory(globalValue) {
  if (typeof globalValue === 'function') return globalValue;
  if (globalValue && typeof globalValue.default === 'function') return globalValue.default;
  return null;
}
{
  const footnoteFactory = vendorFactory(window.markedFootnote);
  if (footnoteFactory) {
    try {
      marked.use(footnoteFactory());
    } catch (err) {
      console.warn('footnote extension failed:', err);
    }
  }
  const katexFactory = vendorFactory(window.markedKatex);
  if (katexFactory && window.katex) {
    try {
      marked.use(katexFactory({ throwOnError: false, nonStandard: true }));
    } catch (err) {
      console.warn('katex extension failed:', err);
    }
  }
  const emojiFactory = vendorFactory(window.markedEmojiPlugin);
  if (emojiFactory) {
    try {
      marked.use(emojiFactory());
    } catch (err) {
      console.warn('emoji extension failed:', err);
    }
  }
}

// 定义列表扩展：术语行 + 缩进 ": 定义" 行（PHP Markdown Extra 语法）
{
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const defList = {
    name: 'defList',
    level: 'block',
    start(src) {
      const m = /^([^\n:][^\n]*)\n(?=[ \t]*:[ \t])/m.exec(src);
      return m ? m.index : undefined;
    },
    tokenizer(src) {
      const m = /^([^\n:][^\n]*)\r?\n((?:[ \t]*:[ \t]+[^\n]*(?:\r?\n|$))+)/.exec(src);
      if (!m) return;
      const items = m[2]
        .split(/\r?\n/)
        .filter((l) => /^[ \t]*:[ \t:]/.test(l))
        .map((l) => l.replace(/^[ \t]*:[ \t]+/, '').trim());
      if (!items.length) return;
      return { type: 'defList', raw: m[0], term: m[1].trim(), items };
    },
    renderer(token) {
      const term = marked.parseInline(token.term);
      const items = token.items.map((it) => `<dd>${marked.parseInline(it)}</dd>`).join('');
      return `<dl><dt>${term}</dt>${items}</dl>\n`;
    },
  };
  try {
    marked.use({ extensions: [defList] });
  } catch (err) {
    console.warn('deflist extension failed:', err);
  }
}

// Mermaid 流程图：把 ```mermaid 代码块渲染成 SVG（失败则保留代码块）
let mermaidSeq = 0;
async function renderMermaidBlocks() {
  if (!window.mermaid) return;
  const codes = [...preview.querySelectorAll('pre code.language-mermaid, pre code.lang-mermaid')];
  if (!codes.length) return;
  try {
    window.mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: document.body.dataset.theme === 'dark' ? 'dark' : 'default',
    });
  } catch {
    /* 初始化失败则保持代码块展示 */
  }
  for (const code of codes) {
    const pre = code.closest('pre');
    if (!pre) continue;
    try {
      const { svg } = await window.mermaid.render('mmd-' + ++mermaidSeq, code.textContent);
      const holder = document.createElement('div');
      holder.className = 'mermaid-diagram';
      holder.innerHTML = svg;
      pre.replaceWith(holder);
    } catch {
      /* 语法错误等：保留原代码块 */
    }
  }
}

const cur = () => (state.active >= 0 ? state.tabs[state.active] : null);
const syncActive = () => {
  const t = cur();
  if (t) t.content = editor.value;
};
// textarea 读写会把 CRLF 归一成 LF，脏判断必须先归一化，否则 CRLF 文件一切标签就误报未保存
const normEol = (s) => s.replace(/\r\n/g, '\n');
const isDirty = (t) => t.content !== t.original && normEol(t.content) !== normEol(t.original);

/* ---------- 渲染 ---------- */

function dirOf(p) {
  if (!p) return null;
  const norm = p.replace(/\\/g, '/');
  return norm.slice(0, norm.lastIndexOf('/'));
}

function fileUrl(baseDir, rel) {
  let joined;
  if (/^[a-zA-Z]:[\\/]/.test(rel)) joined = rel.replace(/\\/g, '/'); // 绝对路径
  else joined = baseDir + '/' + rel.replace(/\\/g, '/').replace(/^\.\//, '');
  return encodeURI('file:///' + joined.replace(/^\/+/, '')).replace(/#/g, '%23').replace(/\?/g, '%3F');
}

// 文件开头的 YAML front matter（--- 包裹）不参与预览渲染，编辑器里源码保持原样
function stripFrontMatter(md) {
  const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(md);
  return m ? md.slice(m[0].length) : md;
}

function renderMarkdown(md) {
  let raw;
  try {
    raw = marked.parse(stripFrontMatter(md));
  } catch (err) {
    preview.innerHTML = '<div class="render-error">Markdown 解析失败：' + String(err) + '</div>';
    buildToc(null);
    return;
  }
  const clean = DOMPurify.sanitize(raw, { ADD_ATTR: ['id'] });
  const doc = new DOMParser().parseFromString(clean, 'text/html');

  // 标题加 id（TOC 锚点用）
  const used = new Set();
  doc.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h) => {
    let base = h.textContent.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}\-]/gu, '') || 'section';
    let id = base;
    let n = 2;
    while (used.has(id)) id = base + '-' + n++;
    used.add(id);
    h.id = id;
  });

  // 相对路径图片改写为 file:// 绝对地址（相对 md 文件所在目录）
  const dir = dirOf(cur() && cur().path);
  if (dir) {
    doc.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (src && !/^(https?:|data:|file:)/i.test(src)) img.setAttribute('src', fileUrl(dir, src));
    });
  }

  preview.innerHTML = doc.body.innerHTML;
  preview.querySelectorAll('pre code').forEach((el) => {
    try {
      window.hljs.highlightElement(el);
    } catch { /* 未知语言交给 hljs 自己跳过 */ }
  });
  addCopyButtons();
  buildToc(doc);
  // 分屏输入或重载后恢复搜索高亮
  if (search.open && state.mode !== 'edit') applyPreviewSearch();
  // 异步渲染 mermaid 图（失败保留代码块）
  void renderMermaidBlocks();
}

function addCopyButtons() {
  preview.querySelectorAll('pre').forEach((pre) => {
    const code = pre.querySelector('code');
    if (!code || pre.querySelector('.copy-btn')) return;
    const btn = document.createElement('button');
    btn.className = 'copy-btn';
    btn.type = 'button';
    btn.textContent = '复制';
    btn.addEventListener('click', async () => {
      await window.mdr.writeClipboard(code.innerText);
      btn.textContent = '已复制 ✓';
      setTimeout(() => {
        btn.textContent = '复制';
      }, 1200);
    });
    pre.appendChild(btn);
  });
}

function buildToc(doc) {
  if (tocObserver) {
    tocObserver.disconnect();
    tocObserver = null;
  }
  tocList.innerHTML = '';
  if (!doc) {
    const empty = document.createElement('div');
    empty.id = 'toc-empty';
    empty.textContent = cur() ? '（本文档没有标题）' : '（未打开文件）';
    tocList.appendChild(empty);
    return;
  }
  const headings = [...doc.querySelectorAll('h1,h2,h3')];
  if (!headings.length) {
    const empty = document.createElement('div');
    empty.id = 'toc-empty';
    empty.textContent = '（本文档没有标题）';
    tocList.appendChild(empty);
    return;
  }
  headings.forEach((h) => {
    const a = document.createElement('a');
    a.textContent = h.textContent.trim();
    a.href = '#' + h.id;
    a.dataset.target = h.id;
    if (h.tagName === 'H2') a.classList.add('h2');
    if (h.tagName === 'H3') a.classList.add('h3');
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const t = preview.querySelector('#' + CSS.escape(h.id));
      if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    tocList.appendChild(a);
  });

  // 滚动高亮
  tocObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        tocList.querySelectorAll('a').forEach((a) =>
          a.classList.toggle('active', a.dataset.target === en.target.id)
        );
      });
    },
    { root: previewPane, rootMargin: '0px 0px -70% 0px' }
  );
  headings.forEach((h) => {
    const el = preview.querySelector('#' + CSS.escape(h.id));
    if (el) tocObserver.observe(el);
  });
}

/* ---------- 状态 UI ---------- */

function fileNameOf(p) {
  const norm = p.replace(/\\/g, '/');
  return norm.slice(norm.lastIndexOf('/') + 1);
}

function updateDirtyUI() {
  const t = cur();
  const d = !!(t && isDirty(t));
  $('#status-dirty').textContent = d ? '● 未保存' : '';
  $('#file-name').textContent = (t ? t.name : '') + (d ? ' ●' : '');
  window.mdr.setActive(t ? t.name : '未打开文件', d);
  $('#tabs').querySelectorAll('.tab').forEach((el, i) => {
    const tt = state.tabs[i];
    if (tt) el.querySelector('.tab-dot').hidden = !isDirty(tt);
  });
  updateStatus();
}

function updateStatus() {
  const t = cur();
  $('#status-path').textContent = t ? t.path || '（未保存的新文档）' : '未打开文件';
  const md = state.active >= 0 ? editor.value : '';
  const chars = md.length;
  const words = md.trim() ? md.trim().split(/\s+/).length : 0;
  $('#status-count').textContent = t ? chars + ' 字符 / ' + words + ' 词' : '';
}

function showWelcome(show) {
  welcome.hidden = !show;
}

/* ---------- 会话记忆 ---------- */

let sessTimer = null;
function reportSession() {
  clearTimeout(sessTimer);
  sessTimer = setTimeout(() => {
    window.mdr.setSession({
      files: state.tabs.map((t) => t.path).filter(Boolean),
      active: state.active,
    });
  }, 400);
}

/* ---------- 标签管理 ---------- */

function updateTabbar() {
  const box = $('#tabs');
  $('#tabbar').hidden = state.tabs.length === 0;
  box.innerHTML = '';
  state.tabs.forEach((t, i) => {
    const el = document.createElement('div');
    el.className = 'tab' + (i === state.active ? ' active' : '');
    const dot = document.createElement('span');
    dot.className = 'tab-dot';
    dot.textContent = '●';
    dot.hidden = !isDirty(t);
    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = t.name;
    name.title = t.path || t.name;
    const x = document.createElement('button');
    x.className = 'tab-x';
    x.textContent = '×';
    x.title = '关闭标签';
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(i);
    });
    el.append(dot, name, x);
    el.addEventListener('click', () => activate(i));
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) closeTab(i); // 中键关闭
    });
    box.appendChild(el);
  });
  showWelcome(state.tabs.length === 0);
}

function activate(i) {
  if (i < 0 || i >= state.tabs.length) return;
  if (state.active >= 0 && state.active !== i) syncActive();
  state.active = i;
  const t = state.tabs[i];
  editor.value = t.content;
  renderMarkdown(t.content);
  updateTabbar();
  updateDirtyUI();
  reportSession();
}

async function openInTab(p) {
  p = p.replace(/\//g, '\\'); // 与主进程 path.resolve 的规范路径一致，保证去重/监视匹配
  const existing = state.tabs.findIndex((t) => t.path === p);
  if (existing >= 0) {
    activate(existing);
    return;
  }
  const r = await window.mdr.readFile(p);
  if (!r || r.error) {
    alert('打开失败：' + (r && r.error ? r.error : '未知错误'));
    return;
  }
  state.tabs.push({ path: r.path, name: fileNameOf(r.path), content: r.content, original: r.content, edited: false });
  activate(state.tabs.length - 1);
  refreshRecents();
}

function nextUntitledName() {
  const used = new Set(state.tabs.map((t) => t.name));
  if (!used.has('未命名.md')) return '未命名.md';
  let n = 2;
  while (used.has(`未命名-${n}.md`)) n++;
  return `未命名-${n}.md`;
}

// 新建空白文档：未落盘前 path=null，保存时走另存为
function newDoc() {
  state.tabs.push({ path: null, name: nextUntitledName(), content: '', original: '', edited: false });
  activate(state.tabs.length - 1);
}

async function closeTab(i) {
  const t = state.tabs[i];
  if (!t) return;
  if (state.active === i) syncActive();
  if (isDirty(t)) {
    const choice = await window.mdr.askCloseTab(t.name);
    if (choice !== 'save' && choice !== 'discard') return;
    if (choice === 'save') {
      const ok = await saveTab(t);
      if (!ok) return;
    }
  }
  window.mdr.releaseWatch(t.path);
  if (toastPath === t.path) hideToast();
  state.tabs.splice(i, 1);
  if (!state.tabs.length) {
    state.active = -1;
    editor.value = '';
    updateTabbar();
    updateDirtyUI();
    reportSession();
    return;
  }
  activate(Math.min(i, state.tabs.length - 1));
}

function switchTab(dir) {
  const n = state.tabs.length;
  if (n < 2) return;
  activate((state.active + dir + n) % n);
}

// 测试钩子
window.__testState = () => ({
  tabs: state.tabs.map((t) => ({ path: t.path, name: t.name, dirty: isDirty(t), content: t.content })),
  active: state.active,
  mode: state.mode,
  theme: state.theme,
});
window.__closeAllTabs = () => {
  state.tabs.forEach((t) => window.mdr.releaseWatch(t.path));
  state.tabs = [];
  state.active = -1;
  editor.value = '';
  hideToast();
  updateTabbar();
  updateDirtyUI();
};
window.__closeInfo = () => {
  syncActive();
  return {
    dirtyTabs: state.tabs.filter((t) => isDirty(t)).map((t) => ({ path: t.path, name: t.name, content: t.content })),
  };
};

/* ---------- 文件读写 ---------- */

async function saveTab(t) {
  if (!t.path) {
    const target = await window.mdr.saveFileDialog(t.name);
    if (!target) return false;
    t.path = target;
    t.name = fileNameOf(target);
    updateTabbar();
    if (cur() === t) renderMarkdown(t.content); // 图片相对目录变了
  }
  let r = await window.mdr.saveFile(t.path, t.edited ? t.content : t.original);
  if (r && r.conflict) {
    if (!confirm('“' + t.name + '”已被其他程序修改，确定用当前内容覆盖吗？')) return false;
    r = await window.mdr.saveFile(t.path, t.edited ? t.content : t.original, true);
  }
  if (r && r.error) {
    alert('保存失败：' + r.error);
    return false;
  }
  t.original = t.content;
  t.edited = false;
  updateDirtyUI();
  refreshRecents();
  reportSession();
  return true;
}

async function save() {
  const t = cur();
  if (!t) return;
  await saveTab(t);
}

async function saveAs() {
  const t = cur();
  if (!t) return;
  const target = await window.mdr.saveFileDialog(t.path || t.name);
  if (!target) return;
  t.path = target;
  t.name = fileNameOf(target);
  const r = await window.mdr.saveFile(target, t.edited ? t.content : t.original, true);
  if (r && r.error) {
    alert('保存失败：' + r.error);
    return;
  }
  t.original = t.content;
  t.edited = false;
  renderMarkdown(t.content);
  updateTabbar();
  updateDirtyUI();
  refreshRecents();
  reportSession();
}

async function refreshRecents() {
  const recents = await window.mdr.getRecents();
  recentsBox.innerHTML = '';
  if (!recents.length) return;
  const title = document.createElement('div');
  title.className = 'r-title';
  title.textContent = '最近打开';
  recentsBox.appendChild(title);
  recents.forEach((p) => {
    const b = document.createElement('button');
    b.textContent = fileNameOf(p);
    b.title = p;
    b.addEventListener('click', () => openInTab(p));
    recentsBox.appendChild(b);
  });
}

/* ---------- 外部修改 ---------- */

const externalPending = new Map(); // path → 最新外部内容
let toastPath = null;

function showToast(p, name) {
  toastPath = p;
  $('#toast-msg').textContent = `“${name}”已被外部程序修改`;
  $('#toast').hidden = false;
}

function hideToast() {
  toastPath = null;
  externalPending.clear();
  $('#toast').hidden = true;
}

function applyExternal(t, content) {
  t.content = content;
  t.original = content;
  t.edited = false;
  window.mdr.syncBaseline(t.path); // 保存冲突基线跟随磁盘
  if (cur() === t) {
    editor.value = content;
    renderMarkdown(content);
    updateStatus();
  }
  updateDirtyUI();
}

window.mdr.onExternalChanged(({ path: p, content }) => {
  const t = state.tabs.find((x) => x.path === p);
  if (!t) return;
  if (!isDirty(t)) {
    applyExternal(t, content); // 无本地改动：静默重载
    return;
  }
  externalPending.set(p, content);
  showToast(p, t.name);
});

$('#toast-reload').addEventListener('click', () => {
  const c = externalPending.get(toastPath);
  const t = state.tabs.find((x) => x.path === toastPath);
  if (c != null && t) applyExternal(t, c);
  hideToast();
});
$('#toast-ignore').addEventListener('click', hideToast);

/* ---------- 搜索 ---------- */

const search = { open: false, q: '', marks: [], idx: -1 };

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function clearMarks() {
  preview.querySelectorAll('mark[data-search]').forEach((m) => {
    m.replaceWith(document.createTextNode(m.textContent));
  });
  preview.normalize();
}

function wrapMatches(q) {
  clearMarks();
  if (!q) return;
  const re = new RegExp(escapeRe(q), 'gi');
  const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const parent = node.parentElement;
    if (!parent || parent.closest('mark, button, .copy-btn')) continue;
    const text = node.nodeValue;
    re.lastIndex = 0;
    if (!re.test(text)) continue;
    re.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const mk = document.createElement('mark');
      mk.dataset.search = '1';
      mk.textContent = m[0];
      frag.appendChild(mk);
      last = m.index + m[0].length;
      if (!m[0].length) re.lastIndex++;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.replaceWith(frag);
  }
}

function updateSearchCount() {
  const q = search.q;
  if (!q) {
    $('#search-count').textContent = '';
    return;
  }
  const total = state.mode === 'edit' ? editorSearchTotal(q) : search.marks.length;
  $('#search-count').textContent = total === 0 ? '无结果' : search.idx >= 0 ? `${search.idx + 1}/${total}` : `${total}`;
}

function gotoMark(i) {
  if (!search.marks.length) {
    search.idx = -1;
    updateSearchCount();
    return;
  }
  search.idx = ((i % search.marks.length) + search.marks.length) % search.marks.length;
  search.marks.forEach((m, k) => m.classList.toggle('current', k === search.idx));
  search.marks[search.idx].scrollIntoView({ block: 'center', behavior: 'smooth' });
  updateSearchCount();
}

function applyPreviewSearch() {
  wrapMatches(search.q);
  search.marks = [...preview.querySelectorAll('mark[data-search]')];
  if (search.idx >= search.marks.length) search.idx = 0;
  if (search.marks.length && search.idx < 0) search.idx = 0;
  search.marks.forEach((m, k) => m.classList.toggle('current', k === search.idx));
  updateSearchCount();
}

function editorSearchTotal(q) {
  if (!q) return 0;
  const v = editor.value.toLowerCase();
  const ql = q.toLowerCase();
  let n = 0;
  let i = 0;
  while ((i = v.indexOf(ql, i)) !== -1) {
    n++;
    i += ql.length || 1;
  }
  return n;
}

function editorFind(q, dir) {
  if (!q) return;
  const lower = editor.value.toLowerCase();
  const ql = q.toLowerCase();
  let idx;
  if (dir > 0) idx = lower.indexOf(ql, editor.selectionEnd);
  else idx = lower.lastIndexOf(ql, Math.max(0, editor.selectionStart - 1));
  if (idx === -1) idx = dir > 0 ? lower.indexOf(ql) : lower.lastIndexOf(ql); // 回绕
  if (idx === -1) {
    search.idx = -1;
    updateSearchCount();
    return;
  }
  editor.focus();
  editor.setSelectionRange(idx, idx + q.length);
  search.idx = lower.slice(0, idx).split(ql).length - 1;
  updateSearchCount();
}

function runSearch() {
  search.q = $('#search-input').value;
  if (state.mode === 'edit') {
    const lower = editor.value.toLowerCase();
    const ql = search.q.toLowerCase();
    search.idx = ql ? lower.slice(0, editor.selectionStart).split(ql).length - 1 : -1;
    updateSearchCount();
    return;
  }
  search.idx = -1;
  applyPreviewSearch();
}

function openSearch() {
  if (!state.tabs.length) return;
  search.open = true;
  $('#searchbar').hidden = false;
  const inp = $('#search-input');
  inp.focus();
  inp.select();
  runSearch();
}

function closeSearch() {
  search.open = false;
  $('#searchbar').hidden = true;
  clearMarks();
  search.marks = [];
  search.idx = -1;
  $('#search-count').textContent = '';
}

function nextMatch(dir) {
  if (state.mode === 'edit') {
    editorFind(search.q, dir);
    return;
  }
  gotoMark(search.idx + dir);
}

let searchTimer = null;
$('#search-input').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 120);
});
$('#search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    nextMatch(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeSearch();
  }
});
$('#search-next').addEventListener('click', () => nextMatch(1));
$('#search-prev').addEventListener('click', () => nextMatch(-1));
$('#search-close').addEventListener('click', closeSearch);

/* ---------- 编辑 ---------- */

function onEditorInput() {
  const t = cur();
  if (!t) return;
  t.content = editor.value;
  t.edited = true;
  updateDirtyUI();
  if (state.mode === 'split') {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => renderMarkdown(t.content), 200);
  }
}

// textarea 工具：Tab 缩进、Ctrl+B/I/K 包裹
editor.addEventListener('keydown', (e) => {
  const { selectionStart: s, selectionEnd: en, value } = editor;
  const wrap = (before, after = before) => {
    e.preventDefault();
    const sel = value.slice(s, en) || '文本';
    editor.setRangeText(before + sel + after, s, en, 'select');
    onEditorInput();
  };
  if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    editor.setRangeText('  ', s, en, 'end');
    onEditorInput();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') wrap('**');
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') wrap('*');
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') wrap('[', '](https://)');
});

// 分屏滚动跟随：编辑器比例滚动映射到预览
editor.addEventListener('scroll', () => {
  if (state.mode !== 'split') return;
  const ratio = editor.scrollTop / Math.max(1, editor.scrollHeight - editor.clientHeight);
  previewPane.scrollTop = ratio * (previewPane.scrollHeight - previewPane.clientHeight);
});

/* ---------- 链接跳转 ---------- */

preview.addEventListener('click', async (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  const href = a.getAttribute('href') || '';
  if (!href || href.startsWith('#')) return; // 纯锚点交给浏览器 / TOC
  e.preventDefault();
  if (/^https?:/i.test(href)) {
    window.mdr.openExternal(href);
    return;
  }
  // 相对路径的 .md 链接 → 直接打开那个文件
  const t = cur();
  if (t && t.path && /\.(md|markdown|mdown|mkd|txt)$/i.test(href)) {
    const dir = dirOf(t.path);
    const rel = decodeURIComponent(href.replace(/^file:\/\/\//, ''));
    const target = /^[a-zA-Z]:[\\/]/.test(rel) ? rel : dir.replace(/\//g, '\\') + '\\' + rel.replace(/\//g, '\\');
    openInTab(target);
  }
});

/* ---------- 模式 / 主题 / 字号 ---------- */

function setMode(mode) {
  state.mode = mode;
  document.body.dataset.mode = mode;
  editor.hidden = mode === 'read'; // 显示/隐藏交给 CSS，初始 hidden 属性必须在这里摘掉
  $$('#mode-switch [data-mode-btn]').forEach((b) => b.classList.toggle('active', b.dataset.modeBtn === mode));
  $('#status-mode').textContent = { read: '阅读', split: '分屏', edit: '编辑' }[mode];
  const t = cur();
  if (mode === 'split' && t) renderMarkdown(t.content);
  if (search.open) runSearch(); // 模式切换后搜索目标跟着换
  window.mdr.setPrefs({ mode });
}

function applyTheme() {
  const dark = state.theme === 'system' ? systemDark.matches : state.theme === 'dark';
  document.body.dataset.theme = dark ? 'dark' : 'light';
  $('#hljs-light').disabled = dark;
  $('#hljs-dark').disabled = !dark;
}

function setTheme(theme) {
  state.theme = theme;
  applyTheme();
  window.mdr.setPrefs({ theme });
  // mermaid 等图形跟随主题重渲染
  const t = cur();
  if (t) renderMarkdown(t.content);
}

function setFontSize(size) {
  state.fontSize = Math.min(28, Math.max(12, size));
  document.documentElement.style.setProperty('--fs', state.fontSize + 'px');
  window.mdr.setPrefs({ fontSize: state.fontSize });
}

function setTocVisible(v) {
  state.tocVisible = v;
  tocAside.hidden = !v;
  $('#btn-toc').classList.toggle('active', v);
}

/* ---------- 事件绑定 ---------- */

$('#btn-new').addEventListener('click', newDoc);
$('#btn-open').addEventListener('click', () => window.mdr.openFileDialog());
$('#btn-open-welcome').addEventListener('click', () => window.mdr.openFileDialog());
$('#tab-add').addEventListener('click', newDoc);
$('#btn-save').addEventListener('click', save);
$('#btn-toc').addEventListener('click', () => setTocVisible(!state.tocVisible));
$('#btn-search').addEventListener('click', openSearch);
$('#btn-theme').addEventListener('click', () => {
  const order = ['light', 'dark', 'system'];
  setTheme(order[(order.indexOf(state.theme) + 1) % 3]);
});
$$('#mode-switch [data-mode-btn]').forEach((b) =>
  b.addEventListener('click', () => setMode(b.dataset.modeBtn))
);
editor.addEventListener('input', onEditorInput);
systemDark.addEventListener('change', () => {
  if (state.theme === 'system') applyTheme();
});

// 只接管没有菜单加速键的按键；Ctrl+W/F/Tab 交给菜单（两处都绑会双触发）
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && search.open) closeSearch();
});

// 主进程推来的结果与菜单动作
window.mdr.onFileLoaded((r) => {
  if (r && r.path && !r.error) openInTab(r.path);
});
window.mdr.onMenuAction((action) => {
  if (action === 'new-doc') newDoc();
  else if (action === 'open-dialog') window.mdr.openFileDialog();
  else if (action === 'save') save();
  else if (action === 'save-as') saveAs();
  else if (action === 'close-tab') closeTab(state.active);
  else if (action === 'search') openSearch();
  else if (action === 'tab-next') switchTab(1);
  else if (action === 'tab-prev') switchTab(-1);
  else if (action.startsWith('open-path:')) openInTab(action.slice('open-path:'.length));
  else if (action.startsWith('mode:')) setMode(action.slice(5));
  else if (action === 'toc:on') setTocVisible(true);
  else if (action === 'toc:off') setTocVisible(false);
  else if (action === 'font:+') setFontSize(state.fontSize + 2);
  else if (action === 'font:-') setFontSize(state.fontSize - 2);
  else if (action === 'font:0') setFontSize(16);
  else if (action.startsWith('theme:')) setTheme(action.slice(6));
});

// 拖拽打开
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('dragging');
});
document.addEventListener('dragleave', (e) => {
  if (e.target === document.documentElement || e.relatedTarget === null) document.body.classList.remove('dragging');
});
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  const files = e.dataTransfer.files;
  if (!files || !files.length) return;
  for (const f of files) {
    const p = window.mdr.pathForFile(f);
    if (p) await openInTab(p);
  }
});

/* ---------- 启动：恢复会话 ---------- */

(async () => {
  setMode(state.mode);
  applyTheme();
  setFontSize(state.fontSize);
  setTocVisible(true);
  refreshRecents();

  const sess = await window.mdr.getSession();
  for (const f of sess.files || []) {
    await openInTab(f);
  }
  if (state.tabs.length) {
    const a = Math.min(Math.max(0, sess.active || 0), state.tabs.length - 1);
    activate(a);
  } else {
    showWelcome(true);
  }
  window.__bootDone = true; // E2E 等启动完成后才清场
})();
