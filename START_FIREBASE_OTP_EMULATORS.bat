@echo off
title NEURA-SHIELD AI - Firebase Auth & Cloud Functions OTP Emulators
echo ======================================================================
echo   NEURA-SHIELD AI - Firebase Auth ^& Cloud Functions OTP Server
echo   Project: phishing-detection-using-ml
echo   Gmail Sender: cherycharan20@gmail.com
echo ======================================================================
echo.

cd /d "%~dp0"
call npm.cmd --prefix functions run build
if errorlevel 1 (
    echo [ERROR] Failed to build Cloud Functions.
    pause
    exit /b 1
)

echo.
echo Starting Firebase Auth (:9099) ^& Functions (:5001) Emulators...
echo Open neura-shield-demo.html via Live Server while this window is open!
echo ======================================================================
echo.

call npx.cmd -y firebase-tools@latest emulators:start --only auth,functions --project phishing-detection-using-ml
pause
