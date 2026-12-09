#!/usr/bin/env python3
"""Fail if tracked files could leak private data into this public repository."""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import PurePosixPath

BINARY_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".ico", ".woff", ".woff2", ".ttf", ".otf",
    ".zip", ".gz", ".pdf", ".mp4", ".mov",
}
LOCKFILES = {"pnpm-lock.yaml", "uv.lock", "package-lock.json", "yarn.lock"}
FORBIDDEN_PREFIXES = (".local/", "local/", "private/")
FORBIDDEN_NAMES = {".env", "deploy.env"}

PRIVATE_KEY = re.compile("-----BEGIN [A-Z ]*" + "PRIVATE KEY-----")
JWT = re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")
OCTET = r"(?:25[0-5]|2[0-4]\d|1?\d?\d)"
PRIVATE_IPV4 = re.compile(
    rf"(?<![\w.])(?:10\.{OCTET}\.{OCTET}\.{OCTET}|192\.168\.{OCTET}\.{OCTET}"
    rf"|172\.(?:1[6-9]|2\d|3[01])\.{OCTET}\.{OCTET})(?![\w.])"
)


def tracked_files() -> list[str]:
    out = subprocess.run(["git", "ls-files", "-z"], check=True, capture_output=True, text=True).stdout
    return [p for p in out.split("\0") if p]


def main() -> int:
    problems: list[str] = []
    for path in tracked_files():
        posix = PurePosixPath(path)
        name = posix.name
        if path.startswith(FORBIDDEN_PREFIXES) or name in FORBIDDEN_NAMES or (
            name.startswith(".env") and name.endswith(".local")
        ):
            problems.append(f"{path}: forbidden private file is tracked")
            continue
        if posix.suffix.lower() in BINARY_EXTENSIONS or name in LOCKFILES:
            continue
        try:
            text = open(path, encoding="utf-8").read()
        except (UnicodeDecodeError, FileNotFoundError):
            continue
        for lineno, line in enumerate(text.splitlines(), 1):
            if PRIVATE_KEY.search(line):
                problems.append(f"{path}:{lineno}: private key block")
            if JWT.search(line):
                problems.append(f"{path}:{lineno}: JWT-like token")
            if PRIVATE_IPV4.search(line):
                problems.append(f"{path}:{lineno}: private IPv4 address")
    if problems:
        print("privacy-guard failed:")
        for item in problems:
            print(f"  - {item}")
        return 1
    print("privacy-guard passed: no private files, keys, tokens, or private IPs tracked.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
