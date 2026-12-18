"""Launch Workspace with the locally available tool providers."""
from pathlib import Path
import sys

from workspace.server import main

if __name__ == "__main__":
    root = Path(__file__).resolve().parent
    providers = []
    trusted_frames = []
    if (root / "workbench/workspace_mods.py").is_file():
        from workbench import workspace_mods
        providers.append(workspace_mods)
        trusted_frames.append(workspace_mods)
    panel_root = root.parent / "VenusSKI"
    if (panel_root / "workspace_adapter.py").is_file():
        sys.path.insert(0, str(panel_root))
        from workspace_adapter import PanelIntegration
        panel = PanelIntegration()
        providers.append(panel)
        trusted_frames.append(panel)
    main(providers, trusted_frames)
