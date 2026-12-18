"""Unit + real Harken Host integration tests for EngineWeb Random Container Player."""
import math
import os
import random
import struct
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

# Isolate state directory BEFORE importing settings / random_container
_TMP = tempfile.TemporaryDirectory(prefix="rc-test-")
os.environ["LOCALAPPDATA"] = _TMP.name

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from harken import engine as eng_mod
from features.random_container import media, playback, selection


def _make_wav(path: Path, freq: float, dur_s: float = 0.22, stereo: bool = False, sr: int = 48000):
    t = np.arange(int(sr * dur_s), dtype=np.float32) / sr
    # Short fade-in/out envelope to keep clips clean
    env = np.minimum(1.0, np.minimum(t / 0.01, (dur_s - t) / 0.01)).clip(0.0, 1.0)
    wave = (0.25 * env * np.sin(2 * math.pi * freq * t)).astype(np.float32)
    if stereo:
        wave2 = (0.25 * env * np.sin(2 * math.pi * (freq * 1.25) * t)).astype(np.float32)
        data = np.column_stack([wave, wave2])
    else:
        data = wave.reshape(-1, 1)
    sf.write(path, data, sr, subtype="PCM_16")


class WwiseAlgorithmTests(unittest.TestCase):
    def test_standard_avoid_repeating_and_weights(self):
        items = [
            {"id": "a", "enabled": True, "weight": 80},
            {"id": "b", "enabled": True, "weight": 15},
            {"id": "c", "enabled": True, "weight": 5},
            {"id": "d", "enabled": False, "weight": 100},
        ]
        cfg = selection.sanitize_config({"playMode": "step", "randomType": "standard", "avoidRepeating": 2})
        sel = selection.WwiseRandomSelector(random.Random(42))
        sel.begin_playback(items, cfg)
        picks = [sel.next_item(items, cfg, continuous=False)["id"] for _ in range(120)]
        self.assertNotIn("d", picks)
        # With 3 enabled items and avoidRepeating=2, every window of 3 consecutive picks must have all unique items!
        for i in range(len(picks) - 2):
            self.assertEqual(len(set(picks[i:i + 3])), 3, f"Repeat within avoid=2 at {i}: {picks[i:i+3]}")

    def test_shuffle_cycles_and_cross_boundary_avoid_and_finite_loop(self):
        items = [
            {"id": "a", "enabled": True, "weight": 50},
            {"id": "b", "enabled": True, "weight": 50},
            {"id": "c", "enabled": True, "weight": 50},
            {"id": "d", "enabled": True, "weight": 50},
        ]
        cfg = selection.sanitize_config({
            "playMode": "continuous",
            "randomType": "shuffle",
            "avoidRepeating": 1,
            "loopEnabled": True,
            "loopInfinite": False,
            "loopCount": 3,
        })
        sel = selection.WwiseRandomSelector(random.Random(7))
        sel.begin_playback(items, cfg)
        picks = []
        while True:
            item = sel.next_item(items, cfg, continuous=True)
            if item is None:
                break
            picks.append(item["id"])
        # 3 full shuffle cycles of 4 items = 12 picks
        self.assertEqual(len(picks), 12)
        for cycle in range(3):
            self.assertEqual(set(picks[cycle * 4:(cycle + 1) * 4]), {"a", "b", "c", "d"})
        # Cross-boundary avoidRepeating=1 guarantees no immediate adjacent duplicates anywhere
        for i in range(len(picks) - 1):
            self.assertNotEqual(picks[i], picks[i + 1])

    def test_crossfade_curves_amp_vs_power(self):
        for u in (0.0, 0.25, 0.5, 0.75, 1.0):
            g_out, g_in = selection.crossfade_gains(u, "crossfade_amp")
            self.assertAlmostEqual(g_out + g_in, 1.0, places=6)
            p_out, p_in = selection.crossfade_gains(u, "crossfade_power")
            self.assertAlmostEqual(p_out * p_out + p_in * p_in, 1.0, places=6)
        # At midpoint u=0.5: Amp = 0.5 (-6dB each), Power = sqrt(2)/2 (-3dB each)
        a_out, a_in = selection.crossfade_gains(0.5, "crossfade_amp")
        p_out, p_in = selection.crossfade_gains(0.5, "crossfade_power")
        self.assertAlmostEqual(a_out, 0.5, places=6)
        self.assertAlmostEqual(p_out, math.sqrt(0.5), places=6)

    def test_volume_and_pitch_randomizer(self):
        cfg = selection.sanitize_config({
            "volumeDb": -6.0,
            "volumeRandomEnabled": True,
            "volumeMinDb": -4.0,
            "volumeMaxDb": 2.0,
            "pitchCents": 100.0,
            "pitchRandomEnabled": True,
            "pitchMinCents": -200.0,
            "pitchMaxCents": 300.0,
        })
        rng = random.Random(99)
        vols, cents_list = [], []
        for _ in range(100):
            v, c, r = selection.sample_volume_pitch(cfg, rng)
            self.assertGreaterEqual(v, -10.0 - 1e-6)
            self.assertLessEqual(v, -4.0 + 1e-6)
            self.assertGreaterEqual(c, -100.0 - 1e-6)
            self.assertLessEqual(c, 400.0 + 1e-6)
            self.assertAlmostEqual(r, 2.0 ** (c / 1200.0), places=6)
            vols.append(v)
            cents_list.append(c)
        self.assertGreater(max(vols) - min(vols), 2.0)
        self.assertGreater(max(cents_list) - min(cents_list), 200.0)

    def test_nuendo_pcm_decoders_and_nested_selection(self):
        # 16-bit LE stereo
        raw16 = struct.pack("<hhhh", 16384, -16384, 0, 32767)
        a16 = media._decode_event_pcm(raw16, 2, 16, 1, 0)
        self.assertEqual(a16.shape, (2, 2))
        self.assertAlmostEqual(a16[0, 0], 0.5, places=3)
        self.assertAlmostEqual(a16[0, 1], -0.5, places=3)

        # 24-bit LE mono (-0.5 = -4194304 = 0xC00000 -> LE bytes 00 00 C0)
        raw24 = bytes([0x00, 0x00, 0x40, 0x00, 0x00, 0xC0])
        a24 = media._decode_event_pcm(raw24, 1, 24, 1, 0)
        self.assertEqual(a24.shape, (2, 1))
        self.assertAlmostEqual(a24[0, 0], 0.5, places=4)
        self.assertAlmostEqual(a24[1, 0], -0.5, places=4)

        # 32-bit float LE mono
        rawf = struct.pack("<ff", 0.25, -0.75)
        af = media._decode_event_pcm(rawf, 1, 32, 2, 0)
        self.assertAlmostEqual(af[0, 0], 0.25, places=5)
        self.assertAlmostEqual(af[1, 0], -0.75, places=5)

        # Nested folder track selection walk
        tree = [
            {
                "name": "SFX_Folder",
                "children": [
                    {
                        "name": "Footsteps",
                        "events": [
                            {"selected": True, "clipPtr": "0x101", "name": "Step_01", "position": 2.0},
                            {"selected": False, "clipPtr": "0x102", "name": "Step_02", "position": 1.0},
                        ],
                    }
                ],
            },
            {
                "name": "Foley",
                "events": [{"selected": True, "clipPtr": "0x201", "name": "Cloth_01", "position": 0.5}],
            },
        ]
        found = media._walk_selected_events(tree)
        self.assertEqual(len(found), 2)
        self.assertEqual(found[0]["trackName"], "SFX_Folder/Footsteps")
        self.assertEqual(found[1]["trackName"], "Foley")


class RealHarkenHostTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = eng_mod.Engine()
        cls.ctrl = playback.RandomContainerController(cls.engine)
        cls.engine.on_stop_callbacks.append(cls.ctrl.on_host_stopped)
        cls.owner = object()
        cls.wav_dir = Path(_TMP.name) / "wavs"
        cls.wav_dir.mkdir(exist_ok=True)
        cls.wavs = []
        for idx, (freq, stereo) in enumerate([(330.0, False), (440.0, True), (550.0, False)]):
            p = cls.wav_dir / f"clip_{idx}.wav"
            _make_wav(p, freq, dur_s=0.20, stereo=stereo)
            cls.wavs.append(str(p))

    @classmethod
    def tearDownClass(cls):
        cls.ctrl.stop(0)
        cls.engine.release(cls.owner)

    def test_cancelled_worker_cannot_reacquire_its_closed_window(self):
        owner, other = object(), object()
        engine, controller = self.engine, self.ctrl
        engine.run(other, {"action": "acquire"})
        try:
            engine.run(owner, {"action": "acquire"})
            resume = threading.Event()
            result = []
            def next_trigger():
                if resume.wait(3):
                    try:
                        controller._ensure_host_ready(owner)
                    except InterruptedError:
                        result.append("cancelled")

            controller._start_worker(owner, threading.Event(), next_trigger)
            workers = controller.cancel_workers(owner)
            engine.release(owner)
            resume.set()
            for worker in workers:
                worker.join(3)
                self.assertFalse(worker.is_alive())
            self.assertEqual(result, ["cancelled"])
            self.assertNotIn(owner, engine.leases)
            self.assertTrue(engine.status(other)["mine"])
        finally:
            engine.release(owner)
            engine.release(other)

    def test_all_modes_on_real_harken_host(self):
        res = self.ctrl.import_local_wavs(self.wavs, mode="replace")
        self.assertEqual(res["imported"], 3)
        snap = res["snapshot"]
        self.assertEqual(len(snap["items"]), 3)
        self.assertEqual(snap["items"][1]["channels"], 2)

        # 1. Single item preview
        self.ctrl.preview_item(self.owner, snap["items"][0]["id"])
        time.sleep(0.1)
        self.assertEqual(self.ctrl.last_error, "")

        # 2. Step mode with Volume + Pitch Randomizer
        self.ctrl.update_config({
            "playMode": "step",
            "randomType": "shuffle",
            "avoidRepeating": 1,
            "volumeDb": -6.0,
            "volumeRandomEnabled": True,
            "volumeMinDb": -4.0,
            "volumeMaxDb": 0.0,
            "pitchCents": 0.0,
            "pitchRandomEnabled": True,
            "pitchMinCents": -200.0,
            "pitchMaxCents": 200.0,
        })
        for _ in range(3):
            self.ctrl.play(self.owner)
            time.sleep(0.05)
        self.ctrl.stop(10)
        self.assertEqual(self.ctrl.last_error, "")

        # 3. Continuous - Disabled (1 cycle of 3 items)
        self.ctrl.reset_history()
        self.ctrl.update_config({
            "playMode": "continuous",
            "randomType": "shuffle",
            "loopEnabled": False,
            "transitionMode": "disabled",
            "pitchRandomEnabled": False,
        })
        self.ctrl.play(self.owner)
        for _ in range(80):
            if not self.ctrl.playing:
                break
            time.sleep(0.05)
        self.assertFalse(self.ctrl.playing, "Disabled 1-cycle continuous playback did not finish")
        self.assertEqual(self.ctrl.last_error, "")
        self.assertEqual(len(self.ctrl.history), 3)

        # 4. Continuous - Delay
        self.ctrl.reset_history()
        self.ctrl.update_config({
            "transitionMode": "delay",
            "transitionDurationMs": 80.0,
            "loopEnabled": False,
        })
        t0 = time.monotonic()
        self.ctrl.play(self.owner)
        for _ in range(100):
            if not self.ctrl.playing:
                break
            time.sleep(0.05)
        elapsed = time.monotonic() - t0
        self.assertFalse(self.ctrl.playing)
        self.assertGreater(elapsed, 0.70)  # 3 * 0.2s + 2 * 0.08s
        self.assertEqual(self.ctrl.last_error, "")

        # 5. Continuous - Crossfade Amp & Crossfade Power
        for xf_mode in ("crossfade_amp", "crossfade_power"):
            self.ctrl.reset_history()
            self.ctrl.update_config({
                "transitionMode": xf_mode,
                "transitionDurationMs": 90.0,
                "loopEnabled": False,
            })
            self.ctrl.play(self.owner)
            for _ in range(80):
                if not self.ctrl.playing:
                    break
                time.sleep(0.05)
            self.assertFalse(self.ctrl.playing, f"{xf_mode} did not finish")
            self.assertEqual(self.ctrl.last_error, "")
            self.assertEqual(len(self.ctrl.history), 3)

        # 6. Continuous - Trigger Rate (rapid overlapping triggers)
        self.ctrl.reset_history()
        self.ctrl.update_config({
            "transitionMode": "trigger_rate",
            "transitionDurationMs": 60.0,
            "loopEnabled": True,
            "loopInfinite": True,
        })
        self.ctrl.play(self.owner)
        time.sleep(0.35)
        mid_snap = self.ctrl.snapshot()
        self.assertTrue(mid_snap["playing"])
        self.assertGreaterEqual(len(mid_snap["history"]), 3)
        self.ctrl.stop(15)
        self.assertFalse(self.ctrl.playing)
        self.assertEqual(self.ctrl.last_error, "")

        # 7. Continuous - Sample Accurate (0-sample-gap stitched Harken playback)
        self.ctrl.reset_history()
        self.ctrl.update_config({
            "transitionMode": "sample_accurate",
            "loopEnabled": False,
            "pitchRandomEnabled": True,
            "pitchMinCents": -100.0,
            "pitchMaxCents": 100.0,
        })
        self.ctrl.play(self.owner)
        for _ in range(100):
            if not self.ctrl.playing:
                break
            time.sleep(0.05)
        self.assertFalse(self.ctrl.playing, "Sample accurate 1-cycle did not finish")
        self.assertEqual(self.ctrl.last_error, "")
        self.assertEqual(len(self.ctrl.history), 3)

        # 8. Regression: clear -> re-import SAME clips -> play (must not hit -302 VN_IN_USE)
        self.ctrl.clear_items()
        self.ctrl.import_local_wavs(self.wavs, mode="replace")
        self.ctrl.update_config({"playMode": "step", "transitionMode": "disabled"})
        self.ctrl.play(self.owner)
        time.sleep(0.08)
        self.assertEqual(self.ctrl.last_error, "")
        # Also switch to subset (different bank), play, then back to full 3 clips, play!
        self.ctrl.import_local_wavs(self.wavs[:2], mode="replace")
        self.ctrl.play(self.owner)
        time.sleep(0.08)
        self.ctrl.import_local_wavs(self.wavs, mode="replace")
        self.ctrl.play(self.owner)
        time.sleep(0.08)
        self.ctrl.stop(10)
        self.assertEqual(self.ctrl.last_error, "")

        # 9. State persistence across reload
        self.ctrl.update_config({"transitionMode": "sample_accurate"})
        reloaded = playback.RandomContainerController(self.engine)
        self.assertEqual(len(reloaded.items), 3)
        self.assertEqual(reloaded.config["transitionMode"], "sample_accurate")


if __name__ == "__main__":
    try:
        unittest.main(verbosity=2)
    finally:
        _TMP.cleanup()
