@echo off
setlocal
set "audioEnv=%LOCALAPPDATA%\VenusSound\Workspace\audio-python"
if exist "%audioEnv%\Scripts\python.exe" goto install
py -3 -m venv "%audioEnv%"
if errorlevel 1 goto failed
:install
"%audioEnv%\Scripts\python.exe" -m pip install -r "%~dp0requirements.txt"
if errorlevel 1 goto failed
"%audioEnv%\Scripts\python.exe" -c "import numpy, scipy, soundfile, jsonschema"
if errorlevel 1 goto failed
echo Workspace audio dependencies are ready.
exit /b 0
:failed
echo Audio dependency installation failed. See the error above.
pause
exit /b 1
