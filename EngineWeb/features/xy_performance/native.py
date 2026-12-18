"""Translate XY control values into Harken voice-binding coordinates."""
import math

from .parameters import MAX_ACTIVE_TARGETS, TARGETS, active_targets

# Leave room below the editor's minimum gain for fading a quiet note to silence.
RELEASE_FLOOR_DB = -120.0


def binding_plan(bindings, quadrants, release_ms):
    used = active_targets(bindings, quadrants, release_ms)
    # Pre-include common transparent targets up to the 8-variable world cap so
    # adding/removing them in the UI updates in memory (0 ms) without rebuilding a bank.
    for key in ("gain", "speed", "cutoff", "pan", "highpass", "lowShelfGain", "highShelfGain", "lowpassQ"):
        if len(used) < MAX_ACTIVE_TARGETS:
            used.add(key)
    return tuple(sorted(used, key=lambda key: TARGETS[key].wire))


def contribution(target, value):
    if target.wire == 1:
        return 1200 * math.log2(value)
    if target.wire in (7, 8, 9, 10, 12, 13):
        # Harken adds these bindings in octaves relative to the voice's authored base.
        return math.log2(value / target.neutral)
    return value


def coordinate(target, value):
    if target.wire == 0:
        amplitude = 10 ** (-abs(value) / 20)
        return amplitude if value <= 0 else 2 - amplitude
    return contribution(target, value)


def variable_recipe(bound=None):
    keys = tuple(TARGETS) if bound is None else bound
    lines = [str(len(keys))]
    for key in keys:
        target = TARGETS[key]
        lower = RELEASE_FLOOR_DB if key == "gain" else target.lo
        limits = (coordinate(target, value) for value in (lower, target.hi, target.neutral))
        lines.append(f"{target.wire + 1} " + " ".join(format(value, ".12g") for value in limits))
    return lines
