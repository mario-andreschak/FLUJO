; Before the setup replaces or removes files, it asks a running app to quit and waits for it, so FLUJO can finish what it
; is writing. While something is not saved yet, the app says what it is, and the setup waits. What still runs after that is ended by the packager's own check.
!include "getProcessInfo.nsh"
Var pid

; The one line of the setup window, found the way the packager finds it.
!macro sayInWindow TEXT
  ${ifNot} ${Silent}
    FindWindow $0 "#32770" "" $hwndparent
    FindWindow $0 "#32770" "" $hwndparent $0
    GetDlgItem $0 $0 1000
    SendMessage $0 ${WM_SETTEXT} 0 "STR:${TEXT}"
  ${endIf}
!macroend

!macro customCheckAppRunning
  ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    !ifndef BUILD_UNINSTALLER
      ${Switch} $LANGUAGE
        ${Case} ${LANG_SPANISHINTERNATIONAL}
          !insertmacro sayInWindow "Esperando a que FLUJO lo guarde todo…"
          ${Break}
        ${Case} ${LANG_GERMAN}
          !insertmacro sayInWindow "Wartet, bis FLUJO alles gespeichert hat …"
          ${Break}
        ${Case} ${LANG_FRENCH}
          !insertmacro sayInWindow "Attend que FLUJO ait tout enregistré…"
          ${Break}
        ${Case} ${LANG_ITALIAN}
          !insertmacro sayInWindow "Attende che FLUJO salvi tutto…"
          ${Break}
        ${Case} ${LANG_PORTUGUESE}
        ${Case} ${LANG_PORTUGUESEBR}
          !insertmacro sayInWindow "Aguardando o FLUJO salvar tudo…"
          ${Break}
        ${Case} ${LANG_SIMPCHINESE}
          !insertmacro sayInWindow "正在等待 FLUJO 保存全部内容…"
          ${Break}
        ${Default}
          !insertmacro sayInWindow "Waiting until FLUJO has saved everything…"
      ${EndSwitch}
    !endif
    nsExec::Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit'
    Pop $0
    !ifndef BUILD_UNINSTALLER
      !insertmacro sayInWindow "$(installing)"
    !endif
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
