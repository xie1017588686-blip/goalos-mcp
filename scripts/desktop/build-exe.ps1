param(
  [Parameter(Mandatory=$true)][string]$Directory,
  [string]$WebViewPackage
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression.FileSystem
$dir = (Resolve-Path -LiteralPath $Directory).Path
$exe = Join-Path $dir 'GlowOS.exe'
if ((Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath (Join-Path $dir 'launch.mjs') -PathType Leaf)) {throw 'Choose a GlowOS directory with no existing EXE.'}
if ($WebViewPackage) { $WebViewPackage=(Resolve-Path -LiteralPath $WebViewPackage).Path }
$compiler = Get-ChildItem -Path 'C:\Program Files*\Microsoft Visual Studio\*\*\VC\Tools\MSVC\*\bin\Hostx64\x64\cl.exe' -File |
    Sort-Object { [version]($_.Directory.Parent.Parent.Parent.Name) } -Descending | Select-Object -First 1
if(!$compiler){throw 'Build requires Visual Studio C++ tools for x64.'}
$vc=$compiler.Directory.Parent.Parent.Parent.FullName
$kit = 'C:\Program Files (x86)\Windows Kits\10'
$ver = Get-ChildItem -LiteralPath (Join-Path $kit 'bin') -Directory |
    Where-Object { $_.Name -match '^10\.0\.\d+\.\d+$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'x64\rc.exe')) } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1 -ExpandProperty Name
if(!$ver){throw 'Build requires Windows 10 or 11 SDK.'}
$oldLib=$env:LIB
$oldInc=$env:INCLUDE
$tempRoot=(Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\')
$name='glow-win-build-'+[guid]::NewGuid().ToString('N')
$tmp=Join-Path $tempRoot $name
[void][IO.Directory]::CreateDirectory($tmp)
Push-Location -LiteralPath $tmp
try {
  $env:INCLUDE="$vc\include;$kit\Include\$ver\ucrt;$kit\Include\$ver\um;$kit\Include\$ver\shared;$kit\Include\$ver\winrt;$tmp"
  $env:LIB="$vc\lib\x64;$kit\Lib\$ver\um\x64;$kit\Lib\$ver\ucrt\x64"
  if (!$WebViewPackage) {
    $WebViewPackage=Join-Path $tmp 'webview.nupkg'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg' -OutFile $WebViewPackage
  }
  if ((Get-FileHash -LiteralPath $WebViewPackage -Algorithm SHA256).Hash -ne '1C0DACAC84B70109B3FD42F90C53A0BA942ABC3A87590D7A4E0CCD86E4A06CF4') {throw 'Unexpected WebView2 SDK package.'}
  $pkg=[IO.Compression.ZipFile]::OpenRead($WebViewPackage)
  try {
    foreach($item in @('build/native/include/WebView2.h','build/native/x64/WebView2LoaderStatic.lib','LICENSE.txt','NOTICE.txt')) {
      $entry=$pkg.GetEntry($item)
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,(Join-Path $tmp $entry.Name),$false)
    }
  } finally { $pkg.Dispose() }
  $icon=Join-Path $tmp 'openbook.ico'
  # Draw the same open-book emblem at native shell sizes without a graphics runtime dependency.
  $images = foreach ($size in (16,24,32,48,64,128,256)) {
    $bmp = [Drawing.Bitmap]::new($size,$size)
    $g = [Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.ScaleTransform($size/64.0,$size/64.0)
    $shape = [Drawing.Drawing2D.GraphicsPath]::new()
    $shape.AddArc(0,0,29,29,180,90)
    $shape.AddArc(35,0,29,29,270,90)
    $shape.AddArc(35,35,29,29,0,90)
    $shape.AddArc(0,35,29,29,90,90)
    $shape.CloseFigure()
    $brush=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#163b32'))
    $g.FillPath($brush,$shape)
    $ink=[Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#efcf8b'),$(if($size -lt 25){3.3}else{2.8}))
    $ink.StartCap = $ink.EndCap = [Drawing.Drawing2D.LineCap]::Round
    $g.DrawArc($ink,10,10,44,44,180,180)
    $g.DrawEllipse($ink,23,21,18,18)
    if ($size -ge 32) {
      $g.DrawLine($ink,32,15,32,17)
      $g.DrawLine($ink,17,30,19,30)
      $g.DrawLine($ink,45,30,47,30)
      $g.DrawLine($ink,21,19,23,21)
      $g.DrawLine($ink,43,19,41,21)
    }
    foreach ($step in (0,7)) {
      $g.DrawBezier($ink,10,(35+$step),18,(35+$step),27,(39+$step),32,(46+$step))
      $g.DrawBezier($ink,32,(46+$step),37,(39+$step),46,(35+$step),54,(35+$step))
    }
    $buf=[IO.MemoryStream]::new()
    $bmp.Save($buf,[Drawing.Imaging.ImageFormat]::Png)
    [pscustomobject]@{Size=$size;Bytes=$buf.ToArray()}
    $buf.Dispose();$ink.Dispose();$brush.Dispose();$shape.Dispose();$g.Dispose();$bmp.Dispose()
  }
  $writer=[IO.BinaryWriter]::new([IO.File]::Open($icon,'CreateNew'))
  try {
    $writer.Write([uint16]0);$writer.Write([uint16]1);$writer.Write([uint16]$images.Count)
    $offset=6+16*$images.Count
    foreach($item in $images){
      $writer.Write([byte]($item.Size%256));$writer.Write([byte]($item.Size%256))
      $writer.Write([uint16]0);$writer.Write([uint16]1);$writer.Write([uint16]32)
      $writer.Write([int]$item.Bytes.Length);$writer.Write([int]$offset)
      $offset+=$item.Bytes.Length
    }
    foreach ($item in $images){$writer.Write([byte[]]$item.Bytes)}
  } finally { $writer.Dispose() }
  $activeVersion = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $dir 'release.json') | ConvertFrom-Json).current
  if ($activeVersion -notmatch '^(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-(?:local|rc)\.(\d{1,5}))?$') {throw 'Cannot map release number to Windows version.'}
  $parts = @(1..4 | ForEach-Object { [int]$Matches[$_] })
  if (($parts | Measure-Object -Maximum).Maximum -gt 65535) {throw 'Version exceeds Windows field width.'}
  $resource=@'
1 ICON "openbook.ico"
1 VERSIONINFO
FILEVERSION VERSION_LIST
PRODUCTVERSION VERSION_LIST
FILEOS 0x40004
FILETYPE 1
BEGIN
 BLOCK "StringFileInfo"
 BEGIN
  BLOCK "040904B0"
  BEGIN
   VALUE "FileDescription", "GlowOS Local Workspace\0"
   VALUE "ProductName", "GlowOS\0"
   VALUE "ProductVersion", "VERSION_STRING\0"
   VALUE "FileVersion", "VERSION_STRING\0"
   VALUE "OriginalFilename", "GlowOS.exe\0"
  END
 END
 BLOCK "VarFileInfo"
 BEGIN
  VALUE "Translation", 0x409, 1200
 END
END
'@
  $displayVersion=if ($activeVersion -match '-rc\.') { $activeVersion } else { $parts -join '.' }
  $resource=$resource.Replace('VERSION_LIST',($parts -join ',')).Replace('VERSION_STRING',$displayVersion)
  [IO.File]::WriteAllText((Join-Path $tmp 'shell.rc'),$resource,[Text.Encoding]::ASCII)
  & "$kit\bin\$ver\x64\rc.exe" /nologo /fo shell.res shell.rc
  if($LASTEXITCODE -ne 0){throw 'Could not compile Windows icon.'}
  & $compiler.FullName /nologo /std:c++17 /utf-8 /O2 /MT /EHsc /guard:cf /DWIN32 /D_WIN32_WINNT=0x0A00 /Foglow.obj /FeGlowOS.exe (Join-Path $PSScriptRoot 'glow-main.cpp') shell.res WebView2LoaderStatic.lib ole32.lib user32.lib shlwapi.lib kernel32.lib version.lib advapi32.lib shell32.lib dwmapi.lib gdi32.lib uuid.lib /link /SUBSYSTEM:WINDOWS /GUARD:CF /DYNAMICBASE /NXCOMPAT /Brepro
  if($LASTEXITCODE -ne 0){throw 'Windows launcher build failed.'}
  foreach($file in @('LICENSE.txt','NOTICE.txt')){
    $destination=Join-Path $dir "desktop\WebView2.$file"
    if(Test-Path -LiteralPath $destination){
      if((Get-FileHash -LiteralPath $destination).Hash -ne (Get-FileHash -LiteralPath (Join-Path $tmp $file)).Hash){throw 'Existing license differs.'}
    }else{[IO.File]::Copy((Join-Path $tmp $file),$destination,$false)}
  }
  [IO.File]::Copy((Join-Path $tmp 'GlowOS.exe'),$exe,$false)
} finally {
  Pop-Location
  $env:LIB=$oldLib
  $env:INCLUDE=$oldInc
  $here=Get-Item -LiteralPath $tmp -Force
  if($here.FullName -eq $tmp -and $here.Parent.FullName -eq $tempRoot -and $here.Name -eq $name -and !($here.Attributes -band [IO.FileAttributes]::ReparsePoint)){
    foreach($f in @('webview.nupkg','WebView2.h','WebView2LoaderStatic.lib','LICENSE.txt','NOTICE.txt','openbook.ico','shell.rc','shell.res','glow.obj','GlowOS.exe')){
      $target=Join-Path $tmp $f
      if(Test-Path -LiteralPath $target -PathType Leaf){Remove-Item -LiteralPath $target -Force}
    }
    if(!(Get-ChildItem -LiteralPath $tmp -Force)){Remove-Item -LiteralPath $tmp}
  }
}
