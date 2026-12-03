@echo off
setlocal
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Python not found. Please install Python 3, or use any static server to serve the "dist" folder.
  pause
  exit /b 1
)
python serve.py
pause
