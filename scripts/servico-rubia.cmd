@echo off
rem Robô da Rubia sempre ligado: recibos das vendas e lembrete dos dias úteis às 10:00.
rem Se o WhatsApp cair, espera 2 minutos e liga de novo.
cd /d "%~dp0.."
:de_novo
echo ===== %date% %time% ligando >> "%USERPROFILE%\.whatsapp-rubia\servico.log"
"C:\Program Files\nodejs\node.exe" scripts\whatsapp-rubia.mjs servico >> "%USERPROFILE%\.whatsapp-rubia\servico.log" 2>&1
timeout /t 120 /nobreak > nul
goto de_novo
