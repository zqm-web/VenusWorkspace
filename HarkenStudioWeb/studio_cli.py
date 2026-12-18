"""Keep one Harken Studio CLI open for the selected authoring project."""
import json
import os
import queue
import shutil
import subprocess
import threading
import time
from pathlib import Path


def pathkey(value):
    return os.path.normcase(os.path.abspath(str(value)))


CLI_NAME = "HarkenStudioCLI.exe"
INSTALL_ROOT = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "HarkenSound" / "HarkenStudio" / "Versions"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
BUSY = {"REQUEST_IN_PROGRESS", "PACK_BUILD_IN_PROGRESS"}
GONE = {"INSTANCE_NOT_FOUND", "INSTANCE_CLOSING", "INSTANCE_DISCONNECTED"}


def find_cli():
    """The installed command line, newest version first; HARKEN_STUDIO_CLI overrides."""
    named = os.environ.get("HARKEN_STUDIO_CLI")
    if named:
        path = Path(named).expanduser()
        if not path.is_file():
            raise ConnectionError(f"HARKEN_STUDIO_CLI 指向的文件不存在：{path}。请指定 {CLI_NAME} 的完整路径。")
        return path.resolve()
    found = sorted(INSTALL_ROOT.glob("*/" + CLI_NAME), key=lambda p: p.stat().st_mtime, reverse=True)
    if not found:
        installed = shutil.which(CLI_NAME)
        if installed:
            return Path(installed)
        raise ConnectionError(f"未找到 {CLI_NAME}。请安装 Harken Studio，或把 HARKEN_STUDIO_CLI 设为该文件的完整路径，再重新打开工作台。")
    return found[0]


def running_instances(cli, timeout=10):
    """Studio instances that accept commands now."""
    try:
        out = subprocess.run([str(cli), "instances", "--json"], capture_output=True, timeout=timeout,
                             creationflags=NO_WINDOW)
        lines = out.stdout.decode("utf-8-sig", "replace").strip().splitlines()
        reply = json.loads(lines[-1]) if lines else {}
    except (subprocess.SubprocessError, ValueError) as exc:
        raise ConnectionError("Harken 命令行无法列出 Studio") from exc
    if reply.get("status") != "ok":
        raise ConnectionError(reply.get("message") or "Harken 命令行无法列出 Studio")
    return [i for i in reply["result"].get("instances", []) if i.get("state") == "ready"]


def command_result(reply, cmd):
    if reply.get("status") == "ok":
        return reply.get("result", {})
    if cmd == "export_pack":
        result = reply.get("result") if isinstance(reply.get("result"), dict) else {}
        return dict(result, commandError=reply.get("message") or reply.get("code") or "打包失败")
    raise RuntimeError(reply.get("message") or reply.get("code") or str(reply))


class CliSession:
    """One command-line shell attached to a running Studio instance, kept open across commands.

    The shell answers one JSON line per command line. Studio runs one request at a
    time, so a busy reply is retried briefly before the delivery is left waiting.
    """

    def __init__(self, project, timeout=120, busy_wait=10.0):
        cli = find_cli()
        found = running_instances(cli)
        candidates = [item for item in found if pathkey((item.get("project") or {}).get("path") or "") == pathkey(project)]
        self.background = False
        self.timeout, self.busy_wait = timeout, busy_wait
        if candidates:
            self.instance = candidates[0]
            # The command line must match the Studio version; the one shipped beside Studio always does.
            executable = self.instance.get("executable")
            if not executable or not Path(executable).is_absolute():
                raise ConnectionError("目标 Studio 未提供安装路径")
            self.cli = Path(executable).with_name(CLI_NAME)
            if not self.cli.is_file():
                raise ConnectionError("目标 Studio 缺少配套 CLI：" + str(self.cli))
            self.identity = (int(self.instance.get("pid") or 0), self.instance["id"])
            command = [str(self.cli), "shell", "--instance", self.instance["id"], "--json"]
        else:
            if not Path(project).is_file():
                raise ConnectionRefusedError("找不到 Harken 工程文件：%s" % project)
            # While this session holds the project, Studio cannot open it; the owner closes it when done.
            self.background, self.cli = True, cli
            self.instance = dict(id="", project=dict(path=str(project)))
            command = [str(cli), "shell", "--project", str(project), "--json"]
        self.proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                     creationflags=NO_WINDOW)
        if self.background:
            self.identity = (self.proc.pid, "background")
        self.replies = queue.Queue()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for raw in iter(self.proc.stdout.readline, b""):
            self.replies.put(raw)
        self.replies.put(None)

    def _send(self, cmd, args):
        if self.proc.poll() is not None:
            raise ConnectionError("Harken 连接中断")
        line = cmd + (" " + json.dumps(args, ensure_ascii=False) if args else "") + "\n"
        self.proc.stdin.write(line.encode("utf-8"))
        self.proc.stdin.flush()
        try:
            raw = self.replies.get(timeout=self.timeout)
        except queue.Empty:
            self.close()
            raise ConnectionError("Harken 无响应") from None
        if raw is None:
            raise ConnectionError("Harken 连接中断")
        return json.loads(raw.decode("utf-8", "replace"))

    def call(self, cmd, args=None):
        deadline = time.monotonic() + self.busy_wait
        while True:
            reply = self._send(cmd, args)
            if reply.get("status") == "ok":
                return reply.get("result", {})
            code = reply.get("code") or ""
            if code in BUSY:
                if time.monotonic() < deadline:
                    time.sleep(0.5)
                    continue
                raise ConnectionError("Harken 正在处理其他请求，稍后自动重试")
            if code in GONE:
                raise ConnectionError("Harken Studio 已关闭或断开")
            if code == "VERSION_MISMATCH":
                raise ConnectionError("Harken 命令行与 Studio 版本不一致")
            if code == "PROJECT_INSTANCE_UNAVAILABLE":
                raise ConnectionError("Harken 工程正被其他程序占用")
            return command_result(reply, cmd)

    def close(self):
        if self.proc.poll() is None:
            try:
                if self.background:
                    # The owner saves first; anything still unsaved here is not wanted.
                    self.proc.stdin.write(b"exit --discard\n")
                    self.proc.stdin.flush()
                self.proc.stdin.close()   # for an attached session, end of input only detaches; Studio stays open
                self.proc.wait(timeout=20 if self.background else 5)
            except (OSError, subprocess.TimeoutExpired):
                self.proc.kill()
