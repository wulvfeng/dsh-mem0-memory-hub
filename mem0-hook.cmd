@echo off
rem mem0 autosave hook entry: reads the hook payload from stdin and detaches a worker.
rem Argument-free and space-free so both cmd and pwsh can run it without quote surprises.
"%~dp0runtime\python\python.exe" "%~dp0server\mem0_autosave.py" hook
