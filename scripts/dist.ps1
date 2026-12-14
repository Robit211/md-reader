# 打包入口：把 electron-builder 的工具缓存固定到项目 F 盘，避免占 C
# electron 运行时本体走 package.json 的 electronDist（node_modules 现成的），打包时零下载
# 用法：pnpm dist（NSIS 安装包，默认） / pnpm dist:portable（便携版）
param([ValidateSet('nsis', 'portable')][string]$Target = 'nsis')
$root = Split-Path $PSScriptRoot -Parent

$cacheRoot = Join-Path $root '_缓存'
$env:ELECTRON_BUILDER_CACHE = Join-Path $cacheRoot 'electron-builder'

# 自签名代码签名：存在 signing.pfx 时启用（electron-builder 认 CSC_LINK/CSC_KEY_PASSWORD）
# 证书由 scripts\make-cert.ps1 生成，材料已 gitignore
$pfx = Join-Path $PSScriptRoot 'signing.pfx'
$passFile = Join-Path $PSScriptRoot 'signing.pass'
if ((Test-Path $pfx) -and (Test-Path $passFile)) {
  $env:CSC_LINK = $pfx
  $env:CSC_KEY_PASSWORD = [System.IO.File]::ReadAllText($passFile).Trim()
}

# 大陆网络默认走 npmmirror；已设置过的外部变量不覆盖
if (-not $env:ELECTRON_MIRROR) { $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/' }
if (-not $env:ELECTRON_BUILDER_BINARIES_MIRROR) { $env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/' }

& node (Join-Path $root 'node_modules\electron-builder\cli.js') --win $Target @args
exit $LASTEXITCODE
