"""Windows process lifetime and executable version metadata."""
import ctypes as c
from ctypes import wintypes as w
from functools import lru_cache
from pathlib import Path


kernel = c.WinDLL("kernel32", use_last_error=True)
version = c.WinDLL("version", use_last_error=True)


def bind(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.restype, fn.argtypes = result, args
    return fn


class BasicLimits(c.Structure):
    _fields_ = [("processTime", c.c_int64), ("jobTime", c.c_int64), ("flags", w.DWORD),
                ("minWorkingSet", c.c_size_t), ("maxWorkingSet", c.c_size_t),
                ("activeProcesses", w.DWORD), ("affinity", c.c_size_t),
                ("priority", w.DWORD), ("scheduling", w.DWORD)]


class ExtendedLimits(c.Structure):
    _fields_ = [("basic", BasicLimits), ("ioCounters", c.c_uint64 * 6),
                ("memoryLimitsAndPeaks", c.c_size_t * 4)]


def own_process_tree():
    # The bridge alone owns this non-inheritable handle. Windows terminates all
    # descendants even if the bridge dies during CreateProcess or pipe setup.
    job = bind(kernel, "CreateJobObjectW", w.HANDLE, c.c_void_p, w.LPCWSTR)(None, None)
    limits = ExtendedLimits()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    configure = bind(kernel, "SetInformationJobObject", w.BOOL, w.HANDLE, c.c_int, c.c_void_p, w.DWORD)
    assign = bind(kernel, "AssignProcessToJobObject", w.BOOL, w.HANDLE, w.HANDLE)
    if not job or not configure(job, 9, c.byref(limits), c.sizeof(limits)) or not assign(job, w.HANDLE(-1)):
        raise c.WinError(c.get_last_error())
    return job


def host_file(text):
    path = Path(text.strip().strip('"'))
    if (not path.is_absolute() or len(path.drive) != 2 or ":" in str(path)[2:]
            or path.name.lower() != "harken_host.exe"):
        raise ValueError("请选择本地磁盘上的 harken_host.exe 完整路径。")
    try:
        path = path.resolve(strict=True)
        if len(path.drive) != 2 or kernel.GetDriveTypeW(str(path.anchor)) not in (2, 3) or not path.is_file():
            raise ValueError("请选择本地磁盘上的 Host。")
        stat = path.stat()
    except OSError as exc:
        raise ValueError("找不到这个 Host 文件。请检查路径。") from exc
    return _metadata(str(path), stat.st_size, stat.st_mtime_ns)


@lru_cache(maxsize=16)
def _metadata(path, size, modified):
    length = version.GetFileVersionInfoSizeW(path, None)
    buf = c.create_string_buffer(length)
    if not length or not version.GetFileVersionInfoW(path, 0, length, buf):
        raise ValueError("该文件没有可识别的 Host 版本信息。")

    def query(key):
        ptr, count = c.c_void_p(), w.UINT()
        ok = version.VerQueryValueW(buf, key, c.byref(ptr), c.byref(count))
        return ptr.value if ok and count.value else None

    translation = query(r"\VarFileInfo\Translation")
    if translation:
        lang, codepage = (c.c_ushort * 2).from_address(translation)
        def field(name):
            ptr = query(f"\\StringFileInfo\\{lang:04x}{codepage:04x}\\{name}")
            return c.wstring_at(ptr) if ptr else ""
        if field("OriginalFilename").lower() == "harken_host.exe" and field("FileDescription") == "Harken Host":
            return dict(path=path, build=field("ProductVersion") or field("FileVersion"))
    raise ValueError("版本信息无法确认为 Harken Host。")
