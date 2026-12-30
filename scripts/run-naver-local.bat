@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0.."
set "LOG=%~dp0..\naver-collect.log"
set "PYLOG=%~dp0..\naver-collect-py.log"
echo [%date% %time%] naver collect start >> "%LOG%"
REM Session 570: record pipeline start/finish in collector_runs as "naver-pipeline" so the
REM monitor can tell whether all steps finished (steps 4-6 were cut 3 weeks in a row by PC
REM restarts and nothing alerted). record-pipeline-run.mjs always exits 0.
REM Session 612: 5 steps. The old step 6 (score recompute) was removed - scores are baked
REM only by the daily-deploy workflow at 03:00 KST, so this runner no longer touches them.
call node scripts\record-pipeline-run.mjs start >> "%LOG%" 2>&1
set WARN=0
set "WARN_NAMES="
REM Session 648: warn (never block) if installed node_modules drift from package-lock.json. Always exits 0.
REM Its line is copied into the log; an ASCII marker (DEPS_DRIFT / DEPS_CHECK_FAILED) adds
REM node-modules-drift to WARN_NAMES so the morning briefing shows it via WARN_STEPS.
REM WARN is NOT raised: OK_STEPS=5-WARN counts real steps only. Temp file is *.log (gitignored).
set "DEPS_OUT=%~dp0..\naver-deps-check.log"
call node scripts\check-node-modules-drift.mjs > "%DEPS_OUT%" 2>&1
type "%DEPS_OUT%" >> "%LOG%"
findstr /c:"DEPS_DRIFT" /c:"DEPS_CHECK_FAILED" "%DEPS_OUT%" >nul && set "WARN_NAMES=!WARN_NAMES!,node-modules-drift"
del "%DEPS_OUT%" >nul 2>&1
REM reset errorlevel (findstr returns 1 when nothing matched)
verify >nul

REM env is loaded by each step itself (naver-collect.py has its own .env.local parser;
REM every .mjs calls _shared.mjs loadEnv). No batch env pre-load needed.
REM Session 470 fix: the old "for /f delims==" loop mis-parsed .env.local and poisoned
REM os.environ with truncated values -> Python kept them (only-if-unset) -> SUPABASE
REM missing -> exit 1 -> whole pipeline failed. Removed. Also converted file to CRLF and
REM ASCII-only comments (chcp 65001 + Korean :: comments made cmd.exe mis-parse lines).

REM Session 518: every step redirects stdout+stderr to a log file. The scheduler runs
REM this .bat with no arguments (task MibunyangNaverCollect: Command=run-naver-local.bat,
REM no redirect), so console output went nowhere and a failing step left only a one-line
REM "ERROR: ... failed" with no reason. The 2026-08-14 step-2 failure is unrecoverable
REM for exactly that reason. Step 1 (Python) writes to its own file because it prints
REM per-complex lines that would otherwise bury the step markers in the main log.
REM Timestamps on the step markers also show where the time went (step 1 is capped at
REM 120 min and the whole task is capped at 4h by ExecutionTimeLimit).
REM Sibling runners kosis-local-runner.bat / childcare-local-runner.bat already do this.
REM run-naver-local.sh is intentionally left alone: it is the hand-run path where the
REM operator watches the console, so redirecting would hide progress.

REM Steps 1-2 are switched off (owner decision 2026-12-26): new.land.naver.com was closed on
REM 2026-12-23. Kept, not deleted. To turn on: NAVER_LAND_ENABLED in scripts\collectors\_naver-land.mjs.
REM Exit 0 = on, anything else = off. Skipped steps are not warnings (WARN stays as is).
REM Step 2 needs no run here: the daily GitHub job (collect-naver-listings.yml) runs the same script.
set NAVER_LAND=0
call node scripts\collectors\_naver-land.mjs >> "%LOG%" 2>&1 && set NAVER_LAND=1
if "%NAVER_LAND%"=="0" (
  echo steps 1-2 skipped: naver listing collection is switched off
  echo [%date% %time%] steps 1-2 skipped: naver listing collection is switched off >> "%LOG%"
  goto after_naver_land
)

echo === 1/5 naver listing collect (Python) ===
echo [%date% %time%] === 1/5 naver listing collect (Python) === >> "%LOG%"
REM Session 118: use MIBUNYANG_PYTHON if set, else py -3 (avoid Windows Store stub loop).
if defined MIBUNYANG_PYTHON (
  set "PY_CMD=%MIBUNYANG_PYTHON%"
) else (
  set "PY_CMD=py -3"
)
REM --max-minutes: cap step 1 so steps 2-5 always get to run (see scripts/CLAUDE.md, session 493).
set STEP1_FAILED=0
%PY_CMD% scripts/collectors/naver-collect.py --max-minutes=120 >> "%PYLOG%" 2>&1
REM naver-estate-web session 573: step 1 failure is no longer fatal. new.land.naver.com listing endpoints were
REM closed on 2026-12-23 (404), but step 3 reads pre.land.naver.com, which is still alive.
REM Step 2 is skipped then: it would stamp naver_fetched_at with today on old listings.
if errorlevel 1 (
  echo [%date% %time%] WARNING: naver-collect.py failed - non-fatal, reason in naver-collect-py.log >> "%LOG%"
  set /a WARN+=1
  set "WARN_NAMES=!WARN_NAMES!,naver-collect"
  set STEP1_FAILED=1
)
REM reset errorlevel so the step 1 WARNING above does not fail step 2
verify >nul

echo === 2/5 sync naver to apartments ===
echo [%date% %time%] === 2/5 sync naver to apartments === >> "%LOG%"
if "!STEP1_FAILED!"=="1" (
  echo [%date% %time%] WARNING: sync-naver-complex.mjs skipped - non-fatal, no new listings >> "%LOG%"
  set /a WARN+=1
  set "WARN_NAMES=!WARN_NAMES!,sync-naver"
) else (
  call node scripts/collectors/sync-naver-complex.mjs >> "%LOG%" 2>&1
)
if errorlevel 1 (
  echo [%date% %time%] ERROR: sync-naver-complex.mjs failed >> "%LOG%"
  call node scripts\record-pipeline-run.mjs failed --step=2 --name=sync-naver >> "%LOG%" 2>&1
  exit /b 1
)

:after_naver_land
echo === 3/5 naver presale info (pre.land) ===
echo [%date% %time%] === 3/5 naver presale info (pre.land) === >> "%LOG%"
call node scripts/collectors/naver-presale.mjs >> "%LOG%" 2>&1
if errorlevel 1 (
  echo [%date% %time%] WARNING: naver-presale.mjs failed - non-fatal >> "%LOG%"
  set /a WARN+=1
  set "WARN_NAMES=!WARN_NAMES!,naver-presale"
)
REM reset errorlevel so a non-fatal WARNING above does not fail the next step
verify >nul

echo === 4/5 units correction (molit-units) ===
echo [%date% %time%] === 4/5 units correction (molit-units) === >> "%LOG%"
call node scripts/collectors/molit-units.mjs >> "%LOG%" 2>&1
if errorlevel 1 (
  echo [%date% %time%] WARNING: molit-units.mjs failed - non-fatal >> "%LOG%"
  set /a WARN+=1
  set "WARN_NAMES=!WARN_NAMES!,molit-units"
)
REM reset errorlevel
verify >nul

echo === 5/5 exclusive ratio ===
echo [%date% %time%] === 5/5 exclusive ratio === >> "%LOG%"
call node scripts/collectors/calc-exclusive-ratio.mjs >> "%LOG%" 2>&1
if errorlevel 1 (
  echo [%date% %time%] ERROR: calc-exclusive-ratio.mjs failed >> "%LOG%"
  call node scripts\record-pipeline-run.mjs failed --step=5 --name=calc-exclusive-ratio >> "%LOG%" 2>&1
  exit /b 1
)

REM finish record: ok = steps without a warning, skip = warned (non-fatal) steps
REM steps 1-2 are in neither count while switched off
set /a OK_STEPS=5-WARN
if "%NAVER_LAND%"=="0" set /a OK_STEPS-=2
call node scripts\record-pipeline-run.mjs done --collector=naver-pipeline --ok=!OK_STEPS! --skip=!WARN! "--warn=!WARN_NAMES!" >> "%LOG%" 2>&1
echo [%date% %time%] naver collect done >> "%LOG%"
echo Done!
