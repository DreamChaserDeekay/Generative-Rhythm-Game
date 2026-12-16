"""LoRA adapters for Mapperatorinator, one per key count (docs/MAPPER_LORA.md).

An adapter is the `lora` folder a Mapperatorinator LoRA training leaves in its checkpoint (PEFT's
adapter_config.json and adapter_model.safetensors, and mapperatorinator_lora_metadata.json). Put in
the runtime folder as `lora/<N>K/` (`lora/8K/` for 8K; 4K+FX and 6K+FX use 4K's and 6K's), it is
merged into the model for the notes of that key count's charts. config/mapper.json `lora.adapters`
names another folder for a key count (absolute, or under `lora/`), and `lora.enabled` false turns
them all off. Nothing here loads an adapter: the worker does, in Mapperatorinator's Python.

A chart made with an adapter says so (meta.generator.lora), and its id holds the adapter's tag: the
first 12 hex digits of a sha256 over the weights file and the adapter's settings (adapter_config.json,
read as JSON: lora_alpha changes the merged weights as much as the file does). It is another chart
than the base model's, and than another adapter's. Without an adapter the ids are what they were.
The worker keys its loaded models by the same tag, so an adapter replaced in its folder is loaded
again (worker.py).

Optional lane-head packs live separately under lora/lanes/<model>/<N>K/. They compete neither
with a named adapter nor with a legacy per-key adapter. See docs/MAPPER_PATTERN_WEIGHTS.md.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

CONFIG, WEIGHTS = "adapter_config.json", "adapter_model.safetensors"
# the tags hashed already: (config path, size, mtime, weights path, size, mtime) -> tag
_TAGS: dict[tuple[str, int, int, str, int, int], tuple[str, str]] = {}


def _tag(folder: Path, settings: dict[str, Any]) -> tuple[str, str]:
    """The adapter's identity: its weights' bytes and its settings (key order and spacing aside)."""
    config, weights = (folder / CONFIG).stat(), (folder / WEIGHTS).stat()
    key = (str(folder / CONFIG), config.st_size, config.st_mtime_ns, str(folder / WEIGHTS), weights.st_size, weights.st_mtime_ns)
    if key not in _TAGS:
        digest = hashlib.sha256()
        with open(folder / WEIGHTS, "rb") as f:
            for block in iter(lambda: f.read(1 << 20), b""):
                digest.update(block)
        file_hash = digest.hexdigest()
        digest.update(b"\0" + json.dumps(settings, sort_keys=True, separators=(",", ":")).encode("utf-8"))
        _TAGS[key] = (digest.hexdigest()[:12], file_hash)
    return _TAGS[key]


def adapter(folder: Path, *, expected_sha256: str | None = None) -> dict[str, Any] | None:
    """What a folder's adapter is ({"path", "tag", "r", "alpha"}), None when it holds none. Only
    safetensors weights count: PEFT would unpickle an adapter_model.bin."""
    if not (folder / CONFIG).is_file() or not (folder / WEIGHTS).is_file():
        return None
    try:
        settings = json.loads((folder / CONFIG).read_text(encoding="utf-8"))
        if not isinstance(settings, dict):
            return None
        tag, file_hash = _tag(folder, settings)
        if expected_sha256 is not None and file_hash != expected_sha256:
            return None
    except (OSError, ValueError):
        return None
    return {"path": str(folder), "tag": tag, "r": settings.get("r"), "alpha": settings.get("lora_alpha")}


def _lane_head(base: Path, model: str, keys: int) -> dict[str, Any] | None:
    """Only accept local pattern packs for the exact model and keyboard being used."""
    if model not in ("v32", "v32-mini") or keys not in (4, 5, 6, 8):
        return None
    folder = base / "lanes" / model / f"{keys}K"
    if not (folder / CONFIG).is_file():
        return None
    try:
        metadata = json.loads((folder / "mapperatorinator_lora_metadata.json").read_text(encoding="utf-8"))
        spec = metadata["grg"]
        settings = json.loads((folder / CONFIG).read_text(encoding="utf-8"))
        if (metadata["ckpt_subfolders"] != ["gamemode=3"] or spec["type"] != "lane-head-v1"
                or spec["model"] != model or spec["keys"] != keys
                or settings["peft_type"] != "LORA" or settings["target_modules"] != ["transformer.proj_out"]
                or settings["base_model_name_or_path"] != f"OliBomby/Mapperatorinator-{model}"
                or settings["bias"] != "none" or settings["r"] != settings["lora_alpha"]):
            return None
        one = adapter(folder, expected_sha256=str(spec["adapterSha256"]))
        if one:
            return {**one, "laneHead": True}
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def adapters(cfg: dict[str, Any], root: Path) -> dict[int, dict[str, Any]]:
    """The adapter of each key count that has one: `root`/lora/<N>K, or the folder mapper.json
    lora.adapters names for "<N>K"."""
    settings = cfg.get("lora") or {}
    if not settings.get("enabled", True):
        return {}
    base = root / "lora"
    named = {str(k).upper(): v for k, v in (settings.get("adapters") or {}).items() if v}
    found: dict[int, dict[str, Any]] = {}
    for keys in range(1, 19):
        name = named.get(f"{keys}K")
        folder = (base / str(name) if not Path(str(name)).is_absolute() else Path(str(name))) if name else base / f"{keys}K"
        one = adapter(folder)
        if one is None and not name and cfg.get("patternWeights", True):
            one = _lane_head(base, str(cfg.get("model", "v32")), keys)
        if one is not None:
            found[keys] = one
    return found
