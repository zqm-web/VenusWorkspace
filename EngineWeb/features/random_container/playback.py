"""Run a random container session through the shared Harken Host."""
from __future__ import annotations

import json
import logging
import math
import struct
import threading
import time
import uuid
from contextlib import suppress

from harken.bindings import binding_desc, attach_desc
from harken.host_wire import load_pack, path_arg
from settings import save_json

from .media import (
    CLIPS_DIR, SAMPLE_RATE, STATE_FILE, STORE_DIR, _obj_wire, compile_sound_bank,
    compile_stitched_bundle, import_nuendo_selected, import_wav_files, pick_wav_files,
)
from .selection import (
    DEFAULT_CONFIG, WwiseRandomSelector, clamp, crossfade_gains, gain_to_db,
    sample_transition_ms, sample_volume_pitch, sanitize_config,
)


EMITTER_POOL_SIZE = 24


class RandomContainerController:
    """Owns container items, Wwise config, Harken binding pool, and live playback scheduler."""

    def __init__(self, engine):
        self.engine = engine
        self.lock = engine.lock
        self.items: list[dict] = []
        self.config: dict = dict(DEFAULT_CONFIG)
        self.selector = WwiseRandomSelector()

        # Runtime playback state
        self.playing: bool = False
        engine.world_guards["random"] = lambda: self.playing, "随机容器正在连续播放，请停止后重试。"
        self.session_id: int = 0
        self.stop_event = threading.Event()
        self.workers: dict[threading.Thread, tuple[object, threading.Event, object]] = {}
        self.active_voices: dict[int, dict] = {}
        self.firings: set[bytes] = set()
        self.history: list[dict] = []
        self.play_counts: dict[str, int] = {}
        self.last_error: str = ""
        self.status_note: str = ""

        # Harken Host bank/binding/emitter cache (reset whenever Host restarts)
        self._host_pid: int | None = None
        self._bound_bank: dict | None = None
        self._registered_banks: dict[str, dict] = {}
        self._emitters: list[int] = []
        self._free_emitters: list[int] = []

        self._load_state()

    def _load_state(self):
        if not STATE_FILE.is_file():
            return
        try:
            saved = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            self.config = sanitize_config(saved.get("config"))
            loaded_items = []
            for item in saved.get("items") or []:
                digest = item.get("digest", "")
                if digest and (CLIPS_DIR / f"{digest}.pcm").is_file() and (CLIPS_DIR / f"{digest}.wav").is_file():
                    loaded_items.append({
                        "id": str(item.get("id") or f"item-{uuid.uuid4().hex[:10]}"),
                        "digest": digest,
                        "name": str(item.get("name") or "音频片段"),
                        "channels": int(item.get("channels") or 1),
                        "frames": int(item.get("frames") or 0),
                        "durationMs": float(item.get("durationMs") or 0.0),
                        "sourceRate": int(item.get("sourceRate") or SAMPLE_RATE),
                        "weight": float(clamp(float(item.get("weight", 50.0)), 0.0, 100.0)),
                        "enabled": bool(item.get("enabled", True)),
                        "peaks": list(item.get("peaks") or []),
                        "origin": item.get("origin") or {},
                    })
            self.items = loaded_items
        except Exception as exc:
            logging.warning("Failed to restore random container state: %s", exc)

    def _save_state(self):
        try:
            STORE_DIR.mkdir(parents=True, exist_ok=True)
            save_json(STATE_FILE, {"config": self.config, "items": self.items})
        except Exception as exc:
            logging.warning("Failed to persist random container state: %s", exc)

    def on_host_stopped(self):
        """Called by Engine.stop() when harken_host.exe exits."""
        with self.lock:
            self.session_id += 1
            self.stop_event.set()
            for _, cancel, _ in self.workers.values():
                cancel.set()
            self.playing = False
            self.active_voices.clear()
            self.firings.clear()
            self._host_pid = None
            self._bound_bank = None
            self._registered_banks.clear()
            self._emitters.clear()
            self._free_emitters.clear()

    def snapshot(self) -> dict:
        with self.lock:
            now = time.monotonic()
            live = []
            for fid, info in list(self.active_voices.items()):
                if info.get("expiresAt", 0) > now or info.get("sticky"):
                    live.append({
                        "firingId": fid,
                        "itemId": info["itemId"],
                        "name": info["name"],
                        "volumeDb": info["volumeDb"],
                        "pitchCents": info["pitchCents"],
                    })
            active_enabled = [i for i in self.items if i["enabled"] and i["weight"] > 0]
            return {
                "items": [dict(i, playCount=self.play_counts.get(i["id"], 0)) for i in self.items],
                "config": dict(self.config),
                "playing": self.playing,
                "activeVoices": live,
                "history": list(self.history[-30:]),
                "stats": {
                    "totalItems": len(self.items),
                    "enabledItems": len(active_enabled),
                    "cyclesCompleted": self.selector.cycles_completed,
                    "avoidQueue": list(self.selector.avoid_queue),
                    "playedInCycle": list(self.selector.played_ids),
                },
                "lastError": self.last_error,
                "statusNote": self.status_note,
            }

    # --- Container Mutation Commands ---

    def import_from_nuendo(self, mode: str = "replace") -> dict:
        new_items = import_nuendo_selected()
        with self.lock:
            if mode == "replace":
                self._stop_locked(fade_ms=15)
                self.items = new_items
                self.play_counts.clear()
                self.history.clear()
                self.selector.reset_history()
            else:
                self.items.extend(new_items)
            self._bound_bank = None
            self.last_error = ""
            self.status_note = f"已从 Nuendo 导入 {len(new_items)} 条裁剪音频。"
            self._save_state()
        return {"imported": len(new_items), "snapshot": self.snapshot()}

    def import_local_wavs(self, paths: list[str] | None = None, mode: str = "append") -> dict:
        if paths is None:
            paths = pick_wav_files()
        if not paths:
            return {"imported": 0, "snapshot": self.snapshot()}
        new_items = import_wav_files(paths)
        with self.lock:
            if mode == "replace":
                self._stop_locked(fade_ms=15)
                self.items = new_items
                self.play_counts.clear()
                self.history.clear()
                self.selector.reset_history()
            else:
                self.items.extend(new_items)
            self._bound_bank = None
            self.last_error = ""
            self.status_note = f"已导入 {len(new_items)} 个本地音频文件。"
            self._save_state()
        return {"imported": len(new_items), "snapshot": self.snapshot()}

    def update_config(self, patch: dict) -> dict:
        with self.lock:
            self.config = sanitize_config(patch, self.config)
            self.last_error = ""
            self._save_state()
        return self.snapshot()

    def update_item(self, item_id: str, patch: dict) -> dict:
        with self.lock:
            for item in self.items:
                if item["id"] == item_id:
                    if "weight" in patch:
                        w = patch["weight"]
                        if not isinstance(w, bool) and isinstance(w, (int, float)) and math.isfinite(w):
                            item["weight"] = round(clamp(float(w), 0.0, 100.0), 2)
                    if "enabled" in patch:
                        item["enabled"] = bool(patch["enabled"])
                    if "name" in patch and isinstance(patch["name"], str) and patch["name"].strip():
                        item["name"] = patch["name"].strip()[:120]
                    break
            else:
                raise ValueError("找不到指定的音源条目。")
            self._save_state()
        return self.snapshot()

    def remove_item(self, item_id: str) -> dict:
        with self.lock:
            before = len(self.items)
            self.items = [i for i in self.items if i["id"] != item_id]
            if len(self.items) == before:
                raise ValueError("找不到指定的音源条目。")
            self.play_counts.pop(item_id, None)
            if not self.items:
                self._stop_locked(fade_ms=15)
            self._bound_bank = None
            self._save_state()
        return self.snapshot()

    def clear_items(self) -> dict:
        with self.lock:
            self._stop_locked(fade_ms=15)
            self.items.clear()
            self.play_counts.clear()
            self.history.clear()
            self.selector.reset_history()
            self._bound_bank = None
            self.status_note = "已清空容器音源。"
            self._save_state()
        return self.snapshot()

    def reset_history(self) -> dict:
        with self.lock:
            self.selector.reset_history()
            self.history.clear()
            self.play_counts.clear()
            self.status_note = "已重置随机历史与播放计数。"
        return self.snapshot()

    # --- Harken Host Integration ---

    def _worker_pipe_changed(self):
        work = self.workers.get(threading.current_thread())
        return work is not None and work[2] is not self.engine.pipe

    def _check_worker(self):
        work = self.workers.get(threading.current_thread())
        if work and (work[1].is_set() or work[2] is not self.engine.pipe or work[0] not in self.engine.leases):
            raise InterruptedError("Playback session ended")

    def _ensure_host_ready(self, owner) -> tuple[object, str]:
        with self.engine.lock:
            self.engine.status(owner)
            self._check_worker()
            if owner not in self.engine.leases:
                if self.engine.process is None:
                    self.engine.start()
                self.engine.leases.add(owner)
            if self.engine.pipe is None or self.engine.live is None:
                raise RuntimeError("Harken 引擎尚未就绪，请先在「Harken 引擎」页接入。")
            pid = self.engine.live["pid"]
            if self._host_pid != pid:
                self._host_pid = pid
                self._bound_bank = None
                self._registered_banks.clear()
                self._emitters.clear()
                self._free_emitters.clear()
            return self.engine.pipe, self.engine.live["path"]

    def _detach_and_unregister_bank(self, pipe, bank: dict):
        hi = bank["hi"]
        for idx in range(bank["count"]):
            with suppress(Exception):
                pipe.command(65, _obj_wire(hi, 500) + attach_desc(hi, 100 + idx))
            with suppress(Exception):
                pipe.command(65, _obj_wire(hi, 501) + attach_desc(hi, 100 + idx))
        with suppress(Exception):
            pipe.command(62, _obj_wire(hi, 500))
        with suppress(Exception):
            pipe.command(62, _obj_wire(hi, 501))
        self._registered_banks.pop(bank["key"], None)

    def _ensure_bank_loaded(self, owner) -> dict:
        with self.lock:
            items_copy = list(self.items)
        if not items_copy:
            raise ValueError("容器为空，请先导入本地音频或 Nuendo 中选中的声音。")
        pipe, host_path = self._ensure_host_ready(owner)
        bank = compile_sound_bank(items_copy, host_path)

        with self.engine.lock:
            self._check_worker()
            if self.engine.pipe is not pipe:
                raise RuntimeError("Harken 引擎已重建，请重试播放。")
            bundle = bank["bundle"]
            if self.engine.world != bundle:
                self.engine.check_world_change("random")
            if bundle not in self.engine.packs:
                self.engine.packs[bundle] = load_pack(pipe, bundle.with_suffix(".pack"))
            world_changed = self.engine.world != bundle
            if world_changed:
                # Detach & unregister any other previously registered banks to keep binding slots free.
                for old_key, old_bank in list(self._registered_banks.items()):
                    if old_key != bank["key"]:
                        self._detach_and_unregister_bank(pipe, old_bank)
                pipe.command(94, path_arg(bundle.with_suffix(".vnworld")))
                self.engine.world = bundle

            if bank["key"] not in self._registered_banks:
                hi = bank["hi"]
                # Ensure clean slate before registering in case a prior partial call left attachments behind.
                self._detach_and_unregister_bank(pipe, bank)
                pipe.command(61, _obj_wire(hi, 500) + binding_desc(hi, 1, 0, -96.0, -96.0, 24.0, 24.0, 15))
                pipe.command(61, _obj_wire(hi, 501) + binding_desc(hi, 2, 1, -2400.0, -2400.0, 2400.0, 2400.0, 0))
                for idx in range(bank["count"]):
                    pipe.command(64, _obj_wire(hi, 500) + attach_desc(hi, 100 + idx))
                    pipe.command(64, _obj_wire(hi, 501) + attach_desc(hi, 100 + idx))
                self._registered_banks[bank["key"]] = bank
            self._bound_bank = bank

            if not self._emitters:
                for _ in range(EMITTER_POOL_SIZE):
                    em = struct.unpack("<Q", pipe.command(27))[0]
                    self._emitters.append(em)
                self._free_emitters = list(self._emitters)
        return bank

    def _borrow_emitter(self) -> int:
        with self.lock:
            if self._free_emitters:
                return self._free_emitters.pop(0)
            if self._emitters:
                em = self._emitters.pop(0)
                self._emitters.append(em)
                return em
            raise RuntimeError("没有可用的 Harken Emitter。")

    def _return_emitter(self, em: int):
        with self.lock:
            if em in self._emitters and em not in self._free_emitters:
                self._free_emitters.append(em)

    def _fire_sound(self, bank: dict, item: dict, volume_db: float, pitch_cents: float,
                    *, initial_db: float | None = None) -> tuple[bytes, int, int]:
        """Set emitter Volume/Pitch BEFORE Vn_PostAction so sample 0 starts click-free."""
        hi = bank["hi"]
        idx = bank["indexByDigest"][item["digest"]]
        vol_set = float(volume_db if initial_db is None else initial_db)
        with self.engine.lock:
            self._check_worker()
            em = self._borrow_emitter()
            pipe = self.engine.pipe
            if pipe is None:
                raise RuntimeError("Harken 引擎已断开。")
            pipe.command(32, struct.pack("<Q", em) + _obj_wire(hi, 1) + struct.pack("<f", clamp(vol_set, -96.0, 24.0)))
            pipe.command(32, struct.pack("<Q", em) + _obj_wire(hi, 2) + struct.pack("<f", clamp(pitch_cents, -2400.0, 2400.0)))
            firing_bytes = bytes(pipe.command(95, _obj_wire(hi, 1000 + idx) + struct.pack("<QQ", em, 0)))
            self.firings.add(firing_bytes)
        fid = struct.unpack("<Q", firing_bytes)[0]
        return firing_bytes, fid, em

    def _set_emitter_volume(self, bank: dict, em: int, volume_db: float):
        hi = bank["hi"]
        with self.engine.lock:
            if self._worker_pipe_changed():
                return
            pipe = self.engine.pipe
            if pipe is not None:
                with suppress(Exception):
                    pipe.command(32, struct.pack("<Q", em) + _obj_wire(hi, 1) + struct.pack("<f", clamp(volume_db, -96.0, 24.0)))

    def _query_firing_done(self, firing_bytes: bytes) -> bool:
        with self.engine.lock:
            pipe = self.engine.pipe
            if pipe is None or self._worker_pipe_changed():
                return True
            try:
                info = pipe.command(97, firing_bytes)
                state = struct.unpack_from("<I", info, 4)[0]
                return state == 2
            except Exception:
                return True

    def _release_firing(self, firing_bytes: bytes, em: int | None = None, *, stop_fade_ms: int | None = None):
        with self.engine.lock:
            if self._worker_pipe_changed():
                return
            pipe = self.engine.pipe
            if pipe is not None:
                if stop_fade_ms is not None:
                    with suppress(Exception):
                        pipe.command(96, firing_bytes + struct.pack("<I", max(0, int(stop_fade_ms))))
                with suppress(Exception):
                    pipe.command(99, firing_bytes)
            self.firings.discard(firing_bytes)
            if em is not None:
                self._return_emitter(em)

    def _record_trigger(self, fid: int, item: dict, volume_db: float, pitch_cents: float,
                        eff_dur_sec: float, mode_label: str, *, sticky: bool = False):
        now = time.monotonic()
        with self.lock:
            self.play_counts[item["id"]] = self.play_counts.get(item["id"], 0) + 1
            self.active_voices[fid] = {
                "itemId": item["id"],
                "name": item["name"],
                "volumeDb": round(volume_db, 2),
                "pitchCents": round(pitch_cents, 1),
                "expiresAt": now + max(0.08, eff_dur_sec),
                "sticky": sticky,
            }
            self.history.append({
                "seq": len(self.history) + 1,
                "itemId": item["id"],
                "name": item["name"],
                "volumeDb": round(volume_db, 2),
                "pitchCents": round(pitch_cents, 1),
                "durationMs": round(eff_dur_sec * 1000.0, 1),
                "mode": mode_label,
                "ts": round(time.time(), 3),
            })
            if len(self.history) > 80:
                self.history = self.history[-80:]

    def _clear_voice_record(self, fid: int):
        with self.lock:
            if not self._worker_pipe_changed():
                self.active_voices.pop(fid, None)

    # --- Public Playback Controls ---

    def _start_worker(self, owner, cancel, action, *args):
        def run():
            try:
                action(*args)
            finally:
                with self.lock:
                    self.workers.pop(threading.current_thread(), None)

        worker = threading.Thread(target=run, daemon=True, name="Random container playback")
        with self.lock:
            self.workers[worker] = (owner, cancel, self.engine.pipe)
            worker.start()

    def cancel_workers(self, owner):
        """Let each worker fade its own firings without stopping other tools on the shared Host."""
        with self.lock:
            pending = []
            for worker, (registered, cancel, _) in self.workers.items():
                if registered is owner:
                    cancel.set()
                    pending.append(worker)
                    if cancel is self.stop_event:
                        self.playing = False
            return pending

    def _track_single(self, owner, firing, fid, emitter, duration):
        cancel = threading.Event()
        pipe = self.engine.pipe

        def cleanup():
            deadline = time.monotonic() + duration + 2
            try:
                while time.monotonic() < deadline:
                    with self.lock:
                        if pipe is not self.engine.pipe or self._query_firing_done(firing):
                            return
                    if cancel.wait(.04):
                        return
            finally:
                with self.lock:
                    if self.engine.pipe is pipe:
                        self._release_firing(firing, emitter, stop_fade_ms=20 if cancel.is_set() else None)
                        self._clear_voice_record(fid)

        self._start_worker(owner, cancel, cleanup)

    def preview_item(self, owner, item_id: str) -> dict:
        """Audition a single item directly through Harken Host."""
        with self.lock:
            item = next((i for i in self.items if i["id"] == item_id), None)
            if item is None:
                raise ValueError("找不到该音源条目。")
            cfg = dict(self.config)
        bank = self._ensure_bank_loaded(owner)
        vol = float(cfg["volumeDb"])
        cents = float(cfg["pitchCents"])
        ratio = 2.0 ** (cents / 1200.0)
        eff_dur = (item["durationMs"] / 1000.0) / ratio
        firing_bytes, fid, em = self._fire_sound(bank, item, vol, cents)
        self._record_trigger(fid, item, vol, cents, eff_dur, "solo")

        self._track_single(owner, firing_bytes, fid, em, eff_dur)
        return self.snapshot()

    def play(self, owner) -> dict:
        """Start playback: Step triggers one sound; Continuous starts the Wwise transition scheduler."""
        with self.lock:
            if not self.items:
                raise ValueError("容器为空，请先导入本地音频或 Nuendo 中选中的声音。")
            if not any(i["enabled"] and i["weight"] > 0 for i in self.items):
                raise ValueError("至少需要启用一条权重大于 0 的音源。")
            cfg = dict(self.config)

        if cfg["playMode"] == "step":
            return self._play_step(owner)
        return self._play_continuous(owner)

    def _play_step(self, owner) -> dict:
        bank = self._ensure_bank_loaded(owner)
        with self.lock:
            cfg = dict(self.config)
            items = list(self.items)
            self.selector.begin_playback(items, cfg)
            item = self.selector.next_item(items, cfg, continuous=False)
            if item is None:
                raise ValueError("没有可播放的启用音源。")
            vol, cents, ratio = sample_volume_pitch(cfg, self.selector.rng)
        eff_dur = (item["durationMs"] / 1000.0) / ratio
        firing_bytes, fid, em = self._fire_sound(bank, item, vol, cents)
        self._record_trigger(fid, item, vol, cents, eff_dur, "step")

        self._track_single(owner, firing_bytes, fid, em, eff_dur)
        return self.snapshot()

    def _play_continuous(self, owner) -> dict:
        with self.lock:
            self.engine.check_world_change("random")
            self._stop_locked(fade_ms=15)
            self.session_id += 1
            sid = self.session_id
            self.stop_event = threading.Event()
            stop_evt = self.stop_event
            self.playing = True
            self.last_error = ""
            cfg = dict(self.config)
            self.selector.begin_playback(list(self.items), cfg)

        try:
            if cfg["transitionMode"] == "sample_accurate":
                self._ensure_host_ready(owner)
            else:
                self._ensure_bank_loaded(owner)
            self._start_worker(owner, stop_evt, self._run_continuous_loop, owner, sid, stop_evt)
        except Exception:
            with self.lock:
                if self.session_id == sid:
                    self.playing = False
                    stop_evt.set()
            raise
        return self.snapshot()

    def stop(self, fade_ms: int = 20) -> dict:
        with self.lock:
            self._stop_locked(fade_ms=fade_ms)
        return self.snapshot()

    def _stop_locked(self, fade_ms: int = 20):
        self.session_id += 1
        self.stop_event.set()
        self.playing = False
        self.active_voices.clear()
        if self.engine.pipe is not None:
            fade = struct.pack("<I", max(0, int(fade_ms)))
            for firing in self.firings:
                with suppress(OSError, RuntimeError):
                    self.engine.pipe.command(96, firing + fade)

    # --- Continuous Scheduler Implementations ---

    def _run_continuous_loop(self, owner, sid: int, stop_evt: threading.Event):
        try:
            while not stop_evt.is_set():
                with self.lock:
                    if self.session_id != sid:
                        return
                    mode = self.config["transitionMode"]
                if mode == "sample_accurate":
                    res = self._loop_sample_accurate(owner, sid, stop_evt)
                elif mode == "trigger_rate":
                    res = self._loop_trigger_rate(owner, sid, stop_evt)
                elif mode in ("crossfade_amp", "crossfade_power"):
                    res = self._loop_crossfade(owner, sid, stop_evt)
                else:
                    res = self._loop_sequential(owner, sid, stop_evt)
                if res != "switch":
                    return
        except Exception as exc:
            if not stop_evt.is_set():
                logging.exception("Random container continuous loop error")
                with self.lock:
                    if self.session_id == sid:
                        self.last_error = str(exc)
        finally:
            with self.lock:
                if self.session_id == sid:
                    self.playing = False
                    self.active_voices.clear()

    def _wait_firing_or_stop(self, firing_bytes: bytes, stop_evt: threading.Event, max_sec: float) -> bool:
        deadline = time.monotonic() + max_sec + 2.5
        while not stop_evt.is_set() and time.monotonic() < deadline:
            if self._query_firing_done(firing_bytes):
                return True
            stop_evt.wait(0.02)
        return not stop_evt.is_set()

    def _loop_sequential(self, owner, sid: int, stop_evt: threading.Event):
        """Wwise AkSequenceNormalHelper (disabled) & AkSequenceDelayHelper (delay)."""
        while not stop_evt.is_set():
            with self.lock:
                if self.session_id != sid:
                    return
                cfg = dict(self.config)
                items = list(self.items)
                item = self.selector.next_item(items, cfg, continuous=True)
                if item is None:
                    return
                vol, cents, ratio = sample_volume_pitch(cfg, self.selector.rng)
                mode = cfg["transitionMode"]
            bank = self._ensure_bank_loaded(owner)
            eff_dur = (item["durationMs"] / 1000.0) / ratio
            firing_bytes, fid, em = self._fire_sound(bank, item, vol, cents)
            self._record_trigger(fid, item, vol, cents, eff_dur, mode)
            try:
                completed = self._wait_firing_or_stop(firing_bytes, stop_evt, eff_dur)
            finally:
                self._release_firing(firing_bytes, em, stop_fade_ms=20 if stop_evt.is_set() else None)
                self._clear_voice_record(fid)
            if not completed or stop_evt.is_set():
                return
            with self.lock:
                cfg_now = dict(self.config)
                mode_now = cfg_now["transitionMode"]
            if mode_now not in ("disabled", "delay"):
                return "switch"
            if mode_now == "delay":
                delay_s = sample_transition_ms(cfg_now, self.selector.rng) / 1000.0
                if delay_s > 0.0 and stop_evt.wait(delay_s):
                    return

    def _loop_trigger_rate(self, owner, sid: int, stop_evt: threading.Event):
        """Wwise AkSequenceTriggerHelper: periodic overlapping triggers without waiting for previous voices."""
        active_firings: list[tuple[bytes, int, int, float]] = []
        try:
            while not stop_evt.is_set():
                now = time.monotonic()
                still_live = []
                for fb, fid, em, exp in active_firings:
                    if now >= exp and self._query_firing_done(fb):
                        self._release_firing(fb, em)
                        self._clear_voice_record(fid)
                    else:
                        still_live.append((fb, fid, em, exp))
                active_firings = still_live

                with self.lock:
                    if self.session_id != sid:
                        return
                    cfg = dict(self.config)
                    if cfg["transitionMode"] != "trigger_rate":
                        return "switch"
                    items = list(self.items)
                    item = self.selector.next_item(items, cfg, continuous=True)
                    if item is None:
                        break
                    vol, cents, ratio = sample_volume_pitch(cfg, self.selector.rng)
                    interval_s = max(0.015, sample_transition_ms(cfg, self.selector.rng) / 1000.0)

                bank = self._ensure_bank_loaded(owner)
                eff_dur = (item["durationMs"] / 1000.0) / ratio
                fb, fid, em = self._fire_sound(bank, item, vol, cents)
                self._record_trigger(fid, item, vol, cents, eff_dur, "trigger_rate")
                active_firings.append((fb, fid, em, time.monotonic() + eff_dur))

                if stop_evt.wait(interval_s):
                    return

            while active_firings and not stop_evt.is_set():
                still_live = []
                for fb, fid, em, exp in active_firings:
                    if self._query_firing_done(fb):
                        self._release_firing(fb, em)
                        self._clear_voice_record(fid)
                    else:
                        still_live.append((fb, fid, em, exp))
                active_firings = still_live
                if active_firings:
                    stop_evt.wait(0.03)
        finally:
            for fb, fid, em, _ in active_firings:
                self._release_firing(fb, em, stop_fade_ms=20 if stop_evt.is_set() else None)
                self._clear_voice_record(fid)

    def _loop_crossfade(self, owner, sid: int, stop_evt: threading.Event):
        """Wwise AkSequenceXfadeHelper: Amp (S-Curve) and Power (Equal Power Sine/Cosine) crossfade."""
        current = None
        try:
            while not stop_evt.is_set():
                if current is None:
                    with self.lock:
                        if self.session_id != sid:
                            return
                        cfg = dict(self.config)
                        item = self.selector.next_item(list(self.items), cfg, continuous=True)
                        if item is None:
                            return
                        vol, cents, ratio = sample_volume_pitch(cfg, self.selector.rng)
                        mode = cfg["transitionMode"]
                    bank = self._ensure_bank_loaded(owner)
                    eff_dur = (item["durationMs"] / 1000.0) / ratio
                    fb, fid, em = self._fire_sound(bank, item, vol, cents)
                    started_at = time.monotonic()
                    self._record_trigger(fid, item, vol, cents, eff_dur, mode)
                    current = (fb, fid, em, item, vol, eff_dur, started_at, bank)

                with self.lock:
                    if self.session_id != sid:
                        return
                    cfg = dict(self.config)
                    if cfg["transitionMode"] not in ("crossfade_amp", "crossfade_power"):
                        return "switch"
                    next_item = self.selector.next_item(list(self.items), cfg, continuous=True)
                    if next_item is not None:
                        next_vol, next_cents, next_ratio = sample_volume_pitch(cfg, self.selector.rng)
                        xfade_s = sample_transition_ms(cfg, self.selector.rng) / 1000.0
                        mode = cfg["transitionMode"]
                    else:
                        next_vol = next_cents = 0.0
                        next_ratio = 1.0
                        xfade_s = 0.0
                        mode = cfg["transitionMode"]

                fb_a, fid_a, em_a, item_a, vol_a, dur_a, start_a, bank_a = current
                if next_item is None:
                    self._wait_firing_or_stop(fb_a, stop_evt, max(0.0, dur_a - (time.monotonic() - start_a)))
                    self._release_firing(fb_a, em_a, stop_fade_ms=20 if stop_evt.is_set() else None)
                    self._clear_voice_record(fid_a)
                    current = None
                    return

                dur_b = (next_item["durationMs"] / 1000.0) / next_ratio
                elapsed_a = time.monotonic() - start_a
                rem_a = max(0.0, dur_a - elapsed_a)
                eff_xfade = min(xfade_s, rem_a, dur_b)
                wait_before_xfade = max(0.0, rem_a - eff_xfade)
                if wait_before_xfade > 0.0 and stop_evt.wait(wait_before_xfade):
                    return

                bank_b = self._ensure_bank_loaded(owner)
                if eff_xfade >= 0.015:
                    fb_b, fid_b, em_b = self._fire_sound(bank_b, next_item, next_vol, next_cents, initial_db=-96.0)
                    start_b = time.monotonic()
                    self._record_trigger(fid_b, next_item, next_vol, next_cents, dur_b, mode)

                    steps = max(2, int(round(eff_xfade / 0.015)))
                    step_dt = eff_xfade / steps
                    for step in range(1, steps + 1):
                        if stop_evt.is_set():
                            self._release_firing(fb_b, em_b, stop_fade_ms=20)
                            self._clear_voice_record(fid_b)
                            return
                        u = step / steps
                        g_out, g_in = crossfade_gains(u, mode)
                        db_a = vol_a + gain_to_db(g_out)
                        db_b = next_vol + gain_to_db(g_in)
                        self._set_emitter_volume(bank_a, em_a, db_a)
                        self._set_emitter_volume(bank_b, em_b, db_b)
                        if stop_evt.wait(step_dt):
                            self._release_firing(fb_b, em_b, stop_fade_ms=20)
                            self._clear_voice_record(fid_b)
                            return
                    self._set_emitter_volume(bank_b, em_b, next_vol)
                    self._release_firing(fb_a, em_a, stop_fade_ms=10)
                    self._clear_voice_record(fid_a)
                else:
                    self._release_firing(fb_a, em_a, stop_fade_ms=0)
                    self._clear_voice_record(fid_a)
                    fb_b, fid_b, em_b = self._fire_sound(bank_b, next_item, next_vol, next_cents)
                    start_b = time.monotonic()
                    self._record_trigger(fid_b, next_item, next_vol, next_cents, dur_b, mode)

                current = (fb_b, fid_b, em_b, next_item, next_vol, dur_b, start_b, bank_b)
        finally:
            if current is not None:
                fb_a, fid_a, em_a = current[0], current[1], current[2]
                self._release_firing(fb_a, em_a, stop_fade_ms=20 if stop_evt.is_set() else None)
                self._clear_voice_record(fid_a)

    def _loop_sample_accurate(self, owner, sid: int, stop_evt: threading.Event):
        """Wwise AkSequenceStitchHelper: 0-sample-gap butt-spliced chunks played through Harken Host."""
        while not stop_evt.is_set():
            picks: list[dict] = []
            approx_sec = 0.0
            with self.lock:
                if self.session_id != sid:
                    return
                cfg = dict(self.config)
                items = list(self.items)
                max_picks = 24 if (cfg["loopEnabled"] and cfg["loopInfinite"]) else 128
                while len(picks) < max_picks and approx_sec < 20.0:
                    item = self.selector.next_item(items, cfg, continuous=True)
                    if item is None:
                        break
                    vol, cents, ratio = sample_volume_pitch(cfg, self.selector.rng)
                    eff = (item["durationMs"] / 1000.0) / ratio
                    picks.append({
                        "item": item,
                        "volumeDb": vol,
                        "pitchCents": cents,
                        "pitchRatio": ratio,
                        "effDurSec": eff,
                    })
                    approx_sec += eff
            if not picks:
                return

            pipe, host_path = self._ensure_host_ready(owner)
            bundle, action_wire, total_sec, timeline = compile_stitched_bundle(picks, host_path)
            if stop_evt.is_set():
                return

            with self.engine.lock:
                self._check_worker()
                if self.engine.pipe is not pipe:
                    return
                if self.engine.world != bundle:
                    self.engine.check_world_change("random")
                if bundle not in self.engine.packs:
                    self.engine.packs[bundle] = load_pack(pipe, bundle.with_suffix(".pack"))
                for old_bank in list(self._registered_banks.values()):
                    self._detach_and_unregister_bank(pipe, old_bank)
                pipe.command(94, path_arg(bundle.with_suffix(".vnworld")))
                self.engine.world = bundle
                self._bound_bank = None
                if self.engine.emitter is None:
                    self.engine.emitter = struct.unpack("<Q", pipe.command(27))[0]
                firing_bytes = bytes(pipe.command(95, action_wire + struct.pack("<QQ", self.engine.emitter, 0)))
                self.firings.add(firing_bytes)

            fid = struct.unpack("<Q", firing_bytes)[0]
            t0 = time.monotonic()
            next_idx = 0
            try:
                while not stop_evt.is_set():
                    elapsed = time.monotonic() - t0
                    while next_idx < len(timeline) and elapsed >= timeline[next_idx]["startSec"]:
                        seg = timeline[next_idx]
                        p = picks[next_idx]
                        self._clear_voice_record(fid)
                        self._record_trigger(fid, p["item"], p["volumeDb"], p["pitchCents"],
                                             seg["endSec"] - seg["startSec"], "sample_accurate", sticky=True)
                        next_idx += 1
                    if elapsed >= total_sec and self._query_firing_done(firing_bytes):
                        break
                    if stop_evt.wait(0.02):
                        break
            finally:
                self._release_firing(firing_bytes, stop_fade_ms=20 if stop_evt.is_set() else None)
                self._clear_voice_record(fid)
