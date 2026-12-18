"""Rebuild the audition fixture with matching packc and make_world executables."""
import argparse
import json
import math
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import wave


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("packc", type=Path)
    parser.add_argument("make_world", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp)
        raw = bytearray()
        for index in range(36000):
            envelope = min(1, index / 900, (36000 - index) / 5000)
            value = int(3800 * math.sin(2 * math.pi * 440 * index / 48000) * envelope)
            raw.extend(struct.pack("<h", value))
        (stage / "tone.pcm").write_bytes(raw)
        with wave.open(str(stage / "tone.wav"), "wb") as wav:
            wav.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
            wav.writeframes(raw)
        manifest = dict(manifestVersion=3, output="tone.pack",
                        entries=[dict(path="tone.wav", id="3da91a64-b947-4560-0000-000000000065")])
        (stage / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        subprocess.run([args.packc.resolve(), "--no-cache", "manifest.json"], cwd=stage, check=True)
        subprocess.run([args.make_world.resolve(), "tone.pcm", "tone.vnworld"], cwd=stage, check=True)
        args.destination.mkdir(parents=True, exist_ok=True)
        for name in ("tone.pack", "tone.vnworld"):
            shutil.copyfile(stage / name, args.destination / name)


if __name__ == "__main__":
    main()
