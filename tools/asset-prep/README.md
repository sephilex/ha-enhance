# HA Enhance Asset Preprocessor (`ha-asset-prep`)

Offline 2D floorplan asset preprocessor for HA Enhance. Tight-crops full-canvas transparent light/screen overlays to their non-zero alpha bounding boxes, encodes them as content-hashed WebP assets, and emits schema-validated `floor-manifest.json` manifests (`Schema v1`).

## Setup

```bash
cd tools/asset-prep
uv sync --locked --python 3.12
```

Run tests:

```bash
cd tools/asset-prep
uv run --locked pytest -v
```

## Commands

### `prepare`

Preprocess a floor artwork directory into `--output` with atomic staging and pre-flight validation against `frontend/schemas/floor-manifest.v1.schema.json`.

- **Mode A (`lights.json`)**: Auto-detected when `<input>/lights.json` exists or `--manifest <path>` is supplied. Preserves `baseImage`, `resolution`, `anchors`, and `groups[]`/`screens[]` metadata while safely ignoring `vehicles[]`.
- **Mode B (generic folder)**: Discovers base artwork (`--base`, `base.*`, `floorplan.*`, `00base.*`, `00floorplan.*`) and treats remaining `.png`/`.webp` layers in deterministic filename order as overlays.

```bash
cd tools/asset-prep
uv run --locked ha-asset-prep prepare \
  --input /path/to/floor-ground \
  --output /path/to/prepared/ground \
  --asset-prefix "floors/ground/" \
  --blend-mode screen \
  --quality 90 \
  --report /path/to/report.json
```

Key options:
- `--floor-id <id>`: Override inferred floor identifier.
- `--base <filename>`: Override base image filename relative to `--input`.
- `--manifest <path>`: Explicit path to `lights.json`.
- `--entity-map <json_path>`: JSON map overriding `entityId` by `id`, `groupId`, `itemId`, `name`, or file stem.
- `--asset-prefix <prefix>`: Prefix prepended to `baseImage` and `overlays[].image`.
- `--blend-mode <mode>`: `screen | lighten | plus-lighter | normal` (default: `screen`).
- `--quality <1-100>` / `--lossless`: WebP encoding options (default quality `90`).
- `--alpha-threshold <0-254>`: Exclude faint alpha noise `<= threshold` from tight crop bounds (default `0`).
- `--schema <path>`: Explicit path to `floor-manifest.v1.schema.json`.
- `--report <path>`: Optional JSON report summarizing processed overlays, skipped transparent overlays, and bytes saved.

### `generate-demo`

Regenerate the sanitized demo `.webp` glow overlays and `ground.manifest.json` / `upper.manifest.json` for the frontend demo:

```bash
cd tools/asset-prep
uv run --locked ha-asset-prep generate-demo \
  --public-demo-dir ../../frontend/public/demo \
  --manifests-dir ../../frontend/src/demo/manifests
```

You can also invoke the CLI via `uv run --locked python -m ha_asset_prep ...`.
