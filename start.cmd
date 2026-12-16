@echo off
setlocal
pushd "%~dp0" || exit /b 1
for /f "tokens=2 delims=:" %%i in ('chcp') do set "PREVIOUS_CP=%%i"
chcp 65001 >nul
if /I "%~1"=="--cli" goto cli
if exist "runtime\node.exe" (
  set "NODE=runtime\node.exe"
  set "NODE_OPTIONS="
  set "NODE_PATH="
) else (
  where node.exe >nul 2>nul
  if errorlevel 1 goto missingnode
  set "NODE=node.exe"
)
set "OPEN=--open"
if /I "%~1"=="--no-open" set "OPEN=--no-open"
"%NODE%" "web\server.js" %OPEN%
if errorlevel 1 goto failed
goto done

:cli
if exist "build\arbitrage.exe" (
  "build\arbitrage.exe"
) else if exist "build\Release\arbitrage.exe" (
  "build\Release\arbitrage.exe"
) else (
  echo Run npm run build first.
  goto failed
)
if errorlevel 1 goto failed
goto done

:missingnode
echo Node.js 18 or newer is needed. Use the portable package or install Node.js.
:failed
if /I not "%~1"=="--no-open" pause
if defined PREVIOUS_CP chcp %PREVIOUS_CP% >nul
popd
exit /b 1

:done
if defined PREVIOUS_CP chcp %PREVIOUS_CP% >nul
popd
exit /b 0
