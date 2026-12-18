"""Prepare source audio, Nuendo clip imports, and split Harken pack/world artifacts for XY performance."""
import hashlib
import json
import struct
import subprocess
import sys
import tempfile
import uuid
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np
import soundfile as sf

from assets.resample import convert_rate
from features.random_container.media import CLIPS_DIR as RC_CLIPS_DIR, import_nuendo_selected
from settings import STATE, authoring_tools
from workbench.picker import run_picker
from .native import variable_recipe

RATE = 48000
STORE_DIR = STATE / "xy_performance"


@dataclass
class Source:
    name: str
    pcm: np.ndarray
    digest: str
    peaks: list


@dataclass(frozen=True)
class Bank:
    pack: Path
    world: Path
    namespace: int


def source_from_pcm(name, pcm):
    pcm = np.ascontiguousarray(pcm, dtype="<i2")
    if pcm.ndim == 1:
        pcm = pcm[:, None]
    if len(pcm) < 2:
        raise ValueError("音频至少需要两个采样帧。")
    peaks = [round(float(np.abs(chunk.astype(np.int32)).max()) / 32768, 4)
             for chunk in np.array_split(pcm, min(len(pcm), 480))]
    digest = hashlib.sha256(struct.pack("<I", pcm.shape[1]) + pcm.tobytes()).hexdigest()
    return Source(name, pcm, digest, peaks)


@lru_cache(maxsize=1)
def motor():
    # Integer partials and an exactly periodic pulse train make a seamless loop.
    t = np.arange(2 * RATE) / RATE
    phase = 2 * np.pi * 120 * t
    carrier = (np.sin(phase) + 0.35 * np.sin(2 * phase) + 0.21 * np.sin(3 * phase)
               + 0.14 * np.sin(8 * phase) + 0.10 * np.sin(16 * phase))
    load = 0.55 + 0.11 * np.cos(2 * np.pi * t) + 0.09 * np.cos(3 * np.pi * t)
    teeth = np.cos(2 * np.pi * 15 * t) ** 12
    samples = 0.48 * (load + 0.23 * teeth) * carrier
    return source_from_pcm("机械马达", np.rint(samples[:, None] * 32767))


def pick_source():
    code = ("import json, tkinter as tk; from tkinter import filedialog; "
            "w=tk.Tk(); w.withdraw(); w.attributes('-topmost',True); "
            "p=filedialog.askopenfilename(parent=w,title='选择演奏素材',"
            "filetypes=[('Audio','*.wav *.flac *.ogg *.aif *.aiff')]); "
            "w.destroy(); print(json.dumps(p))")
    return run_picker([Path(sys.executable).with_name("python.exe"), "-c", code])


def read_source(path):
    with sf.SoundFile(path) as audio:
        if audio.channels not in (1, 2) or audio.frames / audio.samplerate > 600:
            raise ValueError("请选择 10 分钟以内的单声道或立体声音频。")
        samples = convert_rate(audio.read(dtype="float32", always_2d=True), audio.samplerate, RATE)
    pcm = np.rint(np.clip(samples, -1, 32767 / 32768) * 32768)
    return source_from_pcm(Path(path).name, pcm)


def read_nuendo_selection():
    """Import currently selected Nuendo Event(s) as one XY source with automatic R1..Rn regions."""
    items = import_nuendo_selected()
    if len(items) > 16:
        raise ValueError(f"XY 演奏器最多支持 16 个选区（当前在 Nuendo 选中了 {len(items)} 个片段）。")
    clips = []
    max_ch = 1
    for item in items:
        pcm_file = RC_CLIPS_DIR / f"{item['digest']}.pcm"
        ch = int(item["channels"])
        raw = np.frombuffer(pcm_file.read_bytes(), dtype="<i2").reshape(-1, ch)
        if len(raw) < 480:
            pad = np.zeros((480 - len(raw), ch), dtype="<i2")
            raw = np.vstack([raw, pad])
        max_ch = max(max_ch, ch)
        clips.append((item["name"], raw))

    if len(clips) == 1:
        name, pcm = clips[0]
        return source_from_pcm(name, pcm), ((0, len(pcm)),)

    guard = np.zeros((1200, max_ch), dtype="<i2")  # 25 ms silence guard between concatenated clips
    pieces = []
    regions = []
    cursor = 0
    for idx, (_, pcm) in enumerate(clips):
        if pcm.shape[1] == 1 and max_ch == 2:
            pcm = np.repeat(pcm, 2, axis=1)
        if idx > 0:
            pieces.append(guard)
            cursor += len(guard)
        start = cursor
        pieces.append(pcm)
        cursor += len(pcm)
        regions.append((start, cursor))

    combined = np.vstack(pieces)
    if combined.shape[0] > RATE * 600:
        raise ValueError("所选 Nuendo 片段总时长超过 10 分钟，请减少框选范围。")
    label = f"{clips[0][0]} 等 {len(clips)} 段"
    return source_from_pcm(label, combined), tuple(regions)


def object_id(namespace, number):
    return uuid.UUID(int=(namespace << 64) | number)


def build_bank(source, regions, host, bound):
    packc, author = authoring_tools(host)
    spatial = int("width" in bound)
    variables = variable_recipe(bound)
    key = json.dumps(["xy-bank-v3", spatial, variables, source.digest, regions,
                      str(packc), packc.stat().st_mtime_ns, str(author), author.stat().st_mtime_ns])
    digest = hashlib.sha256(key.encode()).hexdigest()
    namespace = int(digest[:16], 16) or 1
    banks_root = STORE_DIR / "banks"
    target = banks_root / digest
    pack_path = target / "xy.pack"
    world_path = target / "xy.vnworld"
    if pack_path.is_file() and world_path.is_file():
        return Bank(pack=pack_path, world=world_path, namespace=namespace)

    banks_root.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=banks_root) as scratch:
        stage = Path(scratch)
        out = stage / "out"
        out.mkdir()
        entries = []
        lines = [f"{2 * len(regions)} {spatial}"]
        for i, (start, end) in enumerate(regions):
            pcm = source.pcm[start:end]
            (stage / f"{i}.pcm").write_bytes(pcm.tobytes())
            sf.write(stage / f"{i}.wav", pcm, RATE, subtype="PCM_16")
            for loop_count in (0, 1):
                sound = 100 + 2 * i + loop_count
                entries.append(dict(path=f"{i}.wav", id=str(object_id(namespace, sound))))
                lines.append(f"{pcm.shape[1]} {i}.pcm {loop_count}")
        (stage / "manifest.json").write_text(json.dumps(dict(
            manifestVersion=3, output="out/xy.pack", entries=entries)), encoding="utf8")
        (stage / "recipe.txt").write_text("\n".join(lines + variables) + "\n", encoding="utf8")
        for cmd in ([packc, "--no-cache", "manifest.json"],
                    [author, "--xy-parameters", str(namespace), "recipe.txt", "out/xy.vnworld"]):
            result = subprocess.run(cmd, cwd=stage, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
            if result.returncode:
                detail = (result.stderr or result.stdout).decode("utf8", "replace").strip()
                raise RuntimeError(f"{Path(cmd[0]).name} 无法生成演奏素材（{result.returncode}） {detail}")
        try:
            out.rename(target)
        except FileExistsError:
            pass
    return Bank(pack=pack_path, world=world_path, namespace=namespace)
