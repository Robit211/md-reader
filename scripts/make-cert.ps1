# 生成自签名代码签名证书 → scripts\signing.pfx + signing.pass（均已 gitignore，丢失重跑本脚本再生）
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File scripts\make-cert.ps1
param([string]$Password = 'mdreader-local-signing')
$ErrorActionPreference = 'Stop'

$subject = 'CN=MD Reader (Self-Signed)'
# 清掉同主体的旧证书，避免 Cert:\CurrentUser\My 里堆积
Get-ChildItem 'Cert:\CurrentUser\My' -ErrorAction SilentlyContinue |
  Where-Object { $_.Subject -eq $subject } |
  Remove-Item -ErrorAction SilentlyContinue

$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject $subject `
  -FriendlyName 'MD Reader Self-Signed' -CertStoreLocation 'Cert:\CurrentUser\My' `
  -NotAfter (Get-Date).AddYears(5)

$pfx = Join-Path $PSScriptRoot 'signing.pfx'
$passFile = Join-Path $PSScriptRoot 'signing.pass'
Export-PfxCertificate -Cert $cert -FilePath $pfx -Password (ConvertTo-SecureString $Password -AsPlainText -Force) | Out-Null
Set-Content -Path $passFile -Value $Password -Encoding ASCII -NoNewline

Write-Host "created: $pfx"
Write-Host "thumbprint: $($cert.Thumbprint)"
Write-Host "note: 证书仅存于本机 CurrentUser\My 与上述文件，不会进 git"
