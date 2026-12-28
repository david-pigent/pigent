@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Pigent needs Node.js 22 or newer. Get it from https://nodejs.org & pause & exit /b 1)
node start.mjs %*
if errorlevel 1 pause
