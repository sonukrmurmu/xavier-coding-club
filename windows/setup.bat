@echo off
setlocal

set "REPO_URL=https://github.com/sonukrmurmu/xavier-coding-club.git"
set "TARGET_DIR=xavier-coding-club"

echo === Xavier Coding Club - Windows Setup ===
echo.

where winget >nul 2>nul
if errorlevel 1 (
    echo [ERROR] winget is not available on this Windows machine.
    echo Please update "App Installer" from the Microsoft Store and retry.
    goto :done_err
)

where git >nul 2>nul
if errorlevel 1 (
    echo Installing Git...
    winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements
)

call :check_java21
if errorlevel 1 (
    echo Installing Eclipse Temurin JDK 21...
    winget install --id EclipseAdoptium.Temurin.21.JDK -e --source winget --accept-source-agreements --accept-package-agreements
)

call :check_python
if errorlevel 1 (
    echo Installing Python 3.12...
    winget install --id Python.Python.3.12 -e --source winget --accept-source-agreements --accept-package-agreements
)

where gcc >nul 2>nul
if errorlevel 1 (
    echo Installing GCC ^(WinLibs MinGW-w64^)...
    winget install --id BrechtSanders.WinLibs.POSIX.UCRT -e --source winget --accept-source-agreements --accept-package-agreements
)

call :refresh_path

where git >nul 2>nul
if errorlevel 1 (
    echo [ERROR] git was installed but not found in PATH yet. Open a new CMD window and re-run setup.bat.
    goto :done_err
)

where gcc >nul 2>nul
if errorlevel 1 (
    echo [ERROR] gcc was installed but not found in PATH yet. Open a new CMD window and re-run setup.bat.
    goto :done_err
)

call :check_java21
if errorlevel 1 (
    echo [ERROR] Java 21+ was not found in PATH yet. Open a new CMD window and re-run setup.bat.
    goto :done_err
)

call :check_python
if errorlevel 1 (
    echo [ERROR] Python 3 was not found in PATH yet. Open a new CMD window and re-run setup.bat.
    goto :done_err
)

if exist "Server.java" if exist "c_runner.c" (
    echo Already inside repository folder.
    goto :build_runner
)
if exist "..\Server.java" if exist "..\c_runner.c" (
    cd ..
    goto :build_runner
)
if exist "%TARGET_DIR%\Server.java" (
    cd "%TARGET_DIR%"
    goto :build_runner
)

echo Cloning %REPO_URL% into %TARGET_DIR%...
git clone "%REPO_URL%" "%TARGET_DIR%"
if errorlevel 1 goto :done_err
cd "%TARGET_DIR%"

:build_runner
echo Compiling c_runner.exe...
gcc -Wall -Wextra -O2 c_runner.c -o c_runner.exe
if errorlevel 1 goto :done_err

echo.
echo Setup complete in: %CD%
echo To start the server, run:
echo   cd "%CD%" ^&^& java Server.java
goto :maybe_pause

:check_java21
where java >nul 2>nul
if errorlevel 1 exit /b 1
powershell -NoProfile -Command "$v = (& java -version 2>&1 | Select-String 'version' | ForEach-Object { ($_ -split [char]34)[1].Split('.')[0].Split('-')[0] }); if ([int]$v -ge 21) { exit 0 } else { exit 1 }" >nul 2>nul
exit /b %errorlevel%

:check_python
python -c "import sys; raise SystemExit(0 if sys.version_info >= (3,8) else 1)" >nul 2>nul
if not errorlevel 1 exit /b 0
py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3,8) else 1)" >nul 2>nul
exit /b %errorlevel%

:refresh_path
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "$m = [Environment]::GetEnvironmentVariable('Path','Machine'); $u = [Environment]::GetEnvironmentVariable('Path','User'); $extra = @('%ProgramFiles%\Git\cmd', '%LocalAppData%\Microsoft\WinGet\Links'); $wl = Get-ChildItem -Path '%LocalAppData%\Microsoft\WinGet\Packages' -Filter 'gcc.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1; if ($wl) { $extra += $wl.DirectoryName }; $jdk = Get-ChildItem -Path '%ProgramFiles%\Eclipse Adoptium' -Filter 'java.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1; if ($jdk) { $extra += $jdk.DirectoryName }; $py = Get-ChildItem -Path '%LocalAppData%\Programs\Python' -Filter 'python.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1; if ($py) { $extra += $py.DirectoryName }; ($m + ';' + $u + ';' + ($extra -join ';'))"`) do set "PATH=%%P"
exit /b 0

:done_err
echo.
echo Setup failed. See errors above.
call :maybe_pause
exit /b 1

:maybe_pause
echo %cmdcmdline% | find /i "/c" >nul
if not errorlevel 1 pause
exit /b 0
