# LH 선착순 공고 감시 Windows 작업 스케줄러 등록 스크립트 (세션 576)
# register-childcare-task.ps1 답습 (Interactive+Limited 최소 권한).
# 실행: powershell -ExecutionPolicy Bypass -File scripts\register-lh-sale-task.ps1

$ErrorActionPreference = "Stop"

$TaskName = "MibunyangLhSaleWatch"
# 어느 폴더에서 불러도 같은 자리 — 이 파일이 있는 scripts 폴더 기준.
$ScriptPath = Join-Path $PSScriptRoot "lh-sale-watch.vbs"
$WorkDir = Split-Path $PSScriptRoot -Parent

# 부를 파일이 다 있을 때만 아래로 간다 (없으면 기존 작업을 건드리지 않고 멈춘다).
foreach ($Name in "lh-sale-watch.vbs", "lh-sale-watch.bat", "lh-sale-watch.mjs") {
    $File = Join-Path $PSScriptRoot $Name
    if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { throw "파일이 없습니다: $File" }
}

# 트리거: 매일 07:00 시작, 10분마다, 21:00 회차까지 (14시간 1분 = 21:00 회차를 포함하려는 여유).
# -Daily 는 반복 옵션을 직접 못 받아 -Once 로 만든 반복 설정을 옮긴다.
$Trigger = New-ScheduledTaskTrigger -Daily -At 7:00AM
$Trigger.Repetition = (New-ScheduledTaskTrigger -Once -At 7:00AM `
    -RepetitionInterval (New-TimeSpan -Minutes 10) `
    -RepetitionDuration (New-TimeSpan -Hours 14 -Minutes 1)).Repetition

# 10분마다 검은 창이 뜨지 않게 창 없는 wscript 로 .vbs → .bat 를 부른다.
$Action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "//B //Nologo `"$ScriptPath`"" -WorkingDirectory $WorkDir

# IgnoreNew: 앞 회차가 아직 돌면 새 회차를 시작하지 않는다 (상태 파일을 두 회차가 같이 쓰지 않게).
# Priority 5 = 보통. 기본 7 은 보통 아래라 CPU 100% 인 날 4분 동안 시작도 못 했다(2026-12-24 실측).
$Settings = New-ScheduledTaskSettingsSet `
    -Priority 5 `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 5) `
    -DontStopOnIdleEnd `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries

# 최소 권한: 우리 사이트 읽기 + 텔레그램 + collector_runs 하루 1행 — 관리자 상승 불필요.
# LogonType Interactive = 로그인 상태에서만 발화 (childcare·kosis 러너 동일).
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
    -Description "LH 선착순 공고 감시 (매일 07:00~21:00 10분마다, 달라진 것만 텔레그램 — 세션 576)"

Write-Host "작업 등록 완료: $TaskName"
Write-Host "  스케줄: 매일 07:00~21:00, 10분마다 (겹쳐 돌지 않음, 최대 5분)"
Write-Host "  스크립트: $ScriptPath"
Write-Host ""
Write-Host "확인: Get-ScheduledTask -TaskName $TaskName | Format-List"
Write-Host "수동 실행: Start-ScheduledTask -TaskName $TaskName"
Write-Host "삭제: Unregister-ScheduledTask -TaskName $TaskName"
