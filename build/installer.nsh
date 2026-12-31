; electron-builder keeps a copy of the installer (over 100 MB) for its own
; updater. FolioDraw updates itself differently and doesn't need it.
!macro customInstall
  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  RMDir "$LOCALAPPDATA\foliodraw-updater"
!macroend

; Puts 1 into $R0 if the installed app is running. Windows doesn't let anybody
; write to a program that is running, so trying to is enough.
!macro appIsRunning
  StrCpy $R0 0
  ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ClearErrors
    FileOpen $R0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
    ${if} ${Errors}
      ClearErrors
      StrCpy $R0 1
    ${else}
      FileClose $R0
      StrCpy $R0 0
    ${endIf}
  ${endIf}
!macroend

; electron-builder's own check starts PowerShell three times, in the installer
; and in the uninstaller: together about 12 seconds of an update.
!macro customCheckAppRunning
  !insertmacro appIsRunning
  ${if} $R0 == 1
    ; Counts half seconds. An app that updates itself is closing already: it gets
    ; two seconds. Then it's asked to close, and after six more it's ended.
    StrCpy $R1 0
    ${ifNot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK +2
      Quit
      StrCpy $R1 4
    ${endIf}
    DetailPrint "$(appClosing)"
    ${doWhile} $R0 == 1
      ${if} $R1 == 4
        nsExec::Exec `"$CmdPath" /C taskkill /IM "${APP_EXECUTABLE_FILENAME}" /FI "USERNAME eq %USERNAME%"`
        Pop $R0
      ${elseIf} $R1 == 16
        nsExec::Exec `"$CmdPath" /C taskkill /F /IM "${APP_EXECUTABLE_FILENAME}" /FI "USERNAME eq %USERNAME%"`
        Pop $R0
      ${elseIf} $R1 == 24
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY +2
        Quit
        StrCpy $R1 3
      ${endIf}
      Sleep 500
      IntOp $R1 $R1 + 1
      !insertmacro appIsRunning
    ${loop}
  ${endIf}
!macroend
