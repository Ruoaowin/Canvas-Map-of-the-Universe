!ifndef BUILD_UNINSTALLER
!macro customHeader
  Var studioUserDir
  Var studioMachineDir
  Var studioOldDir
  Var studioSilent
  Function StudioRestoreDir
    !insertmacro GetDParameter $R0
    StrCpy $studioOldDir $studioUserDir
    ${If} $installMode == "all"
      StrCpy $studioOldDir $studioMachineDir
    ${EndIf}
    ${If} $R0 != ""
      StrCpy $INSTDIR $R0
    ${ElseIf} $studioOldDir != ""
      StrCpy $INSTDIR $studioOldDir
    ${EndIf}
  FunctionEnd
  Function StudioBeforeCopy
    Call StudioRestoreDir
    ${IfNot} ${Silent}
    ${AndIfNot} ${isUpdated}
      ShowWindow $HWNDPARENT ${SW_HIDE}
      SectionGetSize 0 $2
      StrCpy $0 3
      ExecWait '"$PLUGINSDIR\SetupCheck.exe" v${VERSION} folder "$INSTDIR" "${APP_FILENAME}" $2 "${APP_EXECUTABLE_FILENAME}"' $0
      ${If} $0 != 0
        SetErrorLevel 2
        Quit
      ${EndIf}
      ReadINIStr $INSTDIR "$PLUGINSDIR\target.ini" Install Path
      ${If} $INSTDIR == ""
        SetErrorLevel 2
        Quit
      ${EndIf}
      ShowWindow $HWNDPARENT ${SW_SHOW}
    ${EndIf}
    Call StudioCheckSpace
    Call StudioCheckTarget
  FunctionEnd
  Function StudioCheckSpace
    Push $0
    Push $2
    SectionGetSize 0 $2
    !ifdef APP_64_UNPACKED_SIZE
      StrCpy $2 "${APP_64_UNPACKED_SIZE}"
    !endif
    StrCpy $0 112
    ExecWait '"$PLUGINSDIR\SetupCheck.exe" v${VERSION} space "$INSTDIR" $2' $0
    ${If} $0 != 0
      MessageBox MB_ICONEXCLAMATION|MB_OK "安装已暂停。安装盘、临时盘和系统缓存盘需有至少两倍解压空间。请清理后重试。原版本未替换。" /SD IDOK
      SetErrorLevel 112
      Quit
    ${EndIf}
    Pop $2
    Pop $0
  FunctionEnd
  Function StudioCheckTarget
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      StrCpy $0 3
      ExecWait '"$PLUGINSDIR\SetupCheck.exe" v${VERSION} "${APP_EXECUTABLE_FILENAME}" check "$INSTDIR" $studioSilent' $0
      ${If} $0 != 0
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

; The scope page recalculates INSTDIR after .onInit. Restore the matching scope again on leave.
!macro customWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE StudioRestoreDir
!macroend
!macro customPageAfterChangeDir
  !ifdef MUI_PAGE_CUSTOMFUNCTION_PRE
    !undef MUI_PAGE_CUSTOMFUNCTION_PRE
  !endif
  !define MUI_PAGE_HEADER_TEXT "正在安装浪浪创意工作台"
  !define MUI_PAGE_HEADER_SUBTEXT "正在写入程序文件，请保持窗口打开。"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE StudioBeforeCopy
!macroend
!macro customInstallMode
  ${IfNot} ${isForCurrentUser}
  ${AndIfNot} ${isForAllUsers}
    ShowWindow $HWNDPARENT ${SW_HIDE}
    StrCpy $0 3
    ExecWait '"$PLUGINSDIR\SetupCheck.exe" v${VERSION} scope $installMode' $0
    ${If} $0 == 11
      StrCpy $isForceMachineInstall "1"
    ${ElseIf} $0 == 10
      StrCpy $isForceCurrentInstall "1"
    ${Else}
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend
!macro customFinishPage
  AutoCloseWindow true
!macroend
!macro customInit
  InitPluginsDir
  File /oname=$PLUGINSDIR\SetupCheck.exe "${PROJECT_DIR}\runtime\SetupCheck.exe"
  StrCpy $studioSilent "normal"
  ${If} ${Silent}
    StrCpy $studioSilent "silent"
  ${EndIf}
  StrCpy $1 "outer"
  ${If} ${UAC_IsInnerInstance}
    StrCpy $1 "inner"
  ${EndIf}
  StrCpy $0 3
  ExecWait '"$PLUGINSDIR\SetupCheck.exe" v${VERSION} "${APP_EXECUTABLE_FILENAME}" "${INSTALL_REGISTRY_KEY}" "${UNINSTALL_REGISTRY_KEY}" $studioSilent $1' $0
  ${If} $0 != 0
    SetErrorLevel 2
    Quit
  ${EndIf}
  ReadINIStr $studioUserDir "$PLUGINSDIR\location.ini" Install User
  ReadINIStr $studioMachineDir "$PLUGINSDIR\location.ini" Install Machine
  ${If} $studioMachineDir != ""
  ${AndIf} $studioUserDir == ""
  ${AndIfNot} ${isForCurrentUser}
    !insertmacro setInstallModePerAllUsers
  ${EndIf}
  Call StudioRestoreDir
  ${If} ${Silent}
    Call StudioCheckSpace
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\studio-links.txt"
    CopyFiles /SILENT "$INSTDIR\resources\studio-links.txt" "$PLUGINSDIR\studio-links.txt"
  ${EndIf}
!macroend
!endif

; Check the actual installation, never terminate a different build with the same name.
!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    Call StudioCheckSpace
  !endif
  ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    Push $0
    studioCheckRunning:
    ClearErrors
    FileOpen $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
    ${If} ${Errors}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "请保存工作并退出 ${PRODUCT_NAME} 后重试。" /SD IDCANCEL IDRETRY studioCheckRunning
      SetErrorLevel 2
      Quit
    ${EndIf}
    FileClose $0
    Pop $0
  ${EndIf}
!macroend

; electron-builder keeps the last NSIS installer under the current user's local app data.
!macro customInstall
  ${StdUtils.HashFile} $1 "SHA2-256" "$EXEPATH"
  FileOpen $0 "$INSTDIR\resources\studio-install.txt" w
  FileWrite $0 "${VERSION}|$installMode|${APP_INSTALLER_STORE_FILE}|$1"
  FileClose $0
  ${If} ${FileExists} "$PLUGINSDIR\studio-links.txt"
    CopyFiles /SILENT "$PLUGINSDIR\studio-links.txt" "$INSTDIR\resources\studio-links.txt"
  ${EndIf}
  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
    HideWindow
    StrCpy $0 3
    ExecWait '"$PLUGINSDIR\SetupCheck.exe" v${VERSION} shortcut "$DESKTOP" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"' $0
    ${If} $0 == 12
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    InitPluginsDir
    File /oname=$PLUGINSDIR\SetupCheck.exe "${PROJECT_DIR}\runtime\SetupCheck.exe"
    ExecWait '"$PLUGINSDIR\SetupCheck.exe" v${VERSION} remove-shortcut "$DESKTOP" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"' $0
  ${EndIf}
!macroend
