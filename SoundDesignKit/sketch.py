"""Read, revise and confirm sound design sketches over UTF-8 JSON lines."""
import argparse
from contextlib import closing, contextmanager
import json
import math
import os
from pathlib import Path
import sqlite3
import sys

from jsonschema import Draft202012Validator, ValidationError
import sketch_model as model


NAME = {"type": "string", "minLength": 1, "maxLength": 128}
REV = {"type": "integer", "minimum": 1}
OPERATIONS = {
    "project.list": model.obj({}),
    "project.read": model.obj({"name": NAME, "revision": REV}, ["name"]),
    "project.history": model.obj({"name": NAME, "before": REV, "limit": {"type": "integer", "minimum": 1, "maximum": 100}}, ["name"]),
    "design.submit": model.obj({
        "name": NAME, "brief": model.TEXT, "design": model.SKETCH, "base_revision": {"type": "integer", "minimum": 0},
        "duration_frames": {"type": "integer", "minimum": 1, "maximum": model.MAX_FRAMES},
        "sample_rate": {"type": "integer", "minimum": 8000, "maximum": 192000}, "confirm": {"type": "boolean"},
    }, ["name", "base_revision", "brief", "duration_frames", "design"]),
}


class Problem(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code=code

MISSING_PROJECT = "Project or revision not found"


def default_workspace():
    """Folder shared by the agent and the drawing page when neither names another one."""
    chosen = os.getenv("SOUND_DESIGN_WORKSPACE")
    if chosen:
        return Path(chosen)
    return Path(os.getenv("LOCALAPPDATA", Path.home())) / "VenusSound" / "SoundDesign" / "workspace"


class Workspace:
    def __init__(self, folder):
        self.root=Path(folder).resolve()

    @contextmanager
    def connection(self):
        self.root.mkdir(parents=True,exist_ok=True)
        with closing(sqlite3.connect(self.root/'projects.sqlite3',timeout=20)) as db:
            db.execute("CREATE TABLE IF NOT EXISTS revisions(name TEXT NOT NULL, revision INTEGER NOT NULL, document TEXT NOT NULL, PRIMARY KEY(name, revision))")
            db.execute("CREATE TABLE IF NOT EXISTS selections(name TEXT NOT NULL, layer_id TEXT NOT NULL, sha256 TEXT NOT NULL, start_frame INTEGER NOT NULL, end_frame INTEGER NOT NULL, verdict TEXT NOT NULL, PRIMARY KEY(name, layer_id, sha256, start_frame, end_frame))")
            with db:
                yield db

    @staticmethod
    def fetch(db, name, revision=None):
        if revision is None:
            row=db.execute("SELECT document FROM revisions WHERE name=? ORDER BY revision DESC LIMIT 1",(name,)).fetchone()
        else:
            row=db.execute("SELECT document FROM revisions WHERE name=? AND revision=?",(name,revision)).fetchone()
        if row is None:
            raise Problem("not_found",MISSING_PROJECT)
        return json.loads(row[0])

    @staticmethod
    def save(db, p):
        model.check_project(p)
        db.execute("INSERT INTO revisions VALUES(?,?,?)",(p["name"],p["revision"],json.dumps(p,ensure_ascii=False,allow_nan=False)))
        return p

    @staticmethod
    def checked(db, p):
        """Attach the delivery check of every timeline layer to a project read from storage."""
        accepted=p.get("accepted_unverified",{})
        checks={}
        for layer in p["layers"]:
            digest=model.source_digest(layer)
            source=layer["source"]
            # Any part of an auditioned region counts, the most recent audition first.
            row=db.execute("SELECT verdict FROM selections WHERE name=? AND layer_id=? AND sha256=? AND start_frame<=? AND end_frame>=? ORDER BY rowid DESC LIMIT 1",
                           (p["name"],layer["id"],source["sha256"].lower(),source["start_frame"],source["end_frame"])).fetchone()
            reason=accepted.get(layer["id"])
            checks[layer["id"]]=model.check(layer,json.loads(row[0]) if row else None,
                                               reason["reason"] if reason and reason["digest"]==digest else None)
        return {**p,"checks":checks}

    def read(self,name,revision=None):
        with self.connection() as db:
            return self.checked(db,self.fetch(db,name,revision))

    def list_projects(self):
        with self.connection() as db:
            rows=db.execute("SELECT name,revision,document FROM revisions AS r WHERE revision="
                            "(SELECT MAX(revision) FROM revisions WHERE name=r.name) ORDER BY name").fetchall()
        projects=[]
        for name,revision,document in rows:
            p=json.loads(document)
            projects.append(dict(name=name,revision=revision,stage=p["design"].get("stage"),brief=p["brief"],
                                 request=p["design"].get("request"),note=p["note"],
                                 design_layers=len(p["design"]["layers"]),placed_layers=len(p["layers"])))
        return {"projects":projects}

    def submit(self,name,base_revision,brief,duration_frames,design,confirm=False,sample_rate=48000):
        """Save what the designer drew and wrote. base_revision 0 starts a new project."""
        stage="confirmed" if confirm else "awaiting_designer"
        note="设计师确认绘制" if confirm else "设计师保存草稿"
        design={**design,"layers":[{key:value for key,value in layer.items() if key!="author"} for layer in design["layers"]]}
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            exists=db.execute("SELECT 1 FROM revisions WHERE name=? LIMIT 1",(name,)).fetchone()
            if base_revision==0:
                if exists:
                    raise Problem("already_exists","Project name is already in use")
                p=dict(name=name,revision=1,brief=brief,design={**design,"stage":stage},sample_rate=sample_rate,
                       duration_frames=duration_frames,layers=[],note=note)
                return self.checked(db,self.save(db,p))
            p=self.fetch(db,name)
            if p["revision"]!=base_revision:
                raise Problem("revision_conflict",f'Current revision is {p["revision"]}. Read it before editing.')
            kept={"request":p["design"]["request"]} if "request" in p["design"] else {}
            # A layer the agent proposed stays marked until the designer changes it.
            proposed={layer["id"]:(layer["role"],layer["target"],layer.get("notes")) for layer in p["design"]["layers"]
                      if layer.get("author")=="agent"}
            for layer in design["layers"]:
                if proposed.get(layer["id"])==(layer["role"],layer["target"],layer.get("notes")):
                    layer["author"]="agent"
            p.update(brief=brief,duration_frames=duration_frames,design={**design,**kept,"stage":stage},
                     revision=base_revision+1,note=note)
            return self.checked(db,self.save(db,p))

    def history(self,name,before=None,limit=25):
        with self.connection() as db:
            self.fetch(db,name)
            rows=db.execute("SELECT revision,document FROM revisions WHERE name=? AND revision<? ORDER BY revision DESC LIMIT ?",(name,before or 2**62,limit+1)).fetchall()
            return {"name":name,"items":[{"revision":v,"note":json.loads(doc)["note"]} for v,doc in rows[:limit]],"next_before":rows[limit-1][0] if len(rows)>limit else None}



def dispatch(space, request):
    operation = request["op"]
    if operation not in OPERATIONS:
        raise Problem("unknown_operation", "Unknown sketch operation")
    args = request.get("args", {})
    Draft202012Validator(OPERATIONS[operation]).validate(args)
    if operation == "project.list":
        shared = default_workspace().resolve()
        return {**space.list_projects(), "workspace": str(space.root), "shared_workspace": str(shared),
                "shared_with_drawing_page": space.root == shared}
    handler = {"design.submit": space.submit, "project.read": space.read, "project.history": space.history}
    return handler[operation](**args)


def finite(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Non-finite number")
    return number


def reply(space, line):
    key = {}
    try:
        request = json.loads(line, parse_float=finite, parse_constant=finite)
        if isinstance(request, dict) and "id" in request:
            key["id"] = request["id"]
        result = dispatch(space, request)
        return {**key, "ok": True, "result": result}
    except (ValueError, KeyError, TypeError, OSError, sqlite3.Error, RuntimeError, ValidationError) as exc:
        code = getattr(exc, "code", "io_error" if isinstance(exc, (OSError, sqlite3.Error)) else "invalid_request")
        message = exc.message if isinstance(exc, ValidationError) else str(exc)
        return {**key, "ok": False, "error": {"code": code, "message": message}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=default_workspace())
    space = Workspace(parser.parse_args().workspace)
    sys.stdin.reconfigure(encoding="utf-8-sig")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        if line.strip():
            print(json.dumps(reply(space, line), ensure_ascii=False, allow_nan=False), flush=True)


if __name__ == "__main__":
    main()
