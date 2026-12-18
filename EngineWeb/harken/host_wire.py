"""Small client for the Windows Harken Remote v3 audition commands."""
import _winapi as win
import struct
import time
import uuid
from settings import ROOT


ACTION = uuid.UUID("3da91a64-b947-4560-0000-00000000005b").bytes
FIXTURES = ROOT / "fixtures"


class Pipe:
    def __init__(self, name, process):
        until = time.monotonic() + 8
        while True:
            if process.poll() is not None:
                raise RuntimeError(f"Host 已退出，退出码 {process.returncode}。请检查音频输出设备和版本。")
            try:
                self.handle = win.CreateFile(name, win.GENERIC_READ | win.GENERIC_WRITE,
                                             0, 0, win.OPEN_EXISTING, win.FILE_FLAG_OVERLAPPED, 0)
                break
            except OSError:
                if time.monotonic() >= until:
                    raise TimeoutError("Host 未在 8 秒内开放控制接口。")
                time.sleep(0.04)
        self.sequence = 0

    def close(self):
        win.CloseHandle(self.handle)

    def io(self, data, deadline, *, reading):
        op, status = (win.ReadFile if reading else win.WriteFile)(self.handle, data, overlapped=True)
        if status == win.ERROR_IO_PENDING:
            ms = max(0, int((deadline - time.monotonic()) * 1000))
            if win.WaitForSingleObject(op.event, ms) != win.WAIT_OBJECT_0:
                op.cancel()
                op.GetOverlappedResult(True)
                raise TimeoutError("Host 控制接口响应超时。")
        count, error = op.GetOverlappedResult(True)
        if error or not count:
            raise OSError(f"Host 控制接口已断开 ({error})")
        return op.getbuffer()[:count] if reading else count

    def read_exact(self, count, deadline):
        data = bytearray()
        while len(data) < count:
            data.extend(self.io(count - len(data), deadline, reading=True))
        return data

    def exchange(self, kind, payload, expected):
        self.sequence += 1
        deadline = time.monotonic() + 4
        frame = struct.pack("<IHHI", len(payload), kind, 0, self.sequence) + payload
        if self.io(frame, deadline, reading=False) != len(frame):
            raise OSError("Host 控制接口写入中断。")
        while time.monotonic() < deadline:
            n, msg, flags, seq = struct.unpack("<IHHI", self.read_exact(12, deadline))
            if n > 1048576:
                raise ValueError("Host 返回的消息长度无效。")
            reply = self.read_exact(n, deadline)
            if flags & 1:
                continue
            if seq != self.sequence or msg != expected:
                raise RuntimeError(f"Host 协议不兼容，消息 {msg} ({reply[:4].hex()})。")
            return reply
        raise TimeoutError("等待 Host 回复超时。")

    def hello(self):
        reply = self.exchange(1, struct.pack("<HH", 3, 0), 2)
        major, minor, rate, block, _, length = struct.unpack_from("<HHIIII", reply)
        if major != 3 or length != len(reply) - 20:
            raise ValueError("Host 未返回兼容的版本。")
        return dict(version=reply[20:].decode(), rate=rate, block=block, protocol=f"{major}.{minor}")

    def command(self, opcode, data=b""):
        reply = self.exchange(4, struct.pack("<HH", opcode, 0) + data, 5)
        returned, _, result = struct.unpack_from("<HHi", reply)
        if returned != opcode or result != 0:
            raise RuntimeError(f"引擎命令 {opcode} 失败，结果 {result}。")
        return reply[8:]


def path_arg(path):
    value = str(path).encode("utf-8")
    return struct.pack("<I", len(value)) + value


def load_pack(pipe, path):
    return pipe.command(19, struct.pack("<IIIQ", 16, 16, 0, 0) + path_arg(path))


def audition(pipe, emitter, action=ACTION, duration=0, cancelled=None, wait=time.sleep, connected=None):
    firing = bytes(pipe.command(95, action + struct.pack("<QQ", emitter, 0)))
    terminal = False
    try:
        until = time.monotonic() + duration + 4
        while time.monotonic() < until:
            if cancelled and cancelled():
                raise InterruptedError("试听已停止。")
            info = pipe.command(97, firing)
            state, outcome, reason = struct.unpack_from("<III", info, 4)
            if state == 2:
                terminal = True
                step = pipe.command(98, firing + struct.pack("<I", 0))
                step_state, result = struct.unpack_from("<Ii", step, 4)
                voice = struct.unpack_from("<Q", step, 64)[0]
                if (outcome, reason, step_state, result) != (1, 1, 2, 0) or not voice:
                    raise RuntimeError(f"试听未自然完成 (outcome={outcome}, reason={reason}, step={step_state}, result={result}, voice={voice})。")
                return dict(voice=str(voice), firing=str(struct.unpack("<Q", firing)[0]))
            wait(0.035)
        raise TimeoutError("引擎未在预期时间内完成试听。")
    finally:
        if connected is None or connected():
            try:
                if not terminal:
                    pipe.command(96, firing + struct.pack("<I", 0))
            finally:
                pipe.command(99, firing)
