"""Verify that every named security regression actually ran and passed."""
import json
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path


def check():
    rules = json.loads(Path("security-invariants.json").read_text(encoding="utf-8"))
    if not rules or len({rule["id"] for rule in rules}) != len(rules):
        raise SystemExit("Security invariants must be present and have unique IDs.")
    files = sorted({rule["file"] for rule in rules})
    with tempfile.TemporaryDirectory() as directory:
        report = Path(directory) / "results.xml"
        subprocess.run(["bun", "test", "--reporter=junit", f"--reporter-outfile={report}", *files], check=True)
        results = ET.parse(report)
    passed = {
        (case.get("file"), case.get("name"))
        for case in results.iter("testcase")
        if not any(case.find(tag) is not None for tag in ("skipped", "failure", "error"))
        and int(case.get("assertions", "0")) > 0
    }
    missing = [rule["id"] for rule in rules if (rule["file"], rule["test"]) not in passed]
    if missing:
        raise SystemExit("Missing, skipped or unasserted security tests: " + ", ".join(missing))
    print(f"Verified {len(rules)} security invariants.")


if __name__ == "__main__":
    check()
