"""The worker's GPU memory handling (worker.py runs in Mapperatorinator's own Python; these check its
plumbing with small PyTorch modules on the CPU): the fp16 model's fp32 encoder made in place, the
timing model parked off the GPU between its passes, and a fp16 decode that ran out of range made
again in fp32. docs/MAPPER_GPU_SPEED.md."""

from __future__ import annotations

import types

import pytest

torch = pytest.importorskip("torch")
nn = torch.nn

from rhythm_server.mapper import worker  # noqa: E402


class Backbone(nn.Module):
    def __init__(self):
        super().__init__()
        self.encoder = nn.Sequential(nn.Linear(4, 6), nn.Linear(6, 4))
        self.decoder = nn.Linear(4, 4)


class Transformer(nn.Module):
    def __init__(self):
        super().__init__()
        self.model = Backbone()
        self.proj_out = nn.Linear(4, 5)


class Model(nn.Module):
    """Mapperatorinator's layout as far as encoder_fp32 reads it: the backbone first, the
    conditioning embedders and the input projection after it, and Hugging Face's dtype (the
    first floating parameter's)."""

    def __init__(self):
        super().__init__()
        self.transformer = Transformer()
        self.style_embedder = nn.Embedding(3, 4)
        self.encoder_embedder = nn.Linear(4, 4)
        self.decoder_embedder = nn.Embedding(3, 4)

    @property
    def dtype(self):
        return next(p.dtype for p in self.parameters() if p.is_floating_point())

    @property
    def device(self):
        return next(self.parameters()).device


def test_encoder_to_fp32_turns_the_encoder_in_place_and_keeps_the_model_fp16():
    model = Model().half()
    before = {name: p.detach().clone() for name, p in model.named_parameters()}
    encoder32, parts = worker.encoder_to_fp32(model)

    # the decoder's dtype is the model's: caches, graphs and inputs stay fp16
    assert model.dtype == torch.float16
    assert model.transformer.model.decoder.weight.dtype == torch.float16
    assert model.transformer.proj_out.weight.dtype == torch.float16
    assert model.decoder_embedder.weight.dtype == torch.float16
    # the encoder side is fp32, of the fp16 weights' exact values, and held once
    assert all(p.dtype == torch.float32 for p in encoder32.parameters())
    assert torch.equal(encoder32[0].weight, before["transformer.model.encoder.0.weight"].float())
    assert set(parts) == {"style_embedder", "encoder_embedder"}
    assert parts["encoder_embedder"] is model.encoder_embedder and model.encoder_embedder.weight.dtype == torch.float32
    assert torch.equal(model.style_embedder.weight, before["style_embedder.weight"].float())
    ids = {id(p) for p in model.parameters()}
    assert not any(id(p) in ids for p in encoder32.parameters())
    # nothing is copied: the model plus its fp32 encoder hold exactly the fp16 model's numbers,
    # the encoder side's at four bytes each
    held = sum(p.numel() * p.element_size() for p in model.parameters()) + sum(
        p.numel() * p.element_size() for p in encoder32.parameters())
    encoder_side = sum(before[k].numel() for k in before if k.startswith(("transformer.model.encoder", "style_", "encoder_")))
    assert held == sum(t.numel() for t in before.values()) * 2 + encoder_side * 2
    # whatever would run the model's own encoder fails instead of decoding without one
    with pytest.raises(RuntimeError, match="stand-in"):
        model.transformer.model.encoder(torch.zeros(1, 4))


def test_move_carries_the_fp32_encoder_and_the_stand_in(monkeypatch):
    model = Model().half()
    encoder32, parts = worker.encoder_to_fp32(model)
    object.__setattr__(model, "_grg_encoder32", encoder32)
    shadow = worker.encoder_shadow(types.SimpleNamespace(device=model.device, spectrogram=None, num_classes=3,
                                                         do_style_embed=True, do_difficulty_embed=False, do_mapper_embed=False,
                                                         do_song_position_embed=False, project_encoder_input=True),
                                   encoder32, parts, torch.float32)
    monkeypatch.setattr(worker, "_ENCODERS32", {id(model): shadow})
    moved = []
    monkeypatch.setattr(encoder32, "to", lambda device: moved.append(device) or encoder32)
    seen = {}
    monkeypatch.setattr(model, "to", lambda device: seen.setdefault("device", device) or model)
    worker._move(model, "cpu")
    assert seen == {"device": "cpu"} and moved == ["cpu"] and shadow.device == model.device


class Parked:
    def __init__(self, device="cuda"):
        self.device = types.SimpleNamespace(type=device)
        self.moves = []


def _generator(models):
    generator = object.__new__(worker.Generator)
    generator.models = models
    return generator


def test_only_the_separate_timing_model_leaves_the_gpu(monkeypatch):
    moves, released = [], []
    monkeypatch.setattr(worker, "_move", lambda model, device: moves.append((model, device)))
    monkeypatch.setattr(worker, "_release_graphs", released.append)
    timing, notes = Parked(), Parked()
    key = ("OliBomby/Mapperatorinator-v32", 3, "fp16", "cuda", "sdpa")
    generator = _generator({key + (False, None): (timing, "tok"), key + (True, None): (notes, "tok")})
    generator._park(notes)
    assert moves == [] and released == []
    generator._park(timing)
    assert moves == [(timing, "cpu")] and released == [timing]
    generator._park(Parked("cpu"))
    generator._park(None)
    assert len(moves) == 1


def test_a_fp16_decode_out_of_range_is_made_again_in_fp32(monkeypatch):
    class NonFiniteLogits(RuntimeError):
        pass

    asked = []

    def make(req):
        asked.append(req["precision"])
        if req["precision"] == "fp16":
            raise NonFiniteLogits("probability tensor contains either `inf`, `nan` or element < 0")
        return {"osu": "x.osu", "precision": "fp32"}

    generator = _generator({})
    monkeypatch.setattr(generator, "_generate", make)
    monkeypatch.setattr(worker, "_cuda_ready", lambda: True)
    answer = generator.generate({"precision": "fp16"})
    assert asked == ["fp16", "fp32"] and answer["precision"] == "fp32"
    assert answer["precisionFallback"]["from"] == "fp16" and "NonFiniteLogits" in answer["precisionFallback"]["reason"]
    # another error, or one in fp32 already, is the request's error as before
    for req, error in (({"precision": "fp32"}, NonFiniteLogits("probability tensor contains nan")),
                       ({"precision": "fp16"}, ValueError("bad window"))):
        monkeypatch.setattr(generator, "_generate", lambda _req, e=error: (_ for _ in ()).throw(e))
        with pytest.raises(type(error)):
            generator.generate(req)
    assert worker.non_finite(RuntimeError("probability tensor contains either `inf`, `nan` or element < 0"))
    assert not worker.non_finite(RuntimeError("CUDA out of memory"))


def test_auto_precision_is_fp16_on_volta_and_turing_only(monkeypatch):
    """"auto" is Mapperatorinator's bf16 where the GPU has it natively; on compute capability 7
    (no bf16, fast fp16) it is fp16, on Pascal and older and on the CPU fp32."""
    cuda = types.SimpleNamespace(is_available=lambda: True)
    monkeypatch.setattr(torch, "cuda", cuda)
    for capability, bf16, want in (((7, 5), False, "fp16"), ((7, 0), False, "fp16"), ((6, 1), False, "fp32"),
                                   ((8, 6), True, "bf16")):
        cuda.get_device_capability = lambda _i=0, c=capability: c
        cuda.is_bf16_supported = lambda including_emulation=True, b=bf16: b
        assert worker.auto_precision() == worker.auto_precision("cuda") == want
        assert worker.auto_precision("cpu") == "fp32"
    cuda.is_available = lambda: False
    assert worker.auto_precision() == "fp32"


def test_an_auto_request_that_ran_as_fp16_is_made_again_in_fp32(monkeypatch):
    asked = []

    def make(req):
        asked.append(req["precision"])
        if req["precision"] == "auto":
            raise RuntimeError("probability tensor contains either `inf`, `nan` or element < 0")
        return {"osu": "x.osu", "precision": req["precision"]}

    generator = _generator({})
    monkeypatch.setattr(generator, "_generate", make)
    monkeypatch.setattr(worker, "_cuda_ready", lambda: True)
    monkeypatch.setattr(worker, "auto_precision", lambda device="auto": "fp16")
    assert generator.generate({"precision": "auto"})["precisionFallback"]["from"] == "fp16"
    assert asked == ["auto", "fp32"]
    # where auto is fp32 already, the error is the request's
    asked.clear()
    monkeypatch.setattr(worker, "auto_precision", lambda device="auto": "fp32")
    with pytest.raises(RuntimeError):
        generator.generate({"precision": "auto"})
    assert asked == ["auto"]


def test_a_gpu_key_change_writes_the_merged_head_into_the_live_one(monkeypatch):
    """The CUDA graphs read the head by its address: the merged head is copied into the live
    weight, the same storage; another shape (or the CPU) replaces the module as before."""
    base = nn.Linear(4, 5, bias=False)
    live = nn.Linear(4, 5, bias=False)
    merged = nn.Linear(4, 5, bias=False)
    monkeypatch.setattr(worker, "_lane_projection", lambda b, folder: merged if b is base else None)
    model = types.SimpleNamespace(device=types.SimpleNamespace(type="cuda"),
                                  transformer=types.SimpleNamespace(proj_out=live))
    storage = live.weight.data_ptr()
    worker._swap_lane_head(model, base, "6K")
    assert model.transformer.proj_out is live and live.weight.data_ptr() == storage
    assert torch.equal(live.weight, merged.weight) and live.weight is not merged.weight
    # the base head itself is never written into
    model.transformer.proj_out = base
    worker._swap_lane_head(model, base, "6K")
    assert model.transformer.proj_out is merged
    model.transformer.proj_out = nn.Linear(4, 7, bias=False)
    worker._swap_lane_head(model, base, "6K")
    assert model.transformer.proj_out is merged
    model.device = types.SimpleNamespace(type="cpu")
    model.transformer.proj_out = live
    worker._swap_lane_head(model, base, "6K")
    assert model.transformer.proj_out is merged
