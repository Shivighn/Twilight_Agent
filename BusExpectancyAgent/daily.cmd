@echo off
rem Daily T44 call list: pull data, build expectancy + call list, push to Supabase.
rem Run by Windows Task Scheduler at 4:30 AM. Log: out\daily.log
cd /d "%~dp0"
if not exist out mkdir out
echo ===== %date% %time% ===== >> out\daily.log
call npm run daily >> out\daily.log 2>&1
echo exit code %errorlevel% >> out\daily.log
