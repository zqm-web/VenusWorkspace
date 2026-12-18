"""Run a native file picker for the lifetime of the requesting connection."""
import ctypes
from ctypes import wintypes
from contextlib import contextmanager
from contextvars import ContextVar
import json
import subprocess

from native import bind


_closed = ContextVar("picker_connection_closed", default=None)
_visit_window = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
_user = ctypes.WinDLL("user32", use_last_error=True)
_windows = bind(_user, "EnumWindows", wintypes.BOOL, _visit_window, wintypes.LPARAM)
_pid = bind(_user, "GetWindowThreadProcessId", wintypes.DWORD, wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
_class_name = bind(_user, "GetClassNameW", ctypes.c_int, wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
_post = bind(_user, "PostMessageW", wintypes.BOOL, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)


@contextmanager
def picker_scope(closed):
    token = _closed.set(closed)
    try:
        yield
    finally:
        _closed.reset(token)


def _cancel_open_dialogs(process_id):
    @_visit_window
    def visit(window, unused):
        pid = wintypes.DWORD()
        _pid(window, ctypes.byref(pid))
        if pid.value == process_id:
            name = ctypes.create_unicode_buffer(32)
            if _class_name(window, name, len(name)) and name.value == "#32770":
                _post(window, 0x0010, 0, 0)  # WM_CLOSE behaves like Cancel.
        return True

    _windows(visit, 0)


def run_picker(command, *, cwd=None):
    closed = _closed.get()
    if closed and closed():
        return None
    with subprocess.Popen(command, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          creationflags=subprocess.CREATE_NO_WINDOW) as child:
        while True:
            try:
                output, error = child.communicate(timeout=.15 if closed else None)
                break
            except subprocess.TimeoutExpired:
                if closed():
                    # Let the dialog settle OK vs Cancel. Killing its process could lose an accepted path.
                    _cancel_open_dialogs(child.pid)
        if child.returncode:
            raise subprocess.CalledProcessError(child.returncode, command, output, error)
        return json.loads(output)
