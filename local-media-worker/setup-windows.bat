@echo off
setlocal
cd /d "%~dp0"
py -3.12 --version >nul 2>nul || (echo Python 3.12 is required. Install it from python.org and retry.& pause & exit /b 1)
where ffmpeg >nul 2>nul || (echo FFmpeg is missing. Install with: winget install Gyan.FFmpeg & pause & exit /b 1)
where tesseract >nul 2>nul || (echo Tesseract is missing. Install with: winget install UB-Mannheim.TesseractOCR & pause & exit /b 1)
where node >nul 2>nul || (echo Node.js is required by yt-dlp for YouTube challenge support. Install Node.js 20+ and retry. & pause & exit /b 1)
py -3.12 -m venv .venv
call .venv\Scripts\activate.bat
python -m pip install --upgrade pip
pip install -r requirements.txt
if errorlevel 1 (echo Setup failed.& pause & exit /b 1)
echo.
echo Setup complete. Run start-windows.bat to start the local worker.
pause
