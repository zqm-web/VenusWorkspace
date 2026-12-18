"""A local Workspace with an installable Mod tree. Its base needs only Python."""
import argparse
import hashlib
import json
import os
import socket
from contextlib import nullcontext
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
import webbrowser

from .host import HostEntries, IdentityMismatch, OPEN, default_port, default_state, request_entry
from .endpoints import allocating
from .registry import Registry
from .web_mods import MAX_REQUEST, ROUTE as WEB_MOD_ROUTE, MissingCategory, WebMods
from .lifetime import BrowserLifetime, PRESENCE, SCRIPT

ROOT = Path(__file__).resolve().parent
STATIC = {"/": ("index.html", "text/html"), "/workspace.css": ("workspace.css", "text/css"),
          SCRIPT: ("presence.js", "text/javascript"),
          "/workspace-host-bridge.js": ("host-bridge.js", "text/javascript"),
          "/panel-shell.css": ("panel-shell.css", "text/css"),
          "/workspace.js": ("workspace.js", "text/javascript"),
          "/workspace-mod-host.js": ("mod-host.js", "text/javascript")}

class Workspace:
    def __init__(self, database, providers=(), trusted_frames=()):
        self.providers = providers
        self.trusted_frames = trusted_frames
        directories = [ROOT / "mods"]
        for provider in providers:
            directories.extend(provider.mod_dirs)
        self.registry = Registry(directories, database)
        self.web_mods = WebMods(database, ROOT.parent)
        self.host_frames = {
            key: provider for provider in trusted_frames for key, node in self.registry.nodes.items()
            if self.registry.origins[key] in provider.mod_dirs and node.get("page") in provider.host_frame_pages
        }
        for provider in providers:
            if hasattr(provider, "migrate_installed"):
                provider.migrate_installed(database)

    def resource(self, method, *args):
        for provider in self.providers:
            handler = getattr(provider, method, None)
            if handler:
                result = handler(*args)
                if result is not None:
                    return result
        return None

    def read(self, route, *, host_entry=False):
        if route == "/api/mods":
            nodes = self.registry.state()
            for node in nodes:
                node["hostFrame"] = getattr(self.host_frames.get(node["id"]), "host_frame_kind", None)
            return "application/json", json.dumps(nodes + self.web_mods.state(nodes), ensure_ascii=False)
        if route.startswith("/web-mods/"):
            return self.web_mods.asset(route, self.registry.state())
        if route in STATIC:
            file, mime = STATIC[route]
            text = (ROOT / "web" / file).read_text(encoding="utf-8")
            if route == "/":
                for provider in self.trusted_frames if host_entry else self.providers:
                    if hasattr(provider, "settings"):
                        text = provider.settings(text)
            return mime, text
        if route.startswith("/mod/"):
            key = route.removeprefix("/mod/")
            for node in self.registry.state():
                if node["id"] == key and node["mounted"] and node.get("page"):
                    provider = self.host_frames.get(key)
                    if provider:
                        return provider.page(node["page"])
                    return self.resource("page", node["page"])
            return None
        return self.resource("asset", route, self.registry)

    def policy(self, route, *, host_entry=False):
        ancestors = "file:" if host_entry else ("'self' file:" if route.startswith("/mod/") else "'self'")
        policy = ("default-src 'self'; script-src 'self'; script-src-attr 'unsafe-inline'; "
                  f"style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors {ancestors}; base-uri 'none'")
        if route.startswith("/mod/"):
            key = route[5:]
            node = self.registry.nodes.get(key, {})
            provider = self.host_frames.get(key)
            frames = getattr(provider, "frame_sources", {}).get(node.get("page"), ())
            if node.get("localFrames"):
                frames = (*frames, "http://127.0.0.1:*")
            if frames:
                policy += "; frame-src 'self' " + " ".join(frames)
            if node.get("remoteApi"):
                policy += "; connect-src 'self' https: http://127.0.0.1:* http://localhost:*"
        return policy

class WorkspaceServer(ThreadingHTTPServer):
    allow_reuse_address = False
    allow_reuse_port = False

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

class Handler(BaseHTTPRequestHandler):
    def reply(self, status, mime, text, *, host_entry=False):
        route = urlsplit(self.path).path
        body = text if isinstance(text, bytes) else text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        web_mod = WEB_MOD_ROUTE.fullmatch(route)
        if web_mod:
            package = f"http://{self.server.address}/web-mods/{web_mod[1]}/"
            policy = (f"sandbox allow-scripts; default-src 'none'; "
                      f"script-src {package} 'unsafe-inline'; style-src {package} 'unsafe-inline'; "
                      f"img-src {package} data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self' file:")
        else:
            if not host_entry and not route.startswith("/mod/"):
                self.send_header("X-Frame-Options", "SAMEORIGIN")
            policy = self.server.app.policy(route, host_entry=host_entry)
        self.send_header("Content-Security-Policy", policy)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def ready(self):
        return self.headers.get("Host") == self.server.address

    def do_GET(self):
        if not self.ready() or self.headers.get("Service-Worker") == "script":
            return self.send_error(403)
        route = urlsplit(self.path).path
        if route == PRESENCE:
            return self.server.lifetime.stream(self)
        if route.startswith("/host/"):
            proof = self.server.host_entries.consume(route[6:])
            if proof is None:
                return self.send_error(404)
            self.server.lifetime.visit()
            mime, shell = self.server.app.read("/", host_entry=True)
            header = (f'<head><meta name="workspace-host-proof" content="{proof}">'
                      '<script src="/workspace-host-bridge.js"></script>')
            return self.reply(200, mime, shell.replace("<head>", header, 1), host_entry=True)
        if route == "/":
            self.server.lifetime.visit()
        if route == "/workspace-identity":
            return self.reply(200, "text/plain", self.server.identity)
        resource = self.server.app.read(route)
        if resource is None:
            return self.send_error(404)
        self.reply(200, *resource)

    def do_POST(self):
        if not self.ready():
            return self.send_error(403)
        origin = self.headers.get("Origin")
        if self.path == OPEN:
            if origin is not None or self.headers.get("Sec-Fetch-Site") is not None:
                return self.send_error(403)
        elif origin != "http://" + self.server.address:
            return self.send_error(403)
        with self.server.lifetime.hold():
            self.handle_post()

    def handle_post(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            limit = MAX_REQUEST if self.path == "/api/web-mods/import" else 4096
            if not 0 < length <= limit or self.headers.get_content_type() != "application/json":
                raise ValueError()
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError()
            app = self.server.app
            if self.path == OPEN:
                entry = self.server.host_entries.issue(data)
                if entry is None:
                    return self.send_error(403)
                return self.reply(200, "application/json", json.dumps(entry))
            if self.path == "/api/mods":
                key = data.get("id")
                if key in app.registry.nodes:
                    app.registry.set_installed(key, data.get("installed"))
                else:
                    app.web_mods.set_enabled(key, data.get("installed"))
            elif self.path == "/api/mods/all":
                app.registry.set_all_installed(data.get("installed"))
            elif self.path == "/api/web-mods/import":
                app.web_mods.add(data, app.registry.nodes)
            elif self.path == "/api/web-mods/remove":
                app.web_mods.remove(data.get("id"), app.registry.nodes)
            else:
                result = app.resource("post", self.path, data, app.registry, self.headers["Origin"])
                if result is None:
                    return self.send_error(404)
                return self.reply(200, *result)
        except MissingCategory as exc:
            return self.reply(400, "application/json", json.dumps({
                "error": str(exc), "missingCategory": exc.parent
            }, ensure_ascii=False))
        except (TypeError, ValueError, KeyError, RecursionError) as exc:
            message = str(exc) if self.path.startswith("/api/web-mods/") else ""
            return self.reply(400, "application/json", json.dumps({"error": message or "无法修改 Mod，请检查文件和当前状态。"}, ensure_ascii=False))
        self.server.lifetime.changed()
        self.reply(200, "application/json", "{}")

    def log_message(self, *args):
        pass

def main(providers=(), trusted_frames=()):
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int)
    parser.add_argument("--state", type=Path, default=default_state())
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    def identity_for(checkout):
        instance = (str(checkout / "workspace"), str(args.state.resolve()),
                    [getattr(p, "__name__", type(p).__name__) for p in providers])
        return hashlib.sha256(json.dumps(instance).encode()).hexdigest()
    automatic = args.port is None and "VENUS_WORKSPACE_PORT" not in os.environ
    preferred = default_port() if args.port is None else args.port
    allocation = allocating(args.state, preferred) if automatic else nullcontext((preferred, None))
    with allocation as (port, remember):
        try:
            server = WorkspaceServer(("127.0.0.1", port), Handler)
        except OSError:
            try:
                request_entry(args.state, port, identify=True, identity_for=identity_for)
            except (OSError, IdentityMismatch):
                if not automatic:
                    raise SystemExit(f"Workspace 端口 {port} 已被占用。")
                server = WorkspaceServer(("127.0.0.1", 0), Handler)
            else:
                if not args.no_browser:
                    webbrowser.open(f"http://127.0.0.1:{port}")
                return
        try:
            identity = identity_for(ROOT.parent)
            server.app = Workspace(args.state / "mods.sqlite3", providers, trusted_frames)
            server.host_entries = HostEntries(args.state, server.server_port, identity)
            server.address = f"127.0.0.1:{server.server_port}"
            server.identity = identity
            server.lifetime = BrowserLifetime()
            if remember:
                remember(server.server_port)
        except BaseException:
            server.server_close()
            raise
    with server:
        print("http://" + server.address, flush=True)
        if not args.no_browser:
            webbrowser.open("http://" + server.address)
        server.lifetime.serve(server, can_exit=server.host_entries.idle)

if __name__ == "__main__":
    main()
