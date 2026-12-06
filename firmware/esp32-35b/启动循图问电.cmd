@echo off
setlocal
if not defined IDF_TOOLS_PATH set "IDF_TOOLS_PATH=D:\Espressif"
for /d %%V in ("%IDF_TOOLS_PATH%\python_env\idf5.5_py*_env") do if exist "%%V\Lib\site-packages\serial\__init__.py" set "PYTHONPATH=%%V\Lib\site-packages;%PYTHONPATH%"
python -u "%~dp0bridge.py" %*
if errorlevel 1 pause
