@echo off
title Flowise (partajat intre proiectele cu dev-pipeline)
rem === EDITEAZA daca instalarea ta difera ===============================
rem Flowise NU suporta Node 22+ (cere Node 18 sau 20).
set "NODE20_DIR=C:\Users\Bogd\AppData\Local\nvm\v20.20.2"
rem O SINGURA instalare Flowise pe masina gazduieste flow-urile TUTUROR proiectelor
rem (fiecare proiect are flow-ul lui, care loveste runner-ul lui pe portul lui).
set "FLOWISE_DIR=C:\Users\Bogd\Desktop\Hai in sat\HAI IN SAT PROIECTE\flowise"
rem ======================================================================

set "PATH=%NODE20_DIR%;%PATH%"
rem Permite nodurilor HTTP sa apeleze localhost (runner-ele pe :8787, :8788, ...)
set HTTP_SECURITY_CHECK=false

cd /d "%FLOWISE_DIR%"
echo.
echo Pornesc Flowise (partajat)... Prima pornire poate dura 1-2 minute.
echo Cand apare "Flowise Server is listening at :3000", deschide:
echo.
echo     http://localhost:3000
echo.
echo Inchide aceasta fereastra (sau Ctrl+C) ca sa opresti serverul.
echo.
node node_modules\flowise\bin\run start
pause
