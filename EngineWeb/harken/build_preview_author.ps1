param(
    [string]$Engine = $env:HARKEN_ENGINE_ROOT,
    [string]$Build = 'build-nc',
    [string]$Configuration = 'RelWithDebInfo'
)
$ErrorActionPreference = 'Stop'
if (!$Engine) { throw 'Pass -Engine with the Harken engine source checkout that matches your Host.' }
$Engine = (Resolve-Path -LiteralPath $Engine).Path
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$install = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$install) { throw 'Visual C++ x64 tools were not found.' }
$vcvars = Join-Path $install 'VC\Auxiliary\Build\vcvars64.bat'
$source = Join-Path $PSScriptRoot '..\fixtures\make_world.cpp'
$library = Join-Path $Engine "$Build\lib\$Configuration\HarkenCore.lib"
if (!(Test-Path -LiteralPath $library -PathType Leaf)) { throw "Build the matching HarkenCore library first: $library" }
$out = New-Item -Force -Type Directory (Join-Path $PSScriptRoot 'bin')
$work = New-Item -Type Directory (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))
$coreRoot = if (Test-Path (Join-Path $Engine 'HarkenEngine\Source\Core')) { 'HarkenEngine\Source\Core' } else { 'HarkenEngine\Source\Runtime' }
$packInc = New-Item -Force -Type Directory (Join-Path $work 'include-pack\harken_pack')
$packSrc = Join-Path $Engine 'HarkenEngine\Schema\Pack\current'
if (Test-Path $packSrc) {
    Copy-Item -Force (Join-Path $packSrc '*.h') -Destination $packInc
    Set-Content -Path (Join-Path $packInc 'PackVersion.h') -Value "#ifndef HARKEN_PACK_VERSION_H`n#define HARKEN_PACK_VERSION_H`n#define HK_PACK_FORMAT_VERSION 5u`n#endif`n" -Encoding ASCII
}
$includes = 'api','core','core\contract','dsp','media','media\contract','param','remote','render' | ForEach-Object {
    $dir = Join-Path $Engine "$coreRoot\$_\include"
    if (Test-Path $dir) { '/I"' + $dir + '"' }
}
$includes += '/I"' + (Join-Path $work 'include-pack') + '"'
$lines = @('/nologo','/std:c++20','/EHsc','/MD','/utf-8') + $includes + @(
    '/Fo"' + (Join-Path $work 'world.obj') + '"'
    '/Fe"' + (Join-Path $work 'make_world.exe') + '"'
    '"' + $source + '"'
    '"' + $library + '"'
)
$rsp = Join-Path $work 'args.rsp'
[IO.File]::WriteAllLines($rsp, [string[]]$lines, [Text.Encoding]::Unicode)
$batch = Join-Path $work 'build.cmd'
[IO.File]::WriteAllLines($batch, @('@echo off','setlocal', 'set "PATH=%SystemRoot%\System32;%SystemRoot%;%SystemRoot%\System32\Wbem"', ('call "' + $vcvars + '" >nul'), 'if errorlevel 1 exit /b 1', ('cl @"' + $rsp + '"')), [Text.Encoding]::Default)
& $batch
if ($LASTEXITCODE -ne 0) { throw "Compiler failed ($LASTEXITCODE)." }
Copy-Item -Force -LiteralPath (Join-Path $work 'make_world.exe') -Destination (Join-Path $out 'make_world.exe')
