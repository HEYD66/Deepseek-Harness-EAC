!macro customInstall
  ; electron-builder extracts the application into $INSTDIR first. Move the
  ; application payload into App so Data can survive GUI updates and uninstall.
  RMDir /r "$INSTDIR\App"
  CreateDirectory "$INSTDIR\App"

  IfFileExists "$INSTDIR\locales\*.*" 0 +2
    Rename "$INSTDIR\locales" "$INSTDIR\App\locales"
  IfFileExists "$INSTDIR\resources\*.*" 0 +2
    Rename "$INSTDIR\resources" "$INSTDIR\App\resources"

  IfFileExists "$INSTDIR\DeepSeek Harness.exe" 0 +2
    Rename "$INSTDIR\DeepSeek Harness.exe" "$INSTDIR\App\DeepSeek Harness.exe"
  IfFileExists "$INSTDIR\chrome_100_percent.pak" 0 +2
    Rename "$INSTDIR\chrome_100_percent.pak" "$INSTDIR\App\chrome_100_percent.pak"
  IfFileExists "$INSTDIR\chrome_200_percent.pak" 0 +2
    Rename "$INSTDIR\chrome_200_percent.pak" "$INSTDIR\App\chrome_200_percent.pak"
  IfFileExists "$INSTDIR\d3dcompiler_47.dll" 0 +2
    Rename "$INSTDIR\d3dcompiler_47.dll" "$INSTDIR\App\d3dcompiler_47.dll"
  IfFileExists "$INSTDIR\dxcompiler.dll" 0 +2
    Rename "$INSTDIR\dxcompiler.dll" "$INSTDIR\App\dxcompiler.dll"
  IfFileExists "$INSTDIR\dxil.dll" 0 +2
    Rename "$INSTDIR\dxil.dll" "$INSTDIR\App\dxil.dll"
  IfFileExists "$INSTDIR\ffmpeg.dll" 0 +2
    Rename "$INSTDIR\ffmpeg.dll" "$INSTDIR\App\ffmpeg.dll"
  IfFileExists "$INSTDIR\icudtl.dat" 0 +2
    Rename "$INSTDIR\icudtl.dat" "$INSTDIR\App\icudtl.dat"
  IfFileExists "$INSTDIR\libEGL.dll" 0 +2
    Rename "$INSTDIR\libEGL.dll" "$INSTDIR\App\libEGL.dll"
  IfFileExists "$INSTDIR\libGLESv2.dll" 0 +2
    Rename "$INSTDIR\libGLESv2.dll" "$INSTDIR\App\libGLESv2.dll"
  IfFileExists "$INSTDIR\resources.pak" 0 +2
    Rename "$INSTDIR\resources.pak" "$INSTDIR\App\resources.pak"
  IfFileExists "$INSTDIR\snapshot_blob.bin" 0 +2
    Rename "$INSTDIR\snapshot_blob.bin" "$INSTDIR\App\snapshot_blob.bin"
  IfFileExists "$INSTDIR\v8_context_snapshot.bin" 0 +2
    Rename "$INSTDIR\v8_context_snapshot.bin" "$INSTDIR\App\v8_context_snapshot.bin"
  IfFileExists "$INSTDIR\vk_swiftshader.dll" 0 +2
    Rename "$INSTDIR\vk_swiftshader.dll" "$INSTDIR\App\vk_swiftshader.dll"
  IfFileExists "$INSTDIR\vk_swiftshader_icd.json" 0 +2
    Rename "$INSTDIR\vk_swiftshader_icd.json" "$INSTDIR\App\vk_swiftshader_icd.json"
  IfFileExists "$INSTDIR\vulkan-1.dll" 0 +2
    Rename "$INSTDIR\vulkan-1.dll" "$INSTDIR\App\vulkan-1.dll"
  IfFileExists "$INSTDIR\LICENSE.electron.txt" 0 +2
    Rename "$INSTDIR\LICENSE.electron.txt" "$INSTDIR\App\LICENSE.electron.txt"
  IfFileExists "$INSTDIR\LICENSES.chromium.html" 0 +2
    Rename "$INSTDIR\LICENSES.chromium.html" "$INSTDIR\App\LICENSES.chromium.html"

  StrCpy $appExe "$INSTDIR\App\DeepSeek Harness.exe"
  Delete "$newDesktopLink"
  CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
  Delete "$newStartMenuLink"
  CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
!macroend

!macro customRemoveFiles
  ; Keep Data and the selected root directory. Only the application payload is
  ; owned by the installer and may be removed automatically.
  RMDir /r "$INSTDIR\App"
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  RMDir "$INSTDIR"
!macroend
