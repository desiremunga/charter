@echo off
rem Charter service launcher (batch).
rem
rem The service runs with no console of its own (the .vbs launches this
rem with window style 0), so it cannot be killed by a CTRL_CLOSE_EVENT
rem when some other console closes (STATUS_CONTROL_C_EXIT, 0xC000013A).
rem
rem Output is appended to data\service.log: the service runs hidden,
rem so that file is the only record of what it printed.
cd /d C:\Users\User\charter
"C:\Program Files\nodejs\node.exe" "C:\Users\User\charter\service\server.js" >> "C:\Users\User\charter\data\service.log" 2>&1
