"""Fail on new Rust advisories, changed affected versions or scanner failures."""
import json
import subprocess
import sys
from pathlib import Path


def findings(report):
    return {
        (package["package"]["purl"], issue["id"])
        for result in report["results"]
        for package in result["packages"]
        for issue in package["vulnerabilities"]
    }


def main(scanner):
    scan = subprocess.run(
        [scanner, "scan", "source", "--lockfile=./src-tauri/Cargo.lock", "--format=json"],
        stdout=subprocess.PIPE,
    )
    if scan.returncode not in (0, 1):
        raise SystemExit(f"OSV failed with status {scan.returncode}")
    current = findings(json.loads(scan.stdout))
    if scan.returncode == 1 and not current:
        raise SystemExit("OSV failed without reporting any advisories")
    baseline = json.loads(Path("rust-advisories.json").read_text(encoding="utf-8"))
    known = {(package, advisory) for package, ids in baseline.items() for advisory in ids}
    for package, advisory in sorted(current):
        print(f"{'Known' if (package, advisory) in known else 'New'}: {package} {advisory}")
    if current - known:
        raise SystemExit("New Rust advisories require review.")
    if known - current:
        raise SystemExit("Remove resolved Rust advisories from rust-advisories.json.")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "osv-scanner")
