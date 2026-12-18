"""XY pad gestures and Harken playback, scoped to each workbench connection."""
from dataclasses import asdict, dataclass, field, replace
import json
import logging
import math
import random
import struct
import threading
import time

from harken.bindings import attach_desc, binding_desc
from harken.host_wire import load_pack, path_arg
from settings import save_json
from .media import (RATE, STORE_DIR, Bank, Source, build_bank, motor, object_id,
                    pick_source, read_nuendo_selection, read_source)
from .native import RELEASE_FLOOR_DB, binding_plan, contribution, coordinate
from .parameters import (DEFAULTS, DEFAULT_RELEASE_MS, DESIGNER_PRESETS, MAX_ACTIVE_TARGETS,
                         NATIVE_RELEASE_MS, TARGETS, active_targets, get_bindings,
                         get_quadrants, parameters, release_time, snapshot)

PRESET_FILE = STORE_DIR / "preset.json"


def _load_saved_preset():
    if not PRESET_FILE.is_file():
        return None
    try:
        raw = json.loads(PRESET_FILE.read_text(encoding="utf-8"))
        bindings = get_bindings(raw.get("bindings", []))
        quadrants = get_quadrants(raw.get("quadrants", {}))
        rel = release_time(raw.get("releaseMs", DEFAULT_RELEASE_MS))
        if len(active_targets(bindings, quadrants, rel)) > MAX_ACTIVE_TARGETS:
            return None
        return bindings, quadrants, rel
    except Exception:
        return None


def _persist_preset(bindings, quadrants, release_ms):
    STORE_DIR.mkdir(parents=True, exist_ok=True)
    save_json(PRESET_FILE, {
        "bindings": [asdict(b) for b in bindings],
        "quadrants": {k: [asdict(b) for b in rows] for k, rows in quadrants.items()},
        "releaseMs": release_ms,
    })


@dataclass
class Session:
    source: Source = field(default_factory=motor)
    regions: tuple = field(default_factory=lambda: ((0, len(motor().pcm)),))
    mode: str = "loop"
    bindings: tuple = DEFAULTS
    quadrants: dict = field(default_factory=lambda: get_quadrants({}))
    release_ms: int = DEFAULT_RELEASE_MS
    settings_configured: bool = False
    bank: Bank | None = None
    host: str | None = None
    last: int | None = None
    gesture: str | None = None

    @classmethod
    def create(cls):
        saved = _load_saved_preset()
        if saved:
            bindings, quadrants, rel = saved
            return cls(bindings=bindings, quadrants=quadrants, release_ms=rel, settings_configured=True)
        return cls()

    def snapshot(self):
        frames = len(self.source.pcm)
        return dict(source=dict(name=self.source.name, rate=RATE, frames=frames,
                                channels=int(self.source.pcm.shape[1]),
                                duration=frames / RATE, peaks=self.source.peaks),
                    regions=[dict(start=a, end=b) for a, b in self.regions], mode=self.mode,
                    settingsConfigured=self.settings_configured,
                    **snapshot(self.bindings, self.quadrants, self.release_ms))

    def values(self, args):
        return parameters(self.bindings, self.quadrants, args, stereo=self.source.pcm.shape[1] == 2)


@dataclass
class Note:
    owner: object
    gesture: str
    firing: bytes
    emitter: bytes
    namespace: int
    pack: object
    world: object
    pipe: object
    region: int
    looping: bool
    values: tuple = ()
    stopping: bool = False
    release_until: float = 0
    release_seconds: float = 0
    gain_db: float | None = None


def get_regions(rows, frames):
    if not isinstance(rows, list) or len(rows) > 16:
        raise ValueError("最多可设置 16 个选区。")
    result = []
    for row in rows:
        a, b = row["start"], row["end"]
        if not (type(a) is int and type(b) is int and 0 <= a < b <= frames and b - a >= min(480, frames)):
            raise ValueError("选区须位于素材内，长度至少 10 毫秒。")
        result.append((a, b))
    return tuple(result or [(0, frames)])


class XYPerformanceAPI:
    def __init__(self, engine):
        self.engine = engine
        self.sessions = {}
        self.notes = []
        self.registered = None  # (world_path, pack_path, ns, attached_set, bound_tuple)
        self.reaping = False
        self.retired_packs = set()
        engine.on_stop_callbacks.append(self._host_stopped)
        engine.world_guards["xy"] = self._needs_world, "XY 正在演奏，请松手后重试。"

    def _needs_world(self):
        return any(note.release_until or (not note.stopping and
                   getattr(self.sessions.get(note.owner), "gesture", None) == note.gesture) for note in self.notes)

    def _host_stopped(self):
        self.notes.clear()
        self.retired_packs.clear()
        self.registered = None
        for session in self.sessions.values():
            session.gesture = None

    def release(self, owner):
        with self.engine.lock:
            self._cancel(owner, None)
            self.sessions.pop(owner, None)

    def _stop_note(self, note, fade_ms=18):
        if note.pipe is not self.engine.pipe or (note.stopping and not note.release_until):
            return
        try:
            if fade_ms > NATIVE_RELEASE_MS and note.gain_db is not None:
                # Preserve the active firing until its per-emitter fade completes.
                note.release_seconds = fade_ms / 1000
                note.release_until = time.monotonic() + note.release_seconds
            else:
                note.pipe.command(96, note.firing + struct.pack("<I", fade_ms))
                note.release_until = 0
            note.stopping = True
        except (OSError, RuntimeError):
            logging.debug("XY firing already ended", exc_info=True)

    def _cancel(self, owner, gesture):
        for note in self.notes:
            if note.owner is owner and (gesture is None or note.gesture == gesture):
                self._stop_note(note)
        session = self.sessions.get(owner)
        if session and (gesture is None or gesture == session.gesture):
            session.gesture = None

    def _ensure_reaper(self):
        if self.reaping:
            return
        self.reaping = True
        threading.Thread(target=self._reap, daemon=True, name="XY note cleanup").start()

    def _fade(self, note):
        seconds = note.release_until - time.monotonic()
        if seconds * 1000 <= NATIVE_RELEASE_MS / 2:
            self._stop_note(note, max(1, round(seconds * 1000)))
            return
        target = TARGETS["gain"]
        remaining = seconds / note.release_seconds
        db = max(RELEASE_FLOOR_DB, note.gain_db + 20 * math.log10(remaining))
        value = coordinate(target, db)
        row = struct.pack("<QQfI", note.namespace, target.wire + 1, value, 0)
        desc = struct.pack("<IIIIIQI", 24, 24, 1, 0, 0, 0, len(row))
        note.pipe.command(193, note.emitter + desc + row)

    def _reap(self):
        while True:
            time.sleep(.02)
            with self.engine.lock:
                for note in list(self.notes):
                    if self.engine.pipe is note.pipe:
                        try:
                            if note.release_until:
                                try:
                                    self._fade(note)
                                except (RuntimeError, OSError):
                                    self._stop_note(note, 0)
                                if note.release_until:
                                    continue
                            state = struct.unpack_from("<I", note.pipe.command(97, note.firing), 4)[0]
                            if state != 2:
                                continue
                            note.pipe.command(99, note.firing)
                        except (OSError, RuntimeError):
                            logging.debug("XY firing no longer available", exc_info=True)
                        try:
                            note.pipe.command(28, note.emitter)
                        except (OSError, RuntimeError):
                            logging.debug("XY emitter no longer available", exc_info=True)
                    self.notes.remove(note)
                self._unload_retired()
                if not self.notes:
                    self.reaping = False
                    return

    def _unregister(self):
        if self.registered is None:
            return
        _, _, ns, attached, bound = self.registered
        self.registered = None
        pipe = self.engine.pipe
        for key in bound:
            target = TARGETS[key]
            bid = object_id(ns, 500 + target.wire).bytes
            for i in attached:
                try:
                    pipe.command(65, bid + attach_desc(ns, 100 + i))
                except RuntimeError:
                    pass
            try:
                pipe.command(62, bid)
            except RuntimeError:
                pass

    def _unload_retired(self):
        active_pack = self.registered[1] if self.registered else None
        for pack_path in list(self.retired_packs):
            if pack_path == active_pack or any(note.pack == pack_path for note in self.notes):
                continue
            handle = self.engine.packs.get(pack_path)
            if handle is not None:
                try:
                    self.engine.pipe.command(20, handle)
                except RuntimeError:
                    continue
                del self.engine.packs[pack_path]
            self.retired_packs.discard(pack_path)

    def _mount(self, session):
        bank = session.bank
        pipe = self.engine.pipe
        bound = binding_plan(session.bindings, session.quadrants, session.release_ms)
        if (self.registered and self.registered[0] == bank.world
                and self.engine.world == bank.world and self.registered[4] == bound):
            return
        if self.engine.world != bank.world:
            self.engine.check_world_change("xy")
        old_pack = self.registered[1] if self.registered else None
        self._unregister()
        if bank.pack not in self.engine.packs:
            self.engine.packs[bank.pack] = load_pack(pipe, bank.pack)
        if self.engine.world != bank.world:
            pipe.command(94, path_arg(bank.world))
            self.engine.world = bank.world
        self.retired_packs.discard(bank.pack)
        if old_pack and old_pack != bank.pack:
            self.retired_packs.add(old_pack)
        self._unload_retired()
        self.registered = (bank.world, bank.pack, bank.namespace, set(), bound)
        try:
            for key in bound:
                target = TARGETS[key]
                wire = target.wire
                bid = object_id(bank.namespace, 500 + wire).bytes
                lower = RELEASE_FLOOR_DB if key == "gain" else target.lo
                desc = binding_desc(bank.namespace, wire + 1, wire,
                                    coordinate(target, lower), contribution(target, lower),
                                    coordinate(target, target.hi), contribution(target, target.hi),
                                    0 if wire in (4, 5) else 12, endpoint_handles=(wire == 0))
                pipe.command(61, bid + desc)
            if len(session.regions) == 1:
                self._arm_sound(int(session.mode == "single"))
        except Exception:
            self._unregister()
            raise

    def _arm_sound(self, index):
        world_path, _, ns, attached, bound = self.registered
        if index in attached:
            return
        pipe = self.engine.pipe
        if len(attached) >= 4:
            in_use = {2 * n.region + int(not n.looping) for n in self.notes if n.world == world_path}
            for old in sorted(attached - in_use):
                for key in bound:
                    bid = object_id(ns, 500 + TARGETS[key].wire).bytes
                    pipe.command(65, bid + attach_desc(ns, 100 + old))
                attached.remove(old)
        installed = []
        try:
            for key in bound:
                bid = object_id(ns, 500 + TARGETS[key].wire).bytes
                pipe.command(64, bid + attach_desc(ns, 100 + index))
                installed.append(bid)
        except Exception:
            for bid in installed:
                pipe.command(65, bid + attach_desc(ns, 100 + index))
            raise
        attached.add(index)

    @staticmethod
    def _write_values(pipe, em, ns, bound, values, previous):
        current = tuple(coordinate(TARGETS[key], values[key]) for key in bound)
        if current != previous:
            # The public Variable batch admits up to eight rows per call.
            changed = [(TARGETS[key].wire + 1, current[i]) for i, key in enumerate(bound)
                       if not previous or previous[i] != current[i]]
            if changed:
                rows = b"".join(struct.pack("<QQfI", ns, idx, value, 0) for idx, value in changed)
                desc = struct.pack("<IIIIIQI", 24, 24, len(changed), 0, 0, 0, len(rows))
                pipe.command(193, em + desc + rows)
        return current

    @staticmethod
    def _result(note, values):
        return dict(active=True, region=note.region, firing=str(int.from_bytes(note.firing, "little")), **values)

    def _begin(self, owner, session, args):
        values = session.values(args)
        gesture = args.get("gestureId")
        if not isinstance(gesture, str) or not 0 < len(gesture) <= 96:
            raise ValueError("演奏编号无效。")
        if self.engine.pipe is None or owner not in self.engine.leases:
            self.engine.run(owner, {"action": "acquire"})
        host = self.engine.live["path"]
        bound = binding_plan(session.bindings, session.quadrants, session.release_ms)
        if session.bank is None or session.host != host:
            session.bank = build_bank(session.source, session.regions, host, bound)
            session.host = host
        if any(n.owner is not owner and (not n.stopping or n.release_until) and
               n.world != session.bank.world for n in self.notes):
            raise ValueError("另一窗口正在使用其他素材或参数组，请在它结束演奏后重试。")
        if session.gesture:
            self._cancel(owner, session.gesture)
        self._mount(session)
        pool = list(range(len(session.regions)))
        if len(pool) > 1 and session.last in pool:
            pool.remove(session.last)
        region = random.choice(pool)
        sound_index = 2 * region + int(session.mode == "single")
        self._arm_sound(sound_index)
        bank = session.bank
        pipe = self.engine.pipe
        em = bytes(pipe.command(27))
        try:
            current = self._write_values(pipe, em, bank.namespace, bound, values, ())
            action = 1000 + sound_index
            firing = bytes(pipe.command(95, object_id(bank.namespace, action).bytes + em + bytes(8)))
        except Exception:
            pipe.command(28, em)
            raise
        note = Note(owner, gesture, firing, em, bank.namespace, bank.pack, bank.world,
                    pipe, region, session.mode == "loop", current)
        self.notes.append(note)
        session.gesture, session.last = gesture, region
        self._ensure_reaper()
        note.gain_db = values["gain"] if "gain" in bound else None
        return self._result(note, values)

    def _configure(self, owner, session, op, args):
        source = session.source
        regions = session.regions
        if op == "import":
            path = args.get("path") or pick_source()
            if not path:
                return session.snapshot()
            source = read_source(path)
            regions = ((0, len(source.pcm)),)
        elif op == "importNuendo":
            source, regions = read_nuendo_selection()
        elif op == "demo":
            source = motor()
            regions = ((0, len(source.pcm)),)

        if "regions" in args:
            regions = get_regions(args["regions"], len(source.pcm))
        mode = args.get("mode", session.mode)
        if mode not in ("loop", "single"):
            raise ValueError("请选择循环或单次。")

        bindings, quadrants, release_ms = session.bindings, session.quadrants, session.release_ms
        reset = args.get("resetPreset") is True
        preset_id = args.get("preset")
        persist_mode = None
        if reset or preset_id == "basic":
            bindings, quadrants, release_ms = DEFAULTS, get_quadrants({}), DEFAULT_RELEASE_MS
            persist_mode = "clear"
        elif preset_id:
            if preset_id not in DESIGNER_PRESETS:
                raise ValueError("未知的演奏预设。")
            spec = DESIGNER_PRESETS[preset_id]
            bindings = get_bindings(spec["bindings"])
            quadrants = get_quadrants(spec["quadrants"])
            release_ms = release_time(spec["releaseMs"])
            persist_mode = "save"
        else:
            if "bindings" in args:
                bindings = get_bindings(args["bindings"])
            if "quadrants" in args:
                quadrants = get_quadrants(args["quadrants"])
            if "releaseMs" in args:
                release_ms = release_time(args["releaseMs"])
            if any(key in args for key in ("bindings", "quadrants", "releaseMs")):
                persist_mode = "save"

        if len(active_targets(bindings, quadrants, release_ms)) > MAX_ACTIVE_TARGETS:
            detail = "长淡出与增益绑定共用一路。" if release_ms > NATIVE_RELEASE_MS else ""
            raise ValueError(f"一套演奏参数最多使用 {MAX_ACTIVE_TARGETS} 路。{detail}请先移除或关闭一项。")

        if persist_mode == "clear":
            PRESET_FILE.unlink(missing_ok=True)
        elif persist_mode == "save":
            _persist_preset(bindings, quadrants, release_ms)

        has_settings = bool(persist_mode)
        want_acquire = op != "configure" or args.get("acquire") is True

        with self.engine.lock:
            host = self.engine.live["path"] if self.engine.live else self.engine.selected
        old_bound = binding_plan(session.bindings, session.quadrants, session.release_ms)
        new_bound = binding_plan(bindings, quadrants, release_ms)
        same_audio_and_vars = (
            session.bank is not None
            and session.host == host
            and source.digest == session.source.digest
            and regions == session.regions
            and new_bound == old_bound
        )
        bank = session.bank if same_audio_and_vars else build_bank(source, regions, host, new_bound)

        with self.engine.lock:
            if not same_audio_and_vars or mode != session.mode:
                self._cancel(owner, None)
            updated = replace(
                session,
                source=source,
                regions=regions,
                mode=mode,
                bindings=bindings,
                quadrants=quadrants,
                release_ms=release_ms,
                settings_configured=False if persist_mode == "clear" else (session.settings_configured or has_settings),
                bank=bank,
                host=host,
            )
            if bank != session.bank:
                updated.last = None
            if want_acquire and owner not in self.engine.leases:
                self.engine.run(owner, {"action": "acquire"})
            if owner in self.engine.leases and self.engine.pipe is not None:
                current = self.engine.world
                owns_world = self.registered is not None and current == self.registered[0]
                busy = any(n.owner is not owner and (not n.stopping or n.release_until) for n in self.notes)
                if current is None or current == bank.world or (owns_world and not busy):
                    self._mount(updated)
            self.sessions[owner] = updated
        return updated.snapshot()

    def call(self, owner, op, args):
        with self.engine.lock:
            if owner not in self.sessions:
                self.sessions[owner] = Session.create()
            session = self.sessions[owner]
        if op in ("prepare", "configure", "import", "importNuendo", "demo"):
            return self._configure(owner, session, op, args)
        with self.engine.lock:
            if op == "status":
                return session.snapshot()
            if op == "begin":
                return self._begin(owner, session, args)
            gesture = args.get("gestureId")
            if op == "cancel":
                self._cancel(owner, gesture)
                return dict(active=False)
            if op not in ("move", "end"):
                raise ValueError("未知的 XY 演奏操作。")
            if not gesture or session.gesture != gesture:
                return dict(active=False)
            for note in self.notes:
                if note.owner is owner and note.gesture == gesture and not note.stopping:
                    if op == "end":
                        if note.looping:
                            self._stop_note(note, session.release_ms)
                        session.gesture = None
                        return dict(active=False, releaseMs=session.release_ms if note.looping else 0)
                    if note.pipe != self.engine.pipe or note.world != self.engine.world:
                        self._stop_note(note)
                        return dict(active=False)
                    values = session.values(args)
                    bound = binding_plan(session.bindings, session.quadrants, session.release_ms)
                    note.values = self._write_values(note.pipe, note.emitter, note.namespace, bound, values, note.values)
                    note.gain_db = values["gain"] if "gain" in bound else None
                    return self._result(note, values)
            return dict(active=False)
