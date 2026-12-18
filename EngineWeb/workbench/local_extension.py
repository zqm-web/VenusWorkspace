"""Load the optional checkout-local engine integration, if installed."""
from importlib.util import module_from_spec, spec_from_file_location

from settings import ROOT

source = ROOT / ".local/engine_extension.py"
extension = None
if source.is_file():
    spec = spec_from_file_location("_workspace_local_engine", source)
    extension = module_from_spec(spec)
    spec.loader.exec_module(extension)
