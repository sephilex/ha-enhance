#!/usr/bin/env python3
"""Fail if tracked files could leak private data into this public repository.

Documentation examples must use RFC 5737 addresses (192.0.2.0/24, 198.51.100.0/24,
203.0.113.0/24), which this guard never flags.
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path, PurePosixPath

BINARY_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".ico", ".woff", ".woff2", ".ttf", ".otf",
    ".zip", ".gz", ".pdf", ".mp4", ".mov",
}
# Lockfiles are still scanned for private IPs (a private mirror URL would leak there);
# only the JWT check is skipped because integrity hashes are noisy.
LOCKFILES = {"pnpm-lock.yaml", "uv.lock", "package-lock.json", "yarn.lock"}
FORBIDDEN_DIRS = {".local", "local", "private", "private-assets"}
ENV_ALLOWED = {".env.example", ".env.sample", ".env.template"}

PRIVATE_KEY = re.compile("-----BEGIN [A-Z ]*" + "PRIVATE KEY(?: BLOCK)?-----")
JWT = re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")
OCTET = r"(?:25[0-5]|2[0-4]\d|1?\d?\d)"
PRIVATE_IPV4 = re.compile(
    r"(?<![\w.])(?:"
    rf"10\.{OCTET}\.{OCTET}\.{OCTET}"
    rf"|192\.168\.{OCTET}\.{OCTET}"
    rf"|172\.(?:1[6-9]|2\d|3[01])\.{OCTET}\.{OCTET}"
    rf"|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.{OCTET}\.{OCTET}"  # CGNAT (e.g. Tailscale)
    rf"|169\.254\.{OCTET}\.{OCTET}"  # link-local
    r")(?![\w])(?!\.\d)"
)
PRIVATE_IPV6_ULA = re.compile(r"(?<![\w:])f[cd][0-9a-f]{2}(?::[0-9a-f]{0,4}){2,7}(?![\w:])", re.IGNORECASE)


def is_forbidden_path(path: str) -> bool:
    posix = PurePosixPath(path)
    if any(part in FORBIDDEN_DIRS for part in posix.parts[:-1]):
        return True
    name = posix.name
    if name == "deploy.env" or name.startswith("config.local."):
        return True
    return name.startswith(".env") and name not in ENV_ALLOWED


def decode(data: bytes) -> str:
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace")
    return data.decode("utf-8", errors="replace")


def scan_text(label: str, text: str, check_jwt: bool = True) -> list[str]:
    problems: list[str] = []
    for lineno, line in enumerate(text.splitlines(), 1):
        if PRIVATE_KEY.search(line):
            problems.append(f"{label}:{lineno}: private key block")
        if check_jwt and JWT.search(line):
            problems.append(f"{label}:{lineno}: JWT-like token")
        if PRIVATE_IPV4.search(line) or PRIVATE_IPV6_ULA.search(line):
            problems.append(f"{label}:{lineno}: private IP address")
    return problems


def tracked_files() -> list[str]:
    out = subprocess.run(["git", "ls-files", "-z"], check=True, capture_output=True, text=True).stdout
    return [p for p in out.split("\0") if p]


def main() -> int:
    problems: list[str] = []
    for path in tracked_files():
        if is_forbidden_path(path):
            problems.append(f"{path}: forbidden private file is tracked")
            continue
        posix = PurePosixPath(path)
        if posix.suffix.lower() in BINARY_EXTENSIONS:
            continue
        try:
            text = decode(Path(path).read_bytes())
        except FileNotFoundError:
            continue
        problems += scan_text(path, text, check_jwt=posix.name not in LOCKFILES)
    if problems:
        print("privacy-guard failed:")
        for item in problems:
            print(f"  - {item}")
        return 1
    print("privacy-guard passed: no private files, keys, tokens, or private IPs tracked.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
