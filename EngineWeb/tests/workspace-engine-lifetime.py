"""Exercise scoped worker, Host, Kit and ticket lifetimes on a real independent bridge."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import ExitStack

import numpy as np
import psutil
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendor/websockets-15.0.1-py3-none-any.whl"))
from websockets.sync.client import connect


def wait_for(read, timeout=8):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        value = read()
        if value:
            return value
        time.sleep(.05)
    raise AssertionError(f"Timed out waiting for {read}")


def call(ws, action, **fields):
    ws.send(json.dumps(dict(action=action, **fields)))
    reply = json.loads(ws.recv(timeout=10))
    assert "error" not in reply, reply
    return reply


def exercise(tmp):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    env = {**os.environ, "LOCALAPPDATA": str(tmp), "HARKEN_WORKBENCH_BASE_PORT": str(port),
           "HARKEN_WORKBENCH_PORT": str(port), "HARKEN_WORKBENCH_SERVICE_DIR": str(tmp),
           "SOUND_DESIGN_WORKSPACE": str(tmp / "design")}
    process = subprocess.Popen([sys.executable, "-B", str(ROOT / "workspace_engine.py")],
                               cwd=ROOT, env=env, creationflags=subprocess.CREATE_NO_WINDOW)
    server = psutil.Process(process.pid)
    with ExitStack() as stack:
        def stop():
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=5)
        stack.callback(stop)
        session = tmp / "session.json"
        wait_for(session.is_file)
        token = json.loads(session.read_text())["token"]

        def login(auth):
            ws = connect(f"ws://127.0.0.1:{port}/control", origin=origin, proxy=None, close_timeout=.4)
            stack.callback(ws.close)
            ws.send(json.dumps(auth))
            assert "state" in json.loads(ws.recv(timeout=3))
            return ws

        def ticket(window, tool):
            with login({"token":token}) as launcher:
                return call(launcher, "clipPanelTicket", windowId=window, tool=tool)["result"]

        def tool(window, name):
            return login({"panelTicket":ticket(window, name)})

        alice, bob = str(uuid.uuid4()), str(uuid.uuid4())
        pending = ticket(alice, "random-container")
        time.sleep(8.5)
        assert process.poll() is None, "An unredeemed ticket must retain the idle bridge"
        first = login({"panelTicket":pending})
        second = tool(bob, "random-container")
        engine = tool(bob, "harken-engine")
        kit_a, kit_b = tool(alice, "sound-design"), tool(bob, "sound-design")
        for ws in (kit_a, kit_b):
            call(ws, "soundDesign", op="project.list")
        kit = next(child for child in server.children() if any(arg.endswith("cli.py") for arg in child.cmdline()))
        kit_a.close()
        call(kit_b, "soundDesign", op="project.list")
        assert kit.is_running()

        source = tmp / "tone.wav"
        sf.write(source, .2 * np.sin(np.arange(24000) * 2 * np.pi * 440 / 48000), 48000)
        def random(ws, op, **args):
            return call(ws, "randomContainer", op=op, args=args)["result"]
        random(first, "importFiles", paths=[str(source)], mode="replace")
        random(first, "updateConfig", config=dict(playMode="continuous", loopEnabled=True, loopInfinite=True))
        call(engine, "acquire")
        random(first, "play")
        wait_for(lambda: random(second, "status")["history"])
        # Closing a non-playing random page cannot stop the other window's scheduler.
        second.close()
        second = tool(bob, "random-container")
        assert random(second, "status")["playing"]
        first.close()
        wait_for(lambda: not random(second, "status")["playing"])
        time.sleep(.1)
        history = random(second, "status")["history"]
        time.sleep(.65)
        assert random(second, "status")["history"] == history
        state = call(engine, "status")["state"]
        assert state["users"] == 1 and state["mine"]
        host = psutil.Process(state["active"]["pid"])
        external = subprocess.Popen(
            [state["active"]["path"], "remote-serve", "--pipe", rf"\\.\pipe\WorkspaceExternalTest.{uuid.uuid4().hex}"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW)
        stack.callback(external.wait, 5)
        stack.callback(external.terminate)
        assert call(engine, "audition")["audition"]["voice"]
        engine.close()
        assert call(second, "status")["state"]["mine"]
        second.close()
        wait_for(lambda: not host.is_running())
        assert kit.is_running(), "A remaining sketch must retain its own helper only"
        kit_b.close()
        wait_for(lambda: not kit.is_running())
        started = time.monotonic()
        assert process.wait(timeout=10) == 0
        assert external.poll() is None, "External Harken Host must survive the Workspace bridge"
        print(f"PASS pending ticket, two windows, isolated continuous playback, Host, Kit, idle exit in {time.monotonic()-started:.1f}s")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as path:
        exercise(Path(path))
