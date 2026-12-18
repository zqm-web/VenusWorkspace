@echo off
setlocal
call "%~dp0Open Workspace.cmd" %*
exit /b %errorlevel%
