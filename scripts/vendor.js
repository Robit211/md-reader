// postinstall：把三个库的浏览器版文件拷进 renderer/vendor，路径固定，避免跟 node_modules 布局耦合
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const vendor = path.join(root, 'renderer', 'vendor');
fs.mkdirSync(vendor, { recursive: true });

const copies = [
  ['marked/lib/marked.umd.js', 'marked.min.js'],
  ['dompurify/dist/purify.min.js', 'purify.min.js'],
  ['highlight.js/styles/github.min.css', 'github.min.css'],
  ['highlight.js/styles/github-dark.min.css', 'github-dark.min.css'],
];

for (const [src, dest] of copies) {
  const from = path.join(root, 'node_modules', src);
  fs.copyFileSync(from, path.join(vendor, dest));
  console.log('vendor: copied', dest);
}

// highlight.js 的 npm 包只带 CJS/ESM，没有浏览器 UMD，用 esbuild 打一个
const esbuild = require('esbuild');
esbuild
  .build({
    entryPoints: [path.join(root, 'node_modules', 'highlight.js', 'lib', 'common.js')],
    bundle: true,
    minify: true,
    format: 'iife',
    globalName: 'hljs',
    outfile: path.join(vendor, 'highlight.min.js'),
    logLevel: 'warning',
  })
  .then(() => console.log('vendor: bundled highlight.min.js'))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });

// KaTeX：数学公式渲染（UMD 内核 + 样式 + 字体）
const katexDist = path.join(root, 'node_modules', 'katex', 'dist');
for (const [src, dest] of [
  ['katex.min.js', 'katex.min.js'],
  ['katex.min.css', 'katex.min.css'],
]) {
  fs.copyFileSync(path.join(katexDist, src), path.join(vendor, dest));
  console.log('vendor: copied', dest);
}
fs.cpSync(path.join(katexDist, 'fonts'), path.join(vendor, 'fonts'), { recursive: true });
console.log('vendor: copied katex fonts');

// Mermaid：流程图/时序图等渲染引擎（UMD 单文件）
const mermaidDist = path.join(root, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js');
fs.copyFileSync(mermaidDist, path.join(vendor, 'mermaid.min.js'));
console.log('vendor: copied mermaid.min.js');

// marked 插件（脚注/数学/emoji）也只有 CJS/ESM，esbuild 打成 IIFE；
// katex 通过 shim 引用 window.katex，避免把 katex 重复打包一份
const katexShim = path.join(__dirname, 'katex-shim.js');
for (const [entry, globalName, outfile] of [
  [path.join(root, 'node_modules', 'marked-footnote', 'dist', 'index.cjs'), 'markedFootnote', 'marked-footnote.min.js'],
  [path.join(root, 'node_modules', 'marked-katex-extension', 'lib', 'index.cjs'), 'markedKatex', 'marked-katex.min.js'],
  [path.join(__dirname, 'vendor-entry-emoji.js'), 'markedEmojiPlugin', 'marked-emoji.min.js'],
]) {
  esbuild
    .build({
      entryPoints: [entry],
      bundle: true,
      minify: true,
      format: 'iife',
      globalName,
      outfile: path.join(vendor, outfile),
      alias: { katex: katexShim },
      logLevel: 'warning',
    })
    .then(() => console.log('vendor: bundled', outfile))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}

// pnpm 后续 add/install 会按内容寻址重建 electron 包目录，冲掉 postinstall 解出的 dist
// （store 里存的是 postinstall 之前的原始包）。缺了就用 electron 自带 install.js 还原：
// 有本地缓存时秒级完成，无缓存时走 npmmirror 下载。
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
if (!fs.existsSync(electronExe)) {
  const { spawnSync } = require('child_process');
  const env = { ...process.env };
  if (!env.ELECTRON_MIRROR) env.ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/';
  console.log('vendor: electron dist missing, restoring via install.js ...');
  const r = spawnSync(process.execPath, [path.join(root, 'node_modules', 'electron', 'install.js')], {
    env,
    stdio: 'inherit',
  });
  if (r.status !== 0) {
    console.error('vendor: electron dist restore failed');
    process.exitCode = 1;
  } else {
    console.log('vendor: electron dist restored');
  }
}
