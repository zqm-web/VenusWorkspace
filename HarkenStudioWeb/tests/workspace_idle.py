"""Verify idle cleanup against a disposable project in a private Studio CLI."""
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import ProjectSelection, cli


def main():
    with TemporaryDirectory() as tmp:
        folder = Path(tmp)
        project = Path(cli("init", str(folder / "Lifecycle"))["path"])
        selection = ProjectSelection(folder / "settings.json", project)
        try:
            state = selection.request("state", {})
            assert selection.can_close_idle()
            assert selection.active.session.background

            def edit(command, args):
                return selection.request("edit", {"generation": state["generation"],
                                                  "command": command, "args": args})

            def rejected():
                try:
                    edit("unknown_command", {})
                except ValueError:
                    return
                raise AssertionError("Unknown command succeeded")

            rejected()
            assert selection.can_close_idle()
            assert edit("create_item", {"type": "Layer", "name": "First"})["dirty"]
            rejected()
            assert not selection.can_close_idle()
            assert not edit("save_project", {})["dirty"]
            assert selection.can_close_idle()
            assert edit("create_item", {"type": "Layer", "name": "Second"})["dirty"]
            assert not selection.can_close_idle()
            proc = selection.active.session.proc
            proc.kill()
            proc.wait(timeout=10)
            assert selection.can_close_idle()
            restored = selection.request("state", {})
            assert restored["generation"] != state["generation"]
            assert "First" in {row["name"] for row in restored["items"]}
            assert "Second" not in {row["name"] for row in restored["items"]}
        finally:
            selection.close()
    print("PASS clean, edited, saved and lost private Studio sessions")


if __name__ == "__main__":
    main()
