; The installed application stays "StudioForge AI". Only the installer is labelled
; "StudioForge Installer", so the downloaded file, UAC prompt and installer window agree.
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "StudioForge Installer"
  !define MUI_WELCOMEPAGE_TEXT "This will install StudioForge AI on your computer.$\r$\n$\r$\nClick Next to continue."
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    ; The installed app keeps PRODUCT_NAME/APP_FILENAME = StudioForge AI. Re-declare only the
    ; installer's own display name, and silence the intentional duplicate-string warning.
    !pragma warning push
    !pragma warning disable 6029
    Name "StudioForge Installer"
    BrandingText "StudioForge Installer"
    !pragma warning pop
  !endif
!macroend
