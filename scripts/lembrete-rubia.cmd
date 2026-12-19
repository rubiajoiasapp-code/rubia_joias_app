@echo off
rem Tarefa agendada "RubiaLembreteWhatsApp": seg a sex, 10:00. Envia o lembrete do crediario para a Rubia.
rem Registro de cada execucao em %USERPROFILE%\.whatsapp-rubia\agendado.log
cd /d "%~dp0.."
echo ===== %date% %time% >> "%USERPROFILE%\.whatsapp-rubia\agendado.log"
"C:\Program Files\nodejs\node.exe" scripts\whatsapp-rubia.mjs lembrete --confirmo >> "%USERPROFILE%\.whatsapp-rubia\agendado.log" 2>&1
