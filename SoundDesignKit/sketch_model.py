"""Drawing schema and checks for existing projects with placed audio."""
from fractions import Fraction
import hashlib
import json
import math
from pathlib import Path


ID = {"type":"string","pattern":"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"}
# Timeline layer that realises the whole curve with one recording; it needs no design layer of its own.
WHOLE = "whole"
TEXT = {"type":"string","minLength":1,"maxLength":16384}
FRAME = {"type":"integer","minimum":0}
def obj(properties, required=()):
    return {"type":"object","properties":properties,"required":list(required),"additionalProperties":False}
def array(items, limit):
    return {"type":"array","items":items,"maxItems":limit}
POINT = obj({"frame":FRAME,"level":{"type":"number","minimum":0,"maximum":1}},["frame","level"])
CURVE = {**array(POINT,2048),"minItems":2}
# author marks a layer the agent proposed under the designer's sketch; layers without it are the designer's.
PROPOSED = {"id":ID,"role":TEXT,"target":CURVE,"search_terms":array(TEXT,48),"notes":TEXT}
ROLE = obj({**PROPOSED,"author":{"const":"agent"}},["id","role","target"])
SKETCH = obj({"skill":TEXT,"target":CURVE,"layers":array(ROLE,128),"notes":TEXT},["target","layers"])

def check_design(design, duration):
    ids = [item["id"] for item in design["layers"]]
    if len(ids) != len(set(ids)):
        raise ValueError("Repeated design layer id")
    for curve in [design["target"], *(x["target"] for x in design["layers"])]:
        frames = [p["frame"] for p in curve]
        if frames[-1] > duration or any(b <= a for a,b in zip(frames,frames[1:])):
            raise ValueError("Target frames must increase within the timeline")

def source_digest(layer):
    """Identity of a source selection; edits, placement and label are free."""
    source = layer["source"]
    body = {"sha256": source["sha256"].lower(), "start": source["start_frame"], "end": source["end_frame"]}
    return hashlib.sha256(json.dumps(body, sort_keys=True).encode("utf8")).hexdigest()


def level_correction(ops):
    """Largest boost and cut, in dB, that envelope points apply to the material's own level."""
    gains = [point["gain"] for op in ops if op["type"] == "envelope" for point in op["points"]]
    boost = max((20 * math.log10(gain) for gain in gains if gain > 1), default=0.)
    cut = max((-20 * math.log10(gain) if gain > 0 else 144. for gain in gains if gain < 1), default=0.)
    return {"boost": round(boost, 2), "cut": round(cut, 2)}


def check(layer, selection, accepted):
    """selection is what the audition of this recording for this layer found, accepted the recorded reason, or None."""
    reasons = [] if selection is not None else ["not_selected"]
    # The level correction is something to listen for, not a condition.
    result = {"verified": not reasons, "reasons": reasons, "level_correction_db": level_correction(layer["ops"])}
    if selection is not None:
        result["selection"] = selection
    if reasons and accepted is not None:
        result["accepted"] = accepted
    return result


MAX_FRAMES = 6_000_000
MAX_SOURCE_FRAMES = 12_000_000
MAX_EXPORT_FRAMES = 32_000_000


def _invalid(path, message):
    raise ValueError(f"{path}: {message}")


def _scaled(frames, ratio):
    return (frames * ratio.numerator + ratio.denominator - 1) // ratio.denominator


def _speed_ratio(semitones):
    return Fraction(2**(-semitones / 12)).limit_denominator(4096)


def _check_layer(layer, info, rate, duration):
    source = layer["source"]
    start, end = source["start_frame"], source["end_frame"]
    if not start < end <= info.frames:
        _invalid(layer["id"], f"source selection [{start},{end}) outside 0..{info.frames}")
    if end-start > MAX_SOURCE_FRAMES or info.channels not in (1, 2) or not 1000 <= info.samplerate <= 384000:
        _invalid(layer["id"], "source selection or audio format outside supported bounds")
    frames = _scaled(end-start, Fraction(rate, info.samplerate))
    if frames > MAX_FRAMES:
        _invalid(layer["id"], "resampled selection exceeds render limit")
    for op in layer["ops"]:
        name = op["type"]
        if name == "varispeed":
            frames = _scaled(frames, _speed_ratio(op["semitones"]))
            if frames > MAX_FRAMES:
                _invalid(layer["id"], "varispeed output exceeds render limit")
        elif name == "fade" and op["in_frames"] + op["out_frames"] > frames:
            _invalid(layer["id"], "fades exceed the clip length at this operation")
        elif name in ("lowpass", "highpass") and op["hz"] >= rate/2:
            _invalid(layer["id"], "filter cutoff must be below Nyquist")
        elif name == "envelope":
            positions = [point["frame"] for point in op["points"]]
            if positions[-1] >= frames or any(a >= b for a,b in zip(positions, positions[1:])):
                _invalid(layer["id"], "envelope points must be ordered inside the current clip")
    if layer["at_frame"] + frames > duration:
        _invalid(layer["id"], f"ends at frame {layer['at_frame'] + frames}, beyond timeline {duration}")
    return frames


def check_project(project):
    check_design(project["design"], project["duration_frames"])
    layers = project["layers"]
    if not layers:
        return
    import soundfile
    roles = {layer["id"] for layer in project["design"]["layers"]} | {WHOLE}
    if any(layer["id"] not in roles for layer in layers):
        raise ValueError("Every timeline layer must have a design layer with the same id")
    if project["duration_frames"] * (1 + len(layers)) > MAX_EXPORT_FRAMES:
        raise ValueError("The aligned layers exceed the export frame limit")
    for layer in layers:
        info = soundfile.info(Path(layer["source"]["path"]))
        _check_layer(layer, info, project["sample_rate"], project["duration_frames"])
