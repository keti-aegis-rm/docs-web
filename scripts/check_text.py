#!/usr/bin/env python3
"""Checks that nothing private or unwanted is in the tracked files and commit messages.

This repository is public. The documents repository is not, so its document numbers must not
appear here. Tests use the made-up prefix DEMO. Standard library only.

A list of further strings to look for can be kept outside git: put its path in the environment
variable MARKERS_FILE or in .local/markers_path. Without it that part is skipped.
"""
import ast
import csv
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Logos that are meant to be public. The README says where each one comes from.
LOGOS = {f"web/logos/{name}.png" for name in ("aegis-rm", "aegis-rm-icon", "keti", "snu", "enki", "kyoungwoo")}
# Pictures for the user guides, taken with made-up data.
GUIDE = {f"web/guide/{name}.png" for name in ("1_start", "2_form", "3_reply", "4_upload", "5_result", "7_approval")}
BANNED = re.compile("[\u2013\u2014\u00b7\u300c\u300d\u300e\u300f]")
RULES = {
    "real document number or its format": re.compile(r"\bAEGISRM-"),
    "secret": re.compile(r"\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,})|BEGIN (RSA |EC )?PRIVATE KEY-----\s*\n?[A-Za-z0-9+/]{20,}"),
    "internal link": re.compile(r"https?://[\w.-]*dooray\.com|drive\.google\.com"),
    "mail address": re.compile(r"[\w.+-]+@(?!users\.noreply\.github\.com|anthropic\.com)[\w-]+\.(com|kr|net|org)\b"),
    "HTML set from a string": re.compile(r"\.(inner|outer)HTML\b|insertAdjacentHTML|document\.write\("),
}


def git(*args):
    return subprocess.run(["git", "-C", str(ROOT), "-c", "core.quotePath=false", *args], capture_output=True, text=True, check=True).stdout


def markers():
    pointer = ROOT / ".local/markers_path"
    path = os.environ.get("MARKERS_FILE") or (pointer.read_text(encoding="utf-8").strip() if pointer.exists() else "")
    if not path or not Path(path).is_file():
        return None
    lines = (line.strip() for line in Path(path).read_text(encoding="utf-8").splitlines())
    return [line for line in lines if line and not line.startswith("#")]


def from_documents():
    """Numbers, titles and type codes of the documents repository, when a clone is next to this one."""
    docs = Path(os.environ.get("DOCS_DIR") or ROOT.parent / "docs")
    if not (docs / "numbers.csv").is_file():
        return None
    words = set()
    with open(docs / "numbers.csv", encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            words |= {row["docid"], row["title"]}
    types = re.search(r"^TYPES = (\{.*?\})", (docs / "tools/hwpx_meta.py").read_text(encoding="utf-8"), re.S | re.M)
    words |= set(ast.literal_eval(types[1]))
    return re.compile("|".join(rf"(?<!\w){re.escape(w)}(?!\w)" for w in sorted(words) if w))


def main():
    texts = {"commit messages": git("log", "--format=%an <%ae>%n%B", "HEAD")}
    found = []
    for name in git("ls-files", "--cached", "--others", "--exclude-standard").splitlines():
        if name == "scripts/check_text.py" or name == "package-lock.json" or name in LOGOS | GUIDE:
            continue
        if name.endswith((".hwpx", ".hwp", ".pdf")):
            found.append(f"{name}: document file")
            continue
        try:
            texts[name] = (ROOT / name).read_text(encoding="utf-8")
        except UnicodeDecodeError:
            found.append(f"{name}: binary file")
    listed, documents = markers(), from_documents()
    for name, text in texts.items():
        for i, line in enumerate(text.splitlines(), 1):
            if BANNED.search(line):
                found.append(f"{name}:{i}: dash or bracket character that the style rules exclude")
        for rule, pattern in RULES.items():
            for m in pattern.finditer(text):
                found.append(f"{name}:{text.count(chr(10), 0, m.start()) + 1}: {rule}")
        if documents and (m := documents.search(text)):
            found.append(f"{name}:{text.count(chr(10), 0, m.start()) + 1}: word from the documents repository")
        for i, marker in enumerate(listed or [], 1):
            if marker in name or marker in text:
                found.append(f"{name}: marker {i}")
    print(f"{len(texts)} texts, {len(found)} problems" + ("" if listed is not None else " (no marker list on this machine, skipped)")
          + ("" if documents else " (no clone of the documents repository, skipped)"))
    print("\n".join(found))
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
