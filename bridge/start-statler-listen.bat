@echo off
rem Threadline Studio listen-only bridge for the Statler controller.
rem Reads the needle position only; it never moves the machine.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0statler-listen.ps1"
pause
