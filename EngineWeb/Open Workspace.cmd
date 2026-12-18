@echo off
setlocal
py -3 "%~dp0open_workspace.py" %*
if errorlevel 1 pause
