"""The worker's GPU memory handling (worker.py runs in Mapperatorinator's own Python; these check its
plumbing with small PyTorch modules on the CPU): the fp16 model's fp32 encoder made in place, the
timing model parked off the GPU between its passes, a fp16 decode that ran out of range made
again in fp32, and the fork's segments and guarded encoder (acde19c) asked for where the card has
room, made again in one stretch when it runs out. docs/MAPPER_GPU_SPEED.md."""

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


def _args_generator(source_args):
    """A Generator whose Hydra template is `source_args` (a fresh copy per request)."""
    generator = _generator({})
    generator._fresh_config = lambda name, reuse: types.SimpleNamespace(**source_args)
    generator.ContextType = types.SimpleNamespace(MAP="map", SV="sv", TIMING="timing", NONE="none")
    generator.inference = types.SimpleNamespace(compile_args=lambda args, verbose=False: None)
    return generator


SONG = {"audio": "a.wav", "out": "out", "keycount": 4, "difficulty": 2.5, "seed": 1}


def test_a_long_song_is_decoded_in_segments_only_where_the_card_and_source_have_room(monkeypatch):
    """gpuSegments reaches the fork (acde19c's grg_macro_batch) on a CUDA card of
    gpuSegmentsMinGiB or more in fp16, or in bf16 where the card has it; fp32, the CPU, a smaller
    card and a source without the argument decode in one stretch as before."""
    monkeypatch.setattr(worker, "_cuda_ready", lambda: True)
    monkeypatch.setattr(worker, "_cuda_memory_gib", lambda: 6.0)
    monkeypatch.setattr(worker, "auto_precision", lambda device="auto": "fp16")
    generator = _args_generator({"precision": "bf16", "grg_macro_batch": 1})
    ask = {**SONG, "gpuSegments": 4, "gpuSegmentsMinGiB": 5.5}
    assert generator.args_for(ask).grg_macro_batch == 4
    assert generator.args_for({**ask, "gpuSegments": 2}).grg_macro_batch == 2
    assert generator.args_for(SONG).grg_macro_batch == 1
    assert generator.args_for({**ask, "gpuSegments": 8}).grg_macro_batch == 1
    assert generator.args_for({**ask, "precision": "fp32"}).grg_macro_batch == 1
    assert generator.args_for({**ask, "device": "cpu"}).grg_macro_batch == 1
    monkeypatch.setattr(worker, "_cuda_memory_gib", lambda: 4.0)
    assert generator.args_for(ask).grg_macro_batch == 1
    monkeypatch.setattr(worker, "_cuda_memory_gib", lambda: 12.0)
    # Ampere's auto stays Mapperatorinator's bf16; Pascal's bf16 would run as fp32
    monkeypatch.setattr(worker, "auto_precision", lambda device="auto": "bf16")
    assert generator.args_for(ask).grg_macro_batch == 4
    monkeypatch.setattr(worker, "auto_precision", lambda device="auto": "fp32")
    assert generator.args_for(ask).grg_macro_batch == 1
    monkeypatch.setattr(worker, "_cuda_ready", lambda: False)
    assert generator.args_for({**ask, "precision": "fp16"}).grg_macro_batch == 1
    assert not hasattr(_args_generator({"precision": "bf16"}).args_for(ask), "grg_macro_batch")


def test_the_guarded_encoder_follows_the_request_unless_the_developer_set_it(monkeypatch):
    generator = _args_generator({"precision": "fp16"})
    monkeypatch.setattr(worker, "_GUARD_ENV", None)
    monkeypatch.delenv("GRG_GUARDED_FP16", raising=False)
    generator.args_for(SONG)
    assert "GRG_GUARDED_FP16" not in worker.os.environ
    generator.args_for({**SONG, "gpuGuardedEncoder": True})
    assert worker.os.environ["GRG_GUARDED_FP16"] == "1"
    generator.args_for({**SONG, "gpuGuardedEncoder": False})
    assert worker.os.environ["GRG_GUARDED_FP16"] == "0"
    monkeypatch.setattr(worker, "_GUARD_ENV", "1")
    monkeypatch.setenv("GRG_GUARDED_FP16", "1")
    generator.args_for({**SONG, "gpuGuardedEncoder": False})
    assert worker.os.environ["GRG_GUARDED_FP16"] == "1"


def test_segments_that_run_out_of_gpu_memory_are_made_again_in_one_stretch(monkeypatch):
    class OutOfMemoryError(RuntimeError):
        pass

    asked, released = [], []

    def make(req):
        asked.append(req.get("gpuSegments"))
        if req.get("gpuSegments", 1) > 1:
            raise OutOfMemoryError("CUDA out of memory. Tried to allocate 64.00 MiB")
        return {"osu": "x.osu", "precision": "fp16"}

    model = object()
    generator = _generator({("v32",): (model, "tok")})
    monkeypatch.setattr(generator, "_generate", make)
    monkeypatch.setattr(worker, "_release_graphs", released.append)
    answer = generator.generate({"precision": "fp16", "gpuSegments": 4})
    assert asked == [4, 1] and released == [model]
    assert "OutOfMemoryError" in answer["segmentsFallback"]
    # in one stretch already, or another error: the request's error as before
    for req, error in (({"gpuSegments": 1}, OutOfMemoryError("CUDA out of memory")),
                       ({"gpuSegments": 4}, ValueError("bad window"))):
        monkeypatch.setattr(generator, "_generate", lambda _req, e=error: (_ for _ in ()).throw(e))
        with pytest.raises(type(error)):
            generator.generate(req)
    assert worker.out_of_memory(RuntimeError("CUDA out of memory. Tried to allocate 2.00 GiB"))
    assert not worker.out_of_memory(RuntimeError("probability tensor contains nan"))
