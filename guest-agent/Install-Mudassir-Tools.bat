@echo off
setlocal enabledelayedexpansion
echo ========================================================================
echo   Mudassir Tools Installer - Guest Integration & Coherence Mode
echo ========================================================================
echo.

:: Request elevation if not running as Administrator
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo Requesting Administrator privileges...
    powershell -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b 0
)

set "INSTALL_DIR=%ProgramFiles%\Mudassir Tools"
if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"

set "AGENT_SRC=%~dp0mudassir-guest-agent.exe"
if "%PROCESSOR_ARCHITECTURE%"=="ARM64" (
    if exist "%~dp0arm64\mudassir-guest-agent.exe" (
        set "AGENT_SRC=%~dp0arm64\mudassir-guest-agent.exe"
    )
)

echo [1/4] Stopping any previous guest agent instance...
taskkill /F /IM mudassir-guest-agent.exe >nul 2>&1

echo [2/4] Installing mudassir-guest-agent.exe to "%INSTALL_DIR%"...
copy /Y "%AGENT_SRC%" "%INSTALL_DIR%\mudassir-guest-agent.exe" >nul
if %errorlevel% neq 0 (
    echo ERROR: Failed to copy guest agent binary.
    pause
    exit /b 1
)

echo [3/4] Scanning attached VirtIO driver CDs (if mounted)...
for %%D in (D E F G H I J K) do (
    if exist "%%D:\virtio-win-guest-tools.exe" (
        echo Found VirtIO drivers on %%D:\ - installing vioserial, NetKVM, and storage drivers...
        if exist "%%D:\vioserial" pnputil /add-driver "%%D:\vioserial\w11\amd64\*.inf" /install >nul 2>&1
        if exist "%%D:\vioserial" pnputil /add-driver "%%D:\vioserial\w11\ARM64\*.inf" /install >nul 2>&1
        if exist "%%D:\vioserial" pnputil /add-driver "%%D:\vioserial\w10\amd64\*.inf" /install >nul 2>&1
        if exist "%%D:\NetKVM" pnputil /add-driver "%%D:\NetKVM\w11\amd64\*.inf" /install >nul 2>&1
        if exist "%%D:\NetKVM" pnputil /add-driver "%%D:\NetKVM\w11\ARM64\*.inf" /install >nul 2>&1
        if exist "%%D:\viostor" pnputil /add-driver "%%D:\viostor\w11\amd64\*.inf" /install >nul 2>&1
        if exist "%%D:\vioscsi" pnputil /add-driver "%%D:\vioscsi\w11\amd64\*.inf" /install >nul 2>&1
        if exist "%%D:\Balloon" pnputil /add-driver "%%D:\Balloon\w11\amd64\*.inf" /install >nul 2>&1
    )
)

echo [4/4] Registering automatic startup and launching Mudassir Guest Agent...
reg add "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" /v "MudassirGuestAgent" /t REG_SZ /d "\"%INSTALL_DIR%\mudassir-guest-agent.exe\"" /f >nul
start "" "%INSTALL_DIR%\mudassir-guest-agent.exe"

echo.
echo Mudassir Tools installed successfully! Coherence Mode, Clipboard Sync,
echo and Start Menu integration are now active.
timeout /t 4 >nul
exit /b 0
