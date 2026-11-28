#!/usr/bin/env python3
"""Export the FD protocol repository's own test corpus as JSON fixtures for the workbench.

The workbench is built from the pinned spec alone. This exporter takes *data* — never code —
from the protocol repository (fd-protocol), so the workbench's generated contract can be
cross-checked against an implementation it shares nothing with:

  negatives.json      must-fail payloads (spec/validate_examples.py NEGATIVES), each fully
                      built: the schema it targets, the defective instance, the expected reason
  figures.json        every money figure in the worked examples, as the reference computation
                      (spec/example_figures.py) produces it
  inventory.csv       spec/generated/fd-action-inventory.csv, verbatim
  prd.json            requirement, design-principle and use-case ids from fd-prd-v3.md
  scenarios.json      the numbered certification scenarios (docs-site testing.md)
  PROVENANCE.json     SHA-256 of every source read, and the pinned spec it applies to

Usage (needs PyYAML and jsonschema>=4.18, as the protocol repository's own tools do):
    python3 -I export_corpus.py --protocol <fd-protocol dir> --out <fd/upstream>

Nothing is written inside the protocol repository.
"""
from __future__ import annotations

import argparse
import copy
import csv
import hashlib
import importlib.util
import io
import json
import re
import sys
from pathlib import Path


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def dump(path: Path, value) -> None:
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")


def export_negatives(spec_dir: Path, spec_path: Path) -> list[dict]:
    ve = load_module("fd_validate_examples", spec_dir / "validate_examples.py")
    bundle = ve.Bundle(spec_path)
    out = []
    for case in ve.NEGATIVES:
        schema_ptr = bundle.target(case.target)
        example = (ve.resolve(bundle.doc, case.base) if case.base.startswith("/")
                   else bundle.components["examples"][case.base])
        base = copy.deepcopy(example["value"])
        instance = ve.resolve(base, case.at) if case.at else base
        original = copy.deepcopy(instance)
        if bundle.errors(schema_ptr, original):
            raise SystemExit(f"{case.name}: base is invalid upstream; refusing to export")
        case.defect(instance)
        errors = list(ve.flatten(bundle.errors(schema_ptr, instance)))
        if not any(ve.matches(e, case.expect) for e in errors):
            raise SystemExit(f"{case.name}: not rejected upstream for its stated reason; refusing to export")
        keyword, suffix, fragment = case.expect
        out.append({
            "name": case.name,
            "target": list(case.target),
            "schemaPointer": schema_ptr,
            "base": case.base,
            "at": case.at,
            "valid": original,
            "invalid": instance,
            "expect": {"keyword": keyword, "pathSuffix": suffix, "messageFragment": fragment},
        })
    return out


def export_figures(spec_dir: Path) -> list[dict]:
    ef = load_module("fd_example_figures", spec_dir / "example_figures.py")
    rows = ef.worked_figures()
    out = []
    for row in rows:
        if len(row) != 4:
            raise SystemExit(f"unexpected figure row shape: {row!r}")
        example, pointer, value, note = row
        out.append({"example": example, "pointer": pointer, "value": value, "note": note})
    return out


# A requirement is defined at the start of a line, in one of these forms (fd-prd-v3.md):
#   **FD-PRD-09 [P0]** text                     **FD-CON-03 [P0] — Title.** text
#   **FD-CAP-04 [P0 for partial withdrawal; P1 generally]** text
#   **FD-PER-01** text                          | **FD-NFR-02** | text |
REQ_DEF = re.compile(r"^\*\*(FD-[A-Z]{3}-[0-9]{2}[a-z]?)(?=[\s\[*])\s*(?:\[([^\]]+)\])?(.*)$")
REQ_ROW = re.compile(r"^\|\s*\*\*(FD-[A-Z]{3}-[0-9]{2}[a-z]?)\*\*\s*\|\s*(.*?)\s*\|")
DP_ROW = re.compile(r"^\|\s*\*\*(DP-[0-9]+)\*\*\s*\|\s*(.*?)\s*\|\s*$")


def clean(text: str) -> str:
    text = text.replace("**", "")
    return re.sub(r"^\s*[—-]\s*", "", text).strip()
UC_ROW = re.compile(r"^\|\s*\*\*(UC-[0-9]{2})\*\*\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|")


def first_sentence(text: str) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    m = re.match(r"(.+?\.)(\s|$)", text)
    return (m.group(1) if m else text)[:300]


def export_prd(prd: Path) -> dict:
    requirements, principles, use_cases = {}, {}, {}
    def define(rid: str, phase_text: str | None, text: str) -> None:
        if rid in requirements:
            raise SystemExit(f"{rid} is defined twice in the PRD")
        phases = sorted(set(re.findall(r"\bP[0-9]\b", phase_text or "")))
        requirements[rid] = {
            # The earliest phase named; the verbatim bracket text keeps any qualification.
            "phase": phases[0] if phases else None,
            "phaseText": phase_text,
            "text": first_sentence(clean(text)),
        }

    for line in prd.read_text(encoding="utf-8").splitlines():
        if m := REQ_DEF.match(line):
            rid, phase_text, text = m.groups()
            define(rid, phase_text.strip() if phase_text else None, text)
        elif m := REQ_ROW.match(line):
            rid, text = m.groups()
            define(rid, None, text)
        elif m := DP_ROW.match(line):
            pid, text = m.groups()
            title = re.sub(r"\*\*", "", text.split("|")[0]).strip()
            principles.setdefault(pid, {"text": first_sentence(title)})
        elif m := UC_ROW.match(line):
            uid, title, actor = m.groups()
            use_cases.setdefault(uid, {"title": re.sub(r"\*\*", "", title).strip(), "actor": re.sub(r"\*\*", "", actor).strip()})
    return {"requirements": requirements, "principles": principles, "useCases": use_cases}


SCENARIO = re.compile(r"^([0-9]+)\. (.*)$")


def export_scenarios(testing: Path) -> list[dict]:
    out, section, current = [], None, None
    for line in testing.read_text(encoding="utf-8").splitlines():
        if line.startswith("### "):
            section = line[4:].strip()
            current = None
        elif m := SCENARIO.match(line):
            current = {"number": int(m.group(1)), "section": section, "text": m.group(2).strip()}
            out.append(current)
        elif current is not None and line.startswith("   ") and line.strip():
            current["text"] += " " + line.strip()
        else:
            current = None
    numbers = [s["number"] for s in out]
    if numbers != list(range(1, len(out) + 1)):
        raise SystemExit(f"scenarios are not numbered 1..n without gaps: {numbers}")
    for s in out:
        s["text"] = re.sub(r"\s+", " ", s["text"])
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--protocol", type=Path, required=True, help="the fd-protocol repository")
    ap.add_argument("--out", type=Path, required=True, help="where to write the fixtures (fd/upstream)")
    ap.add_argument("--pinned-spec", type=Path, required=True, help="the workbench's pinned spec")
    args = ap.parse_args()

    root = args.protocol.resolve()
    spec_dir = root / "spec"
    spec_path = spec_dir / "ondc-fd-protocol.yaml"
    pinned = sha256(args.pinned_spec)
    if sha256(spec_path) != pinned:
        raise SystemExit(f"the protocol repository's spec ({sha256(spec_path)}) is not the pinned spec ({pinned})")

    sources = {
        "spec/ondc-fd-protocol.yaml": spec_path,
        "spec/validate_examples.py": spec_dir / "validate_examples.py",
        "spec/example_figures.py": spec_dir / "example_figures.py",
        "spec/generated/fd-action-inventory.csv": spec_dir / "generated" / "fd-action-inventory.csv",
        "fd-prd-v3.md": root / "fd-prd-v3.md",
        "docs-site/docs/getting-started/testing.md": root / "docs-site" / "docs" / "getting-started" / "testing.md",
        "CHANGELOG-v0.1.4.md": root / "CHANGELOG-v0.1.4.md",
    }
    args.out.mkdir(parents=True, exist_ok=True)

    negatives = export_negatives(spec_dir, spec_path)
    figures = export_figures(spec_dir)
    prd = export_prd(sources["fd-prd-v3.md"])
    scenarios = export_scenarios(sources["docs-site/docs/getting-started/testing.md"])
    inventory = sources["spec/generated/fd-action-inventory.csv"].read_text(encoding="utf-8")
    rows = list(csv.DictReader(io.StringIO(inventory)))

    dump(args.out / "negatives.json", negatives)
    dump(args.out / "figures.json", figures)
    dump(args.out / "prd.json", prd)
    dump(args.out / "scenarios.json", scenarios)
    (args.out / "inventory.csv").write_text(inventory, encoding="utf-8")
    dump(args.out / "PROVENANCE.json", {
        "note": "Data exported from the FD protocol repository for cross-checking only. Not normative: the pinned spec is.",
        "exporter": "fd/tools/upstream-import/export_corpus.py",
        "appliesToSpecSha256": pinned,
        "sources": {name: sha256(path) for name, path in sources.items()},
        "counts": {
            "negatives": len(negatives),
            "figures": len(figures),
            "inventoryRows": len(rows),
            "prdRequirements": len(prd["requirements"]),
            "prdPrinciples": len(prd["principles"]),
            "prdUseCases": len(prd["useCases"]),
            "scenarios": len(scenarios),
        },
    })
    print(f"exported {len(negatives)} negatives, {len(figures)} figures, {len(rows)} inventory rows, "
          f"{len(prd['requirements'])} requirements, {len(prd['principles'])} principles, "
          f"{len(prd['useCases'])} use cases, {len(scenarios)} scenarios")
    return 0


if __name__ == "__main__":
    sys.exit(main())
