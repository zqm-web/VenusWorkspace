#requires -Version 5.1
param([string]$Python = 'python', [string]$StateDirectory = (Join-Path $env:LOCALAPPDATA 'VenusSound/LocalTools'),
      [string]$LauncherStub)
$ErrorActionPreference = 'Stop'
$state = [IO.Path]::GetFullPath($StateDirectory)
$installDir = Join-Path $state 'prolayer'
[void][IO.Directory]::CreateDirectory($installDir)
$build = @'
import base64, hashlib, io, sys, zipfile
from pathlib import Path
source, dest = map(Path, sys.argv[1:3])
if len(sys.argv) == 4:
    stub = Path(sys.argv[3]).read_bytes()
else:
    from pip._vendor.distlib import scripts
    stub = Path(scripts.__file__).with_name("t64.exe").read_bytes()
entry = ("import sys\n"
         f"source = {str(source)!r}\n"
         "if len(sys.argv) == 3 and sys.argv[1] == '--workspace-engine':\n"
         "    source = sys.argv[2]\n"
         "sys.path.insert(0, source)\nfrom ski_tool import main\nmain()\n")
glue = hashlib.sha256()
for name in ("ski_tool.py", "launch.py", "settings.py", "workbench/version.py", "workspace/host.py"):
    glue.update((source / name).read_bytes())
entry += "# Connector build " + glue.hexdigest() + "\n"
archive = io.BytesIO()
with zipfile.ZipFile(archive, "w") as z:
    z.writestr(zipfile.ZipInfo("__main__.py"), entry.encode("utf-8"))
exe = stub + ('#!"' + sys.executable + '"\n').encode("utf-8") + archive.getvalue()
digest = hashlib.sha256(exe).hexdigest()
target = dest / digest[:16] / "ProLayer.exe"
target.parent.mkdir(exist_ok=True)
if not target.exists():
    with target.open("xb") as out:
        out.write(exe)
if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
    raise RuntimeError("Installed ProLayer launcher differs from the build")
print(base64.b64encode(str(target).encode("utf-8")).decode("ascii"))
'@
$env:PYTHONIOENCODING = 'utf-8'
$stubArgs = @()
if ($LauncherStub) { $stubArgs += $LauncherStub }
$output = $build | & $Python -I -X utf8 - $PSScriptRoot $installDir @stubArgs
if ($LASTEXITCODE -ne 0 -or !$output) { throw 'Could not build ProLayer connector.' }
$exe = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($output))
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Could not build ProLayer connector.' }
$manifest = Join-Path $state 'manifest.json'
$tmp = Join-Path $state ('manifest-' + [Guid]::NewGuid() + '.tmp')
$lock = [IO.File]::Open((Join-Path $state 'manifest.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    $data = if ([IO.File]::Exists($manifest)) { [IO.File]::ReadAllText($manifest) | ConvertFrom-Json }
            else { [pscustomobject]@{schema=1; tools=[pscustomobject]@{}} }
    if ($data.schema -ne 1 -or $data.tools -isnot [pscustomobject]) { throw 'Unsupported local tools manifest.' }
    if ($data.tools.prolayer -isnot [pscustomobject]) {
        $data.tools | Add-Member -Force -NotePropertyName prolayer -NotePropertyValue ([pscustomobject]@{})
    }
    $data.tools.prolayer | Add-Member -Force -NotePropertyName executable -NotePropertyValue $exe
    $data.tools.prolayer | Add-Member -Force -NotePropertyName workspaceArgument -NotePropertyValue $true
    $data.tools.prolayer | Add-Member -Force -NotePropertyName workspaceRoot -NotePropertyValue (Split-Path -Parent $PSScriptRoot)
    [IO.File]::WriteAllText($tmp, ($data | ConvertTo-Json -Depth 32))
    if ([IO.File]::Exists($manifest)) { [IO.File]::Replace($tmp, $manifest, [NullString]::Value) }
    else { [IO.File]::Move($tmp, $manifest) }
} finally {
    if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    $lock.Dispose()
}
Write-Output $exe
