# CDP 诊断：打包版白屏是页面问题还是窗口呈现问题
Add-Type -AssemblyName System.Web
$root = Split-Path $PSScriptRoot -Parent
$exe = Join-Path $root 'dist\win-unpacked\MD Reader.exe'
$proc = Start-Process -FilePath $exe -ArgumentList '--remote-debugging-port=9444' -PassThru
Start-Sleep -Seconds 12

$targets = $null
for ($i = 0; $i -lt 10 -and -not $targets; $i++) {
  try { $targets = Invoke-RestMethod 'http://127.0.0.1:9444/json/list' -TimeoutSec 3 } catch { Start-Sleep -Seconds 2 }
}
if (-not $targets) { Write-Output 'CDP not reachable'; exit 1 }
$page = $targets | Where-Object { $_.type -eq 'page' } | Select-Object -First 1
Write-Output "target: title='$($page.title)' url=$($page.url)"

$ws = New-Object System.Net.WebSockets.ClientWebSocket
$ct = [System.Threading.CancellationToken]::None
$ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, $ct).Wait()

function Send-Cdp($id, $method, $params) {
  $msg = @{ id = $id; method = $method } | ConvertTo-Json -Compress -Depth 5
  if ($params) { $msg = @{ id = $id; method = $method; params = $params } | ConvertTo-Json -Compress -Depth 5 }
  $bytes = [Text.Encoding]::UTF8.GetBytes($msg)
  $seg = New-Object System.ArraySegment[byte] -ArgumentList @(, $bytes)
  $ws.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $ct).Wait()
}
function Recv-Cdp {
  $buf = New-Object byte[] 65536
  $seg = New-Object System.ArraySegment[byte] -ArgumentList @(, $buf)
  $ms = New-Object System.IO.MemoryStream
  do {
    $r = $ws.ReceiveAsync($seg, $ct)
    $r.Wait()
    $ms.Write($buf, 0, $r.Result.Count)
  } while (-not $r.Result.EndOfMessage)
  [Text.Encoding]::UTF8.GetString($ms.ToArray())
}

# 1. DOM 状态
Send-Cdp 1 'Runtime.evaluate' @{ expression = 'JSON.stringify({title: document.title, ready: document.readyState, bodyChildren: document.body ? document.body.childElementCount : -1, toolbar: !!document.querySelector("#toolbar"), previewLen: (document.querySelector("#preview")||{}).innerHTML ? document.querySelector("#preview").innerHTML.length : -1, bg: getComputedStyle(document.body).backgroundColor, display: getComputedStyle(document.body).display})'; returnByValue = $true }
$r1 = Recv-Cdp
Write-Output "DOM: $r1"

# 2. 页面自身截图（Chromium 合成的，不是屏幕抓取）
Send-Cdp 2 'Page.captureScreenshot' @{ format = 'png' }
$r2 = Recv-Cdp
$o2 = $r2 | ConvertFrom-Json
if ($o2.result.data) {
  [IO.File]::WriteAllBytes((Join-Path $root 'cdp-page.png'), [Convert]::FromBase64String($o2.result.data))
  Write-Output "page screenshot saved: cdp-page.png"
} else {
  Write-Output "capture failed: $r2"
}

$ws.Dispose()
Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
Get-Process -Name 'MD Reader*' -ErrorAction SilentlyContinue | Stop-Process -Force
