; The app registers orquel:// links for this user when it starts; uninstalling takes that back.
; An update runs the uninstaller too and the new version registers them again.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\orquel"
  ${endIf}
!macroend
