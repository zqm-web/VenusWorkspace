"""Fingerprint the workbench backend and web assets for seamless hot refresh."""
import hashlib

from settings import ROOT, WORLD_AUTHOR


def _hash_files(digest, base, paths):
    for path in sorted(paths):
        if path.is_file():
            digest.update(path.relative_to(base).as_posix().encode() + b"\0")
            digest.update(hashlib.sha256(path.read_bytes()).digest())


def backend_version():
    """Hash everything kept in memory for the lifetime of a bridge process."""
    digest = hashlib.sha256()
    py_files = [p for p in ROOT.rglob("*.py")
                if not {"tests", "fixtures", "__pycache__"}.intersection(p.relative_to(ROOT).parts)]
    py_files.extend((ROOT / "vendor").glob("*.whl"))
    for dependency in ("SoundDesignKit/*.py",):
        py_files.extend(ROOT.parent.glob(dependency))
    _hash_files(digest, ROOT.parent, py_files)
    if WORLD_AUTHOR.is_file():
        st = WORLD_AUTHOR.stat()
        digest.update(f"world_author:{st.st_size}:{st.st_mtime_ns}\0".encode())
    # Panel route names are indexed at startup; file contents are read per HTTP request.
    panel = ROOT.parent / "VenusSKI/Source/panel"
    for pattern in ("js/*.js", "tools/*.js", "tools/*.css"):
        for path in sorted(panel.glob(pattern)):
            digest.update(path.relative_to(panel).as_posix().encode() + b"\0")
    return digest.hexdigest()


def workbench_version():
    """Hash both backend code and static web assets so UI-only edits also trigger iframe refresh."""
    digest = hashlib.sha256(backend_version().encode() + b"\0")
    web_files = list((ROOT / "workbench/web").glob("*"))
    for pattern in ("features/*/web/*",):
        web_files.extend(ROOT.glob(pattern))
    web_files.extend((ROOT.parent / "SoundDesignKit/web").glob("*"))
    browser_js = ROOT.parent / "VenusSKI/Source/panel/js/browser-workspace.js"
    if browser_js.is_file():
        web_files.append(browser_js)
    _hash_files(digest, ROOT.parent, web_files)
    return digest.hexdigest()

