; electron-builder keeps a copy of the installer (over 100 MB) for its own
; updater. FolioDraw updates itself differently and doesn't need it.
!macro customInstall
  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  RMDir "$LOCALAPPDATA\foliodraw-updater"
!macroend
