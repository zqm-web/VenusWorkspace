@echo off
setlocal
if not "%~1"=="" goto cli
where.exe pyw.exe >nul 2>nul || goto hidden
start "" pyw.exe -3 "%~dp0open_workspace.py"
exit /b %errorlevel%
:hidden
start "" "%SystemRoot%\System32\wscript.exe" "%~dp0VenusWorkspace.vbs"
exit /b %errorlevel%
:cli
py -3 "%~dp0open_workspace.py" %*
if errorlevel 1 pause
