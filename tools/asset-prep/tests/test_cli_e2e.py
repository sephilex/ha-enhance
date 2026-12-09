"""End-to-end CLI behavioral tests for ha-asset-prep."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import jsonschema
import pytest
from PIL import Image

from ha_asset_prep import cli
from ha_asset_prep.validator import EMBEDDED_FLOOR_MANIFEST_V1_SCHEMA
from conftest import create_rgba_rect_image, create_svg_file, write_json

HASHED_WEBP_RE = re.compile(r"^(?:.+/)?[a-z0-9-]+\.[a-f0-9]{10}\.webp$")
HASHED_SVG_RE = re.compile(r"^(?:.+/)?[a-z0-9-]+\.[a-f0-9]{10}\.svg$")


def _validate_manifest(manifest: dict, schema_path: Path) -> None:
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    jsonschema.Draft202012Validator(schema).validate(manifest)


class TestModeALightsJson:
    def test_prepare_lights_json_crops_hashes_skips_transparent_and_maps_entities(
        self, tmp_path: Path, repo_schema_path: Path
    ) -> None:
        input_dir = tmp_path / "floor-ground"
        output_dir = tmp_path / "out-ground"
        report_path = tmp_path / "report.json"

        create_rgba_rect_image(
            input_dir / "base.png",
            (1600, 1000),
            fill=(24, 32, 48, 255),
        )
        # Glow bbox: x=[200..520), y=[150..410) => 320x260
        create_rgba_rect_image(
            input_dir / "living_ceiling.png",
            (1600, 1000),
            rects=[((200, 150, 520, 410), (255, 200, 100, 220))],
        )
        # Glow bbox with faint noise (alpha=3) outside main box [900..1100)x[200..380)
        create_rgba_rect_image(
            input_dir / "kitchen_island.png",
            (1600, 1000),
            rects=[
                ((10, 10, 40, 40), (255, 255, 255, 3)),
                ((900, 200, 1100, 380), (255, 190, 90, 210)),
            ],
        )
        # Fully transparent overlay -> must be skipped
        create_rgba_rect_image(
            input_dir / "empty_sconce.png",
            (1600, 1000),
            fill=(0, 0, 0, 0),
        )
        # Screen overlay -> media_player.<slug> fallback
        create_rgba_rect_image(
            input_dir / "lounge_tv.png",
            (1600, 1000),
            rects=[((400, 700, 600, 820), (120, 180, 255, 200))],
        )

        write_json(
            input_dir / "lights.json",
            {
                "schemaVersion": 3,
                "floorId": "ground",
                "baseImage": "base.png",
                "floorPlanImage": "plan-ignored-in-manifest.png",
                "resolution": {"width": 1600, "height": 1000},
                "groups": [
                    {
                        "id": "living-ceiling",
                        "groupId": "grp-living",
                        "name": "Living Ceiling",
                        "file": "living_ceiling.png",
                        "anchor": {"x": 0.31, "y": 0.42},
                        "enabledInEditor": True,
                        "lights": ["light.demo_from_lights_array"],
                    },
                    {
                        "id": "kitchen-island",
                        "name": "Kitchen Island",
                        "file": "kitchen_island.png",
                        "anchor": {"x": 0.7, "y": 0.38},
                        "lights": ["", "light.demo_kitchen_main", "light.demo_kitchen_aux"],
                    },
                    {
                        "id": "empty-sconce",
                        "name": "Empty Sconce",
                        "file": "empty_sconce.png",
                        "anchor": {"x": 0.15, "y": 0.25},
                    },
                ],
                "screens": [
                    {
                        "id": "lounge-tv",
                        "itemId": "screen-1",
                        "name": "Lounge TV",
                        "file": "lounge_tv.png",
                        "anchor": {"x": 0.5, "y": 0.76},
                    }
                ],
                "vehicles": [{"id": "car-1", "name": "Ignored Vehicle"}],
            },
        )

        entity_map_path = tmp_path / "entity-map.json"
        write_json(
            entity_map_path,
            {
                "grp-living": "light.demo_custom_living_override",
            },
        )

        exit_code = cli.main(
            [
                "prepare",
                "--input",
                str(input_dir),
                "--output",
                str(output_dir),
                "--entity-map",
                str(entity_map_path),
                "--asset-prefix",
                "floors/ground/",
                "--alpha-threshold",
                "5",
                "--blend-mode",
                "plus-lighter",
                "--quality",
                "85",
                "--schema",
                str(repo_schema_path),
                "--report",
                str(report_path),
            ]
        )
        assert exit_code == 0

        manifest_path = output_dir / "floor-manifest.json"
        assert manifest_path.is_file()
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        _validate_manifest(manifest, repo_schema_path)

        assert manifest["schemaVersion"] == 1
        assert manifest["floorId"] == "ground"
        assert manifest["sourceWidth"] == 1600
        assert manifest["sourceHeight"] == 1000
        assert HASHED_WEBP_RE.match(manifest["baseImage"])
        assert manifest["baseImage"].startswith("floors/ground/base.")
        assert "floorPlanImage" not in manifest

        base_rel = manifest["baseImage"].removeprefix("floors/ground/")
        assert (output_dir / base_rel).is_file()

        overlays = {ov["id"]: ov for ov in manifest["overlays"]}
        assert set(overlays.keys()) == {"living-ceiling", "kitchen-island", "lounge-tv"}
        assert "empty-sconce" not in overlays

        living = overlays["living-ceiling"]
        assert living["entityId"] == "light.demo_custom_living_override"
        assert living["cropX"] == 200
        assert living["cropY"] == 150
        assert living["width"] == 320
        assert living["height"] == 260
        assert living["sourceWidth"] == 1600
        assert living["sourceHeight"] == 1000
        assert living["blendMode"] == "plus-lighter"
        assert HASHED_WEBP_RE.match(living["image"])
        assert living["image"].startswith("floors/ground/")

        with Image.open(output_dir / living["image"].removeprefix("floors/ground/")) as cropped_img:
            assert cropped_img.format == "WEBP"
            assert cropped_img.size == (320, 260)

        # Noise rect (alpha=3 <= threshold=5) excluded from bbox!
        kitchen = overlays["kitchen-island"]
        assert kitchen["entityId"] == "light.demo_kitchen_main"
        assert (kitchen["cropX"], kitchen["cropY"], kitchen["width"], kitchen["height"]) == (
            900,
            200,
            200,
            180,
        )

        tv = overlays["lounge-tv"]
        assert tv["entityId"] == "media_player.lounge_tv"
        assert (tv["cropX"], tv["cropY"], tv["width"], tv["height"]) == (400, 700, 200, 120)

        # Empty sconce must not emit any WebP file
        output_webp_names = sorted(p.name for p in output_dir.glob("*.webp"))
        assert len(output_webp_names) == 4  # 1 base + 3 non-empty overlays
        assert not any("empty-sconce" in name for name in output_webp_names)

        anchors = {a["id"]: a for a in manifest["anchors"]}
        assert anchors["living-ceiling"] == {
            "id": "living-ceiling",
            "entityId": "light.demo_custom_living_override",
            "label": "Living Ceiling",
            "x": 0.31,
            "y": 0.42,
        }
        assert anchors["lounge-tv"]["entityId"] == "media_player.lounge_tv"
        assert anchors["lounge-tv"]["label"] == "Lounge TV"

        report = json.loads(report_path.read_text(encoding="utf-8"))
        assert len(report["processedOverlays"]) == 3
        assert len(report["skippedOverlays"]) == 1
        assert report["skippedOverlays"][0]["id"] == "empty-sconce"
        assert report["totals"]["bytesSaved"] >= 0

    def test_entity_map_precedence_and_deterministic_fallback(
        self, tmp_path: Path, repo_schema_path: Path
    ) -> None:
        input_dir = tmp_path / "floor"
        output_dir = tmp_path / "out"
        create_svg_file(input_dir / "base.svg", 1000, 800)
        for name in ("a.png", "b.png", "c.png"):
            create_rgba_rect_image(
                input_dir / name,
                (1000, 800),
                rects=[((10, 10, 50, 50), (255, 220, 150, 255))],
            )

        write_json(
            input_dir / "lights.json",
            {
                "schemaVersion": 3,
                "baseImage": "base.svg",
                "resolution": {"width": 1000, "height": 800},
                "groups": [
                    {
                        "id": "by-name-group",
                        "name": "Hallway Wall",
                        "entityId": "light.explicit_lower_priority",
                        "file": "a.png",
                    },
                    {
                        "id": "explicit-group",
                        "file": "b.png",
                        "entityId": "light.from_explicit_field",
                        "lights": ["light.from_lights"],
                    },
                    {
                        "id": "Fallback Lamp!",
                        "file": "c.png",
                    },
                ],
            },
        )
        entity_map_path = tmp_path / "map.json"
        write_json(entity_map_path, {"Hallway Wall": "light.mapped_by_name"})

        assert (
            cli.main(
                [
                    "prepare",
                    "--input",
                    str(input_dir),
                    "--output",
                    str(output_dir),
                    "--entity-map",
                    str(entity_map_path),
                    "--schema",
                    str(repo_schema_path),
                ]
            )
            == 0
        )

        manifest = json.loads((output_dir / "floor-manifest.json").read_text(encoding="utf-8"))
        _validate_manifest(manifest, repo_schema_path)
        assert HASHED_SVG_RE.match(manifest["baseImage"])
        assert (output_dir / manifest["baseImage"]).is_file()

        by_id = {ov["id"]: ov["entityId"] for ov in manifest["overlays"]}
        assert by_id["by-name-group"] == "light.mapped_by_name"
        assert by_id["explicit-group"] == "light.from_explicit_field"
        assert by_id["Fallback Lamp!"] == "light.fallback_lamp"


class TestModeBGenericFolder:
    def test_discovers_base_and_overlays_without_lights_json_and_supports_module_entrypoint(
        self, tmp_path: Path, repo_schema_path: Path
    ) -> None:
        input_dir = tmp_path / "Upper Studio!"
        output_dir = tmp_path / "out-upper"

        create_rgba_rect_image(input_dir / "00base.png", (800, 600), fill=(15, 23, 42, 255))
        create_rgba_rect_image(
            input_dir / "01_desk_lamp.png",
            (800, 600),
            rects=[((100, 120, 260, 240), (255, 200, 80, 240))],
        )
        create_rgba_rect_image(
            input_dir / "02_wall_sconce.webp",
            (800, 600),
            rects=[((500, 80, 620, 200), (255, 210, 100, 200))],
        )

        proc = subprocess.run(
            [
                sys.executable,
                "-m",
                "ha_asset_prep",
                "prepare",
                "--input",
                str(input_dir),
                "--output",
                str(output_dir),
                "--lossless",
                "--schema",
                str(repo_schema_path),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, proc.stderr

        manifest = json.loads((output_dir / "floor-manifest.json").read_text(encoding="utf-8"))
        _validate_manifest(manifest, repo_schema_path)
        assert manifest["floorId"] == "upper-studio"
        assert manifest["sourceWidth"] == 800
        assert manifest["sourceHeight"] == 600
        assert [ov["entityId"] for ov in manifest["overlays"]] == [
            "light.01_desk_lamp",
            "light.02_wall_sconce",
        ]
        assert [(ov["cropX"], ov["cropY"], ov["width"], ov["height"]) for ov in manifest["overlays"]] == [
            (100, 120, 160, 120),
            (500, 80, 120, 120),
        ]

    def test_base_override_flag_works_in_mode_b(self, tmp_path: Path, repo_schema_path: Path) -> None:
        input_dir = tmp_path / "attic"
        output_dir = tmp_path / "out-attic"
        create_rgba_rect_image(input_dir / "custom-plan.png", (640, 480), fill=(20, 20, 20, 255))
        create_rgba_rect_image(
            input_dir / "spot.png",
            (640, 480),
            rects=[((50, 60, 150, 160), (255, 220, 120, 255))],
        )

        assert (
            cli.main(
                [
                    "prepare",
                    "--input",
                    str(input_dir),
                    "--output",
                    str(output_dir),
                    "--floor-id",
                    "attic",
                    "--base",
                    "custom-plan.png",
                    "--schema",
                    str(repo_schema_path),
                ]
            )
            == 0
        )

        manifest = json.loads((output_dir / "floor-manifest.json").read_text(encoding="utf-8"))
        _validate_manifest(manifest, repo_schema_path)
        assert manifest["floorId"] == "attic"
        assert len(manifest["overlays"]) == 1
        assert manifest["overlays"][0]["entityId"] == "light.spot"


class TestPreflightAndAtomicStaging:
    @pytest.mark.parametrize(
        ("scenario", "expect_fragment"),
        [
            ("path_traversal_dotdot", "escapes"),
            ("path_traversal_absolute", "relative"),
            ("symlink_escape", "escapes"),
            ("anchor_out_of_range", "anchor"),
            ("dimension_mismatch", "dimensions"),
            ("missing_overlay", "not found"),
            ("bad_json", "JSON"),
            ("bad_resolution", "resolution"),
            ("corrupt_image", "read"),
        ],
    )
    def test_failure_leaves_output_completely_untouched(
        self, tmp_path: Path, repo_schema_path: Path, scenario: str, expect_fragment: str
    ) -> None:
        input_dir = tmp_path / "input"
        output_dir = tmp_path / "output-must-not-exist"
        report_path = tmp_path / "report-must-not-exist.json"
        outside_file = tmp_path / "outside.png"
        create_rgba_rect_image(outside_file, (800, 600), rects=[((0, 0, 10, 10), (255, 0, 0, 255))])

        create_rgba_rect_image(input_dir / "base.png", (800, 600), fill=(10, 10, 10, 255))
        create_rgba_rect_image(
            input_dir / "good.png",
            (800, 600),
            rects=[((10, 10, 50, 50), (255, 200, 100, 255))],
        )

        manifest_data: dict = {
            "schemaVersion": 3,
            "baseImage": "base.png",
            "resolution": {"width": 800, "height": 600},
            "groups": [{"id": "good", "file": "good.png", "anchor": {"x": 0.5, "y": 0.5}}],
        }

        if scenario == "path_traversal_dotdot":
            manifest_data["groups"].append({"id": "bad", "file": "../outside.png"})
        elif scenario == "path_traversal_absolute":
            manifest_data["groups"].append({"id": "bad", "file": str(outside_file)})
        elif scenario == "symlink_escape":
            input_dir.mkdir(parents=True, exist_ok=True)
            os.symlink(outside_file, input_dir / "escape_link.png")
            manifest_data["groups"].append({"id": "bad", "file": "escape_link.png"})
        elif scenario == "anchor_out_of_range":
            manifest_data["groups"][0]["anchor"] = {"x": 1.25, "y": 0.5}
        elif scenario == "dimension_mismatch":
            create_rgba_rect_image(input_dir / "wrong_size.png", (400, 300), fill=(255, 0, 0, 255))
            manifest_data["groups"].append({"id": "wrong", "file": "wrong_size.png"})
        elif scenario == "missing_overlay":
            manifest_data["groups"].append({"id": "missing", "file": "does_not_exist.png"})
        elif scenario == "bad_resolution":
            manifest_data["resolution"] = {"width": 0, "height": 600}
        elif scenario == "corrupt_image":
            (input_dir / "corrupt.png").write_bytes(b"not a png image")
            manifest_data["groups"].append({"id": "corrupt", "file": "corrupt.png"})

        if scenario == "bad_json":
            (input_dir / "lights.json").write_text("{not valid json", encoding="utf-8")
        else:
            write_json(input_dir / "lights.json", manifest_data)

        proc = subprocess.run(
            [
                sys.executable,
                "-m",
                "ha_asset_prep",
                "prepare",
                "--input",
                str(input_dir),
                "--output",
                str(output_dir),
                "--schema",
                str(repo_schema_path),
                "--report",
                str(report_path),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode != 0
        assert expect_fragment.lower() in (proc.stderr + proc.stdout).lower()
        assert not output_dir.exists()
        assert not report_path.exists()

    def test_existing_output_directory_is_not_modified_on_failure(
        self, tmp_path: Path, repo_schema_path: Path
    ) -> None:
        input_dir = tmp_path / "input"
        output_dir = tmp_path / "existing-output"
        output_dir.mkdir(parents=True)
        sentinel = output_dir / "keep-me.txt"
        sentinel.write_text("untouched", encoding="utf-8")

        create_rgba_rect_image(input_dir / "base.png", (800, 600), fill=(10, 10, 10, 255))
        create_rgba_rect_image(input_dir / "bad_size.png", (400, 300), fill=(255, 0, 0, 255))
        write_json(
            input_dir / "lights.json",
            {
                "schemaVersion": 3,
                "baseImage": "base.png",
                "resolution": {"width": 800, "height": 600},
                "groups": [{"id": "bad", "file": "bad_size.png"}],
            },
        )

        exit_code = cli.main(
            [
                "prepare",
                "--input",
                str(input_dir),
                "--output",
                str(output_dir),
                "--schema",
                str(repo_schema_path),
            ]
        )
        assert exit_code != 0
        assert sorted(p.name for p in output_dir.iterdir()) == ["keep-me.txt"]
        assert sentinel.read_text(encoding="utf-8") == "untouched"


class TestGenerateDemoSubcommand:
    def test_generate_demo_creates_cropped_webps_cleans_stale_and_validates_manifests(
        self, tmp_path: Path, repo_schema_path: Path
    ) -> None:
        public_demo_dir = tmp_path / "public" / "demo"
        manifests_dir = tmp_path / "src" / "demo" / "manifests"
        public_demo_dir.mkdir(parents=True)

        # Existing base SVGs must NOT be overwritten; stale overlay-*.webp MUST be cleaned
        existing_ground_svg = public_demo_dir / "ground-floor.svg"
        existing_ground_svg.write_text("<svg>keep-ground</svg>", encoding="utf-8")
        stale_webp = public_demo_dir / "overlay-stale.0123456789.webp"
        stale_webp.write_bytes(b"stale")

        exit_code = cli.main(
            [
                "generate-demo",
                "--public-demo-dir",
                str(public_demo_dir),
                "--manifests-dir",
                str(manifests_dir),
                "--schema",
                str(repo_schema_path),
            ]
        )
        assert exit_code == 0

        assert not stale_webp.exists()
        assert existing_ground_svg.read_text(encoding="utf-8") == "<svg>keep-ground</svg>"

        webp_files = sorted(public_demo_dir.glob("overlay-*.webp"))
        assert len(webp_files) == 4
        for wf in webp_files:
            assert wf.stat().st_size > 0
            with Image.open(wf) as img:
                assert img.format == "WEBP"
                assert img.width < 1600
                assert img.height < 1000

        ground_manifest = json.loads((manifests_dir / "ground.manifest.json").read_text(encoding="utf-8"))
        upper_manifest = json.loads((manifests_dir / "upper.manifest.json").read_text(encoding="utf-8"))
        _validate_manifest(ground_manifest, repo_schema_path)
        _validate_manifest(upper_manifest, repo_schema_path)

        assert ground_manifest["floorId"] == "ground"
        assert ground_manifest["baseImage"] == "demo/ground-floor.svg"
        assert upper_manifest["floorId"] == "upper"
        assert upper_manifest["baseImage"] == "demo/upper-floor.svg"

        demo_webp_re = re.compile(r"^demo/overlay-[a-z0-9-]+\.[a-f0-9]{10}\.webp$")
        ground_entities = {ov["entityId"]: ov for ov in ground_manifest["overlays"]}
        upper_entities = {ov["entityId"]: ov for ov in upper_manifest["overlays"]}
        assert set(ground_entities) == {"light.demo_living_ceiling", "light.demo_kitchen_island"}
        assert set(upper_entities) == {"light.demo_studio_desk", "light.demo_bedroom_lamp"}

        for ov in [*ground_manifest["overlays"], *upper_manifest["overlays"]]:
            assert demo_webp_re.match(ov["image"])
            rel = ov["image"].removeprefix("demo/")
            assert (public_demo_dir / rel).is_file()
            assert 0 < ov["width"] < 1600
            assert 0 < ov["height"] < 1000

        # Re-running generate-demo must be deterministic (identical hashes & manifests)
        first_ground_bytes = (manifests_dir / "ground.manifest.json").read_bytes()
        first_upper_bytes = (manifests_dir / "upper.manifest.json").read_bytes()
        assert (
            cli.main(
                [
                    "generate-demo",
                    "--public-demo-dir",
                    str(public_demo_dir),
                    "--manifests-dir",
                    str(manifests_dir),
                    "--schema",
                    str(repo_schema_path),
                ]
            )
            == 0
        )
        assert (manifests_dir / "ground.manifest.json").read_bytes() == first_ground_bytes
        assert (manifests_dir / "upper.manifest.json").read_bytes() == first_upper_bytes
        assert len(list(public_demo_dir.glob("overlay-*.webp"))) == 4


class TestAdditionalEdgeCases:
    def test_embedded_fallback_schema_matches_canonical_repo_schema(
        self, repo_schema_path: Path
    ) -> None:
        canonical = json.loads(repo_schema_path.read_text(encoding="utf-8"))
        assert EMBEDDED_FLOOR_MANIFEST_V1_SCHEMA == canonical

    def test_console_script_entrypoint_and_explicit_manifest_and_file_stem_map(
        self, tmp_path: Path, repo_schema_path: Path
    ) -> None:
        input_dir = tmp_path / "floor"
        output_dir = tmp_path / "out"
        external_manifest = tmp_path / "custom-lights.json"
        entity_map = tmp_path / "map.json"

        create_rgba_rect_image(input_dir / "base.png", (600, 400), fill=(10, 20, 30, 255))
        create_rgba_rect_image(
            input_dir / "stem_lamp.png",
            (600, 400),
            rects=[((50, 60, 150, 160), (255, 210, 120, 255))],
        )
        create_rgba_rect_image(
            input_dir / "by_id_spot.png",
            (600, 400),
            rects=[((200, 100, 300, 200), (255, 220, 140, 255))],
        )
        write_json(
            external_manifest,
            {
                "schemaVersion": 3,
                "baseImage": "base.png",
                "resolution": {"width": 600, "height": 400},
                "groups": [
                    {"id": "lamp-1", "file": "stem_lamp.png"},
                    {"id": "spot-id", "file": "by_id_spot.png"},
                ],
            },
        )
        write_json(
            entity_map,
            {
                "stem_lamp": "light.mapped_by_stem",
                "spot-id": "light.mapped_by_id",
            },
        )

        script_path = shutil.which("ha-asset-prep")
        assert script_path is not None
        proc = subprocess.run(
            [
                script_path,
                "prepare",
                "--input",
                str(input_dir),
                "--output",
                str(output_dir),
                "--manifest",
                str(external_manifest),
                "--entity-map",
                str(entity_map),
                "--schema",
                str(repo_schema_path),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, proc.stderr
        manifest = json.loads((output_dir / "floor-manifest.json").read_text(encoding="utf-8"))
        _validate_manifest(manifest, repo_schema_path)
        by_id = {ov["id"]: ov["entityId"] for ov in manifest["overlays"]}
        assert by_id == {
            "lamp-1": "light.mapped_by_stem",
            "spot-id": "light.mapped_by_id",
        }

    @pytest.mark.parametrize(
        ("extra_args", "mutate_manifest"),
        [
            (["--quality", "0"], None),
            (["--quality", "101"], None),
            (["--alpha-threshold", "255"], None),
            ([], "boolean_anchor"),
            ([], "duplicate_id"),
            ([], "floorplan_traversal"),
            ([], "base_dimension_mismatch"),
        ],
    )
    def test_extra_validation_failures_leave_output_untouched(
        self,
        tmp_path: Path,
        repo_schema_path: Path,
        extra_args: list[str],
        mutate_manifest: str | None,
    ) -> None:
        input_dir = tmp_path / "in"
        output_dir = tmp_path / "out"
        create_rgba_rect_image(input_dir / "base.png", (800, 600), fill=(10, 10, 10, 255))
        create_rgba_rect_image(
            input_dir / "glow.png",
            (800, 600),
            rects=[((10, 10, 50, 50), (255, 200, 100, 255))],
        )
        manifest_data: dict = {
            "schemaVersion": 3,
            "baseImage": "base.png",
            "resolution": {"width": 800, "height": 600},
            "groups": [{"id": "glow", "file": "glow.png", "anchor": {"x": 0.5, "y": 0.5}}],
        }
        if mutate_manifest == "boolean_anchor":
            manifest_data["groups"][0]["anchor"] = {"x": True, "y": 0.5}
        elif mutate_manifest == "duplicate_id":
            manifest_data["groups"].append({"id": "glow", "file": "glow.png"})
        elif mutate_manifest == "floorplan_traversal":
            manifest_data["floorPlanImage"] = "../secret.png"
        elif mutate_manifest == "base_dimension_mismatch":
            manifest_data["resolution"] = {"width": 1000, "height": 600}

        write_json(input_dir / "lights.json", manifest_data)
        code = cli.main(
            [
                "prepare",
                "--input",
                str(input_dir),
                "--output",
                str(output_dir),
                "--schema",
                str(repo_schema_path),
                *extra_args,
            ]
        )
        assert code != 0
        assert not output_dir.exists()

    def test_mode_b_rejects_colliding_normalized_entity_ids(
        self, tmp_path: Path, repo_schema_path: Path
    ) -> None:
        input_dir = tmp_path / "folder-collision"
        output_dir = tmp_path / "out-collision"
        create_rgba_rect_image(input_dir / "base.png", (640, 480), fill=(15, 20, 30, 255))
        create_rgba_rect_image(
            input_dir / "Lamp-1.png",
            (640, 480),
            rects=[((20, 20, 80, 80), (255, 200, 100, 255))],
        )
        create_rgba_rect_image(
            input_dir / "lamp_1.png",
            (640, 480),
            rects=[((100, 100, 160, 160), (255, 200, 100, 255))],
        )

        code = cli.main(
            [
                "prepare",
                "--input",
                str(input_dir),
                "--output",
                str(output_dir),
                "--schema",
                str(repo_schema_path),
            ]
        )
        assert code != 0
        assert not output_dir.exists()

    def test_mode_a_rejects_colliding_resolved_entity_ids(
        self, tmp_path: Path, repo_schema_path: Path
    ) -> None:
        input_dir = tmp_path / "lights-collision"
        output_dir = tmp_path / "out-lights-collision"
        create_rgba_rect_image(input_dir / "base.png", (640, 480), fill=(15, 20, 30, 255))
        create_rgba_rect_image(
            input_dir / "a.png",
            (640, 480),
            rects=[((20, 20, 80, 80), (255, 200, 100, 255))],
        )
        create_rgba_rect_image(
            input_dir / "b.png",
            (640, 480),
            rects=[((100, 100, 160, 160), (255, 200, 100, 255))],
        )
        write_json(
            input_dir / "lights.json",
            {
                "schemaVersion": 3,
                "baseImage": "base.png",
                "resolution": {"width": 640, "height": 480},
                "groups": [
                    {"id": "lamp-a", "file": "a.png", "lights": ["light.demo_shared"]},
                    {"id": "lamp-b", "file": "b.png", "lights": ["light.demo_shared"]},
                ],
            },
        )

        code = cli.main(
            [
                "prepare",
                "--input",
                str(input_dir),
                "--output",
                str(output_dir),
                "--schema",
                str(repo_schema_path),
            ]
        )
        assert code != 0
        assert not output_dir.exists()

    def test_committed_demo_manifests_stay_aligned_with_generator(
        self, tmp_path: Path, repo_schema_path: Path
    ) -> None:
        repo_root = Path(__file__).resolve().parents[3]
        committed_demo_dir = repo_root / "frontend" / "public" / "demo"
        committed_manifests_dir = repo_root / "frontend" / "src" / "demo" / "manifests"
        if not committed_demo_dir.is_dir() or not committed_manifests_dir.is_dir():
            pytest.skip("Repository frontend demo directories not present")

        fresh_demo_dir = tmp_path / "public-demo"
        fresh_manifests_dir = tmp_path / "manifests"
        fresh_demo_dir.mkdir(parents=True, exist_ok=True)
        for svg_name in ("ground-floor.svg", "upper-floor.svg"):
            shutil.copyfile(committed_demo_dir / svg_name, fresh_demo_dir / svg_name)

        exit_code = cli.main(
            [
                "generate-demo",
                "--public-demo-dir",
                str(fresh_demo_dir),
                "--manifests-dir",
                str(fresh_manifests_dir),
                "--schema",
                str(repo_schema_path),
            ]
        )
        assert exit_code == 0

        for manifest_name in ("ground.manifest.json", "upper.manifest.json"):
            committed = json.loads((committed_manifests_dir / manifest_name).read_text(encoding="utf-8"))
            fresh = json.loads((fresh_manifests_dir / manifest_name).read_text(encoding="utf-8"))
            _validate_manifest(committed, repo_schema_path)

            assert committed["schemaVersion"] == fresh["schemaVersion"]
            assert committed["floorId"] == fresh["floorId"]
            assert committed["baseImage"] == fresh["baseImage"]
            assert committed["sourceWidth"] == fresh["sourceWidth"]
            assert committed["sourceHeight"] == fresh["sourceHeight"]
            assert committed.get("anchors") == fresh.get("anchors")
            assert len(committed["overlays"]) == len(fresh["overlays"])

            for c_ov, f_ov in zip(committed["overlays"], fresh["overlays"], strict=True):
                assert {k: v for k, v in c_ov.items() if k != "image"} == {
                    k: v for k, v in f_ov.items() if k != "image"
                }
                assert re.match(r"^demo/overlay-[a-z0-9-]+\.[a-f0-9]{10}\.webp$", c_ov["image"])
                assert (committed_demo_dir / c_ov["image"].removeprefix("demo/")).is_file()

