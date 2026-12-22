@echo off
rem Chrome starts this wrapper; it runs the stdlib-only host with the Python launcher or python.
where py >nul 2>&1
if %errorlevel%==0 (
  py -3 "%~dp0live_interpreter_host.py"
) else (
  python "%~dp0live_interpreter_host.py"
)
