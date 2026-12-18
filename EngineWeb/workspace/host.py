"""Authenticate the local host connector and issue one-use entries to the Workspace shell."""
import hashlib
import hmac
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
from threading import Lock
import time
from .endpoints import remembered_port

ROOT = Path(__file__).resolve().parents[1]
OPEN = "/workspace-host/open"
HEX = re.compile(r"[0-9a-f]{64}")
TTL = 30


def default_state():
    return Path(os.environ.get("VENUS_WORKSPACE_STATE") or Path(os.environ.get("LOCALAPPDATA", Path.home())) / "VenusSound/Workspace")


def default_port():
    return int(os.environ.get("VENUS_WORKSPACE_PORT", "48967"))


def key_path(state, port):
    return state / f"host-{port}.key"


def checkout_paths(state):
    yield ROOT
    try:
        old = Path((state / "previous-engine-path.txt").read_text(encoding="utf-8-sig").strip())
        if old.is_absolute() and old != ROOT and (old / "open_workspace.py").samefile(ROOT / "open_workspace.py"):
            # The running service signed the old spelling before this directory became a junction.
            yield old
    except (OSError, UnicodeError, ValueError):
        return


def signature(key, *fields, checkout=ROOT):
    # Separate both directions and the checkout that the connector was installed from.
    scope = os.path.normcase(str(checkout))
    message = json.dumps(["workspace-host-v1", scope, *fields], separators=(",", ":")).encode()
    return hmac.new(key, message, hashlib.sha256).hexdigest()


class HostEntries:
    def __init__(self, state, port, identity):
        self.port = port
        self.identity = identity
        self.key = secrets.token_bytes(32)
        self.lock = Lock()
        self.requests = {}
        self.entries = {}
        state.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=state, delete=False) as file:
            tmp = Path(file.name)
            file.write(self.key)
        try:
            os.replace(tmp, key_path(state, port))
        finally:
            tmp.unlink(missing_ok=True)

    def prune(self, now):
        self.requests = {nonce:expiry for nonce, expiry in self.requests.items() if expiry > now}
        self.entries = {ticket:record for ticket, record in self.entries.items() if record[0] > now}

    def issue(self, data):
        nonce, timestamp, mac = data.get("nonce"), data.get("time"), data.get("mac")
        if not (isinstance(nonce, str) and HEX.fullmatch(nonce) and type(timestamp) is int
                and abs(time.time() - timestamp) < 15 and isinstance(mac, str) and HEX.fullmatch(mac)):
            return None
        op = data.get("op", "open")
        if op not in ("open", "identify"):
            return None
        expected = signature(self.key, op, self.port, nonce, timestamp)
        if not hmac.compare_digest(mac, expected):
            return None
        with self.lock:
            now = time.monotonic()
            self.prune(now)
            if nonce in self.requests:
                return None
            self.requests[nonce] = now + TTL
            if op == "identify":
                mac = signature(self.key, "identity", self.port, nonce, timestamp, self.identity)
                return dict(identity=self.identity, mac=mac)
            ticket, proof = secrets.token_hex(32), secrets.token_hex(32)
            self.entries[ticket] = (now + TTL, proof)
        return dict(ticket=ticket, proof=proof, mac=signature(self.key, "entry", self.port, nonce, timestamp, ticket, proof))

    def consume(self, ticket):
        if not HEX.fullmatch(ticket):
            return None
        with self.lock:
            self.prune(time.monotonic())
            record = self.entries.pop(ticket, None)
            return record[1] if record else None

    def idle(self):
        with self.lock:
            self.prune(time.monotonic())
            return not self.entries


class IdentityMismatch(Exception):
    pass


def request_entry(state, port, *, identify=False, identity_for=None):
    for checkout in checkout_paths(state):
        try:
            result = _request_entry(state, port, identify, checkout)
        except IdentityMismatch:
            continue
        if identify and identity_for and result != identity_for(checkout):
            raise IdentityMismatch
        return result
    raise IdentityMismatch


def _request_entry(state, port, identify, checkout):
    # Connect first, so an occupied port with no trusted key is reported without starting another server.
    connection = HTTPConnection("127.0.0.1", port, timeout=.55)
    try:
        try:
            connection.connect()
        except TimeoutError as exc:
            # Windows retries loopback SYNs before reporting a closed port.
            raise ConnectionRefusedError from exc
        try:
            key = key_path(state, port).read_bytes()
        except FileNotFoundError as exc:
            raise IdentityMismatch from exc
        if len(key) != 32:
            raise IdentityMismatch
        nonce, timestamp = secrets.token_hex(32), int(time.time())
        op = "identify" if identify else "open"
        payload = dict(op=op, nonce=nonce, time=timestamp, mac=signature(key, op, port, nonce, timestamp, checkout=checkout))
        connection.request("POST", OPEN, json.dumps(payload), {"Content-Type":"application/json"})
        reply = connection.getresponse()
        if reply.status != 200:
            raise IdentityMismatch
        data = json.loads(reply.read(4097))
        if identify:
            identity, mac = data["identity"], data["mac"]
            if not all(isinstance(value, str) and HEX.fullmatch(value) for value in (identity, mac)):
                raise IdentityMismatch
            if not hmac.compare_digest(mac, signature(key, "identity", port, nonce, timestamp, identity, checkout=checkout)):
                raise IdentityMismatch
            return identity
        ticket, proof, mac = data["ticket"], data["proof"], data["mac"]
        if not all(isinstance(value, str) and HEX.fullmatch(value) for value in (ticket, proof, mac)):
            raise IdentityMismatch
        expected = signature(key, "entry", port, nonce, timestamp, ticket, proof, checkout=checkout)
        if not hmac.compare_digest(mac, expected):
            raise IdentityMismatch
        return dict(success=True, port=port, url=f"http://127.0.0.1:{port}/host/{ticket}", proof=proof)
    except (HTTPException, KeyError, TypeError, ValueError) as exc:
        raise IdentityMismatch from exc
    finally:
        connection.close()


def start_workspace(state, port):
    args = [sys.executable, "-B", str(ROOT / "open_workspace.py"), "--no-browser", "--state", str(state)]
    if port is not None:
        args.extend(["--port", str(port)])
    io = dict(cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if os.name == "nt":
        try:
            return subprocess.Popen(args, **io, creationflags=flags | subprocess.CREATE_BREAKAWAY_FROM_JOB)
        except PermissionError:
            # Some calling environments disallow breaking away from their own job.
            pass
    return subprocess.Popen(args, **io, creationflags=flags)


def open_workspace(state=None, port=None):
    state = default_state() if state is None else Path(state)
    automatic = port is None and "VENUS_WORKSPACE_PORT" not in os.environ
    port = default_port() if port is None else port
    if not 0 < port < 65536:
        raise ValueError("Invalid Workspace port")
    end = time.monotonic() + 3
    started = False
    while True:
        target = remembered_port(state, port) if automatic else port
        try:
            return request_entry(state, target)
        except ConnectionRefusedError:
            if not started:
                start_workspace(state, None if automatic else port)
                started = True
        except (IdentityMismatch, OSError):
            if automatic and not started:
                start_workspace(state, None)
                started = True
            # A service bound by another concurrent launch may still be publishing its fresh key.
            if time.monotonic() >= end:
                return {"success": False, "error": "workspaceIdentityMismatch"}
        if time.monotonic() >= end:
            return {"success": False, "starting": True}
        time.sleep(.06)
