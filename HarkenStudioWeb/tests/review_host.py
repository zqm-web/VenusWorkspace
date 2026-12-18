"""Run the standalone Studio routes against a disposable authoring project."""
import json
import wave
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server as module

def seed(self):
    def make(kind, name, parent=None):
        return self.call("create_item", dict(type=kind, name=name, **({"parent":parent} if parent else {})))["path"]
    ui = make("Layer", "UI")
    wheel = make("Container", "Gameplay_Wheel", ui)
    make("Container", "Menu", ui)
    amb = make("Layer", "Ambience")
    make("Container", "Waterfall", amb)
    make("Layer", "Character")
    with tempfile.TemporaryDirectory() as tmp:
        for name in ("UI_Wheel_Open", "UI_Wheel_Select", "UI_Wheel_Close"):
            file = Path(tmp) / (name + ".wav")
            with wave.open(str(file), "wb") as out:
                out.setparams((1, 2, 48000, 0, "NONE", ""))
                out.writeframes(bytes(9600))
            self.call("import_audio", dict(path=str(file), pack=ui, target_parent_path=wheel))
    target = self.call("get_item_info", {"path":wheel})["authoring_handle"]
    self.call("create_action", {"name":"Play_Gameplay_Wheel"})
    self.call("set_item_property", dict(path="Actions/Play_Gameplay_Wheel", property="steps", value=[dict(type="Play",targetObjectID=target)]))
    self.call("save_project")



with tempfile.TemporaryDirectory(prefix="studio-web-test-") as temp:
    demo = Path(module.cli("init", str(Path(temp) / "Audio_Workbench"))["path"]).resolve()
    workspace = module.Workspace(demo)
    try:
        seed(workspace)
    finally:
        workspace.session.close()
    selection = module.ProjectSelection(Path(temp) / "project.json", demo)
    alternate = Path(module.cli("init", str(Path(temp) / "另一个工程"))["path"]).resolve()
    with ThreadingHTTPServer(("127.0.0.1", 0), module.Handler) as server:
        server.workspace = selection
        threading.Thread(target=server.serve_forever, daemon=True).start()
        print(json.dumps({"url": f"http://127.0.0.1:{server.server_port}/", "alternate": str(alternate), "demo": str(demo)}), flush=True)
        try:
            sys.stdin.readline()
            selection.close()
            restored = module.ProjectSelection(selection.settings)
            try:
                assert restored.request("state", {})["path"] == str(demo)
                workspace = restored.active
                rows = workspace.state()["items"]
                child = next(r for r in rows if r["name"] == "Saved_From_Web")
                assert workspace.request("info", {"id": child["id"]})["components"]["mixnode"]["volume"] == -9
                info = workspace.call("get_item_info", {"path":child["id"]})
                assert info["components"]["audio"]["loopCount"] == 4
                shared = info["fieldGroups"]["shared"]
                assert shared["output"]["inherit"]
                assert all(not shared[g]["inherit"] for g in ("send","effect","spatialRating","conversion"))
                by_path = {r["path"]: r for r in rows}
                for bucket, kind in (("Layers","Layer"),("Actions","Action"),("Variables","Variable"),
                                     ("Attenuations","Attenuation"),("Effects","Effect"),("Conversions","Conversion")):
                    assert by_path[bucket+"/Root_"+kind]["type"] == kind
                bus = by_path["Busses/Master Bus/Root_Bus"]
                parent = workspace.call("get_item_info", {"path":"Layers/UI"})
                assert parent["fieldGroups"]["shared"]["output"]["values"]["outputBusRef"] == bus["id"]
                print("PASS saved hierarchy, routing, gain, loop count and all inheritance modes after reopening", flush=True)
            finally:
                restored.close()
        finally:
            if selection:
                selection.close()
            server.shutdown()
