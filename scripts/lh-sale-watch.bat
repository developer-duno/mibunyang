@echo off
:: LH 선착순 공고 감시 진입점 — Windows 작업 스케줄러 MibunyangLhSaleWatch (매일 07:00~21:00, 10분마다) 가 실행.
:: 러너가 loadEnv() 로 .env.local/.env 를 직접 로드하므로 여기선 cd + 로그 리다이렉션만.
chcp 65001 >nul
cd /d "%~dp0.."
echo [%date% %time%] LH 선착순 공고 감시 시작 >> lh-sale-watch.log
node scripts\lh-sale-watch.mjs >> lh-sale-watch.log 2>&1
if errorlevel 1 echo [%date% %time%] ERROR: lh-sale-watch 실패 (exit %errorlevel%) >> lh-sale-watch.log
