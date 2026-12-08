!macro NSIS_HOOK_PREINSTALL
  nsExec::Exec 'taskkill /F /T /IM "BarraLAN.exe"'
  nsExec::Exec 'taskkill /F /T /IM "barralan-pos.exe"'
  Sleep 1000
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec 'taskkill /F /T /IM "BarraLAN.exe"'
  nsExec::Exec 'taskkill /F /T /IM "barralan-pos.exe"'
  Sleep 1500
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "BarraLAN"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "barralan-pos"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "BarraLAN"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "barralan-pos"
!macroend
