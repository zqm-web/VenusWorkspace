"""Web commands for the random container page."""
from .playback import RandomContainerController


class RandomContainerAPI:
    def __init__(self, engine):
        self.controller = RandomContainerController(engine)
        engine.on_stop_callbacks.append(self.controller.on_host_stopped)

    def call(self, owner, op, args):
        rc = self.controller
        if op == "status":
            return rc.snapshot()
        if op == "importNuendo":
            return rc.import_from_nuendo(mode=args.get("mode", "replace"))
        if op == "importFiles":
            return rc.import_local_wavs(paths=args.get("paths"), mode=args.get("mode", "append"))
        if op == "updateConfig":
            return rc.update_config(args.get("config") or {})
        if op == "updateItem":
            return rc.update_item(args["id"], args.get("patch") or {})
        if op == "removeItem":
            return rc.remove_item(args["id"])
        if op == "clearItems":
            return rc.clear_items()
        if op == "resetHistory":
            return rc.reset_history()
        if op == "previewItem":
            return rc.preview_item(owner, args["id"])
        if op == "play":
            return rc.play(owner)
        if op == "stop":
            return rc.stop(fade_ms=int(args.get("fadeMs", 20)))
        raise ValueError(f"不支持的随机容器操作：{op}")
