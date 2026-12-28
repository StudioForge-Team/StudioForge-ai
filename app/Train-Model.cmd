@echo off
title StudioForge Forge V1.0 model trainer - press Ctrl+C to stop
setlocal
cd /d "%~dp0"
set "ROOT=%~dp0"
if not exist "%ROOT%trainer\train_student.py" set "ROOT=%~dp0resources\"
if exist "%ROOT%trainer\runtime\python.exe" (
  "%ROOT%trainer\runtime\python.exe" "%ROOT%trainer\train_student.py"
  goto done
)
where python >nul 2>nul
if not errorlevel 1 (
  python "%ROOT%trainer\train_student.py"
  goto done
)
where py >nul 2>nul
if not errorlevel 1 (
  py -3 "%ROOT%trainer\train_student.py"
  goto done
)
echo Python 3 is required. Install it from python.org, then run this file again.
:done
echo.
pause
