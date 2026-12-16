"""Local lane-head LoRAs must never appear in the wrong keyboard, checkpoint or cache."""

import hashlib
import json
import sys
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from rhythm_server.mapper import charts, lora, runtime, worker


def pack(root: Path, model="v32-mini", keys=4):
    folder = root / "lora" / "lanes" / model / f"{keys}K"
    folder.mkdir(parents=True, exist_ok=True)
    data = b"test weights"
    (folder / lora.WEIGHTS).write_bytes(data)
    (folder / lora.CONFIG).write_text(json.dumps({
        "peft_type": "LORA", "target_modules": ["transformer.proj_out"], "bias": "none",
        "base_model_name_or_path": f"OliBomby/Mapperatorinator-{model}", "r": 3, "lora_alpha": 3,
    }), encoding="utf-8")
    (folder / "mapperatorinator_lora_metadata.json").write_text(json.dumps({
        "ckpt_subfolders": ["gamemode=3"],
        "grg": {"type": "lane-head-v1", "model": model, "keys": keys,
                "adapterSha256": hashlib.sha256(data).hexdigest()},
    }), encoding="utf-8")
    return folder


def test_checked_lane_heads_switch_per_model_and_keep_acceleration(tmp_path):
    plain = {**runtime.mapper_config(), "model": "v32-mini", "accelerate": True, "patternWeights": True}
    assert lora.adapters(plain, tmp_path) == {}
    pack(tmp_path)
    pack(tmp_path, model="v32", keys=8)
    enabled = {**plain, "_lora": lora.adapters(plain, tmp_path)}
    assert set(enabled["_lora"]) == {4}
    assert set(lora.adapters({**plain, "model": "v32"}, tmp_path)) == {8}
    assert lora.adapters({**plain, "patternWeights": False}, tmp_path) == {}
    assert lora.adapters({**plain, "lora": {"enabled": False}}, tmp_path) == {}
    assert charts.settings_tag(plain) != charts.settings_tag(enabled)
    assert charts.settings_tag(plain) == charts.settings_tag({**plain, "patternWeights": False})
    for mode in ("4K", "4K+FX", "5K", "6K", "6K+FX", "8K"):
        expected = mode in ("4K", "4K+FX")
        assert charts.stars_table(enabled, mode) == charts.stars_table(plain, mode)
        a, b = (charts.chart_id({}, mode, "HARD", 12, 4, cfg) for cfg in (plain, enabled))
        assert (a != b) == expected
        req = charts.request_for(mode, 12, 4, enabled, tmp_path / "song.wav", tmp_path, None, {})
        assert ("lora" in req) == ("loraTag" in req) == bool(req.get("laneHead")) == expected


@pytest.mark.parametrize("damage", ["sha", "metadata", "model", "keys", "target", "alpha", "no-weights"])
def test_unusable_pack_is_not_selected(tmp_path, damage):
    folder = pack(tmp_path)
    config = folder / lora.CONFIG
    meta = folder / "mapperatorinator_lora_metadata.json"
    if damage == "sha":
        (folder / lora.WEIGHTS).write_bytes(b"new weights")
    elif damage == "metadata":
        meta.write_text("{", encoding="utf-8")
    elif damage in {"model", "keys"}:
        data = json.loads(meta.read_text(encoding="utf-8"))
        data["grg"][damage] = "v32" if damage == "model" else 8
        meta.write_text(json.dumps(data), encoding="utf-8")
    elif damage == "no-weights":
        (folder / lora.WEIGHTS).rename(folder / "adapter_model.bin")
    else:
        cfg = json.loads(config.read_text(encoding="utf-8"))
        cfg.update({"target_modules": ["q_proj"]} if damage == "target" else {"lora_alpha": 20})
        config.write_text(json.dumps(cfg), encoding="utf-8")
    assert lora.adapters({"model": "v32-mini"}, tmp_path) == {}


def test_user_adapter_wins_and_missing_named_adapter_does_not_fall_through(tmp_path):
    pack(tmp_path, keys=6)
    cfg = {"model": "v32-mini", "lora": {"adapters": {"6K": "my-own"}}}
    assert not lora.adapters(cfg, tmp_path)
    folder = tmp_path / "lora" / "my-own"
    folder.mkdir()
    (folder / lora.CONFIG).write_text("{}", encoding="utf-8")
    (folder / lora.WEIGHTS).write_bytes(b"custom")
    assert lora.adapters(cfg, tmp_path)[6] == lora.adapter(folder)
    assert lora.adapters({**cfg, "patternWeights": False}, tmp_path)[6] == lora.adapter(folder)
    folder.rename(folder.with_name("6K"))
    entry = lora.adapters({"model": "v32-mini"}, tmp_path)[6]
    assert not entry.get("laneHead")


def test_model_revision_checked_before_merging(tmp_path, monkeypatch):
    f = tmp_path / "gamemode=3" / "model.safetensors"
    f.parent.mkdir()
    f.touch()
    weights = np.arange(12, dtype=np.float32).reshape(3, 4)
    calls = []

    def read_tensor(name):
        calls.append(name)
        return weights

    def read(path, framework):
        assert Path(path) == f and framework == "np"
        return nullcontext(SimpleNamespace(get_tensor=read_tensor))

    monkeypatch.setitem(sys.modules, "safetensors", SimpleNamespace(safe_open=read))
    args = SimpleNamespace(model_path="OliBomby/Mapperatorinator-v32-mini", keycount=4)
    meta = {"grg": {"type": "lane-head-v1", "keys": 4, "model": "v32-mini",
                    "baseHeadSha256": hashlib.sha256(weights.tobytes()).hexdigest()}}
    worker._check_lane_checkpoint(args, meta, tmp_path, "gamemode=3")
    assert calls == ["transformer.proj_out.weight"]
    weights[0, 0] += 1
    with pytest.raises(ValueError, match="버전"):
        worker._check_lane_checkpoint(args, meta, f.parent, "")
    with pytest.raises(ValueError, match="키 수"):
        worker._check_lane_checkpoint(args, {}, f.parent, "")


def test_discrete_difficulty_preserved_only_for_lane_heads():
    args = SimpleNamespace(train=SimpleNamespace(data=SimpleNamespace(add_diff_token=True),
                                                  model=SimpleNamespace(do_difficulty_embed=False)),
                           model_path="OliBomby/Mapperatorinator-v32-mini", lora_path="adapter")
    model = SimpleNamespace(do_difficulty_embed=False)
    tok = SimpleNamespace(num_diff_classes=24, max_difficulty=12)
    assert not worker._half_star_classes(args, model, tok)
    args.grg_lane_head = True
    assert worker._half_star_classes(args, model, tok)
    model.do_difficulty_embed = True
    assert not worker._half_star_classes(args, model, tok)


def test_available_keys_survive_off_and_settings_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setenv("GRG_MAPPER_HOME", str(tmp_path))
    monkeypatch.setenv("GRG_MAPPER_MODEL", "v32-mini")
    rt = runtime.Runtime()
    monkeypatch.setattr(rt, "gpus", lambda: [])
    assert "patternKeys" not in rt.status()
    pack(tmp_path, keys=6)
    assert rt.status()["patternKeys"] == [6]
    runtime.save_settings({"patternWeights": False})
    assert runtime.public_settings()["patternWeights"] is False
    assert rt.status()["patternKeys"] == [6]
    assert not lora.adapters(runtime.mapper_config(), tmp_path)
    runtime.save_settings({"patternWeights": True})
    assert set(lora.adapters(runtime.mapper_config(), tmp_path)) == {6}
    with pytest.raises(ValueError):
        runtime.check_settings({"patternWeights": "true"})
