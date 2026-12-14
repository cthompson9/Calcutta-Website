"""Replay an already captured state/config without DB access or publication."""
import argparse
import hashlib
import json
from pathlib import Path
import time

import run_mtm
import simulate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--capture", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    raw = args.capture.read_bytes()
    capture = json.loads(raw)
    state, config = capture["state"], capture["config"]
    # JSONB sorts object keys. Entries retain the exporter's team order, which
    # determines the seeded simulation and the original division insertion order.
    order = [entry["team"] for entry in state["entries"]]
    if len(order) != 32 or set(order) != set(state["realized"]):
        raise ValueError("capture does not retain the complete original entry order")
    state["realized"] = {t: state["realized"][t] for t in order}
    original_divisions = state["divisions"]
    divisions = {}
    for team in order:
        division = next(d for d, ts in original_divisions.items() if team in ts)
        divisions.setdefault(division, []).append(team)
    state["divisions"] = divisions
    runtime = simulate.RuntimeDiagnostics()
    started = time.perf_counter()
    try:
        result = run_mtm.build_snapshot(config, state, runtime)
    except Exception as error:
        result = {"status": "failed", "error": str(error),
                  "diagnostics": {"runtime": runtime.snapshot()}}
    result["replay"] = {
        "capture_id": capture.get("id"), "capture_sha256": hashlib.sha256(raw).hexdigest(),
        "input_unchanged": args.capture.read_bytes() == raw,
        "publishing": False, "database_access": False,
        "restored_export_order": True, "elapsed_seconds": time.perf_counter() - started,
        "effective_configuration": config,
    }
    args.out.write_text(json.dumps(result, indent=2))
    print(json.dumps({"status": result["status"], "error": result.get("error"),
                      "elapsed_seconds": result["replay"]["elapsed_seconds"]}))
    return 0 if result["status"] == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(main())
