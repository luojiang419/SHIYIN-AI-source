[Setup]
AppId=cn.shiying.works
AppName=SHIYING Photoshop 作品与拆层
AppVersion=1.0.0
DefaultDirName={userappdata}\Adobe\CEP\extensions\cn.shiying.works
UninstallFilesDir={localappdata}\SHIYING\PhotoshopWorks\Uninstall
PrivilegesRequired=lowest
DisableDirPage=yes
DisableProgramGroupPage=yes
UsePreviousAppDir=no
OutputBaseFilename=SHIYING-Photoshop-Works-1.0.0
Compression=lzma2
CloseApplications=no
RestartApplications=no
[Files]
Source: "{#Signed}\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion
[Messages]
FinishedLabel=安装完成。请启动或重启 Photoshop，选择“窗口 → 扩展功能（旧版）→ SHIYING 作品与拆层”。首次使用请登录本机画布账号。
