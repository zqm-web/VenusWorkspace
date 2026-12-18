"""Import source clips and build sound banks for the random container."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import uuid
from contextlib import suppress
from pathlib import Path

import numpy as np
import soundfile as sf

from assets.resample import convert_rate
from settings import STATE, authoring_tools
from workbench.picker import run_picker


SAMPLE_RATE = 48000
STORE_DIR = STATE / "random_container"
CLIPS_DIR = STORE_DIR / "clips"
BANKS_DIR = STORE_DIR / "banks"
STATE_FILE = STORE_DIR / "state.json"


def _decode_event_pcm(raw: bytes, channels: int, bits: int, sample_format: int, byte_order: int) -> np.ndarray:
    """Decode interleaved PCM from VenusSKI protocol 180 into float32 shape (frames, channels)."""
    endian = ">" if byte_order else "<"
    if sample_format == 1:
        if bits == 16:
            arr = np.frombuffer(raw, dtype=f"{endian}i2").astype(np.float32) / 32768.0
        elif bits == 32:
            arr = np.frombuffer(raw, dtype=f"{endian}i4").astype(np.float32) / 2147483648.0
        elif bits == 24:
            u8 = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
            if byte_order:
                vals = (u8[:, 0].astype(np.int32) << 16) | (u8[:, 1].astype(np.int32) << 8) | u8[:, 2].astype(np.int32)
            else:
                vals = u8[:, 0].astype(np.int32) | (u8[:, 1].astype(np.int32) << 8) | (u8[:, 2].astype(np.int32) << 16)
            vals = np.where(vals >= 0x800000, vals - 0x1000000, vals)
            arr = vals.astype(np.float32) / 8388608.0
        else:
            raise ValueError(f"不支持的音频位深: {bits}-bit")
    elif sample_format in (2, 3) and bits == 32:
        arr = np.frombuffer(raw, dtype=f"{endian}f4").astype(np.float32)
    elif sample_format in (2, 3) and bits == 64:
        arr = np.frombuffer(raw, dtype=f"{endian}f8").astype(np.float32)
    else:
        raise ValueError(f"不支持的 Nuendo PCM 编码 (format={sample_format}, bits={bits})")

    usable = (len(arr) // channels) * channels
    return arr[:usable].reshape(-1, channels)


def _normalize_channels(audio: np.ndarray) -> np.ndarray:
    if audio.ndim == 1:
        audio = audio.reshape(-1, 1)
    if audio.shape[1] == 1 or audio.shape[1] == 2:
        return audio
    left = audio[:, 0::2].mean(axis=1)
    right = audio[:, 1::2].mean(axis=1)
    return np.column_stack([left, right]).astype(np.float32)


def _compute_peaks(audio: np.ndarray, bins: int = 96) -> list[int]:
    if not len(audio):
        return [0] * bins
    mono = np.abs(audio).max(axis=1)
    splits = np.array_split(mono, bins)
    return [int(min(1.0, float(chunk.max()) if len(chunk) else 0.0) * 1000) for chunk in splits]


def _store_clip_audio(audio: np.ndarray, source_rate: int, name: str, origin: dict) -> dict:
    """Resample to 48 kHz, cache WAV/PCM on disk, and return an item descriptor."""
    audio = _normalize_channels(audio.astype(np.float32, copy=False))
    if source_rate != SAMPLE_RATE:
        audio = convert_rate(audio, int(round(source_rate)), SAMPLE_RATE).astype(np.float32)
    if not len(audio):
        raise ValueError(f"音频片段「{name}」长度为 0。")

    pcm_i16 = np.clip(np.rint(audio * 32768.0), -32768, 32767).astype("<i2")
    raw_pcm = pcm_i16.tobytes()
    channels = int(pcm_i16.shape[1])
    frames = int(pcm_i16.shape[0])
    digest = hashlib.sha256(f"{SAMPLE_RATE}:{channels}:".encode() + raw_pcm).hexdigest()[:32]

    CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    pcm_path = CLIPS_DIR / f"{digest}.pcm"
    wav_path = CLIPS_DIR / f"{digest}.wav"
    if not pcm_path.is_file():
        pcm_path.write_bytes(raw_pcm)
    if not wav_path.is_file():
        sf.write(wav_path, pcm_i16, SAMPLE_RATE, subtype="PCM_16")

    return {
        "id": f"item-{uuid.uuid4().hex[:10]}",
        "digest": digest,
        "name": name or "未命名片段",
        "channels": channels,
        "frames": frames,
        "durationMs": round(frames * 1000.0 / SAMPLE_RATE, 2),
        "sourceRate": int(round(source_rate)),
        "weight": 50.0,
        "enabled": True,
        "peaks": _compute_peaks(audio),
        "origin": origin,
    }


def _walk_selected_events(tracks: list | None, folder_path: str = "") -> list[dict]:
    found: list[dict] = []
    for track in tracks or []:
        tname = str(track.get("name") or "")
        full_track = f"{folder_path}/{tname}" if folder_path else tname
        for ev in track.get("events") or []:
            if ev.get("selected") and ev.get("clipPtr"):
                found.append({
                    "clipPtr": ev["clipPtr"],
                    "name": str(ev.get("name") or tname or "Audio Event"),
                    "trackName": full_track,
                    "position": ev.get("position", 0),
                    "length": ev.get("length", 0),
                })
        children = track.get("children") or track.get("tracks")
        if children:
            found.extend(_walk_selected_events(children, full_track))
    return found


def import_nuendo_selected() -> list[dict]:
    """Read currently selected audio Events' clipped PCM from Nuendo via VenusSKI IPC."""
    from .selection_audio import SelectionAudio

    client = SelectionAudio()
    try:
        client.connect()
    except Exception as exc:
        client.disconnect()
        raise RuntimeError(f"未能连接到 Nuendo（请确认 Nuendo 15 已打开且 VenusSKI 已加载）：{exc}") from exc
    try:
        snap = client.snapshot()
        if not isinstance(snap, dict) or not snap.get("success"):
            raise RuntimeError(snap.get("error", "无法读取当前 Nuendo 工程快照。") if isinstance(snap, dict) else "无法读取 Nuendo 工程快照。")

        selected = _walk_selected_events(snap.get("tracks"))
        if not selected:
            raise ValueError("Nuendo 中当前没有选中任何音频片段（请先框选音频 Event）。")

        selected.sort(key=lambda e: (float(e.get("position") or 0), e["trackName"], e["name"]))
        name_totals: dict[str, int] = {}
        for ev in selected:
            name_totals[ev["name"]] = name_totals.get(ev["name"], 0) + 1
        name_seen: dict[str, int] = {}

        items: list[dict] = []
        for ev in selected:
            clip_ptr = ev["clipPtr"]
            chunks: list[np.ndarray] = []
            offset = 0
            sr = int(round(float(snap.get("sampleRate") or SAMPLE_RATE)))
            channels = 1
            eof = False
            guard = 0
            while not eof and guard < 2048:
                guard += 1
                resp = client.read_event_audio(clip_ptr, offset_samples=offset, num_samples=65536)
                if not isinstance(resp, dict) or not resp.get("success"):
                    err = resp.get("error", "读取音频失败") if isinstance(resp, dict) else "读取音频失败"
                    raise RuntimeError(f"读取「{ev['name']}」音频失败：{err}")
                sr = int(round(float(resp.get("sampleRate") or sr)))
                channels = int(resp.get("channels") or 1)
                bits = int(resp.get("bitsPerSample") or 16)
                fmt = int(resp.get("sampleFormat") or 1)
                bo = int(resp.get("byteOrder") or 0)
                read_n = int(resp.get("readSamples") or 0)
                if read_n > 0:
                    raw = base64.b64decode(resp["data"])
                    chunks.append(_decode_event_pcm(raw, channels, bits, fmt, bo))
                    offset += read_n
                eof = bool(resp.get("eof")) or read_n <= 0
                if offset > SAMPLE_RATE * 600:
                    raise ValueError(f"片段「{ev['name']}」超过 10 分钟，不适合作为随机容器素材。")

            if not chunks:
                raise ValueError(f"片段「{ev['name']}」未返回任何有效采样数据。")
            audio = np.concatenate(chunks, axis=0)
            base_name = ev["name"]
            if name_totals[base_name] > 1:
                name_seen[base_name] = name_seen.get(base_name, 0) + 1
                display_name = f"{base_name} #{name_seen[base_name]}"
            else:
                display_name = base_name
            items.append(_store_clip_audio(audio, sr, display_name, {
                "kind": "nuendo",
                "trackName": ev["trackName"],
                "clipPtr": str(clip_ptr),
            }))
        return items
    finally:
        with suppress(Exception):
            client.disconnect()


def import_wav_files(paths: list[str]) -> list[dict]:
    """Import local WAV/FLAC/OGG files into the container clip cache."""
    items: list[dict] = []
    for raw_path in paths:
        p = Path(raw_path.strip().strip('"'))
        if not p.is_file():
            raise ValueError(f"找不到音频文件：{p}")
        data, sr = sf.read(p, dtype="float32", always_2d=True)
        items.append(_store_clip_audio(data, sr, p.stem, {"kind": "file", "path": str(p)}))
    return items


def _uid(hi: int, lo: int) -> uuid.UUID:
    return uuid.UUID(int=(hi << 64) | lo)


def _obj_wire(hi: int, lo: int) -> bytes:
    """16-byte big-endian UUID for top-level WireReader::ReadObjectId arguments."""
    return _uid(hi, lo).bytes


def compile_sound_bank(items: list[dict], host_path: str) -> dict:
    """Compile a multi-sound Harken .pack + .vnworld for all unique clips in items."""
    unique_clips: list[tuple[str, int]] = []
    seen: set[str] = set()
    for item in items:
        d = item["digest"]
        if d not in seen:
            seen.add(d)
            unique_clips.append((d, int(item["channels"])))
    if not unique_clips:
        raise ValueError("容器内没有可播放的音源。")

    packc, author = authoring_tools(host_path)

    sig = json.dumps([
        "rc-bank-v1",
        unique_clips,
        str(packc),
        packc.stat().st_mtime_ns,
        str(author), author.stat().st_mtime_ns,
    ])
    bank_key = hashlib.sha256(sig.encode()).hexdigest()[:24]
    hi = int(bank_key[:16], 16)
    if hi == 0:
        hi = 1
    BANKS_DIR.mkdir(parents=True, exist_ok=True)
    target = BANKS_DIR / bank_key
    bundle = target / "bank"

    if not (bundle.with_suffix(".pack").is_file() and bundle.with_suffix(".vnworld").is_file()):
        with tempfile.TemporaryDirectory(dir=BANKS_DIR) as scratch:
            stage = Path(scratch)
            entries = []
            recipe_lines = [str(len(unique_clips))]
            for idx, (digest, ch) in enumerate(unique_clips):
                src_wav = CLIPS_DIR / f"{digest}.wav"
                src_pcm = CLIPS_DIR / f"{digest}.pcm"
                if not src_wav.is_file() or not src_pcm.is_file():
                    raise FileNotFoundError(f"缓存音源丢失（{digest}），请重新导入对应音源。")
                shutil.copyfile(src_wav, stage / f"{idx}.wav")
                shutil.copyfile(src_pcm, stage / f"{idx}.pcm")
                entries.append({"path": f"{idx}.wav", "id": str(_uid(hi, 100 + idx))})
                recipe_lines.append(f"{ch} {idx}.pcm")
            out = stage / "out"
            out.mkdir()
            (stage / "manifest.json").write_text(
                json.dumps({"manifestVersion": 3, "output": "out/bank.pack", "entries": entries}),
                encoding="utf-8",
            )
            (stage / "recipe.txt").write_text("\n".join(recipe_lines) + "\n", encoding="utf-8")
            for cmd in (
                [packc, "--no-cache", "manifest.json"],
                [author, "--bank", str(hi), "recipe.txt", "out/bank.vnworld"],
            ):
                subprocess.run(cmd, cwd=stage, check=True, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
            if target.exists():
                shutil.rmtree(target, ignore_errors=True)
            out.rename(target)

    index_by_digest = {digest: idx for idx, (digest, _) in enumerate(unique_clips)}
    return {
        "key": bank_key,
        "hi": hi,
        "bundle": bundle,
        "count": len(unique_clips),
        "indexByDigest": index_by_digest,
    }


def _resample_pitch_and_gain(pcm_path: Path, channels: int, volume_db: float, pitch_ratio: float) -> np.ndarray:
    """Apply exact pitch ratio & gain to a 48 kHz i16 clip for zero-gap sample-accurate stitching."""
    raw = np.frombuffer(pcm_path.read_bytes(), dtype="<i2").astype(np.float32) / 32768.0
    data = raw.reshape(-1, channels)
    if abs(pitch_ratio - 1.0) > 1e-4 and len(data) > 2:
        new_len = max(1, int(round(len(data) / pitch_ratio)))
        x_old = np.arange(len(data), dtype=np.float64)
        x_new = np.linspace(0.0, len(data) - 1, new_len, dtype=np.float64)
        out = np.empty((new_len, channels), dtype=np.float32)
        for ch in range(channels):
            out[:, ch] = np.interp(x_new, x_old, data[:, ch]).astype(np.float32)
        data = out
    gain = 10.0 ** (volume_db / 20.0)
    return data * gain


def compile_stitched_bundle(picks: list[dict], host_path: str) -> tuple[Path, bytes, float, list[dict]]:
    """Build a 0-sample-gap stitched Harken .pack + .vnworld from picked clips with exact pitch & volume."""
    max_ch = max(int(p["item"]["channels"]) for p in picks)
    segments: list[np.ndarray] = []
    timeline: list[dict] = []
    cursor_frames = 0
    for p in picks:
        item = p["item"]
        pcm_path = CLIPS_DIR / f"{item['digest']}.pcm"
        seg = _resample_pitch_and_gain(pcm_path, int(item["channels"]), p["volumeDb"], p["pitchRatio"])
        if seg.shape[1] == 1 and max_ch == 2:
            seg = np.repeat(seg, 2, axis=1)
        start_s = cursor_frames / SAMPLE_RATE
        dur_s = len(seg) / SAMPLE_RATE
        timeline.append({
            "itemId": item["id"],
            "name": item["name"],
            "startSec": start_s,
            "endSec": start_s + dur_s,
            "volumeDb": round(p["volumeDb"], 2),
            "pitchCents": round(p["pitchCents"], 1),
        })
        segments.append(seg)
        cursor_frames += len(seg)

    mixed = np.concatenate(segments, axis=0)
    pcm_i16 = np.clip(np.rint(mixed * 32768.0), -32768, 32767).astype("<i2")
    total_sec = len(pcm_i16) / SAMPLE_RATE

    packc, author = authoring_tools(host_path)
    hi = int.from_bytes(os.urandom(8), "big") or 1
    BANKS_DIR.mkdir(parents=True, exist_ok=True)
    stitch_root = BANKS_DIR / "stitch"
    stitch_root.mkdir(parents=True, exist_ok=True)
    existing = sorted(stitch_root.glob("s-*"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in existing[4:]:
        shutil.rmtree(old, ignore_errors=True)

    target = stitch_root / f"s-{hi:016x}"
    target.mkdir(parents=True, exist_ok=True)
    (target / "stitch.pcm").write_bytes(pcm_i16.tobytes())
    sf.write(target / "stitch.wav", pcm_i16, SAMPLE_RATE, subtype="PCM_16")
    manifest = {"manifestVersion": 3, "output": "stitch.pack", "entries": [{"path": "stitch.wav", "id": str(_uid(hi, 101))}]}
    (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    for cmd in (
        [packc, "--no-cache", "manifest.json"],
        [author, "--preview", str(hi), str(max_ch), "stitch.pcm", "stitch.vnworld"],
    ):
        subprocess.run(cmd, cwd=target, check=True, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    return target / "stitch", _obj_wire(hi, 91), total_sec, timeline


def pick_wav_files() -> list[str]:
    exe = Path(sys.executable).with_name("python.exe")
    code = (
        "import json, tkinter as tk; from tkinter import filedialog; "
        "w = tk.Tk(); w.withdraw(); w.attributes('-topmost', True); "
        "sel = list(filedialog.askopenfilenames(parent=w, title='选择音频文件', "
        "filetypes=[('Audio', '*.wav *.flac *.ogg'), ('All Files', '*.*')])); "
        "w.destroy(); print(json.dumps(sel))"
    )
    return run_picker([exe, "-c", code]) or []
