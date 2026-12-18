"""Local review host for the standalone Harken Studio Web module."""
import argparse
import base64
import json
import subprocess
import sys
import tempfile
import threading
import uuid
from contextlib import nullcontext
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
from studio_cli import CliSession, NO_WINDOW, find_cli

STATIC = HERE / "public"
DEFAULT_SETTINGS = HERE.parent / ".local" / "studio-web" / "project.json"
TYPES = {"Layer", "Container", "Sound", "Track", "Segment", "Action", "Variable", "Bus", "Attenuation", "Effect", "Conversion"}
# These commands operate on authoring data inside the active project.
EDIT_COMMANDS = set("""
create_item create_parent duplicate_items rename_item move_item delete_item
create_folder rename_folder move_folder delete_folder create_action set_item_property
set_container_property add_child_to_container remove_child_from_container reorder_container_children
create_bus rename_bus move_bus delete_bus set_bus_volume_db set_bus_pitch set_bus_properties set_send remove_send set_send_level
create_attenuation rename_attenuation delete_attenuation add_attenuation_dimension remove_attenuation_dimension
set_field_group_field set_field_group_mode clear_field_group_field_override replace_field_group_effects replace_field_group_sends
set_binding remove_binding reorder_bindings clear_bindings rebuild_field_group_local
set_action_pack_targeting create_project_platform rename_project_platform set_project_platform_base delete_project_platform
apply_project_platforms set_project_languages add_project_language remove_project_language set_default_language
set_default_conversion set_object_conversion create_conversion set_conversion_fields set_conversion_rule_range
set_build_pack_metadata_export set_build_project_data_export set_build_waveform_settings
set_pack_export_current_platform set_pack_export_selected_platforms
""".split())


def cli(*args):
    result = subprocess.run([str(find_cli()), *args, "--json"], capture_output=True, timeout=30, creationflags=NO_WINDOW)
    lines = result.stdout.decode("utf-8-sig", errors="replace").strip().splitlines()
    try:
        reply = json.loads(lines[-1]) if lines else None
        if not isinstance(reply, dict):
            raise ValueError()
    except ValueError:
        raise ValueError("Harken Studio CLI 未返回工程数据。请确认安装的 CLI 支持 --json，并检查 HARKEN_STUDIO_CLI 指定的程序。") from None
    if reply.get("status") != "ok":
        raise ValueError(reply.get("message", "Harken 命令失败"))
    return reply["result"]


@lru_cache(maxsize=1)
def command_catalog():
    return {c["command"]: c for c in cli("commands")["commands"]}


def project_file(value):
    path = Path(str(value or "").strip().strip('"'))
    if not path.is_absolute():
        raise ValueError("请输入工程文件夹或 .hsp 文件的完整路径")
    if path.is_dir():
        files = [file for file in path.glob("*.hsp") if file.is_file()]
        if len(files) != 1:
            raise ValueError("文件夹内有多个工程，请指定 .hsp 文件" if files else "文件夹内没有 .hsp 工程文件")
        path = files[0]
    if path.suffix.lower() != ".hsp" or not path.is_file():
        raise ValueError("找不到指定的 .hsp 工程文件")
    return path.resolve()


class Workspace:
    def __init__(self, project):
        self.lock = threading.RLock()
        self.log = []
        self.project = project
        self.commands = command_catalog()
        self.schemas = {}
        self.edited = False
        self.dirty = None
        self.session = CliSession(project)
        self.record("打开工程", project.stem)

    def project_state(self):
        state = self.call("get_project_state")
        if not state.get("project_loaded") or Path(state.get("project_path") or "") != self.project:
            raise ValueError("Studio 当前打开的工程已改变，请重新选择工程")
        return state

    def call(self, command, args=None):
        return self.session.call(command, args)

    def record(self, action, target):
        self.log.insert(0, dict(action=action, target=target))
        del self.log[30:]

    def schema(self, kind):
        if kind not in self.schemas:
            try:
                self.schemas[kind] = self.call("get_inspector_schema", {"schema_id":kind})["schema"]
            except RuntimeError:
                return {}
        return self.schemas[kind]

    def state(self):
        items = []
        def visit(rows, parent=""):
            for r in rows:
                key = r["runtime_stable_id"]
                items.append(dict(id=key, parent=parent, name=r["name"], type=r["type"], path=r["path"], handle=r["authoring_handle"]))
                if r.get("has_children"):
                    visit(self.call("list_items", {"parent_id":r["authoring_handle"]})["items"], key)
        visit(self.call("list_items")["items"])
        self.dirty = self.project_state()["is_dirty"]
        return dict(name=self.project.stem, path=str(self.project), items=items, dirty=self.dirty,
                    platforms=self.call("list_project_platforms")["platforms"], log=self.log,
                    undo=self.call("can_undo").get("can_undo"), redo=self.call("can_redo").get("can_redo"))

    def request(self, op, data):
        with self.lock:
            if op == "state":
                return self.state()
            if op == "info":
                info = self.call("get_item_info", {"path":data["id"]})
                info["schema"] = self.schema(info["type"])
                if info["type"] == "Action":
                    info["steps"] = self.call("get_action_definition", {"name":info["name"]}).get("steps", [])
                return info
            if op == "assets":
                return self.call("list_assets")
            if op == "import":
                name = Path(data["name"]).name
                if not name.lower().endswith(".wav"):
                    raise ValueError("请选择 WAV 文件")
                dest = self.call("get_item_info", {"path":data["id"]})
                if dest["type"] not in {"Layer","Container","Track"}:
                    raise ValueError("请选择可以放入 Sound 的位置")
                with tempfile.TemporaryDirectory() as tmp:
                    file = Path(tmp)/name
                    file.write_bytes(base64.b64decode(data["bytes"],validate=True))
                    self.call("import_audio",dict(path=str(file), pack=data["pack"],target_parent_path=data["id"]))
                self.record("导入 WAV",name)
            elif op == "edit":
                cmd = data["command"]
                if cmd not in EDIT_COMMANDS | {"save_project","undo","redo"} or cmd not in self.commands:
                    raise ValueError("当前编辑器不支持该操作")
                args = data.get("args",{})
                if not isinstance(args,dict):
                    raise ValueError("命令参数无效")
                if cmd in {"create_folder","move_folder","rename_folder","delete_folder"}:
                    for value in args.values():
                        if not isinstance(value,str) or Path(value).is_absolute() or Path(value).drive or ".." in Path(value).parts:
                            raise ValueError("请指定工程内的位置")
                self.call(cmd,args)
                self.record(data.get("label") or self.commands[cmd]["displayName"],str(args.get("name") or data.get("target") or ""))
            else:
                raise ValueError("未知操作")
            return self.state()


class ProjectSelection:
    def __init__(self, settings, initial=None):
        self.settings = settings
        self.initial = initial
        self.active = None
        self.lock = threading.RLock()
        self.idle = None
        self.generation = uuid.uuid4().hex

    def selected(self):
        if self.initial is not None:
            return self.initial
        if self.settings.exists():
            return json.loads(self.settings.read_text(encoding="utf-8-sig"))["project"]
        raise ValueError("请点「更换工程」选择 .hsp 文件或工程文件夹。首次使用可先在 Harken Studio 新建工程。")

    def can_close_idle(self):
        with self.lock:
            if not self.active or not self.active.edited or not self.active.session.background:
                return True
            if self.active.session.proc.poll() is not None:
                return True
            if self.active.dirty is None:
                try:
                    self.active.dirty = self.active.project_state()["is_dirty"]
                except Exception:
                    return False
            return not self.active.dirty

    def remember(self, path):
        self.settings.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.settings.parent,
                                         delete=False) as out:
            temp = Path(out.name)
            json.dump({"project": str(path)}, out, ensure_ascii=False)
        try:
            temp.replace(self.settings)
        finally:
            temp.unlink(missing_ok=True)
        self.initial = None

    def close(self):
        with self.lock:
            if self.idle:
                self.idle.cancel()
                self.idle = None
            if self.active:
                self.active.session.close()
                self.active = None

    def schedule_reader_release(self):
        workspace = self.active
        if not workspace or not workspace.session.background or workspace.edited:
            return

        def release():
            with self.lock:
                if self.active is workspace and self.idle is timer:
                    self.close()

        timer = threading.Timer(3, release)
        timer.daemon = True
        self.idle = timer
        timer.start()

    def activate(self, path, switching):
        old = self.active
        if old and old.session.proc.poll() is not None:
            old.session.close()
            self.active = old = None
            self.generation = uuid.uuid4().hex
        if old and old.project == path:
            state = old.state()
            if switching:
                self.remember(path)
            return state
        if old:
            try:
                current = old.call("get_project_state")
            except ConnectionError:
                current = {}
            if Path(current.get("project_path") or "") == old.project and current.get("is_dirty"):
                raise ValueError("当前工程有未保存的修改，请先保存再更换工程")
        candidate = Workspace(path)
        try:
            candidate.project_state()
            state = candidate.state()
            if switching:
                self.remember(path)
        except Exception:
            candidate.session.close()
            raise
        self.active = candidate
        if switching:
            self.generation = uuid.uuid4().hex
        if old:
            old.session.close()
        return state

    def request(self, op, data):
        with self.lock:
            if op == "catalog":
                return [c for key, c in command_catalog().items()
                        if key in EDIT_COMMANDS and not c.get("requiresDesktop")]
            if op != "state" and data.get("generation") != self.generation:
                if op != "switch" or data.get("generation") is not None:
                    raise ValueError("工程已更换，请刷新页面后再操作")
            if self.idle:
                self.idle.cancel()
                self.idle = None
            try:
                if op == "switch":
                    result = self.activate(project_file(data.get("path")), switching=True)
                elif op == "state":
                    path = self.active.project if self.active else project_file(self.selected())
                    result = self.activate(path, switching=False)
                else:
                    if self.active is None:
                        self.active = Workspace(project_file(self.selected()))
                    self.active.project_state()
                    if op in {"edit", "import"}:
                        self.active.edited = True
                        self.active.dirty = None
                    result = self.active.request(op, data)
                if op in {"switch", "state", "edit", "import"}:
                    result["generation"] = self.generation
                return result
            finally:
                self.schedule_reader_release()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, code, body, mime="application/json"):
        if not isinstance(body,bytes):
            body=json.dumps(body,ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type",mime)
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Content-Length",str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def local(self):
        return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"

    def do_GET(self):
        if not self.local(): return self.reply(403,{})
        route=urlsplit(self.path).path
        lifetime = getattr(self.server, "lifetime", None)
        if lifetime:
            if route == PRESENCE:
                return lifetime.stream(self)
            if route == SCRIPT:
                return self.reply(200, SCRIPT_FILE.read_bytes(), "text/javascript")
            if route in ("/", "/index.html"):
                lifetime.visit()
                html = (STATIC / "index.html").read_bytes()
                return self.reply(200, html.replace(b"</head>", b'<script defer src="/workspace-presence.js"></script></head>', 1),
                                  "text/html; charset=utf-8")
        if route == "/identity": return self.reply(200,{"module":"harken-studio-web","version":1})
        path=(STATIC / (route.strip("/") or "index.html")).resolve()
        mime={".html":"text/html; charset=utf-8",".css":"text/css",".js":"text/javascript",".svg":"image/svg+xml"}
        if not path.is_relative_to(STATIC) or not path.is_file() or path.suffix not in mime: return self.reply(404,{})
        self.reply(200,path.read_bytes(),mime[path.suffix])

    def do_POST(self):
        origin="http://"+self.headers.get("Host","")
        if not self.local() or self.headers.get("Origin",origin)!=origin or self.headers.get_content_type()!="application/json":
            return self.reply(403,{})
        try:
            size=int(self.headers.get("Content-Length","0"))
            if not 0<size<=32000000: raise ValueError("单次请求过大或为空")
            lifetime = getattr(self.server, "lifetime", None)
            with lifetime.hold() if lifetime else nullcontext():
                op = self.path.removeprefix("/api/")
                result=self.server.workspace.request(op,json.loads(self.rfile.read(size)))
                if lifetime and op in {"switch", "edit", "import"}:
                    lifetime.changed()
            self.reply(200,result)
        except Exception as exc:
            self.reply(409,{"error":str(exc)})


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--port",type=int,default=49291)
    parser.add_argument("--directory",type=Path,help="initial existing project folder or .hsp")
    parser.add_argument("--settings", type=Path, default=DEFAULT_SETTINGS)
    parser.add_argument("--workspace-lifetime", action="store_true")
    options=parser.parse_args()
    server_class = ThreadingHTTPServer
    if options.workspace_lifetime:
        sys.path.insert(0, str(HERE.parent / "EngineWeb"))
        from workspace.lifetime import BrowserLifetime, PRESENCE, SCRIPT, SCRIPT_FILE
        from workspace.server import WorkspaceServer
        server_class = WorkspaceServer
    server=server_class(("127.0.0.1",options.port),Handler)
    try:
        server.workspace=ProjectSelection(options.settings, options.directory)
        print(f"http://127.0.0.1:{server.server_port}",flush=True)
        if options.workspace_lifetime:
            server.lifetime = BrowserLifetime(startup_timeout=15)
            server.lifetime.serve(server, server.workspace.can_close_idle)
        else:
            server.serve_forever()
    finally:
        if hasattr(server,"workspace"): server.workspace.close()
        server.server_close()
