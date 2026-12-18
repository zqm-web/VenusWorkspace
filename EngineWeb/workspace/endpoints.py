"""Remember the loopback port of each checkout for both Workspace entry points."""
from contextlib import closing, contextmanager
import os
from pathlib import Path
import sqlite3
import socket


CHECKOUT = os.path.normcase(str(Path(__file__).resolve().parents[1]))


def remembered_port(state, fallback):
    database = state / "endpoints.sqlite3"
    if not database.is_file():
        return fallback
    with closing(sqlite3.connect(database)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='listeners'").fetchone():
            return fallback
        return _read(db, fallback)


def _read(db, fallback):
    row = db.execute("SELECT port FROM listeners WHERE checkout=?", (CHECKOUT,)).fetchone()
    return row[0] if row else fallback


def tool_port(db, tool, preferred):
    db.execute("CREATE TABLE IF NOT EXISTS tool_ports(checkout TEXT, tool TEXT, port INTEGER UNIQUE, "
               "PRIMARY KEY(checkout, tool))")
    row = db.execute("SELECT port FROM tool_ports WHERE checkout=? AND tool=?", (CHECKOUT, tool)).fetchone()
    if row:
        return row[0]
    claimed = {port for port, in db.execute("SELECT port FROM tool_ports UNION SELECT port FROM listeners")}
    port = preferred
    while not port or port in claimed:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
    db.execute("INSERT INTO tool_ports VALUES (?, ?, ?)", (CHECKOUT, tool, port))
    return port


@contextmanager
def allocating(state, fallback):
    state.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(state / "endpoints.sqlite3", timeout=10)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS listeners(checkout TEXT PRIMARY KEY, port INTEGER NOT NULL)")
        def remember(port):
            db.execute("INSERT OR REPLACE INTO listeners VALUES (?, ?)", (CHECKOUT, port))
            # The embedded tools serve files from this checkout as well.
            if "HARKEN_WORKSPACE_ENGINE_PORT" not in os.environ:
                engine = tool_port(db, "engine", 48978 if port == fallback else None)
                os.environ["HARKEN_WORKSPACE_ENGINE_PORT"] = str(engine)
                if engine != 48978:
                    os.environ["VENUS_WORKSPACE_ENGINE_INSTANCE"] = str(engine)
            if "HARKEN_STUDIO_WEB_PORT" not in os.environ:
                studio = tool_port(db, "studio", 48979 if port == fallback else None)
                os.environ["HARKEN_STUDIO_WEB_PORT"] = str(studio)
        yield _read(db, fallback), remember
