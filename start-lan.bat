@echo off
setlocal

cd /d "%~dp0"

set "PYTHON_EXE=python"
if exist ".venv\Scripts\python.exe" (
  set "PYTHON_EXE=.venv\Scripts\python.exe"
)

echo Starting Share LAN server...
start "Share LAN Server" cmd /k ""%PYTHON_EXE%" -m uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload"

timeout /t 2 >nul
start "" "http://localhost:8000"

echo.
echo Browser opened at http://localhost:8000
echo Keep the "Share LAN Server" window running while transferring files.
echo.
echo Phone users on same Wi-Fi should open:
echo http://YOUR_LOCAL_IP:8000
echo (or just scan the QR on the page)
echo.
pause
