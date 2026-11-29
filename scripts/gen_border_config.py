#!/usr/bin/env python3
"""
Write the catchment config for a river in both England and Wales (WALES-W5-PLAN.md, W5b): the NRW Cycle 3
operational catchments for its Welsh side and the EA Cycle 2 ones for its English side.

  python3 scripts/gen_border_config.py --slug lugg-arrow --name "Lugg and Arrow" --name-cy "Llugwy ac Arwy" \
      --nrw-opcat "Arrow Lugg and Frome" --ea-opcat 3014

Runs gen_wales_config.py (which writes config/catchments/<slug>.json with the "nrw" block, Dŵr Cymru as the
company and the NRW water bodies) and gen_catchment_config.py --print for the EA catchments, then merges:
  * "nation": "border"
  * "wfd.wb_ids": both sets (NRW and the EA share GB water body ids, so each importer finds its own)
  * "wfd.estuary_opcat_ids" / "estuary_opcat_id": the EA's, for the English boundary step
  * "ea": {"opcat_ids": [...]} for the record
  * "geo": the bbox covering both, centre and radius recomputed
The company stays Dŵr Cymru: its live feed and annual returns cover its English sites too.
Refuses to overwrite an existing config unless --force (the org_id is kept).
"""
import argparse
import json
import math
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_DIR = os.path.join(HERE, "..", "config", "catchments")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--slug", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--name-cy")
    ap.add_argument("--nrw-opcat", action="append", required=True, help="NRW operational catchment name (repeatable)")
    ap.add_argument("--ea-opcat", required=True, help="EA operational catchment id(s), comma-separated")
    ap.add_argument("--ea-skip-estuary", action="append", type=int, default=[],
                    help="EA estuary opcat id to leave out, e.g. a shared one like the Severn's (repeatable)")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()

    path = os.path.join(CONFIG_DIR, f"{a.slug}.json")
    wales_cmd = [sys.executable, os.path.join(HERE, "gen_wales_config.py"), "--slug", a.slug, "--name", a.name]
    if a.name_cy:
        wales_cmd += ["--name-cy", a.name_cy]
    for o in a.nrw_opcat:
        wales_cmd += ["--opcat", o]
    if a.force:
        wales_cmd.append("--force")
    r = subprocess.run(wales_cmd, capture_output=True, text=True)
    sys.stderr.write(r.stderr)
    if r.returncode != 0:
        sys.exit(f"gen_wales_config.py failed:\n{r.stdout}")
    with open(path) as f:
        cfg = json.load(f)

    r = subprocess.run([sys.executable, os.path.join(HERE, "gen_catchment_config.py"), a.ea_opcat, a.slug,
                        cfg["org_id"], "--river", a.name, "--print"]
                       + [x for e in a.ea_skip_estuary for x in ("--skip-estuary", str(e))],
                       capture_output=True, text=True)
    sys.stderr.write(r.stderr)
    if r.returncode != 0:
        sys.exit(f"gen_catchment_config.py failed:\n{r.stdout}")
    out = r.stdout
    en = json.loads(out[out.index("{"):])

    ew, cw = en.get("wfd", {}), cfg.setdefault("wfd", {})
    cw["wb_ids"] = sorted(set(cw.get("wb_ids", [])) | set(ew.get("wb_ids", [])))
    for k in ("estuary_opcat_ids", "estuary_opcat_id"):
        if ew.get(k) is not None:
            cw[k] = ew[k]
    cw.setdefault("buffer_m", ew.get("buffer_m", 150))
    cfg["nation"] = "border"
    cfg["ea"] = {"opcat_ids": [int(x) for x in a.ea_opcat.split(",") if x.strip()]}

    # bbox is [south, west, north, east]
    b1, b2 = cfg["geo"]["bbox"], en["geo"]["bbox"]
    s, w, n, e = min(b1[0], b2[0]), min(b1[1], b2[1]), max(b1[2], b2[2]), max(b1[3], b2[3])
    cfg["geo"]["bbox"] = [round(s, 3), round(w, 3), round(n, 3), round(e, 3)]
    clat, clng = (s + n) / 2, (w + e) / 2
    cfg["geo"]["centre"] = [round(clat, 4), round(clng, 4)]
    half_diag = math.hypot((n - s) / 2 * 111, (e - w) / 2 * 111 * math.cos(math.radians(clat)))
    cfg["geo"]["radius_km"] = int(math.ceil(half_diag))
    cfg.setdefault("provenance", {})
    if isinstance(cfg["provenance"], dict):
        cfg["provenance"]["border"] = f"EA opcats {a.ea_opcat} merged by gen_border_config.py"

    with open(path, "w") as f:
        f.write(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
    print(f"wrote {path}: border river, {len(cw['wb_ids'])} water bodies, bbox {cfg['geo']['bbox']}")


if __name__ == "__main__":
    main()
