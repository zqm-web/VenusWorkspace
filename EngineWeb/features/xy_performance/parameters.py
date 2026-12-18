"""Editable XY & velocity mappings, designer presets, and seam-smoothed quadrant evaluation."""
from dataclasses import asdict, dataclass
import math


@dataclass(frozen=True)
class Target:
    wire: int
    label: str
    unit: str
    group: str
    lo: float
    hi: float
    neutral: float
    min: float
    max: float
    logarithmic: bool = False


# Wire IDs and neutral values follow Harken's ParamTargetTable.h.
# lo/hi bound the editor, while min/max seed a newly enabled mapping.
Q = 0.70710678
TARGETS = {
    "speed": Target(1, "变速", "倍", "声音", .25, 4, 1, .5, 2, True),
    "gain": Target(0, "增益", "dB", "声音", -60, 6, 0, -24, 0),
    "pan": Target(4, "声像", "", "空间", -1, 1, 0, -1, 1),
    "width": Target(5, "声像宽度", "", "空间", 0, 1, 0, 0, 1),
    "cutoff": Target(2, "低通截止", "Hz", "滤波", 20, 20000, 20000, 160, 16000, True),
    "lowpassQ": Target(7, "低通 Q", "Q", "滤波", .1, 10, Q, .5, 3, True),
    "highpass": Target(3, "高通截止", "Hz", "滤波", 0, 20000, 0, 0, 4000, True),
    "highpassQ": Target(8, "高通 Q", "Q", "滤波", .1, 10, Q, .5, 3, True),
    "lowShelfGain": Target(6, "低频搁架增益", "dB", "均衡", -48, 48, 0, -12, 12),
    "lowShelfFreq": Target(9, "低频搁架频率", "Hz", "均衡", 20, 20000, 250, 80, 800, True),
    "lowShelfQ": Target(10, "低频搁架 Q", "Q", "均衡", .1, 10, Q, .5, 2, True),
    "highShelfGain": Target(11, "高频搁架增益", "dB", "均衡", -48, 48, 0, -12, 12),
    "highShelfFreq": Target(12, "高频搁架频率", "Hz", "均衡", 20, 20000, 6000, 2000, 12000, True),
    "highShelfQ": Target(13, "高频搁架 Q", "Q", "均衡", .1, 10, Q, .5, 2, True),
}
QUADRANTS = ("topLeft", "topRight", "bottomLeft", "bottomRight")
BASE_AXES = ("x", "y", "velocity", "fixed")
DEFAULT_RELEASE_MS = 18
NATIVE_RELEASE_MS = 120
MAX_ACTIVE_TARGETS = 8
SEAM_HALF_WIDTH = 0.045


def number(value, lower, upper):
    if type(value) not in (int, float) or math.isnan(value) or not lower <= value <= upper:
        raise ValueError(f"参数须在 {lower:g} 到 {upper:g} 之间。")
    return float(value)


def _clamp01(value):
    return 0.0 if value <= 0.0 else (1.0 if value >= 1.0 else value)


@dataclass(frozen=True)
class Binding:
    axis: str
    target: str
    min: float
    max: float

    def resolve(self, x, y, velocity=0.0):
        spec = TARGETS[self.target]
        if self.axis == "off":
            return spec.neutral
        if self.axis == "fixed" or self.min == self.max:
            return self.min
        t = x if self.axis == "x" else (y if self.axis == "y" else velocity)
        if t <= 0 or t >= 1:
            return self.min if t <= 0 else self.max
        if spec.logarithmic:
            # A zero high-pass endpoint bypasses the filter. Keep its sweep continuous.
            shift = 20 if min(self.min, self.max) == 0 else 0
            lo, hi = self.min + shift, self.max + shift
            return lo * math.pow(hi / lo, t) - shift
        return self.min + (self.max - self.min) * t


DEFAULTS = (Binding("x", "speed", .5, 2), Binding("y", "cutoff", 160, 16000))

DESIGNER_PRESETS = {
    "basic": {
        "id": "basic",
        "label": "基础手感",
        "desc": "X 变速 · Y 低通滤波 · 18ms 紧致收声",
        "releaseMs": DEFAULT_RELEASE_MS,
        "bindings": [dict(axis="x", target="speed", min=.5, max=2),
                     dict(axis="y", target="cutoff", min=160, max=16000)],
        "quadrants": {q: [] for q in QUADRANTS},
    },
    "whoosh": {
        "id": "whoosh",
        "label": "呼啸甩动",
        "desc": "手势移速驱动音量与高频激励，慢移低沉、快甩明亮",
        "releaseMs": 120,
        "bindings": [
            dict(axis="x", target="speed", min=.65, max=1.85),
            dict(axis="y", target="cutoff", min=260, max=18000),
            dict(axis="velocity", target="gain", min=-16, max=0),
            dict(axis="velocity", target="highShelfGain", min=-6, max=9),
        ],
        "quadrants": {q: [] for q in QUADRANTS},
    },
    "quadrant_space": {
        "id": "quadrant_space",
        "label": "四象限空间音色",
        "desc": "左上偏左闷暗 · 右上偏右清亮 · 左下低频厚重 · 右下高通锐利",
        "releaseMs": 160,
        "bindings": [dict(axis="x", target="speed", min=.6, max=1.65)],
        "quadrants": {
            "topLeft": [dict(axis="x", target="pan", min=-.85, max=-.15),
                        dict(axis="y", target="cutoff", min=420, max=6500)],
            "topRight": [dict(axis="x", target="pan", min=.15, max=.85),
                         dict(axis="y", target="highShelfGain", min=2, max=12)],
            "bottomLeft": [dict(axis="x", target="pan", min=-.75, max=-.1),
                           dict(axis="y", target="lowShelfGain", min=10, max=2)],
            "bottomRight": [dict(axis="x", target="pan", min=.1, max=.75),
                            dict(axis="y", target="highpass", min=1800, max=180)],
        },
    },
}


def get_bindings(rows, *, quadrant=False):
    if not isinstance(rows, list) or len(rows) > len(TARGETS):
        raise ValueError("请选择有效的参数绑定。")
    result = []
    targets = set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("参数绑定格式无效。")
        axis, key = row.get("axis"), row.get("target")
        if not isinstance(key, str) or key not in TARGETS or key in targets:
            raise ValueError("每一组绑定中，同一目标参数只能设置一次。")
        if axis not in BASE_AXES and not (quadrant and axis == "off"):
            raise ValueError("请选择有效的控制方式。")
        spec = TARGETS[key]
        if axis == "off":
            lo = hi = spec.neutral
        else:
            lo = number(row.get("min"), spec.lo, spec.hi)
            hi = lo if axis == "fixed" else number(row.get("max"), spec.lo, spec.hi)
        result.append(Binding(axis, key, lo, hi))
        targets.add(key)
    return tuple(result)


def get_quadrants(rows):
    if not isinstance(rows, dict) or any(key not in QUADRANTS for key in rows):
        raise ValueError("请选择演奏面板上的四个区域。")
    return {key: get_bindings(rows.get(key, []), quadrant=True) for key in QUADRANTS}


def active_targets(bindings, quadrants, release_ms=DEFAULT_RELEASE_MS):
    base = {row.target for row in bindings}
    active = set()
    for rows in quadrants.values():
        local = base.copy()
        for row in rows:
            if row.axis == "off":
                local.discard(row.target)
            else:
                local.add(row.target)
        active.update(local)
    if release_ms > NATIVE_RELEASE_MS:
        active.add("gain")
    return active


def release_time(value):
    if type(value) is not int or not 0 <= value <= 10000:
        raise ValueError("松手淡出时间须为 0 到 10000 之间的整数毫秒。")
    return value


def _eval_quadrant(bindings, quadrants, qkey, x, y, velocity, stereo):
    q_right = qkey.endswith("Right")
    q_top = qkey.startswith("top")
    values = {name: spec.neutral for name, spec in TARGETS.items()}
    # A stereo source at full spread keeps its original left/right separation.
    values["width"] = float(stereo)
    for rule in bindings:
        values[rule.target] = rule.resolve(x, y, velocity)
    lx = _clamp01(2.0 * x - float(q_right))
    ly = _clamp01(2.0 * y - float(q_top))
    for rule in quadrants[qkey]:
        if rule.target == "width" and rule.axis == "off":
            values["width"] = float(stereo)
        else:
            values[rule.target] = rule.resolve(lx, ly, velocity)
    return values


def _seam_blend(coord):
    lo = 0.5 - SEAM_HALF_WIDTH
    hi = 0.5 + SEAM_HALF_WIDTH
    if coord <= lo:
        return 0.0
    if coord >= hi:
        return 1.0
    u = (coord - lo) / (2.0 * SEAM_HALF_WIDTH)
    return u * u * (3.0 - 2.0 * u)


def _interp_target(key, a, b, t):
    if t <= 0.0 or a == b:
        return a
    if t >= 1.0:
        return b
    spec = TARGETS[key]
    if spec.logarithmic and a > 0.0 and b > 0.0:
        return a * math.pow(b / a, t)
    return a + (b - a) * t


def parameters(bindings, quadrants, args, *, stereo=False):
    x, y = (number(args.get(axis), 0, 1) for axis in ("x", "y"))
    raw_vel = args.get("velocity", 0.0)
    velocity = _clamp01(float(raw_vel)) if type(raw_vel) in (int, float) and not math.isnan(raw_vel) else 0.0
    right, top = x >= .5, y >= .5
    primary = ("top" if top else "bottom") + ("Right" if right else "Left")

    if not any(quadrants.values()):
        vals = _eval_quadrant(bindings, quadrants, primary, x, y, velocity, stereo)
        return dict(quadrant=primary, velocity=round(velocity, 4), **vals)

    wx = _seam_blend(x)
    wy = _seam_blend(y)
    if wx in (0.0, 1.0) and wy in (0.0, 1.0):
        vals = _eval_quadrant(bindings, quadrants, primary, x, y, velocity, stereo)
        return dict(quadrant=primary, velocity=round(velocity, 4), **vals)

    # Smoothly crossfade across quadrant seams so dragging across 0.5 never clicks.
    bl = _eval_quadrant(bindings, quadrants, "bottomLeft", x, y, velocity, stereo)
    br = _eval_quadrant(bindings, quadrants, "bottomRight", x, y, velocity, stereo)
    tl = _eval_quadrant(bindings, quadrants, "topLeft", x, y, velocity, stereo)
    tr = _eval_quadrant(bindings, quadrants, "topRight", x, y, velocity, stereo)
    vals = {}
    for name in TARGETS:
        bot = _interp_target(name, bl[name], br[name], wx)
        top_v = _interp_target(name, tl[name], tr[name], wx)
        vals[name] = _interp_target(name, bot, top_v, wy)
    return dict(quadrant=primary, velocity=round(velocity, 4), **vals)


def snapshot(bindings, quadrants, release_ms):
    return dict(
        maxActiveTargets=MAX_ACTIVE_TARGETS,
        nativeReleaseMs=NATIVE_RELEASE_MS,
        targets=[dict(key=key, **asdict(spec)) for key, spec in TARGETS.items()],
        presets=[
            dict(id=p["id"], label=p["label"], desc=p["desc"])
            for p in DESIGNER_PRESETS.values()
        ],
        bindings=[asdict(rule) for rule in bindings],
        quadrants={key: [asdict(rule) for rule in rows] for key, rows in quadrants.items()},
        releaseMs=release_ms,
    )
