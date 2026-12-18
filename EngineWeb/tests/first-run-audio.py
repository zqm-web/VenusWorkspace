"""Exercise first playback from a new audio profile."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def exercise(tmp):
    os.environ.update(LOCALAPPDATA=str(tmp))
    from features.engine_console import api as console
    from features.random_container.api import RandomContainerAPI
    from features.xy_performance.api import XYPerformanceAPI
    from harken.engine import Engine
    from settings import CONFIG

    engine, owner = Engine(), object()
    path = engine.status(owner)["selected"]["path"]
    assert engine.selected and Path(path).is_file(), "Set HARKEN_HOST to the matching Remote Host for this test"
    assert not CONFIG.parent.exists()
    engine.run(owner, {"action":"select", "path":path})
    assert Engine().selected == path and json.loads(CONFIG.read_text())["host"] == path
    pid = engine.run(owner, {"action":"acquire"})["state"]["active"]["pid"]
    recorder = os.environ.get("HARKEN_LOOPBACK") or str(Path(path).with_name("harken_process_loopback_capture.exe"))

    def listen(label, play, expected_hz=None):
        audio, gate = tmp / (label + ".wav"), tmp / (label + ".ready")
        proc = subprocess.Popen([recorder,"--pid",str(pid),"--out",str(audio),"--seconds","3","--capture-ready-gate",str(gate)],
                                stdout=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            deadline = time.monotonic() + 6
            while not gate.exists() and time.monotonic() < deadline and proc.poll() is None:
                time.sleep(.02)
            assert gate.exists(), "WASAPI capture unavailable"
            play()
            assert proc.wait(timeout=6) == 0
            samples, rate = sf.read(audio, always_2d=True)
            size = rate // 6
            peaks = [abs(np.fft.rfft(chunk[:,0] * np.hanning(size))) for chunk in
                     (samples[i:i+size] for i in range(0,len(samples)-size,size//2))]
            best = max(peaks,key=np.max)
            peak = float(np.max(abs(samples)))
            frequency = int(np.argmax(best)) * rate / size
            assert peak > .015 and (expected_hz is None or abs(frequency-expected_hz)<8), (label, peak, frequency)
            print(f"{label}: peak {peak:.4f}, dominant {frequency:.0f} Hz")
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=4)

    try:
        listen("Engine", lambda:console.call(engine, owner, {"action":"audition"}),440)
        xy = XYPerformanceAPI(engine)
        def hold_xy():
            note = xy.call(owner,"begin",{"gestureId":"held","x":.2,"y":.7})
            assert note["active"]
            time.sleep(.6)
            xy.call(owner,"cancel",{})
        listen("XY",hold_xy)
        rate = 44100
        sample = lambda hz: .16 * np.sin(np.arange(rate)*2*np.pi*hz/rate)
        wav = tmp / "local.wav"
        sf.write(wav,sample(550),rate)
        rc = RandomContainerAPI(engine)
        assert rc.call(owner,"importFiles",{"paths":[str(wav)]})["imported"] == 1
        rc.call(owner,"updateConfig",{"config":{"playMode":"step","pitchRandomEnabled":False,"volumeDb":0}})
        listen("Random", lambda:rc.call(owner,"play",{}),550)
    finally:
        engine.release(owner)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="harken-first-audio-") as scratch:
        exercise(Path(scratch))
