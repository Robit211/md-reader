# md-reader

Markdown 阅读 / 编辑桌面应用（Electron）。

![阅读模式](docs/screenshots/read-light.png)

![分屏模式](docs/screenshots/split-dark.png)

## 功能

- **多标签**：同时打开多个 .md，标签栏切换/中键或 × 关闭（脏标签弹 保存/不保存/取消），Ctrl+Tab 切换、Ctrl+W 关闭
- **新建文档**：Ctrl+N / 工具栏「新建」/ 标签栏「+」创建空白 `未命名.md`（重复则 未命名-2 递增），保存时走另存为
- **三种视图**：阅读（渲染 + 目录导航 + 滚动高亮）、分屏（源码 + 实时预览 + 滚动跟随）、编辑（纯源码）
- **查找**：Ctrl+F 全文搜索——预览模式高亮命中并 1/N 导航，编辑模式按选区定位跳转
- **外部修改感知**：文件被其他程序改动时，无本地改动自动重载；有本地改动弹提示条（重新加载 / 忽略）；保存前检测磁盘冲突，确认后才覆盖
- **打开方式**：菜单 / 工具栏 / 拖拽（支持一次拖多个）/ 命令行参数（可做"打开方式"关联）/ 最近 10 个文件
- **会话记忆**：重开自动恢复上次的标签、激活位置、窗口大小位置；模式/主题/字号同样持久化
- **编辑保存**：Ctrl+S 写回原文件，另存为 Ctrl+Shift+S，关闭窗口时未保存标签统一确认
- **主题**：浅色 / 深色 / 跟随系统，代码高亮同步切换；字号 Ctrl+= / Ctrl+- / Ctrl+0
- **代码块**：悬停出现复制按钮；相对路径图片按 .md 所在目录解析；外部链接走系统浏览器；相对 .md 链接可直接跳转打开

## 支持的 Markdown 元素

- **CommonMark + GFM**：标题（ATX/Setext）、加粗/斜体/粗斜体、删除线、行内代码、列表（有序/无序/嵌套/任务列表）、引用（可嵌套）、链接（行内/引用式/自动链接）、图片、表格（含对齐）、围栏与缩进代码块（语法高亮）、分隔线、HTML 直通（`<details>`/`<summary>`/`<kbd>`/`<sup>` 等，经 DOMPurify 消毒）、实体引用与转义
- **扩展**：脚注（marked-footnote，文末带返回链接）、KaTeX 数学（`$行内$` 与 `$$块级$$`）、emoji 短代码（`:tada:` 等，全量 gemoji 表情）、定义列表（术语行 + `: 定义` 行，支持多条单行定义）、Mermaid 图（` ```mermaid ` 代码块渲染为 SVG，语法错误自动回退为代码块）、YAML front matter（预览中隐藏，源码保留）
- **明确不支持**：`:::容器` 语法、文件包含（!include）、脚注之外的自定义标记

## 运行

```powershell
pnpm install          # 首次；会自动下载 Electron 二进制并生成 renderer/vendor
pnpm start            # 开发运行
pnpm start -- docs\sample.md   # 带文件启动
pnpm dist             # 打包 NSIS 安装包（带安装/卸载向导）→ dist\MD-Reader-Setup-<版本>.exe
pnpm dist:portable    # 打包便携单文件 → dist\MD Reader <版本>.exe
```

直接运行也可：`node_modules\electron\dist\electron.exe <项目目录> [文件.md]`

### 打包说明

- `pnpm dist` → **NSIS 安装包** `dist\MD-Reader-Setup-<版本>.exe`（自解压）：**安装向导全中文**（electron-builder 自带 zh_CN 消息 + MUI 按系统语言选简体中文），可选安装目录、创建桌面/开始菜单快捷方式；按用户安装到 `%LOCALAPPDATA%\Programs\MD Reader`，**不需要管理员权限**
- **卸载**：「设置 → 应用 → MD Reader」，或开始菜单的卸载入口，运行 `Uninstall MD Reader.exe`（同样有中文向导）；卸载保留用户配置（会话/偏好），要清干净手动删 `%APPDATA%\md-reader` 即可
- **文件关联**：安装时自动注册 `.md`/`.markdown`/`.mdown`/`.mkd`，双击直接用 MD Reader 打开，或在「打开方式」列表里选择；卸载时一并移除
- `pnpm dist:portable` → 便携单文件版 `dist\MD Reader <版本>.exe`（免安装，双击即用）
- **代码签名（自签名）**：`scripts\make-cert.ps1` 生成证书到 `scripts\signing.pfx` + `signing.pass`（已 gitignore，丢失重跑再生），`pnpm dist` 检测到证书即自动签名安装包、应用主程序和卸载器；证书只装在本机 `CurrentUser\My`，**不进仓库**；注意：自签名无公网信誉，Windows SmartScreen 首次运行仍可能提示"未知发布者"，属预期
- **缓存不占 C 盘**：`package.json` 的 `electronDist` 直接用 node_modules 里现成的 Electron 运行时（打包零下载）；`scripts/dist.ps1` 把 electron-builder 工具缓存（nsis/winCodeSign 等）固定到项目 `_缓存\`（已 gitignore），镜像默认走 npmmirror，外部已设置的镜像变量不覆盖；**该脚本必须保持 UTF-8 带 BOM**（`pnpm dist` 走 PowerShell 5.1，无 BOM 会被按 GBK 读成乱码路径）
- **依赖不进 asar**：`build.files` 里排除 `**/node_modules/**`，运行时只依赖 `renderer/vendor` 的打包副本（否则 mermaid npm 包 125MB 会被整包塞进 asar，安装包从 ~120MB 涨到 154MB）
- **白屏防护**：窗口 `show:false` + 首帧 `ready-to-show` 才显示，并关闭 Chromium 对被遮挡窗口的后台限制（后台启动被其他窗口盖住时不再出现"可见但白屏"的卡死态）
- 未配置公网 CA 证书时走自签名（见上）；杀软可能误报安装包，属 electron-builder 常见现象

## 结构

- `main.js` — 主进程：窗口、菜单、文件对话框与读写、最近文件、关闭确认（`module.exports = { registerIpc }` 供 E2E 复用）
- `preload.js` — contextBridge 安全桥
- `renderer/` — `index.html` + `style.css`（CSS 变量双主题）+ `app.js`（marked + DOMPurify + highlight.js）
- `assets/icon.ico` — 应用图标（窗口 / 任务栏 / 打包）：二次元看板娘 + 右下角 M↓ 徽章
  - 生成管线：`scripts/make_anime_icon.py`（本地 SD WebUI 生成底图 → 圆角透明角 → 程序绘制 M↓ 徽章 → 多尺寸 ico）
  - `assets/icon-source.png` 是选定的模型输出原图（seed 1126317023，Animagine XL 3.1）；换图重跑 `python scripts/make_anime_icon.py assets\icon-source.png`
  - 第一版程序绘制的「M↓」图标备份在 `assets/icon-classic.ico`
- `scripts/vendor.js` — postinstall：把浏览器版依赖拷进 `renderer/vendor`（marked/purify/hljs/katex + 两个 marked 插件由 esbuild 打成 IIFE），改依赖后重跑
- `scripts/e2e-main.js` — E2E 驱动：复用主窗口，executeJavaScript 驱动 + capturePage 截图，结果写 `docs/e2e-shots/`（已 gitignore，不入库）
- `docs/sample.md` — 渲染验证样例（E2E 会临时追加内容并保存，属预期行为）

## 已知边界

- E2E 的关窗/关标签确认对话框只验证数据结构与脏标记，真实对话框需人工确认
- 编辑过的 CRLF 文件保存时会写成 LF（textarea 换行归一化）；未编辑的保存保持原字节
- pnpm v11 要求把可执行 install 脚本的依赖写进 `pnpm-workspace.yaml` 的 `onlyBuiltDependencies`（electron / esbuild）
- `docs/sample.md` 会被 E2E 追加/回写测试段落，属预期行为
