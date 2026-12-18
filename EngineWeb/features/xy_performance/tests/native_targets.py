"""Verify all XY bindings against the real Host's resolved voice targets."""
import math
import os
from pathlib import Path
import struct
import sys
import tempfile
import time


def verify():
    from features.xy_performance.api import XYPerformanceAPI
    from features.xy_performance.parameters import TARGETS
    from harken.engine import Engine
    from settings import STATE

    STATE.mkdir(parents=True, exist_ok=True)
    engine = Engine()
    xy = XYPerformanceAPI(engine)
    owner = object()
    try:
        groups = [
            (("pan", "width", "lowShelfGain", "highpassQ", "lowShelfQ",
              "highShelfGain", "highShelfFreq", "highShelfQ"), 18),
            (("gain", "speed", "cutoff", "highpass", "lowpassQ", "lowShelfFreq",
              "highShelfGain", "highShelfQ"), 5000),
        ]
        for keys, release_ms in groups:
            bindings = [dict(axis="x", target=name, min=TARGETS[name].min, max=TARGETS[name].max)
                        for name in keys]
            regions = [dict(start=1500*i, end=1500*(i+1)) for i in range(16)]
            xy.call(owner, "prepare", dict(bindings=bindings, regions=regions, releaseMs=release_ms))
            args = dict(gestureId="targets", x=.3, y=.3)
            xy.call(owner, "begin", args)
            for x in (.26, .72):
                args["x"] = x
                expected = xy.call(owner, "move", args)
                time.sleep(.35)
                with engine.lock:
                    data = engine.pipe.command(71, struct.pack("<I", 64))
                count, size = struct.unpack_from("<QI", data)
                assert size == len(data) - 12 and size == 64 * count
                by_target = {}
                for offset in range(12, len(data), 64):
                    row = struct.unpack_from("<IIQQQIIffffII", data, offset)
                    if row[1] == 0:
                        by_target[row[5]] = row[10]
                for name in keys:
                    spec = TARGETS[name]
                    value = expected[name]
                    if name == "speed":
                        value = 1200 * math.log2(value)
                    actual = by_target.get(spec.wire)
                    assert actual is not None and math.isclose(value, actual, abs_tol=.003, rel_tol=.0001), (
                        name, value, actual, by_target)
            if release_ms == 18:
                xy.call(owner, "cancel", {})
                time.sleep(.4)
        xy.call(owner, "end", args)
        time.sleep(.3)
        assert xy.notes and xy.notes[0].stopping
        xy.call(owner, "cancel", {})
        until = time.monotonic() + 1
        while xy.notes and time.monotonic() < until:
            time.sleep(.02)
        assert not xy.notes, "Cancelling a long release left its voice active"
    finally:
        engine.stop()
    print("16 regions, all 14 native voice values and cancellation of a 5 s tail passed.")


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
    with tempfile.TemporaryDirectory() as scratch:
        os.environ["LOCALAPPDATA"] = scratch
        verify()
