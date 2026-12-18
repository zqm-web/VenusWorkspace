"""Keep a real Workspace window connected while its checkout moves behind a junction."""
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

ENGINE = Path(__file__).resolve().parents[1]


def main():
    with tempfile.TemporaryDirectory(prefix="workspace-path-") as folder:
        root = Path(folder)
        old, new, state = root / "old" / "EngineWeb", root / "new" / "EngineWeb", root / "state"
        for name in ("workspace", "vendor"):
            shutil.copytree(ENGINE / name, old / name)
        for name in ("open_workspace.py", "ski_tool.py", "launch.py", "settings.py", "workbench/version.py"):
            (old / name).parent.mkdir(exist_ok=True)
            shutil.copyfile(ENGINE / name, old / name)
        env = {**os.environ, "VENUS_WORKSPACE_STATE":str(state), "LOCALAPPDATA":str(root / "user")}
        flags = ["--no-browser", "--state", str(state), "--port"]
        service = subprocess.Popen([sys.executable, "-B", str(old / "open_workspace.py"), *flags, "0"],
                                   cwd=root, env=env, stdout=subprocess.PIPE)
        presence = None
        try:
            port = urlsplit(service.stdout.readline().decode().strip()).port
            assert port
            env["VENUS_WORKSPACE_PORT"] = str(port)
            presence = HTTPConnection("127.0.0.1", port, timeout=5)
            presence.request("GET", "/workspace-presence", headers={"Sec-Fetch-Site":"same-origin"})
            stream = presence.getresponse()
            assert stream.status == 200
            new.parent.mkdir()
            old.rename(new)
            if os.name == "nt":
                subprocess.run(["powershell.exe", "-NoProfile", "-Command",
                                "New-Item -ItemType Junction -Path $env:TEST_OLD -Target $env:TEST_NEW | Out-Null"],
                               env={**env, "TEST_OLD":str(old), "TEST_NEW":str(new)}, check=True)
            else:
                old.symlink_to(new, target_is_directory=True)

            def repeat():
                return subprocess.run([sys.executable, "-B", "open_workspace.py", *flags, str(port)],
                                      cwd=new, env=env, capture_output=True, timeout=8)

            def open_v():
                request = json.dumps({"action":"openWorkspace"}).encode()
                response = subprocess.run([sys.executable, "-B", "ski_tool.py"], cwd=new, env=env,
                                          input=struct.pack("<I", len(request)) + request, capture_output=True,
                                          check=True, timeout=8).stdout
                assert struct.unpack("<I", response[:4])[0] == len(response) - 4
                return json.loads(response[4:])

            assert repeat().returncode != 0, "A matching old checkout needs an explicit migration record"
            foreign = root / "different"
            foreign.mkdir()
            shutil.copyfile(new / "open_workspace.py", foreign / "open_workspace.py")
            record = state / "previous-engine-path.txt"
            record.write_text(str(foreign), encoding="utf-8")
            assert repeat().returncode != 0, "Identical file contents in another checkout must not qualify"
            assert open_v().get("error") == "workspaceIdentityMismatch"
            record.write_text(str(old), encoding="utf-8-sig")
            second = repeat()
            assert second.returncode == 0 and not second.stdout, second.stderr
            assert service.poll() is None
            mismatch = subprocess.run([sys.executable, "-B", "-c",
                                       "from workspace.server import main; main([type('Other', (), {})()])",
                                       "--port", str(port), "--state", str(state), "--no-browser"],
                                      cwd=new, env=env, capture_output=True, timeout=8)
            assert mismatch.returncode != 0, "Another provider set must be rejected"

            entry = open_v()
            assert entry["success"] and entry["port"] == port
            connection = HTTPConnection("127.0.0.1", port, timeout=5)
            try:
                route = urlsplit(entry["url"]).path
                connection.request("GET", route)
                page = connection.getresponse()
                assert page.status == 200 and entry["proof"].encode() in page.read()
                connection.request("GET", route)
                assert connection.getresponse().status == 404
            finally:
                connection.close()
            assert service.poll() is None
            stream.close()
            presence.close()
            assert service.wait(timeout=15) == 0
            print("PASS checkout migration: same running service, standalone launch, V one-use entry and final exit")
        finally:
            if presence is not None:
                presence.close()
            if service.poll() is None:
                service.terminate()
            service.wait(timeout=10)
            service.stdout.close()


if __name__ == "__main__":
    main()
