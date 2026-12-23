"""Mapperatorinator's source (the GRG fork, the original, a development checkout) and the identity of a
LoRA adapter: what a chart id holds, what the worker loads again, and what an installed runtime takes
when the pinned commit changes (docs/MAPPERATORINATOR.md, docs/MAPPER_LORA.md)."""

from __future__ import annotations

import json
import os
import sys
import types
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

import pytest

from rhythm_server.mapper import charts, lora, runtime as rt, worker
from rhythm_server.mapper.runtime import Runtime


def _adapter(folder: Path, settings: dict, weights: bytes = b"weights") -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "adapter_config.json").write_text(json.dumps(settings), encoding="utf-8")
    (folder / "adapter_model.safetensors").write_bytes(weights)
    return folder


def _touch(path: Path, step_ns: int = 10_000_000) -> None:
    """Moves a file's modification time on (a copy within the same clock tick keeps the old one)."""
    st = path.stat()
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + step_ns))


def test_an_adapters_tag_holds_its_settings_as_well_as_its_weights(tmp_path) -> None:
    folder = _adapter(tmp_path / "8K", {"r": 64, "lora_alpha": 128, "peft_type": "LORA"})
    first = lora.adapter(folder)
    assert first["r"] == 64 and first["alpha"] == 128
    # the same settings in another key order and spacing: the same adapter
    (folder / "adapter_config.json").write_text('{"peft_type": "LORA",  "lora_alpha": 128, "r": 64}', encoding="utf-8")
    _touch(folder / "adapter_config.json")
    assert lora.adapter(folder)["tag"] == first["tag"]
    # another alpha merges other weights into the model: another adapter, other charts
    (folder / "adapter_config.json").write_text(json.dumps({"r": 64, "lora_alpha": 64, "peft_type": "LORA"}), encoding="utf-8")
    _touch(folder / "adapter_config.json")
    halved = lora.adapter(folder)
    assert halved["tag"] != first["tag"] and halved["alpha"] == 64
    cfg = {**rt.mapper_config(), "_lora": {8: first}}
    analysis = {"audioHash": "a", "analyzer": {"name": "x", "version": "1"}}
    assert charts.chart_id(analysis, "8K", "HARD", 12, 1, cfg) != charts.chart_id(analysis, "8K", "HARD", 12, 1, {**cfg, "_lora": {8: halved}})
    # an unreadable or non-object config is no adapter
    (folder / "adapter_config.json").write_text("[1, 2]", encoding="utf-8")
    _touch(folder / "adapter_config.json")
    assert lora.adapter(folder) is None


class _FakeInference:
    """Mapperatorinator's inference module, as far as Generator._model uses it."""

    def __init__(self) -> None:
        self.loads: list[str | None] = []

    def load_model_with_server(self, model_path, train, device, lora_path=None, **kw):
        self.loads.append(lora_path)
        return SimpleNamespace(name=f"model-{len(self.loads)}", lora=lora_path), object()

    def resolve_model_checkpoint_path(self, model_path, **kw):
        return model_path, None

    def get_model_checkpoint_subfolder(self, ckpt, subfolder):
        return None

    def resolve_compatible_lora_path(self, path, **kw):
        return True, path


def _args(lora_path: Path | None, tag: str = "") -> SimpleNamespace:
    return SimpleNamespace(
        model_path="OliBomby/Mapperatorinator-v32", gamemode=3, precision="fp32", device="cpu", attn_implementation="sdpa",
        train=None, max_batch_size=1, fast_decoder_loop=False, lora_path=str(lora_path) if lora_path else None, lora_tag=tag,
    )


def test_the_worker_loads_an_adapter_again_when_its_tag_or_files_change_and_lets_the_old_graphs_go(tmp_path, monkeypatch) -> None:
    cleared: list[str] = []
    module = types.ModuleType("osuT5.osuT5.inference.compiled_decode")
    module.clear_decoder_cache = lambda model: cleared.append(model.name)
    for name in ("osuT5", "osuT5.osuT5", "osuT5.osuT5.inference"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    monkeypatch.setitem(sys.modules, "osuT5.osuT5.inference.compiled_decode", module)

    gen = worker.Generator.__new__(worker.Generator)
    gen.inference = _FakeInference()
    gen.models = {}
    folder = _adapter(tmp_path / "8K", {"r": 64, "lora_alpha": 128})

    a = gen._model(_args(folder, "aaaa"), True)[0]
    assert gen._model(_args(folder, "aaaa"), True)[0] is a  # the same adapter: kept loaded
    assert gen.inference.loads == [str(folder)]
    # the server says the adapter is another (its settings changed): loaded again, the old one let go
    b = gen._model(_args(folder, "bbbb"), True)[0]
    assert b is not a and cleared == [a.name]
    # its weights replaced in the same folder under the same tag (a server that read it before): the
    # files are not what were loaded, so loaded again as well
    (folder / "adapter_model.safetensors").write_bytes(b"trained longer")
    _touch(folder / "adapter_model.safetensors")
    c = gen._model(_args(folder, "bbbb"), True)[0]
    assert c is not b and cleared == [a.name, b.name]
    assert gen.inference.loads == [str(folder)] * 3
    # the timing pass's base model (auto_select False, no adapter) stays beside it
    base = gen._model(_args(None), False, lora=False)[0]
    assert gen._model(_args(folder, "bbbb"), True)[0] is c and gen._model(_args(None), False, lora=False)[0] is base
    assert cleared == [a.name, b.name]


def test_cpu_templates_do_not_share_song_options_or_decoder_stats(tmp_path) -> None:
    gen = object.__new__(worker.Generator)
    gen.src = tmp_path
    gen._initialize = lambda **kwargs: nullcontext()
    gen._defaults = {}
    gen._omegaconf = SimpleNamespace(to_object=lambda obj: obj)
    reads = []

    def compose(config_name):
        reads.append(config_name)
        return SimpleNamespace(train={"classes": [config_name]}, grg_stats={}, mania_repeat_spans=[])

    gen._compose = compose
    first = gen._fresh_config("v32", True)
    first.train["classes"].append("other")
    first.grg_stats["encoder_hit"] = True
    first.mania_repeat_spans.append([1, 4])
    second = gen._fresh_config("v32", True)
    assert second.train == {"classes": ["v32"]} and not second.grg_stats and not second.mania_repeat_spans
    second.train["classes"].clear()
    assert gen._fresh_config("v32-mini", True).train == {"classes": ["v32-mini"]}
    assert gen._fresh_config("v32", True).train == {"classes": ["v32"]}
    gen._fresh_config("v32", False)
    assert reads == ["v32", "v32-mini", "v32"]


def test_key_switch_replaces_only_a_verified_head_and_does_not_stack(tmp_path, monkeypatch) -> None:
    gen = object.__new__(worker.Generator)
    gen.models = {}
    gen.inference = _FakeInference()
    gen._lora_fits = lambda *args: None
    loaded = []

    def load(*args, **kwargs):
        loaded.append(kwargs["lora_path"])
        return SimpleNamespace(transformer=SimpleNamespace(proj_out="base")), object()

    gen.inference.load_model_with_server = load
    monkeypatch.setattr(worker, "_release_graphs", lambda model: None)
    monkeypatch.setattr(worker, "_local_checkpoint", lambda *args: "snapshot")
    revision = ["rev-a"]
    monkeypatch.setattr(worker, "_lane_source", lambda *args: revision[0])

    def merge(base, folder):
        assert base == "base"
        if folder.endswith("bad"):
            raise ValueError("invalid head")
        return base + "+" + Path(folder).name

    monkeypatch.setattr(worker, "_lane_projection", merge)

    def run(name):
        args = _args(_adapter(tmp_path / name, {}), name)
        args.grg_stats = {}
        return gen._model(args, True)[0]

    model = run("4K")
    assert model.transformer.proj_out == "base+4K"
    assert run("6K") is model
    assert model.transformer.proj_out == "base+6K"
    with pytest.raises(ValueError, match="invalid head"):
        run("bad")
    assert model.transformer.proj_out == "base+6K"
    assert run("4K") is model
    assert model.transformer.proj_out == "base+4K"
    assert len(gen.models) == 1 and loaded == [None]
    revision[0] = "rev-b"
    assert run("8K") is not model
    assert loaded == [None, None]
    revision[0] = None
    assert run("custom").transformer.proj_out == "base"
    assert Path(loaded[-1]).name == "custom" and gen._lane_base is None


def test_cpu_head_switch_declines_nonstandard_packs_and_changed_checkpoint(tmp_path, monkeypatch) -> None:
    from contextlib import nullcontext

    keys = {f"base_model.model.transformer.proj_out.lora_{name}.weight": 1 for name in "AB"}
    monkeypatch.setitem(sys.modules, "safetensors", SimpleNamespace(safe_open=lambda *a, **k: nullcontext(keys)))
    folder = _adapter(tmp_path / "4K", dict(peft_type="LORA", target_modules=["transformer.proj_out"], bias="none"))
    ckpt = tmp_path / "gamemode=3"
    ckpt.mkdir()
    for f in ("config.json", "generation_config.json", "tokenizer.json", "model.safetensors"):
        (ckpt / f).write_bytes(b"base")
    args = _args(folder)
    args.grg_lane_head = args.grg_accelerate = True
    def tag():
        return worker._lane_source(args, str(tmp_path), True)
    first = tag()
    assert first
    _touch(ckpt / "model.safetensors")
    assert tag() != first
    assert worker._lane_source(args, str(tmp_path), False) is None
    for attr, bad in (("device", "mps"), ("precision", "fp16"), ("grg_lane_head", False),
                      ("grg_accelerate", False), ("model_path", "local-model")):
        with monkeypatch.context() as m:
            m.setattr(args, attr, bad)
            assert tag() is None
    # a GPU keeps the backbone in fp32 or fp16 (the head is copied into the live one: _swap_lane_head)
    with monkeypatch.context() as m:
        m.setattr(args, "device", "cuda")
        assert tag() == worker._lane_source(args, str(tmp_path), True) and tag()
        m.setattr(args, "precision", "fp16")
        assert tag()
        m.setattr(args, "precision", "bf16")
        assert tag() is None
    keys["encoder.weight"] = 1
    assert tag() is None
    del keys["encoder.weight"]
    _adapter(folder, dict(peft_type="LORA", target_modules=["transformer.proj_out"], bias="none",
                          modules_to_save=["transformer.model.encoder"]))
    assert tag() is None


def test_the_original_source_has_no_graph_cache_to_clear(monkeypatch) -> None:
    for name in ("osuT5", "osuT5.osuT5", "osuT5.osuT5.inference", "osuT5.osuT5.inference.compiled_decode"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    worker._release_graphs(object())  # no clear_decoder_cache: nothing to do, no error


def test_the_fork_is_the_source_and_the_original_is_one_variable_away(monkeypatch) -> None:
    monkeypatch.delenv("GRG_MAPPER_SOURCE", raising=False)
    monkeypatch.delenv("GRG_MAPPER_SRC", raising=False)
    # Exercise the downloadable pin even on a developer's checkout with
    # a bundled preview (the latter is covered in test_mapper_acceleration).
    monkeypatch.setattr(rt, "bundled_source", lambda name, commit=None: None)
    cfg = rt.mapper_config()
    fork = rt.source_spec(cfg)
    assert fork["repo"] == "DreamChaserDeekay/Mapperatorinator-GRG" and fork["commit"] != rt.ORIGINAL_COMMIT
    assert fork["zip"].endswith(f"/{fork['commit']}.zip")
    assert rt.source_identity(cfg) == {"repo": fork["repo"], "commit": fork["commit"]}
    monkeypatch.setenv("GRG_MAPPER_SOURCE", "upstream")
    original = rt.source_spec(cfg)
    assert original == {**cfg["runtime"]["upstreamSource"]} and original["commit"] == rt.ORIGINAL_COMMIT
    # the original's charts keep the ids they had (no source in them)
    assert rt.source_identity(cfg) is None


def test_a_chart_id_holds_the_source_only_when_it_is_not_the_original() -> None:
    analysis = {"audioHash": "a", "analyzer": {"name": "x", "version": "1"}}
    cfg = rt.mapper_config()
    plain = charts.chart_id(analysis, "4K", "HARD", 12, 1, cfg)
    fork = {**cfg, "_source": {"repo": "DreamChaserDeekay/Mapperatorinator-GRG", "commit": "1" * 40}}
    other = {**cfg, "_source": {"repo": "DreamChaserDeekay/Mapperatorinator-GRG", "commit": "2" * 40}}
    dev = {**cfg, "_source": {"dev": "abc"}}
    ids = {charts.chart_id(analysis, "4K", "HARD", 12, 1, c) for c in (cfg, fork, other, dev)}
    assert len(ids) == 4 and plain in ids
    assert charts.settings_tag(cfg) != charts.settings_tag(fork)
    assert charts.source_tag(fork) == "1" * 12 and charts.source_tag(dev) == "dev-abc" and charts.source_tag(cfg) == ""


def _runtime_with(home: Path, commit: str) -> Runtime:
    (home / "src").mkdir(parents=True)
    (home / "src" / "old.py").write_text("OLD = 1\n", encoding="utf-8")
    (home / "src" / ".grg-commit").write_text(commit, encoding="utf-8")
    (home / "state.json").write_text(json.dumps({"tag": rt.RUNTIME_TAG, "device": "cuda", "source": commit}), encoding="utf-8")
    runtime = Runtime(home)
    return runtime


@pytest.fixture
def python_is_the_venv(monkeypatch):
    monkeypatch.setattr(Runtime, "venv_python", property(lambda self: Path(sys.executable)))
    monkeypatch.delenv("GRG_MAPPER_SRC", raising=False)
    monkeypatch.delenv("GRG_MAPPER_SOURCE", raising=False)


def test_an_installed_runtime_takes_the_newly_pinned_source_before_its_next_chart(tmp_path, monkeypatch, python_is_the_venv) -> None:
    pinned = rt.source_spec()
    runtime = _runtime_with(tmp_path / "home", rt.ORIGINAL_COMMIT)
    # the build's bundled copy of the pinned commit
    vendor = tmp_path / "vendor" / "mapperatorinator"
    (vendor / "configs").mkdir(parents=True)
    (vendor / "inference.py").write_text("NEW = 1\n", encoding="utf-8")
    (vendor / ".grg-commit").write_text(pinned["commit"], encoding="utf-8")
    monkeypatch.setattr(rt, "bundled_source", lambda name, commit=None: vendor if commit in (None, pinned["commit"]) else None)
    monkeypatch.setattr(rt, "_download", lambda *a, **k: pytest.fail("the bundled copy is there: nothing to download"))

    assert runtime.ensure_source() is True
    assert (runtime.src / "inference.py").is_file() and not (runtime.src / "old.py").exists()
    assert (runtime.src / ".grg-commit").read_text(encoding="utf-8") == pinned["commit"]
    state = runtime.state()
    assert state["source"] == pinned["commit"] and state["sourceRepo"] == pinned["repo"] and state["device"] == "cuda"
    assert runtime.ensure_source() is False  # already the pinned one
    assert "-> DreamChaserDeekay/Mapperatorinator-GRG@" in (runtime.root / "setup.log").read_text(encoding="utf-8")


def test_a_bundled_copy_of_another_commit_is_not_taken_for_the_original(tmp_path, monkeypatch, python_is_the_venv) -> None:
    """Back to the original (GRG_MAPPER_SOURCE=upstream) on a build that bundles the fork: the
    original is downloaded, never the fork's files under the original's commit."""
    import io
    import zipfile

    runtime = _runtime_with(tmp_path / "home", rt.source_spec()["commit"])
    vendor_root = tmp_path / "vendor"
    (vendor_root / "mapperatorinator").mkdir(parents=True)
    (vendor_root / "mapperatorinator" / ".grg-commit").write_text(rt.source_spec()["commit"], encoding="utf-8")
    monkeypatch.setattr(rt, "REPO_ROOT", tmp_path / "repo")  # no packaging/vendor of the repository's
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    assert rt.bundled_source("mapperatorinator", rt.source_spec()["commit"]) == vendor_root / "mapperatorinator"
    assert rt.bundled_source("mapperatorinator", rt.ORIGINAL_COMMIT) is None

    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("Mapperatorinator-5884d1b/inference.py", "ORIGINAL = 1\n")
    asked: list[str] = []
    monkeypatch.setattr(rt, "_download", lambda url, sha=None: asked.append(url) or archive.getvalue())
    monkeypatch.setenv("GRG_MAPPER_SOURCE", "upstream")
    assert runtime.ensure_source() is True
    assert asked == [rt.mapper_config()["runtime"]["upstreamSource"]["zip"]]
    assert (runtime.src / "inference.py").read_text(encoding="utf-8") == "ORIGINAL = 1\n"
    assert runtime.state()["source"] == rt.ORIGINAL_COMMIT


def test_a_development_checkout_runs_in_place_and_its_changes_are_other_charts(tmp_path, monkeypatch, python_is_the_venv) -> None:
    checkout = tmp_path / "Mapperatorinator-GRG"
    (checkout / "osuT5").mkdir(parents=True)
    (checkout / "osuT5" / "model.py").write_text("A = 1\n", encoding="utf-8")
    (checkout / ".git").mkdir()
    (checkout / ".git" / "HEAD").write_text("ref", encoding="utf-8")
    monkeypatch.setenv("GRG_MAPPER_SRC", str(checkout))
    monkeypatch.setattr(rt, "DEV_FINGERPRINT_TTL", -1.0)  # read again even within one clock tick
    runtime = _runtime_with(tmp_path / "home", rt.ORIGINAL_COMMIT)
    assert runtime.worker_src == checkout
    assert runtime.ensure_source() is False  # the checkout is used as it is, never copied
    assert (runtime.src / ".grg-commit").read_text(encoding="utf-8") == rt.ORIGINAL_COMMIT
    first = rt.source_identity()
    assert set(first) == {"dev"}
    (checkout / "osuT5" / "model.py").write_text("A = 2\n", encoding="utf-8")
    _touch(checkout / "osuT5" / "model.py")
    assert rt.source_identity() != first
    # files outside the source (git's own, caches) are not part of it
    second = rt.source_identity()
    (checkout / ".git" / "HEAD").write_text("moved", encoding="utf-8")
    assert rt.source_identity() == second


def test_the_service_starts_the_worker_again_when_the_development_checkout_changed(tmp_path, monkeypatch, python_is_the_venv) -> None:
    from rhythm_server.mapper import service as svc_module

    checkout = tmp_path / "checkout"
    checkout.mkdir()
    (checkout / "inference.py").write_text("A = 1\n", encoding="utf-8")
    monkeypatch.setenv("GRG_MAPPER_SRC", str(checkout))
    monkeypatch.setattr(rt, "DEV_FINGERPRINT_TTL", -1.0)  # read again even within one clock tick
    runtime = _runtime_with(tmp_path / "home", rt.ORIGINAL_COMMIT)
    started: list[list[str]] = []

    class Proc:
        def __init__(self, cmd, **kw):
            started.append(cmd)
            self.stdin = None
            self.stdout = iter(())
            self.cwd = kw.get("cwd")

        def poll(self):
            return None

        def wait(self, timeout=None):
            return 0

    monkeypatch.setattr(svc_module.subprocess, "Popen", Proc)
    service = svc_module.MapperService(runtime, idle_unload_s=0)
    first = service._start()
    assert service._start() is first and len(started) == 1
    assert started[0][started[0].index("--src") + 1] == str(checkout) and first.cwd == str(checkout)
    (checkout / "inference.py").write_text("A = 22\n", encoding="utf-8")
    _touch(checkout / "inference.py")
    assert service._start() is not first and len(started) == 2
