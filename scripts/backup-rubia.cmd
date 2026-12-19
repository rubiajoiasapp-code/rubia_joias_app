@echo off
rem Backup semanal do banco da Rubia (tarefa RubiaBackup). Ficam os 3 .zip mais novos em backups\.
cd /d "%~dp0.."
echo ===== %date% %time% >> "%USERPROFILE%\.whatsapp-rubia\backup.log"
"C:\Program Files\nodejs\node.exe" scripts\backup.mjs >> "%USERPROFILE%\.whatsapp-rubia\backup.log" 2>&1
