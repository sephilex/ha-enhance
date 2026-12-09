"""Behavioral tests for privacy_guard. Sensitive samples are built at runtime so this file never trips the guard."""
import unittest

import privacy_guard as pg


def ip(*octets: int) -> str:
    return ".".join(str(o) for o in octets)


class ScanTextTests(unittest.TestCase):
    def flagged(self, text: str) -> bool:
        return bool(pg.scan_text("sample.md", text))

    def test_private_ips_are_flagged_in_common_contexts(self):
        for sample in (
            f"address is {ip(192, 168, 1, 10)}.",
            f"{ip(192, 168, 1, 10)}:8123",
            f"({ip(10, 0, 0, 1)})",
            f"host {ip(172, 20, 3, 4)}",
            f"tailscale {ip(100, 100, 1, 2)}",
            f"link-local {ip(169, 254, 1, 2)}",
        ):
            with self.subTest(sample=sample):
                self.assertTrue(self.flagged(sample))

    def test_non_ips_and_documentation_ranges_are_not_flagged(self):
        for sample in (
            "1.10.0.0.1",
            "v" + ip(10, 0, 0, 1),
            ip(10, 0, 0, 1) + ".5",
            "version 10.4.2",
            f"example {ip(192, 0, 2, 10)}",
            f"public {ip(8, 8, 8, 8)}",
            f"not cgnat {ip(100, 128, 0, 1)}",
        ):
            with self.subTest(sample=sample):
                self.assertFalse(self.flagged(sample))

    def test_jwt_and_private_keys_are_flagged(self):
        token = ".".join(["eyJ" + "a" * 12, "b" * 12, "c" * 12])
        self.assertTrue(self.flagged(f"token={token}"))
        self.assertTrue(self.flagged("-----BEGIN " + "RSA PRIVATE KEY-----"))
        self.assertTrue(self.flagged("-----BEGIN PGP " + "PRIVATE KEY BLOCK-----"))

    def test_lockfile_mode_skips_jwt_but_still_checks_ips(self):
        token = ".".join(["eyJ" + "a" * 12, "b" * 12, "c" * 12])
        self.assertEqual(pg.scan_text("uv.lock", token, check_jwt=False), [])
        self.assertTrue(pg.scan_text("uv.lock", f"url = http://{ip(10, 1, 2, 3)}/simple", check_jwt=False))


class DecodeTests(unittest.TestCase):
    def test_utf16_and_invalid_utf8_files_are_still_scanned(self):
        secret = f"host {ip(192, 168, 0, 5)}"
        self.assertTrue(pg.scan_text("a.md", pg.decode(secret.encode("utf-16"))))
        self.assertTrue(pg.scan_text("b.md", pg.decode(b"\x80\x81 bad bytes\n" + secret.encode())))


class ForbiddenPathTests(unittest.TestCase):
    def test_forbidden_paths_at_any_depth(self):
        for path in (
            ".local/HOME-CONTEXT.md",
            "frontend/.local/x.md",
            "private-assets/floor.webp",
            "config.local.yaml",
            ".env",
            ".env.production",
            "deploy.env",
        ):
            with self.subTest(path=path):
                self.assertTrue(pg.is_forbidden_path(path))

    def test_allowed_paths(self):
        for path in (".env.example", ".env.sample", "frontend/src/App.tsx", "docs/agents/domain.md"):
            with self.subTest(path=path):
                self.assertFalse(pg.is_forbidden_path(path))


if __name__ == "__main__":
    unittest.main()
