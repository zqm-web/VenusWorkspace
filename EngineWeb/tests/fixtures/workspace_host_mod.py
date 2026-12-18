"""Add a disposable third-party page to the normal private panel provider."""
import os
from pathlib import Path
import sys

ENGINE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ENGINE))
sys.path.insert(0, str(ENGINE.parent / "VenusSKI"))

from workspace.server import main
from workspace_adapter import PanelIntegration


class Example:
    mod_dirs = (Path(os.environ["VENUS_WORKSPACE_STATE"]) / "examples",)

    def page(self, name):
        if name == "example":
            # Use the same client entry that a registered native Mod loads.
            return "text/html", (
                '<!doctype html><meta charset="utf-8"><script src="/workspace-host-bridge.js"></script>'
                '<h1>Independent module</h1><iframe title="External document" '
                f'src="{os.environ["EXAMPLE_ORIGIN"]}/external"></iframe>'
            )


if __name__ == "__main__":
    panel = PanelIntegration()
    main([panel, Example()], [panel])
