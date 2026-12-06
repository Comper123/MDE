!define MDE_PROG_ID "MDE.Markdown.1"

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\${MDE_PROG_ID}" "" "Markdown Document"
  WriteRegStr SHCTX "Software\Classes\${MDE_PROG_ID}" "FriendlyTypeName" "Markdown Document"
  WriteRegStr SHCTX "Software\Classes\${MDE_PROG_ID}\DefaultIcon" "" '$\"$INSTDIR\mde.exe$\",0'
  WriteRegStr SHCTX "Software\Classes\${MDE_PROG_ID}\shell\open\command" "" '$\"$INSTDIR\mde.exe$\" $\"%1$\"'
  WriteRegStr SHCTX "Software\Classes\.md\OpenWithProgids" "${MDE_PROG_ID}" ""
  WriteRegStr SHCTX "Software\Classes\.markdown\OpenWithProgids" "${MDE_PROG_ID}" ""
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue SHCTX "Software\Classes\.md\OpenWithProgids" "${MDE_PROG_ID}"
  DeleteRegValue SHCTX "Software\Classes\.markdown\OpenWithProgids" "${MDE_PROG_ID}"
  DeleteRegKey SHCTX "Software\Classes\${MDE_PROG_ID}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
