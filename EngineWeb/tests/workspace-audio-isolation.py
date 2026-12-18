"""Check mixed Workspace auditions on one real Host and its WASAPI device."""
from concurrent.futures import ThreadPoolExecutor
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


def check(tmp):
    os.environ["LOCALAPPDATA"] = str(tmp)
    from features.random_container.media import compile_stitched_bundle, import_wav_files
    from features.random_container.api import RandomContainerAPI
    from features.xy_performance.api import XYPerformanceAPI
    from harken.engine import Engine
    from settings import DEFAULT_HOST, STATE

    rate = 48000
    preview_wav = tmp / "preview.wav"
    sf.write(preview_wav, .18 * np.sin(np.arange(8 * rate) * 2 * np.pi * 370 / rate), rate)
    other = tmp / "other.wav"
    sf.write(other, .16 * np.sin(np.arange(rate) * 2 * np.pi * 550 / rate), rate)
    STATE.mkdir(parents=True, exist_ok=True)
    item, = import_wav_files([str(preview_wav)])
    bundle = compile_stitched_bundle(
        [dict(item=item, volumeDb=0, pitchRatio=1, pitchCents=0)], DEFAULT_HOST)[:3]
    engine = Engine()
    xy, random = XYPerformanceAPI(engine), RandomContainerAPI(engine)
    first, second = object(), object()
    engine.run(first, {"action":"acquire"})
    engine.run(second, {"action":"acquire"})
    capture = None
    try:
        xy.call(second, "prepare", {})
        random.call(second, "importFiles", {"paths":[str(other)]})
        random.call(second, "updateConfig", {"config":{"playMode":"continuous", "loopEnabled":True,
                                                      "loopInfinite":True, "transitionMode":"disabled"}})
        random.controller._ensure_bank_loaded(second)
        audio, gate = tmp / "audio.wav", tmp / "ready"
        exe = os.environ.get("HARKEN_LOOPBACK") or str(Path(DEFAULT_HOST).with_name("harken_process_loopback_capture.exe"))
        capture = subprocess.Popen([exe, "--pid", str(engine.live["pid"]), "--out", str(audio),
                                    "--seconds", "7", "--capture-ready-gate", str(gate)],
                                   stdout=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        expiry = time.monotonic() + 6
        while not gate.exists():
            assert capture.poll() is None and time.monotonic() < expiry, "WASAPI did not start"
            time.sleep(.01)
        origin = gate.stat().st_mtime
        at = lambda: time.time() - origin
        gesture = dict(gestureId="held", x=.1, y=.9)
        def preview():
            return engine.play_bundle(first, lambda _: bundle, lambda: False)
        def blocked(action, label):
            try:
                action()
            except ValueError as exc:
                assert label in str(exc), str(exc)
            else:
                raise AssertionError("Expected active " + label + " world to be preserved")
        with ThreadPoolExecutor(1) as pool:
            playing = pool.submit(preview)
            time.sleep(.55)
            assert xy.call(second, "begin", gesture)["active"]
            xy_start = at()
            blocked(lambda: random.call(second, "play", {}), "XY")
            assert xy.call(second, "move", dict(gesture, x=.6))["active"]
            time.sleep(.70)
            xy.call(second, "cancel", {})
            time.sleep(.3)
            random.call(second, "play", {})
            rc_start = at()
            blocked(lambda: xy.call(second, "begin", gesture), "随机容器")
            time.sleep(1.15)
            random.call(second, "stop", {})
            rc_stop = at()
            assert playing.result(timeout=10)["audition"]["voice"]
        assert capture.wait(timeout=10) == 0
        samples, rate = sf.read(audio)
        samples = samples[:,0]
        def amplitude(start, low, high):
            win = samples[int(start*rate):int(start*rate)+rate//4]
            spec = abs(np.fft.rfft(win * np.hanning(len(win)))) * 4 / len(win)
            hz = np.fft.rfftfreq(len(win), 1/rate)
            return float(max(spec[(hz>=low)&(hz<=high)]))
        for sample in (xy_start+.32, rc_start+.38, rc_stop+.48):
            assert amplitude(sample, 365, 375) > .08, "Long preview was cut short"
        assert amplitude(xy_start+.32, 60, 242) > .04, "XY voice missing"
        assert amplitude(rc_start+.38, 544, 556) > .06, "Random voice missing"
        assert amplitude(rc_stop+.48, 544, 556) < .003, "Random voice outlived stop"
        assert xy.call(second, "begin", gesture)["active"]
        blocked(preview, "XY")
        assert xy.call(second, "move", dict(gesture, x=.95))["active"]
        xy.call(second, "end", gesture)
        print("PASS continuous 370 Hz preview, overlapping XY and 550 Hz, isolated stop, active XY/Random world protection")
    finally:
        if capture and capture.poll() is None:
            capture.terminate()
            capture.wait(timeout=5)
        engine.release(first)
        engine.release(second)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="workspace-world-") as tmp:
        check(Path(tmp))
