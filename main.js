// md-reader 主进程：窗口、菜单、文件对话框、文件读写、外部修改监视、会话记忆
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

// 窗口启动时若被其他窗口遮挡，Chromium 会判定"被遮挡"而停止绘制，恢复前台后偶发不恢复（白屏）。
// 关掉对被遮挡窗口的后台限制，保证始终出帧。
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const MD_EXTS = ['md', 'markdown', 'mdown', 'mkd', 'txt'];
const OPEN_FILTERS = [
  { name: 'Markdown 文档', extensions: ['md', 'markdown', 'mdown', 'mkd'] },
  { name: '文本文件', extensions: ['txt'] },
  { name: '所有文件', extensions: ['*'] },
];

let win = null;
let forceClose = false; // 关闭流程走完后置位，跳过 close 拦截
let config = {
  recents: [],
  theme: 'system',
  mode: 'read',
  fontSize: 16,
  session: { files: [], active: 0 },
  bounds: null,
};

const mtimes = new Map(); // path → 已知 mtime（检测外部修改 / 保存冲突）
const dirWatchers = new Map(); // dir → { watcher, files: Map<path, content> }
const changeTimers = new Map(); // path → debounce timer

function configFile() {
  return path.join(app.getPath('userData'), 'config.json');
}

function loadConfig() {
  try {
    // 容忍 BOM：Windows 上手编配置文件常带 UTF-8 BOM，直接 JSON.parse 会失败
    const raw = fs.readFileSync(configFile(), 'utf8').replace(/^﻿/, '');
    config = { ...config, ...JSON.parse(raw) };
    if (!Array.isArray(config.recents)) config.recents = [];
    if (!config.session || !Array.isArray(config.session.files)) config.session = { files: [], active: 0 };
  } catch {
    /* 首次运行没有配置文件 */
  }
}

function saveConfig() {
  try {
    fs.writeFileSync(configFile(), JSON.stringify(config, null, 2), 'utf8');
  } catch {
    /* 配置写失败不影响主流程 */
  }
}

function pushRecent(filePath) {
  config.recents = [filePath, ...config.recents.filter((p) => p !== filePath)].slice(0, 10);
  saveConfig();
  buildMenu();
}

function isMarkdownPath(p) {
  if (!p) return false;
  const ext = path.extname(p).slice(1).toLowerCase();
  return MD_EXTS.includes(ext);
}

function setTitle(name, dirty) {
  if (!win) return;
  win.setTitle(`${name || '未打开文件'}${dirty ? ' ●' : ''} — MD Reader`);
}

async function readFileContent(filePath) {
  const stat = await fsp.stat(filePath);
  if (stat.size > 20 * 1024 * 1024) {
    throw new Error('文件超过 20 MB，不支持打开');
  }
  const buf = await fsp.readFile(filePath);
  // 有 BOM 时去 BOM；utf8 无法表示的字符在渲染层可容忍
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}

async function openPath(filePath) {
  filePath = path.resolve(filePath); // 统一为反斜杠规范路径，监视/事件匹配都依赖它
  if (!isMarkdownPath(filePath)) {
    dialog.showMessageBox(win, {
      type: 'warning',
      message: '只支持 .md / .markdown / .mdown / .mkd / .txt 文件',
    });
    return null;
  }
  const content = await readFileContent(filePath);
  const stat = await fsp.stat(filePath);
  mtimes.set(filePath, stat.mtimeMs);
  watchFile(filePath);
  pushRecent(filePath);
  return { path: filePath, content };
}

async function askOpenDialog() {
  const r = await dialog.showOpenDialog(win, {
    title: '打开 Markdown 文件',
    filters: OPEN_FILTERS,
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return openPath(r.filePaths[0]);
}

// ---------- 文件监视：目录级 watcher + 按文件过滤（编辑器常以替换方式写文件） ----------

function markKnown(filePath, content) {
  const entry = dirWatchers.get(path.dirname(path.resolve(filePath)));
  if (entry && entry.files.has(path.resolve(filePath))) entry.files.set(path.resolve(filePath), content);
}

function watchFile(filePath) {
  filePath = path.resolve(filePath);
  const dir = path.dirname(filePath);
  let entry = dirWatchers.get(dir);
  if (!entry) {
    const files = new Map();
    let watcher;
    try {
      watcher = fs.watch(dir, { persistent: false }, (_event, fname) => {
        if (fname) scheduleChange(path.join(dir, fname));
      });
    } catch {
      return; // 目录不可监视不影响打开
    }
    watcher.on('error', () => {
      try {
        watcher.close();
      } catch { /* 已关闭 */ }
      dirWatchers.delete(dir);
    });
    entry = { watcher, files };
    dirWatchers.set(dir, entry);
  }
  if (!entry.files.has(filePath)) {
    try {
      entry.files.set(filePath, fs.readFileSync(filePath, 'utf8'));
    } catch { /* 打开后立刻被删的极端情况 */ }
  }
}

function scheduleChange(full) {
  full = path.resolve(full);
  const entry = dirWatchers.get(path.dirname(full));
  if (!entry || !entry.files.has(full)) return;
  clearTimeout(changeTimers.get(full));
  changeTimers.set(
    full,
    setTimeout(() => {
      changeTimers.delete(full);
      void notifyExternal(full, entry);
    }, 150)
  );
}

async function notifyExternal(full, entry) {
  if (forceClose || !win || win.isDestroyed()) return;
  let content;
  try {
    const stat = await fsp.stat(full);
    content = (await fsp.readFile(full, 'utf8')).replace(/^\uFEFF/, '');
    void stat;
  } catch {
    return; // 文件被删除/暂时不可读
  }
  if (content === entry.files.get(full)) return;
  entry.files.set(full, content);
  // 注意：这里不更新 mtimes（保存冲突基线）——渲染层重载该内容时调 file:sync-baseline 刷新
  win.webContents.send('file:external-changed', { path: full, content });
}

function releaseWatch(filePath) {
  filePath = path.resolve(filePath);
  const dir = path.dirname(filePath);
  const entry = dirWatchers.get(dir);
  if (!entry) return;
  entry.files.delete(filePath);
  clearTimeout(changeTimers.get(filePath));
  changeTimers.delete(filePath);
  if (!entry.files.size) {
    try {
      entry.watcher.close();
    } catch { /* 已关闭 */ }
    dirWatchers.delete(dir);
  }
}

// ---------- 保存 ----------

async function saveTo(filePath, content) {
  filePath = path.resolve(filePath);
  await fsp.writeFile(filePath, content, 'utf8');
  watchFile(filePath);
  markKnown(filePath, content);
  const stat = await fsp.stat(filePath);
  mtimes.set(filePath, stat.mtimeMs);
  pushRecent(filePath);
  return filePath;
}

// ---------- 关闭流程（多标签） ----------

function handleClose(e) {
  if (forceClose) return;
  e.preventDefault(); // 必须同步执行，异步后再调用拦不住关闭
  if (!win || win.isDestroyed()) return;
  void doCloseFlow();
}

async function doCloseFlow() {
  let info;
  try {
    info = await win.webContents.executeJavaScript('window.__closeInfo()');
  } catch {
    info = null;
  }
  const dirtyTabs = (info && info.dirtyTabs) || [];
  if (!dirtyTabs.length) {
    saveBounds();
    forceClose = true;
    win.destroy();
    return;
  }
  const r = dialog.showMessageBoxSync(win, {
    type: 'warning',
    message: `${dirtyTabs.length} 个文档有未保存的修改`,
    detail: dirtyTabs.map((t) => t.name).join('\n'),
    buttons: ['全部保存并关闭', '放弃修改并关闭', '取消'],
    defaultId: 0,
    cancelId: 2,
  });
  if (r === 2) return; // 取消
  if (r === 1) {
    saveBounds();
    forceClose = true;
    win.destroy();
    return;
  }
  for (const t of dirtyTabs) {
    let target = t.path;
    if (!target) {
      const s = await dialog.showSaveDialog(win, {
        title: `保存 ${t.name}`,
        defaultPath: path.join(app.getPath('documents'), t.name),
        filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
      });
      if (s.canceled || !s.filePath) return; // 中途取消则放弃整个关闭
      target = s.filePath;
    }
    try {
      await saveTo(target, t.content);
    } catch (err) {
      dialog.showMessageBox(win, { type: 'error', message: '保存失败：' + err.message });
      return;
    }
  }
  saveBounds();
  forceClose = true;
  win.destroy();
}

// ---------- 窗口尺寸记忆 ----------

let boundsTimer = null;
function saveBounds() {
  if (!win || win.isDestroyed()) return;
  config.bounds = win.getBounds();
  saveConfig();
}
function scheduleSaveBounds() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(saveBounds, 500);
}

// ---------- 菜单 ----------

function send(action) {
  if (win && !win.isDestroyed()) win.webContents.send('menu:action', action);
}

function buildMenu() {
  const recentItems = config.recents.length
    ? config.recents.map((p, i) => ({
        label: `&${(i + 1) % 10} ${p}`,
        click: () => send('open-path:' + p),
      }))
    : [{ label: '（暂无最近文件）', enabled: false }];

  const template = [
    {
      label: '文件',
      submenu: [
        { label: '新建', accelerator: 'CmdOrCtrl+N', click: () => send('new-doc') },
        { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => send('open-dialog') },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-as') },
        { label: '关闭当前标签', accelerator: 'CmdOrCtrl+W', click: () => send('close-tab') },
        { type: 'separator' },
        ...recentItems,
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '查找…', accelerator: 'CmdOrCtrl+F', click: () => send('search') },
        { type: 'separator' },
        { label: '阅读模式', type: 'radio', checked: config.mode === 'read', click: () => send('mode:read') },
        { label: '分屏模式', type: 'radio', checked: config.mode === 'split', click: () => send('mode:split') },
        { label: '编辑模式', type: 'radio', checked: config.mode === 'edit', click: () => send('mode:edit') },
        { type: 'separator' },
        { label: '目录', type: 'checkbox', checked: true, click: (mi) => send('toc:' + (mi.checked ? 'on' : 'off')) },
        { type: 'separator' },
        { label: '下一个标签', accelerator: 'Ctrl+Tab', click: () => send('tab-next') },
        { label: '上一个标签', accelerator: 'Ctrl+Shift+Tab', click: () => send('tab-prev') },
        { type: 'separator' },
        { label: '放大字体', accelerator: 'CmdOrCtrl+=', click: () => send('font:+') },
        { label: '缩小字体', accelerator: 'CmdOrCtrl+-', click: () => send('font:-') },
        { label: '重置字体', accelerator: 'CmdOrCtrl+0', click: () => send('font:0') },
        { type: 'separator' },
        { label: '浅色主题', type: 'radio', checked: config.theme === 'light', click: () => send('theme:light') },
        { label: '深色主题', type: 'radio', checked: config.theme === 'dark', click: () => send('theme:dark') },
        { label: '跟随系统', type: 'radio', checked: config.theme === 'system', click: () => send('theme:system') },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于 MD Reader',
          click: () =>
            dialog.showMessageBox(win, {
              type: 'info',
              title: '关于',
              message: `MD Reader v${app.getVersion()}`,
              detail: 'Markdown 阅读 / 编辑桌面应用（多标签）\nElectron ' + process.versions.electron,
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- 窗口 ----------

function createWindow() {
  const b = config.bounds;
  const validBounds = b && Number.isFinite(b.width) && Number.isFinite(b.height) && b.width >= 720 && b.height >= 520;
  win = new BrowserWindow({
    ...(validBounds ? { x: b.x, y: b.y, width: b.width, height: b.height } : { width: 1240, height: 820 }),
    minWidth: 720,
    minHeight: 520,
    show: false, // 配合 ready-to-show：首帧就绪前不显示
    title: 'MD Reader',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    backgroundColor: '#202124',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false, // 被遮挡/后台时不节流渲染，避免白屏
    },
  });
  // 首帧渲染完成再显示，避免白屏闪烁与"可见但未出帧"的卡死态
  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', handleClose);
  win.on('resize', scheduleSaveBounds);
  win.on('move', scheduleSaveBounds);
  win.on('closed', () => {
    win = null;
  });
}

// 单实例：再次启动时把文件参数转给已有窗口（支持“打开方式”关联）
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      const file = argv.find((a) => isMarkdownPath(a));
      if (file) win.webContents.send('file-loaded', { path: path.resolve(file) });
    }
  });

  app.whenReady().then(() => {
    loadConfig();
    buildMenu();
    createWindow();

    // 命令行带文件参数（右键“打开方式”）：等页面加载完再推送，避免 IPC 早于监听注册
    const argFile = process.argv
      .slice(app.isPackaged ? 1 : 0)
      .find((a) => isMarkdownPath(a) && fs.existsSync(a));
    if (argFile) {
      const p = path.resolve(argFile);
      win.webContents.once('did-finish-load', () => {
        win.webContents.send('file-loaded', { path: p });
      });
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  app.quit();
});

/* ---------- IPC ---------- */

// 注册 IPC 通道；e2e 驱动脚本 require 本模块时也会走到这里
function registerIpc() {
  ipcMain.handle('dialog:open-file', async () => {
    try {
      return await askOpenDialog();
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('file:read', async (_e, filePath) => {
    try {
      return await openPath(filePath);
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('dialog:save-file', async (_e, defaultPath) => {
    const r = await dialog.showSaveDialog(win, {
      title: '保存 Markdown 文件',
      filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
      defaultPath:
        typeof defaultPath === 'string' && defaultPath
          ? defaultPath.includes(path.sep)
            ? defaultPath
            : path.join(app.getPath('documents'), defaultPath)
          : path.join(app.getPath('documents'), '未命名.md'),
    });
    return r.canceled ? null : r.filePath;
  });

  // force=true 跳过外部修改冲突检测（用户已确认覆盖）
  ipcMain.handle('file:save', async (_e, filePath, content, force) => {
    try {
      const rp = path.resolve(filePath);
      if (!force && fs.existsSync(rp)) {
        const st = await fsp.stat(rp);
        const known = mtimes.get(rp);
        if (known != null && st.mtimeMs !== known) return { conflict: true };
      }
      const saved = await saveTo(rp, content);
      return { path: saved };
    } catch (err) {
      return { error: err.message };
    }
  });

  // 渲染层接受外部修改内容（重载）后，把保存冲突基线刷成当前磁盘状态
  ipcMain.handle('file:sync-baseline', async (_e, filePath) => {
    try {
      const st = await fsp.stat(path.resolve(filePath));
      mtimes.set(path.resolve(filePath), st.mtimeMs);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.on('state:set-active', (_e, payload) => {
    if (!payload || typeof payload !== 'object') return;
    setTitle(payload.name, !!payload.dirty);
  });

  // 渲染层持久化偏好（模式/主题/字号），同时刷新菜单的 radio 勾选状态
  ipcMain.on('state:set-prefs', (_e, prefs) => {
    if (!prefs || typeof prefs !== 'object') return;
    if (['read', 'split', 'edit'].includes(prefs.mode)) config.mode = prefs.mode;
    if (['light', 'dark', 'system'].includes(prefs.theme)) config.theme = prefs.theme;
    if (Number.isFinite(prefs.fontSize)) config.fontSize = prefs.fontSize;
    saveConfig();
    buildMenu();
  });

  ipcMain.handle('recents:get', () => config.recents.filter((p) => fs.existsSync(p)));

  // 会话记忆：标签列表 + 激活下标
  ipcMain.handle('session:get', () => ({
    files: config.session.files.filter((p) => fs.existsSync(p)).slice(0, 10),
    active: Number.isInteger(config.session.active) ? config.session.active : 0,
  }));
  ipcMain.on('session:set', (_e, s) => {
    if (!s || !Array.isArray(s.files)) return;
    config.session = {
      files: s.files.filter((p) => typeof p === 'string' && fs.existsSync(p)).slice(0, 10),
      active: Number.isInteger(s.active) ? s.active : 0,
    };
    saveConfig();
  });

  // 标签关闭时释放文件监视
  ipcMain.on('watch:release', (_e, p) => {
    if (typeof p === 'string' && p) releaseWatch(p);
  });

  // 关闭脏标签前的三选一对话框
  ipcMain.handle('ask:close-tab', (_e, name) => {
    const r = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: `"${name}" 有未保存的修改`,
      buttons: ['保存', '不保存', '取消'],
      defaultId: 0,
      cancelId: 2,
    });
    return ['save', 'discard', 'cancel'][r];
  });

  ipcMain.handle('clipboard:write', (_e, text) => {
    clipboard.writeText(String(text == null ? '' : text));
    return true;
  });

  ipcMain.handle('shell:open-external', (_e, url) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
}

registerIpc();

module.exports = { registerIpc };
