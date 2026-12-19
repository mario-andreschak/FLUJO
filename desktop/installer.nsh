; Before the setup replaces or removes files, it asks a running app to quit and waits for it, so FLUJO can finish what it
; is writing. What still runs after that is ended by the packager's own check.
!include "getProcessInfo.nsh"
Var pid

!macro customCheckAppRunning
  ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    nsExec::Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit'
    Pop $0
  ${endIf}
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
!macroend
