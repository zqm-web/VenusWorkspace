"""Start the Web workbench using the existing launcher and test entry point."""
from workbench.version import backend_version


def main(version=None):
    from workbench.bridge import main as run_bridge
    return run_bridge(version)


if __name__ == "__main__":
    version = backend_version()
    if version != backend_version():
        raise SystemExit("Workbench files changed during startup. Refresh to retry.")
    raise SystemExit(main(version))
