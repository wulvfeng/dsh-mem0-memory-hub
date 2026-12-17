@echo off
setlocal
set "PY=%~dp0runtime\python\python.exe"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
"%PY%" "%~dp0server\mem0_cli.py" %*
