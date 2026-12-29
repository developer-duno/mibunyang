# 분양 알림 문자 Windows 작업 스케줄러 등록 스크립트 (2u 세션585)
# register-lh-sale-task.ps1 답습 (Interactive+Limited 최소 권한).
# 실행: powershell -ExecutionPolicy Bypass -File scripts\register-notify-task.ps1
# 집 컴퓨터에서 보내는 까닭: 솔라피가 2026-12-14 09시 이후 만든 열쇠의 국외 IP 문자를 막고(HTTP 403 OverseasAccessBlocked),
#   발송 열쇠에 허용 IP 를 요구한다 — https://solapi.com/notices/post-a5fh2t · https://solapi.com/notices/20261109-230704

$ErrorActionPreference = "Stop"

$TaskName = "MibunyangNotifySubscribers"
# 어느 폴더에서 불러도 같은 자리 — 이 파일이 있는 scripts 폴더 기준.
$ScriptPath = Join-Path $PSScriptRoot "notify-subscribers.vbs"
$WorkDir = Split-Path $PSScriptRoot -Parent

# 부를 파일이 다 있을 때만 아래로 간다 (없으면 기존 작업을 건드리지 않고 멈춘다).
foreach ($Name in "notify-subscribers.vbs", "notify-subscribers.bat", "notify-subscribers.mjs") {
    $File = Join-Path $PSScriptRoot $Name
    if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { throw "파일이 없습니다: $File" }
}

# 트리거: 매주 월요일 14:00 — 청약홈 수집(11:30 → 12:30 → 13:30)이 끝난 뒤.
$Trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At 2:00PM

# 검은 창이 뜨지 않게 창 없는 wscript 로 .vbs → .bat 를 부른다 (보내는 도중에 창을 닫으면 회차가 끊긴다).
$Action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "//B //Nologo `"$ScriptPath`"" -WorkingDirectory $WorkDir

# IgnoreNew: 앞 회차가 아직 돌면 새 회차를 시작하지 않는다 (같은 문자가 두 번 나가지 않게).
# StartWhenAvailable: 14:00 에 꺼져 있었으면 켜진 뒤 돈다. 밤(21~08시)이면 발송기가 스스로 보내지 않는다.
# 30분: 한 회차 상한 100통 × 한 통 기다림 상한 15초 = 25분 — 보내는 도중에 끊기지 않게.
$Settings = New-ScheduledTaskSettingsSet `
    -Priority 5 `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
    -DontStopOnIdleEnd `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries

# 최소 권한: DB + 솔라피 + 텔레그램 통신뿐 — 관리자 상승 불필요.
# LogonType Interactive = 로그인 상태에서만 발화 (lh-sale·childcare·kosis 러너 동일).
$Principal = New-ScheduledTaskPrincipal `
    -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) `
    -LogonType Interactive `
    -RunLevel Limited

# -Force = 같은 이름이 있으면 덮어쓴다. 먼저 지우지 않으므로 등록이 거절돼도 옛 작업이 남는다.
Register-ScheduledTask -Force `
    -TaskName $TaskName `
    -Trigger $Trigger `
    -Action $Action `
    -Settings $Settings `
    -Principal $Principal `
    -Description "분양 알림 문자 (매주 월요일 14:00, 솔라피 국외 IP 차단 대응 — 2u 세션585)"

Write-Host "작업 등록 완료: $TaskName"
Write-Host "  스케줄: 매주 월요일 14:00 (겹쳐 돌지 않음, 최대 30분)"
Write-Host "  스크립트: $ScriptPath"
Write-Host "  실제 발송 여부는 .env.local 의 스위치가 정합니다 (없으면 모의 기록만)"
Write-Host ""
Write-Host "확인: Get-ScheduledTask -TaskName $TaskName | Format-List"
Write-Host "수동 실행: Start-ScheduledTask -TaskName $TaskName"
Write-Host "삭제: Unregister-ScheduledTask -TaskName $TaskName"
