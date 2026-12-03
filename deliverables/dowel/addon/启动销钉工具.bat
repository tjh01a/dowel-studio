@echo off
setlocal
set "BLENDER=E:\steam\steamapps\common\Blender\blender.exe"

if not exist "%BLENDER%" (
  echo Blender not found at:
  echo   %BLENDER%
  echo Edit this bat file and set BLENDER to your blender.exe path.
  pause
  exit /b 1
)

if "%~1"=="" (
  start "" "%BLENDER%" --python "%~dp0bootstrap.py"
) else (
  start "" "%BLENDER%" --python "%~dp0bootstrap.py" -- "%~1"
)
