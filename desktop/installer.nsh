; Before the setup replaces or removes files, it asks a running app to quit and waits for it, so FLUJO can finish what it
; is writing. While something is not saved yet, the app says what it is, and the setup waits. What still runs after that is ended by the packager's own check.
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

; The packager moves the old version away file by file, and the app has tens of thousands of files. The folder moves in
; one step, or not at all when a file in it is in use; then the packager's way follows, which can be undone.
!macro customRemoveFiles
  SetOutPath $TEMP
  RMDir /r "$INSTDIR.old"
  ClearErrors
  Rename "$INSTDIR" "$INSTDIR.old"
  ${ifNot} ${Errors}
    RMDir /r "$INSTDIR.old"
  ${else}
    ${if} ${isUpdated}
      CreateDirectory "$PLUGINSDIR\old-install"
      Push ""
      Call un.atomicRMDir
      Pop $R0
      ${if} $R0 != 0
        Push ""
        Call un.restoreFiles
        Pop $R0
        Abort `Can't replace "$INSTDIR".`
      ${endIf}
    ${endIf}
    RMDir /r "$INSTDIR"
  ${endIf}
!macroend
