@echo off
setlocal
set "CURRENT="
if exist "%~dp0output\desktop\current.txt" set /p CURRENT=<"%~dp0output\desktop\current.txt"
if defined CURRENT if exist "%~dp0output\desktop\%CURRENT%\Jackalope.Desktop.exe" (
  start "" "%~dp0output\desktop\%CURRENT%\Jackalope.Desktop.exe"
  exit /b 0
)
start "JACKALOPE launcher" /min pwsh.exe -NoProfile -File "%~dp0desktop\Open JACKALOPE.ps1"
