@echo off
setlocal
set BLENDER=E:\steam\steamapps\common\Blender\blender.exe

if "%~1"=="" (
  echo Usage: run_dowel.bat model.fbx [partA:partB]
  echo Example: run_dowel.bat model.fbx part_11:part_2
  pause
  exit /b 1
)

set "FBX=%~1"
set "PAIR=%~2"
if "%PAIR%"=="" set "PAIR=part_11:part_2"
set "OUT=%~dp1dowel_out"

echo Input : %FBX%
echo Pair  : %PAIR%
echo Output: %OUT%

"%BLENDER%" -b --python "%~dp0dowel_tool.py" -- --fbx "%FBX%" --pairs "%PAIR%" --d 2.2 --L 4 --clear 0.15 --count 2 --mode dowel --out "%OUT%"

echo.
echo Done. Check the output folder.
pause
