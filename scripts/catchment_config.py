"""
Catchment config loader (federation workstream F3).

Every importer reads its catchment-specific values (org, river, water company, WFD ids, bbox)
from a JSON config — see config/catchments/dart.json for the reference. National service URLs
(EA/ONS/OSM endpoints) stay in the scripts: they are central connectors, identical for every
catchment.

Resolution: --config <path> argv  >  CATCHMENT_CONFIG env  >  config/catchments/dart.json.
bbox convention: [south, west, north, east] (matches the Overpass order used by import_rivers).
"""
import json
import os
import sys

DEFAULT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "config", "catchments", "dart.json")


def load():
    path = os.environ.get("CATCHMENT_CONFIG") or DEFAULT
    argv = sys.argv
    for i, a in enumerate(argv):
        if a == "--config" and i + 1 < len(argv):
            path = argv[i + 1]
    with open(path) as f:
        cfg = json.load(f)
    for key in ("org_id", "river", "company", "geo"):
        if key not in cfg:
            sys.exit(f"catchment config {path} missing required key: {key}")
    return cfg


def bbox_envelope(cfg):
    """(xmin, ymin, xmax, ymax) = (west, south, east, north) for ArcGIS envelope queries."""
    s, w, n, e = cfg["geo"]["bbox"]
    return (w, s, e, n)


def companies(cfg):
    """The river's water companies: the primary `company`, then any `extra_companies`.

    Most catchments are served by one company. A few (mainly on the Welsh border, and some Thames /
    Southern / Wessex edges) are served by two; their config lists the second as
    `"extra_companies": [{"name": ..., "edm_feed": ..., "annual_sheet_match": ...}]`. The orchestrator
    (setup_catchment.py) runs each company-specific step once per company.
    """
    return [cfg["company"]] + list(cfg.get("extra_companies") or [])


NATIONS = ("england", "wales", "border")


def nation(cfg):
    """The river's nation: "england" (the default, every config before Wales), "wales"
    (WALES-ROLLOUT-PLAN.md), or "border" for a river in both (WALES-W5-PLAN.md, W5b): its config lists
    NRW catchments under "nrw" and EA ones under "wfd", and setup_catchment runs both nations' importers. Steps whose source covers England only are skipped for Welsh rivers until
    their Welsh importer exists (setup_catchment.py ENGLAND_ONLY_STEPS)."""
    n = (cfg.get("nation") or "england").lower()
    if n not in NATIONS:
        sys.exit(f"catchment config: unknown nation {n!r} (expected one of {', '.join(NATIONS)})")
    return n
