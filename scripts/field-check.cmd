@echo off
setlocal
chcp 65001 >nul
title BNGUClient - Port check
echo BNGUClient 本机端口检查
echo 只读取本机进程与套接字。不会发送数据、结束进程或改动系统设置。
echo 默认检查 TCP 3333 和 UDP 3334，另列出 BNGUClient 实际使用的端口。
echo.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command ^
  "$ErrorActionPreference='Stop';" ^
  "try {" ^
  "  $clients=@(Get-Process -Name BNGUClient -ErrorAction SilentlyContinue);" ^
  "  $clientIds=@($clients | ForEach-Object { $_.Id });" ^
  "  Write-Host (Get-Date -Format 'yyyy-MM-dd HH:mm:ss');" ^
  "  Write-Host ('BNGUClient processes = ' + $clients.Count);" ^
  "  $clients | Select-Object Id,Path | Format-List;" ^
  "  $owner=@{Name='Program';Expression={(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName}};" ^
  "  $tcp=@(Get-NetTCPConnection | Where-Object { ($_.LocalPort -eq 3333 -and $_.State -eq 'Listen') -or ($clientIds -contains $_.OwningProcess) });" ^
  "  $udp=@(Get-NetUDPEndpoint | Where-Object { $_.LocalPort -eq 3334 -or ($clientIds -contains $_.OwningProcess) });" ^
  "  Write-Host 'TCP'; if (!$tcp.Count) { Write-Host '  (none)' };" ^
  "  $tcp | Select-Object LocalAddress,LocalPort,RemoteAddress,RemotePort,State,OwningProcess,$owner | Format-Table -AutoSize | Out-String -Width 180 | Write-Host;" ^
  "  Write-Host 'UDP'; if (!$udp.Count) { Write-Host '  (none)' };" ^
  "  $udp | Select-Object LocalAddress,LocalPort,OwningProcess,$owner | Format-Table -AutoSize | Out-String -Width 180 | Write-Host;" ^
  "} catch { Write-Host $_.Exception.Message; exit 1 }"
if errorlevel 1 (
  echo 无法完成查询。请在连接向导第 5 步复制排障摘要。
) else (
  echo 同机默认配置下，TCP 3333 的 Listen 行应属于预期的数据服务。
  echo 图传启动后，UDP 3334 应由 BNGUClient 监听。跨机或自定端口请按实际配置核对。
  echo 端口存在只能说明程序在监听，请回到向导确认消息和帧数持续增长。
)
if /I not "%~1"=="--no-pause" pause
endlocal
