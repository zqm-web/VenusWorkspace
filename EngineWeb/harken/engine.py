import json
import secrets
import struct
import subprocess
from contextlib import suppress
from threading import Condition, Event, Lock, RLock

from .host_wire import Pipe, audition, load_pack, path_arg
from native import host_file
from settings import CONFIG, DEFAULT_HOST, STATE, save_json


class Engine:
    def __init__(self):
        self.lock = RLock()
        self.device_tick = Condition(self.lock)
        self.preview_lock = Lock()
        self.preview_stops = {}
        self.leases = set()
        self.process = self.pipe = self.live = self.emitter = None
        self.packs = {}
        self.world = None
        self.world_guards = {}
        self.on_stop_callbacks = []
        self.selected = DEFAULT_HOST
        if CONFIG.is_file():
            self.selected = json.loads(CONFIG.read_text(encoding="utf-8"))["host"]

    def status(self, owner):
        with self.lock:
            if self.process and self.process.poll() is not None:
                self.stop()
            try:
                selected = host_file(self.selected)
            except ValueError as exc:
                selected = dict(path=self.selected, error=str(exc))
            return dict(active=self.live, selected=selected, users=len(self.leases), mine=owner in self.leases)

    def stop(self):
        if self.pipe:
            with suppress(OSError):
                self.pipe.close()
        self.pipe = None
        if self.process and self.process.poll() is None:
            self.process.terminate()
            self.process.wait(timeout=5)
        self.process = self.emitter = self.live = None
        self.packs.clear()
        self.world = None
        self.leases.clear()
        for stop in self.preview_stops.values():
            stop.set()
        self.preview_stops.clear()
        for cb in list(self.on_stop_callbacks):
            with suppress(Exception):
                cb()

    def release(self, owner):
        with self.lock:
            stop = self.preview_stops.pop(owner, None)
            if stop:
                stop.set()
            self.leases.discard(owner)
            if not self.leases:
                self.stop()

    def run(self, owner, request):
        with self.lock:
            self.status(owner)
            action = request["action"]
            if action == "select":
                selected = host_file(request["path"])
                save_json(CONFIG, dict(host=selected["path"]))
                self.selected = selected["path"]
            elif action == "acquire":
                if self.process is None:
                    self.start()
                self.leases.add(owner)
            elif action == "release":
                self.release(owner)
            elif action != "status":
                raise ValueError("不支持的操作。")
            return dict(state=self.status(owner), audition=None)

    def check_world_change(self, source):
        for feature, (in_use, message) in self.world_guards.items():
            if feature != source and in_use():
                raise ValueError(message)

    def play_bundle(self, owner, prepare, cancelled=None):
        if cancelled is None:
            return self._play_locked(owner, prepare)
        with self.lock:
            if owner not in self.leases:
                raise ValueError("请先接入引擎。")
            stop = self.preview_stops.setdefault(owner, Event())

        def stopped():
            return stop.is_set() or cancelled()

        while not self.preview_lock.acquire(timeout=.1):
            if stopped():
                raise InterruptedError("试听已停止。")
        try:
            with self.lock:
                if stopped() or owner not in self.leases:
                    raise InterruptedError("试听已停止。")
                host_path = self.live["path"]
            bundle = prepare(host_path)
            return self._play_locked(owner, lambda _: bundle, stopped)
        finally:
            self.preview_lock.release()

    def _play_locked(self, owner, prepare, cancelled=None):
        with self.lock:
            self.status(owner)
            if cancelled and cancelled():
                raise InterruptedError("试听已停止。")
            if owner not in self.leases:
                raise ValueError("请先接入引擎。")
            bundle, action_id, duration = prepare(self.live["path"])
            if cancelled and cancelled():
                raise InterruptedError("试听已停止。")
            if self.world != bundle:
                self.check_world_change("preview")
            if bundle not in self.packs:
                self.packs[bundle] = load_pack(self.pipe, bundle.with_suffix(".pack"))
            if self.world != bundle:
                self.pipe.command(94, path_arg(bundle.with_suffix(".vnworld")))
                self.world = bundle
            if self.emitter is None:
                self.emitter = struct.unpack("<Q", self.pipe.command(27))[0]
            pipe = self.pipe
            if cancelled:
                detail = audition(pipe, self.emitter, action_id, duration, cancelled,
                                  self.device_tick.wait, lambda: self.pipe is pipe)
            else:
                detail = audition(pipe, self.emitter, action_id, duration)
            return dict(state=self.status(owner), audition=detail)

    def start(self):
        selected = host_file(self.selected)
        name = r"\\.\pipe\HarkenRemote.Web." + secrets.token_hex(16)
        try:
            STATE.mkdir(parents=True, exist_ok=True)
            with (STATE / "host.log").open("wb") as log:
                # The remote logic pump ticks every 10 ms. Allow it to schedule
                # layered audition work before the device reaches its deadline.
                self.process = subprocess.Popen([selected["path"], "remote-serve", "--pipe", name, "--block-frames", "1024"],
                                                creationflags=subprocess.CREATE_NO_WINDOW,
                                                stdin=subprocess.DEVNULL, stdout=log, stderr=log)
            self.pipe = Pipe(name, self.process)
            self.live = dict(**selected, **self.pipe.hello(), pid=self.process.pid)
        except Exception:
            self.stop()
            raise
