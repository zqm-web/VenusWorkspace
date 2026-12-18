"""Exercise both selection importers on a disposable SKI audio channel."""
import base64
import json
import mmap
from pathlib import Path
import struct
import sys
import tempfile
import threading
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))


def exercise(directory):
    from features.random_container import media, selection_audio
    from features.xy_performance import media as xy

    capacity = 8192
    size = selection_audio.HEADER_SIZE + capacity * 2
    channel = directory / "test-audio-channel"
    channel.write_bytes(struct.pack("<I", capacity) + bytes(size - 4))
    clips = directory / "clips"
    stopped = threading.Event()
    errors = []
    queries = []
    with channel.open("r+b") as file, mmap.mmap(file.fileno(),0) as mapping:
        def answer():
            try:
                while not stopped.is_set():
                    read, write = struct.unpack_from("<II",mapping,4)
                    if write == read:
                        stopped.wait(.002)
                        continue
                    base = selection_audio.HEADER_SIZE
                    packet = bytes(mapping[base+i%capacity] for i in range(read,write))
                    opcode, ticket, count = struct.unpack_from("<III",packet)
                    assert len(packet) == 12 + count
                    struct.pack_into("<I",mapping,4,write)
                    queries.append(opcode)
                    if opcode == 140:
                        events = [dict(name="Kick", selected=True, clipPtr="0xa",position=1),
                                  dict(name="Tail", selected=True,clipPtr="0xb",position=2),
                                  dict(name="Skip", selected=False,clipPtr="0xc",position=3)]
                        reply = dict(success=True,sampleRate=48000,tracks=[dict(name="Audio",events=events)])
                    else:
                        args = json.loads(packet[12:])
                        assert opcode == 180 and args["scope"] == "event"
                        assert args["clipPtr"] in ("0xa","0xb") and args["numSamples"] == 65536
                        # Two replies per event exercise advancement of the read cursor.
                        offset = args["offsetSamples"]
                        assert offset in (0,480)
                        pcm = struct.pack("<h",1000 if args["clipPtr"] == "0xa" else 2000)*480
                        reply = dict(success=True,readSamples=480,eof=offset==480,data=base64.b64encode(pcm).decode(),
                                     sampleRate=48000,channels=1,bitsPerSample=16,sampleFormat=1,byteOrder=0)
                    result = json.dumps(reply).encode()
                    payload = struct.pack("<III",opcode,ticket,len(result))+result
                    tail, = struct.unpack_from("<I",mapping,16)
                    for idx,val in enumerate(payload):
                        mapping[base+capacity+(tail+idx)%capacity] = val
                    struct.pack_into("<I",mapping,16,tail+len(payload))
            except Exception as error:
                errors.append(error)

        thread = threading.Thread(target=answer)
        thread.start()
        try:
            with patch.object(selection_audio,"SHM_FILE",str(channel)), patch.object(media,"CLIPS_DIR",clips), patch.object(xy,"RC_CLIPS_DIR",clips):
                items = media.import_nuendo_selected()
                assert [item["name"] for item in items] == ["Kick","Tail"]
                assert all((clips / (item["digest"]+".pcm")).stat().st_size == 960*2 for item in items)
                source, regions = xy.read_nuendo_selection()
                assert regions == ((0,960),(2160,3120)) and len(source.pcm) == 3120
                assert queries == [140,180,180,180,180]*2
                assert "venus_midi_client" not in sys.modules
                print("Selected 2 audio clips, each in 2 chunks; random container PCM and XY regions match.")
        finally:
            stopped.set()
            thread.join()
            if errors:
                raise errors[0]


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder))
