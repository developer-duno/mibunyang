@echo off
:: 분양 알림 문자 진입점 — Windows 작업 스케줄러 MibunyangNotifySubscribers (매주 월요일 14:00) 가 실행.
:: 발송기가 loadEnv() 로 .env.local/.env 를 직접 읽는다. 발송 스위치는 여기서 정하지 않는다 — .env.local 에 있는 대로, 없으면 꺼짐.
chcp 65001 >nul
cd /d "%~dp0.."
echo [%date% %time%] 분양 알림 시작 >> notify-subscribers.log
node scripts\notify-subscribers.mjs --live >> notify-subscribers.log 2>&1
if errorlevel 1 echo [%date% %time%] ERROR: notify-subscribers 실패 (exit %errorlevel%) >> notify-subscribers.log
