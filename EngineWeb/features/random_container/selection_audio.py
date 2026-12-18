"""Read selected event audio using the installed SKI shared-memory transport."""
import ctypes
import json
import mmap
import os
import struct
import threading
import time

HEADER_SIZE = 22
SHM_FILE = os.path.join(os.environ.get("TEMP", "/tmp"), "WDL_SHM_venusnuendo.tmp")


class _ChannelLock:
    """Machine-wide lock for the one WDL channel, shared by every process using this client.

    The channel is a single pair of ring buffers with no owner, so two processes sending
    at once corrupt the write position, and resetting the buffers while another process
    waits for its answer discards that answer. Holding this lock around a request (and
    around the reset) keeps processes from interleaving. A Windows mutex is owned by a
    thread, so acquire and release must happen on the same thread.
    """

    def __init__(self, channel):
        self._handle = None
        if os.name != "nt":
            return
        from ctypes import wintypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateMutexW.restype = wintypes.HANDLE
        kernel.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
        kernel.WaitForSingleObject.restype = wintypes.DWORD
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.ReleaseMutex.argtypes = [wintypes.HANDLE]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        self._kernel = kernel
        self._handle = kernel.CreateMutexW(None, False, "Local\\VenusSKI.WDL." + channel)
        if not self._handle:
            raise ctypes.WinError(ctypes.get_last_error())

    def acquire(self, timeout):
        if not self._handle:
            return
        waited = self._kernel.WaitForSingleObject(self._handle, max(0, int(timeout * 1000)))
        if waited not in (0x0, 0x80):  # signaled, or abandoned by a process that exited holding it
            raise TimeoutError("WDL channel is busy with another process")

    def release(self):
        if self._handle:
            self._kernel.ReleaseMutex(self._handle)

    def close(self):
        if self._handle:
            self._kernel.CloseHandle(self._handle)
            self._handle = None


class SelectionAudio:
    """Read-only project snapshot and event audio export."""

    def __init__(self, shm_path=None, timeout=5.0):
        self._shm_path = shm_path or SHM_FILE
        self._timeout = timeout
        self._file = None
        self._shm = None
        self._msg_counter = 0
        self._shm_lock = threading.Lock()
        self._channel_lock = None

    # ------------------------------------------------------------------
    # Connection management
    # ------------------------------------------------------------------

    def connect(self):
        """Open the shared memory file. Raises FileNotFoundError if Nuendo isn't running."""
        if self._shm is not None:
            return
        self._file = open(self._shm_path, "r+b")
        self._shm = mmap.mmap(self._file.fileno(), 0)
        if self._channel_lock is None:
            self._channel_lock = _ChannelLock(os.path.basename(self._shm_path))
        with self._shm_lock:
            self._channel_lock.acquire(self._timeout)
            try:
                self._flush_stale()
            finally:
                self._channel_lock.release()

    def disconnect(self):
        with self._shm_lock:
            if self._shm:
                self._shm.close()
                self._shm = None
            if self._file:
                self._file.close()
                self._file = None
            if self._channel_lock is not None:
                self._channel_lock.close()
                self._channel_lock = None

    def _flush_stale(self):
        """Reset all buffer positions to discard stale data from competing consumers."""
        shm = self._shm
        if not shm:
            return
        b1w = struct.unpack('<I', shm[8:12])[0]
        shm[4:8] = struct.pack('<I', b1w)
        # Reset buf2 completely — prevents stale responses from zombie processes
        shm[12:16] = struct.pack('<I', 0)
        shm[16:20] = struct.pack('<I', 0)
        shm.flush()
        time.sleep(0.05)

    def _next_id(self):
        self._msg_counter += 1
        return (int(time.time() * 1000) + self._msg_counter) & 0xFFFFFFFF

    def _send_raw(self, frame_type, payload=b''):
        """Write a WDL message frame + payload into Buffer 1."""
        shm = self._shm
        buf_size = struct.unpack('<I', shm[:4])[0]
        buf1_write = struct.unpack('<I', shm[8:12])[0]

        msg_id = self._next_id()
        frame = struct.pack('<III', frame_type, msg_id, len(payload))
        message = frame + payload

        write_pos = buf1_write % buf_size
        buf1_start = HEADER_SIZE
        for i, b in enumerate(message):
            shm[buf1_start + ((write_pos + i) % buf_size)] = b

        new_write = buf1_write + len(message)
        shm[8:12] = struct.pack('<I', new_write)
        shm[20] = 1  # buf1Active heartbeat
        return msg_id

    def _read_response(self, timeout=None):
        """Read one response from Buffer 2. Returns (type, id, payload_bytes)."""
        shm = self._shm
        deadline = time.time() + (timeout or self._timeout)

        while time.time() < deadline:
            buf_size = struct.unpack('<I', shm[:4])[0]
            buf2_read, buf2_write = struct.unpack('<II', shm[12:20])

            if buf2_write > buf2_read:
                buf2_start = HEADER_SIZE + buf_size
                read_pos = buf2_read % buf_size

                hdr = bytes(shm[buf2_start + ((read_pos + i) % buf_size)] for i in range(12))
                msg_type, msg_id, payload_size = struct.unpack('<III', hdr)

                payload = bytes(shm[buf2_start + ((read_pos + 12 + i) % buf_size)]
                                for i in range(payload_size))

                shm[12:16] = struct.pack('<I', buf2_read + 12 + payload_size)
                return msg_type, msg_id, payload

            time.sleep(0.005)

        return None, None, None

    def _read(self, cmd, payload=b'', timeout=None):
        """Send one query while holding the interprocess channel lock."""
        with self._shm_lock:
            if self._shm is None or self._channel_lock is None:
                raise ConnectionError("Nuendo selection client is not connected")
            deadline = time.time() + (timeout or self._timeout)
            # Waiting for another process counts against this request's own timeout.
            self._channel_lock.acquire(deadline - time.time())
            try:
                msg_id = self._send_raw(cmd, payload)

                while time.time() < deadline:
                    remaining = max(0.1, deadline - time.time())
                    resp_type, resp_id, resp_data = self._read_response(remaining)

                    if resp_data is None:
                        break

                    if resp_id != msg_id:
                        continue

                    try:
                        return json.loads(resp_data.decode('utf-8', errors='replace'))
                    except (json.JSONDecodeError, UnicodeDecodeError):
                        return {"_raw": resp_data, "_type": resp_type, "_id": resp_id}

                raise TimeoutError(f"No response for cmd={cmd} (timeout)")
            finally:
                self._channel_lock.release()

    def snapshot(self):
        return self._read(140, timeout=8.0)

    def read_event_audio(self, clip_ptr, offset_samples, num_samples):
        clip = f"0x{clip_ptr:X}" if isinstance(clip_ptr, int) else clip_ptr
        payload = dict(clipPtr=clip, offsetSamples=offset_samples, numSamples=num_samples, scope="event")
        return self._read(180, json.dumps(payload).encode())
