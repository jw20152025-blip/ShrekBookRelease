@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Run install_import_train.bat --prepare-only first.
  exit /b 1
)
if not exist "data\train.jsonl" (
  echo Training data is missing. Importing it once...
  ".venv\Scripts\python.exe" prepare_data.py
  if errorlevel 1 exit /b 1
)
if not exist "data\validation.jsonl" (
  echo Validation data is missing. Importing it once...
  ".venv\Scripts\python.exe" prepare_data.py
  if errorlevel 1 exit /b 1
)
".venv\Scripts\python.exe" train.py
