"""Selection history, playback options and random parameter sampling."""
from __future__ import annotations

import math
import random


TRANSITION_MODES = (
    "disabled",
    "sample_accurate",
    "crossfade_amp",
    "crossfade_power",
    "delay",
    "trigger_rate",
)

DEFAULT_CONFIG = {
    "playMode": "continuous",           # "step" | "continuous"
    "randomType": "standard",           # "standard" | "shuffle"
    "resetPlaylistAtEachPlay": True,    # Wwise ResetPlaylistAtEachPlay (Shuffle)
    "avoidRepeating": 1,                # Wwise wAvoidRepeatCount
    "loopEnabled": True,                # Continuous loop toggle
    "loopInfinite": True,               # Wwise Infinite loop
    "loopCount": 4,                     # Finite cycle count
    "loopCountMin": 0,                  # Loop count randomizer min offset (<= 0)
    "loopCountMax": 0,                  # Loop count randomizer max offset (>= 0)
    "transitionMode": "disabled",       # disabled | sample_accurate | crossfade_amp | crossfade_power | delay | trigger_rate
    "transitionDurationMs": 500.0,      # Base transition duration (ms)
    "transitionModMinMs": 0.0,          # Transition time random min offset (ms, <= 0)
    "transitionModMaxMs": 0.0,          # Transition time random max offset (ms, >= 0)
    "volumeDb": 0.0,                    # Base container volume (dB)
    "volumeRandomEnabled": False,       # Volume randomizer toggle
    "volumeMinDb": -3.0,                # Volume random min offset (dB, <= 0)
    "volumeMaxDb": 0.0,                 # Volume random max offset (dB, >= 0)
    "pitchCents": 0.0,                  # Base container pitch (cents)
    "pitchRandomEnabled": False,        # Pitch randomizer toggle
    "pitchMinCents": -150.0,            # Pitch random min offset (cents, <= 0)
    "pitchMaxCents": 150.0,             # Pitch random max offset (cents, >= 0)
}


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def sanitize_config(raw: dict | None, base: dict | None = None) -> dict:
    cfg = dict(DEFAULT_CONFIG if base is None else base)
    if not isinstance(raw, dict):
        return cfg

    def num(key: str, low: float, high: float) -> float:
        val = raw.get(key, cfg[key])
        if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(val):
            return cfg[key]
        return float(clamp(float(val), low, high))

    def integer(key: str, low: int, high: int) -> int:
        val = raw.get(key, cfg[key])
        if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(val):
            return cfg[key]
        return int(clamp(round(val), low, high))

    if raw.get("playMode") in ("step", "continuous"):
        cfg["playMode"] = raw["playMode"]
    if raw.get("randomType") in ("standard", "shuffle"):
        cfg["randomType"] = raw["randomType"]
    if "resetPlaylistAtEachPlay" in raw:
        cfg["resetPlaylistAtEachPlay"] = bool(raw["resetPlaylistAtEachPlay"])
    cfg["avoidRepeating"] = integer("avoidRepeating", 0, 64)
    if "loopEnabled" in raw:
        cfg["loopEnabled"] = bool(raw["loopEnabled"])
    if "loopInfinite" in raw:
        cfg["loopInfinite"] = bool(raw["loopInfinite"])
    cfg["loopCount"] = integer("loopCount", 1, 999)
    cfg["loopCountMin"] = integer("loopCountMin", -99, 0)
    cfg["loopCountMax"] = integer("loopCountMax", 0, 99)
    if raw.get("transitionMode") in TRANSITION_MODES:
        cfg["transitionMode"] = raw["transitionMode"]
    cfg["transitionDurationMs"] = num("transitionDurationMs", 0.0, 30000.0)
    cfg["transitionModMinMs"] = num("transitionModMinMs", -30000.0, 0.0)
    cfg["transitionModMaxMs"] = num("transitionModMaxMs", 0.0, 30000.0)
    cfg["volumeDb"] = num("volumeDb", -48.0, 12.0)
    if "volumeRandomEnabled" in raw:
        cfg["volumeRandomEnabled"] = bool(raw["volumeRandomEnabled"])
    cfg["volumeMinDb"] = num("volumeMinDb", -48.0, 0.0)
    cfg["volumeMaxDb"] = num("volumeMaxDb", 0.0, 12.0)
    cfg["pitchCents"] = num("pitchCents", -2400.0, 2400.0)
    if "pitchRandomEnabled" in raw:
        cfg["pitchRandomEnabled"] = bool(raw["pitchRandomEnabled"])
    cfg["pitchMinCents"] = num("pitchMinCents", -2400.0, 0.0)
    cfg["pitchMaxCents"] = num("pitchMaxCents", 0.0, 2400.0)
    return cfg


def crossfade_gains(u: float, mode: str) -> tuple[float, float]:
    """Return (fade_out_gain, fade_in_gain) for u in [0, 1], matching Wwise AkSequenceXfadeHelper.

    - crossfade_amp: Wwise AkCurveInterpolation_SCurve (constant amplitude: g_out + g_in == 1)
    - crossfade_power: Wwise AkCurveInterpolation_Sine (constant power: g_out^2 + g_in^2 == 1)
    """
    u = clamp(u, 0.0, 1.0)
    if mode == "crossfade_power":
        angle = u * math.pi * 0.5
        return math.cos(angle), math.sin(angle)
    # Default / crossfade_amp: Wwise S-Curve
    fade_in = 0.5 - 0.5 * math.cos(u * math.pi)
    fade_out = 1.0 - fade_in
    return fade_out, fade_in


def gain_to_db(gain: float, floor_db: float = -96.0) -> float:
    if gain <= 1e-5:
        return floor_db
    return max(floor_db, 20.0 * math.log10(gain))


def sample_volume_pitch(cfg: dict, rng: random.Random) -> tuple[float, float, float]:
    """Return (volume_db, pitch_cents, pitch_ratio)."""
    vol = float(cfg["volumeDb"])
    if cfg["volumeRandomEnabled"]:
        lo, hi = min(cfg["volumeMinDb"], cfg["volumeMaxDb"]), max(cfg["volumeMinDb"], cfg["volumeMaxDb"])
        vol += rng.uniform(lo, hi)
    vol = clamp(vol, -96.0, 24.0)

    cents = float(cfg["pitchCents"])
    if cfg["pitchRandomEnabled"]:
        lo, hi = min(cfg["pitchMinCents"], cfg["pitchMaxCents"]), max(cfg["pitchMinCents"], cfg["pitchMaxCents"])
        cents += rng.uniform(lo, hi)
    cents = clamp(cents, -2400.0, 2400.0)
    ratio = 2.0 ** (cents / 1200.0)
    return vol, cents, ratio


def sample_transition_ms(cfg: dict, rng: random.Random) -> float:
    base = float(cfg["transitionDurationMs"])
    lo = min(float(cfg["transitionModMinMs"]), float(cfg["transitionModMaxMs"]))
    hi = max(float(cfg["transitionModMinMs"]), float(cfg["transitionModMaxMs"]))
    offset = rng.uniform(lo, hi) if (lo != 0.0 or hi != 0.0) else 0.0
    return max(0.0, base + offset)


class WwiseRandomSelector:
    """Exact state machine for Wwise CAkRanSeqCntr::SelectRandomly (Standard + Shuffle + AvoidRepeat + Loop)."""

    def __init__(self, rng: random.Random | None = None):
        self.rng = rng or random.Random()
        self.played_ids: set[str] = set()
        self.avoid_queue: list[str] = []
        self.cycle_remaining: int = 0
        self.loops_remaining: int | None = None
        self.infinite_loop: bool = False
        self.cycles_completed: int = 0

    def reset_history(self):
        self.played_ids.clear()
        self.avoid_queue.clear()
        self.cycle_remaining = 0
        self.cycles_completed = 0

    def begin_playback(self, items: list[dict], cfg: dict):
        active = self._active_items(items)
        if cfg["playMode"] == "continuous":
            if cfg["randomType"] == "shuffle" and cfg["resetPlaylistAtEachPlay"]:
                self.played_ids.clear()
            elif cfg["randomType"] == "standard":
                self.played_ids.clear()
            self.cycle_remaining = max(0, len(active) - len(self.played_ids & {i["id"] for i in active}))
            if self.cycle_remaining == 0:
                self.played_ids.clear()
                self.cycle_remaining = len(active)
            self.cycles_completed = 0
            if cfg["loopEnabled"]:
                if cfg["loopInfinite"]:
                    self.infinite_loop = True
                    self.loops_remaining = None
                else:
                    self.infinite_loop = False
                    lo = min(cfg["loopCountMin"], cfg["loopCountMax"])
                    hi = max(cfg["loopCountMin"], cfg["loopCountMax"])
                    mod = self.rng.randint(lo, hi) if (lo != 0 or hi != 0) else 0
                    self.loops_remaining = max(1, int(cfg["loopCount"]) + mod)
            else:
                self.infinite_loop = False
                self.loops_remaining = 1
        else:
            self.infinite_loop = True
            self.loops_remaining = None
            if cfg["randomType"] == "shuffle" and cfg["resetPlaylistAtEachPlay"] and not self.played_ids:
                self.cycle_remaining = len(active)

    @staticmethod
    def _active_items(items: list[dict]) -> list[dict]:
        return [item for item in items if item.get("enabled", True) and float(item.get("weight", 0)) > 0]

    def _can_continue_after_cycle(self) -> bool:
        self.cycles_completed += 1
        if self.infinite_loop:
            return True
        if self.loops_remaining is None:
            return True
        self.loops_remaining -= 1
        return self.loops_remaining > 0

    def next_item(self, items: list[dict], cfg: dict, *, continuous: bool) -> dict | None:
        active = self._active_items(items)
        if not active:
            return None
        active_ids = {i["id"] for i in active}
        self.played_ids &= active_ids
        self.avoid_queue = [i for i in self.avoid_queue if i in active_ids]

        if len(active) == 1:
            if continuous:
                if not self.infinite_loop and self.loops_remaining is not None:
                    if self.loops_remaining <= 0:
                        return None
                    self.loops_remaining -= 1
            return active[0]

        is_shuffle = cfg["randomType"] == "shuffle"
        unplayed = [i for i in active if i["id"] not in self.played_ids]
        if not unplayed:
            if continuous and not self._can_continue_after_cycle():
                return None
            self.played_ids.clear()
            unplayed = list(active)

        raw_avoid = int(cfg["avoidRepeating"])
        eff_avoid = min(len(active) - 1, max(1, raw_avoid) if is_shuffle else max(0, raw_avoid))
        if len(self.avoid_queue) > eff_avoid:
            self.avoid_queue = self.avoid_queue[-eff_avoid:] if eff_avoid > 0 else []

        blocked = set(self.avoid_queue)
        if is_shuffle:
            pool = [i for i in unplayed if i["id"] not in blocked]
            if not pool:
                pool = unplayed
        else:
            pool = [i for i in active if i["id"] not in blocked]
            if not pool:
                pool = active

        weights = [max(1e-6, float(i.get("weight", 50.0))) for i in pool]
        picked = self.rng.choices(pool, weights=weights, k=1)[0]

        self.played_ids.add(picked["id"])
        if eff_avoid > 0:
            if picked["id"] in self.avoid_queue:
                self.avoid_queue.remove(picked["id"])
            self.avoid_queue.append(picked["id"])
            while len(self.avoid_queue) > eff_avoid:
                self.avoid_queue.pop(0)
        else:
            self.avoid_queue.clear()

        self.cycle_remaining = len([i for i in active if i["id"] not in self.played_ids])
        return picked
