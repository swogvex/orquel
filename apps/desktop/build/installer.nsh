; The app registers orquel:// links for this user when it starts; uninstalling takes that back.
; An update runs the uninstaller too and the new version registers them again.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\orquel"
    ; The downloaded installers, kept to download only what changes next time.
    RMDir /r "$LOCALAPPDATA\orquel-updater"
  ${endIf}
!macroend
