# Goldbach Live Studio -> Bilibili Livehime Zero-Reencode RTMP Relay
# Run inside Windows (e.g. dockurr/windows KVM VM or another Windows host):
#   irm http://<LINUX_HOST>:8787/assets/win-tools/relay.ps1 | iex
# Optional environment overrides:
#   $env:GOLDBACH_HOST        (default: 169.254.1.2 for dockurr/windows host bridge)
#   $env:GOLDBACH_WEB_PORT    (default: 8787)
#   $env:GOLDBACH_RTMP_PORT   (default: 1935)
#   $env:GOLDBACH_STREAM_PATH (default: live/goldbach)
#   $env:LIVEHIME_KEY         (default: livehime)

$ErrorActionPreference = 'Continue'
$hostIp     = if ($env:GOLDBACH_HOST)        { $env:GOLDBACH_HOST }        else { '169.254.1.2' }
$webPort    = if ($env:GOLDBACH_WEB_PORT)    { $env:GOLDBACH_WEB_PORT }    else { '8787' }
$rtmpPort   = if ($env:GOLDBACH_RTMP_PORT)   { $env:GOLDBACH_RTMP_PORT }   else { '1935' }
$streamPath = if ($env:GOLDBACH_STREAM_PATH) { $env:GOLDBACH_STREAM_PATH } else { 'live/goldbach' }
$liveKey    = if ($env:LIVEHIME_KEY)         { $env:LIVEHIME_KEY }         else { 'livehime' }

$dir = 'C:\goldbach-relay'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

$cmdFf = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
if ($cmdFf) {
  $ff = $cmdFf.Source
} else {
  $ff = Join-Path $dir 'ffmpeg.exe'
  if (-not (Test-Path $ff) -or (Get-Item $ff).Length -lt 10000000) {
    $dlUrl = "http://${hostIp}:${webPort}/assets/win-tools/ffmpeg.exe"
    Write-Host "[Goldbach] Downloading ffmpeg.exe from $dlUrl ..." -ForegroundColor Cyan
    curl.exe -fL --progress-bar $dlUrl -o $ff
    if (-not (Test-Path $ff) -or (Get-Item $ff).Length -lt 10000000) {
      Write-Host '[Goldbach] Download failed. Place Windows ffmpeg.exe in assets/win-tools/ on the Linux host or install ffmpeg on Windows.' -ForegroundColor Red
      exit 1
    }
  }
}

$src = "rtmp://${hostIp}:${rtmpPort}/${streamPath}"
$mode = 0
Write-Host "[Goldbach] Pure stream-copy relay started (-c copy, zero re-encode): $src" -ForegroundColor Green
Write-Host "[Goldbach] Keep Bilibili Livehime in Third-Party Push Mode (RTMP, key=$liveKey)." -ForegroundColor Yellow

while ($true) {
  $t0 = Get-Date
  if ($mode -eq 0) {
    $dst = "rtmp://127.0.0.1:1935/live/${liveKey}"
    Write-Host "[Goldbach] Pushing -> $dst" -ForegroundColor Cyan
    & $ff -hide_banner -loglevel warning -stats -rw_timeout 10000000 -i $src -c copy -f flv $dst
  } else {
    Write-Host "[Goldbach] Pushing -> rtmp://127.0.0.1:1935/ (playpath=$liveKey)" -ForegroundColor Cyan
    & $ff -hide_banner -loglevel warning -stats -rw_timeout 10000000 -i $src -c copy -rtmp_app '' -rtmp_playpath $liveKey -f flv 'rtmp://127.0.0.1:1935/'
  }
  $elapsed = ((Get-Date) - $t0).TotalSeconds
  if ($elapsed -lt 4) { $mode = 1 - $mode }
  Write-Host '[Goldbach] Disconnected, reconnecting in 2s...' -ForegroundColor DarkYellow
  Start-Sleep -Seconds 2
}
