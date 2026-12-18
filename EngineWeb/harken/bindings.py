"""Encode Harken Remote variable-binding descriptors."""
import struct


def object_struct(hi: int, lo: int) -> bytes:
    """16-byte C struct VnObjectId { uint64_t high; uint64_t low; }."""
    return struct.pack("<QQ", hi, lo)


def linear_curve(x0: float, y0: float, x1: float, y1: float, *, endpoint_handles=False) -> bytes:
    pts = [(x0, y0), (x1, y1)] + [(0.0, 0.0)] * 6
    h1x, h1y = x0 + (x1 - x0) / 3.0, y0 + (y1 - y0) / 3.0
    h2x, h2y = x0 + 2.0 * (x1 - x0) / 3.0, y0 + 2.0 * (y1 - y0) / 3.0
    if endpoint_handles:
        h1x, h1y, h2x, h2y = x0, y0, x1, y1
    hdls = [(h1x, h1y, h2x, h2y)] + [(0.0, 0.0, 0.0, 0.0)] * 6
    buf = bytearray(struct.pack("<II", 184, 2))
    for x, y in pts:
        buf += struct.pack("<ff", x, y)
    for a, b, c, d in hdls:
        buf += struct.pack("<ffff", a, b, c, d)
    return bytes(buf)


def binding_desc(hi: int, var_lo: int, target_id: int, x0: float, y0: float, x1: float, y1: float, transition_ms: int, *, endpoint_handles=False) -> bytes:
    raw = (
        struct.pack("<II", 224, 0)
        + object_struct(hi, var_lo)
        + struct.pack("<II", 0, target_id)
        + linear_curve(x0, y0, x1, y1, endpoint_handles=endpoint_handles)
        + struct.pack("<II", int(transition_ms), 0)
    )
    return struct.pack("<I", len(raw)) + raw


def attach_desc(hi: int, sound_lo: int) -> bytes:
    raw = struct.pack("<II", 24, 0) + object_struct(hi, sound_lo)
    return struct.pack("<I", len(raw)) + raw
