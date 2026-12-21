"""Runs inside Mapperatorinator's own Python (the runtime set up by mapper/runtime.py), never in the
server: only the standard library is imported at first, Mapperatorinator's modules once a command
needs them. docs/MAPPERATORINATOR.md.

    python worker.py --src <Mapperatorinator source> --check
        one JSON line: PyTorch's version, whether CUDA works and the GPU's name
    python worker.py --src <source> --download <Hugging Face repo>
        downloads the mania weights (gamemode=3) and the tokenizer into HF_HOME
    python worker.py --src <source> --serve
        a request per line on stdin, a JSON answer per line on stdout; the model stays loaded

A request: {"id", "audio" (a WAV), "out" (a folder), "beatmap" (an .osu with the song's timing
points, or null to let the model find the timing), "model" (an inference config: v32, v32-mini),
"keycount", "difficulty" (star rating), "seed", "holdNoteRatio", "temperature", "precision",
"device", "title", "artist", "endTime" (ms: nothing is made past it), "sv" (true: the scroll speed pass too, one more pass over the song),
"lora" (a LoRA adapter's folder, merged into the model for the notes; the timing pass keeps the base
model), and the model's other conditions, none set by default: "descriptors" and
"negativeDescriptors" (style tags), "cfgScale" (classifier-free guidance; over 1 the decoder runs
twice a token), "columnTemperature", "mapperId", "year"}. The answer: {"id", "ok", "osu" (the made .osu), "seconds", "device",
"precision", "encoder" ("fp32" when a fp16 model's encoder ran in fp32, see encoder_fp32), "lora"
(the adapter's folder when one was merged)} or
{"id", "ok": false, "error"}. Mapperatorinator's own prints go to stderr (the server keeps them in
worker.log).
"""

from __future__ import annotations

import argparse
from copy import deepcopy
import json
import os
import sys
import time
import traceback
import types
from pathlib import Path

# run as a script, its own folder leads sys.path: mapper/queue.py there would stand in for the
# standard queue module (PyTorch imports it). Nothing is imported from that folder.
if sys.path and os.path.abspath(sys.path[0] or ".") == os.path.dirname(os.path.abspath(__file__)):
    sys.path.pop(0)


def _protocol() -> object:
    """stdout for the answers only: everything printed afterwards (Python's or a C library's) goes
    to stderr."""
    out = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", buffering=1)
    sys.stdout.flush()
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    sys.stdout = sys.stderr
    return out


def _enter(src: Path) -> None:
    # its configs and a few files are read relative to the source folder
    os.chdir(src)
    sys.path.insert(0, str(src))


def check() -> dict:
    import torch

    info = {"torch": torch.__version__, "cuda": bool(torch.cuda.is_available()), "python": sys.version.split()[0]}
    if info["cuda"]:
        props = torch.cuda.get_device_properties(0)
        info.update(device=props.name, memoryMB=int(props.total_memory) >> 20, capability=[props.major, props.minor])
        # whether precision "auto" (Mapperatorinator's bf16) is bf16 or its fp32 fallback on this GPU
        try:
            info["bf16"] = bool(torch.cuda.is_bf16_supported(including_emulation=False))
        except TypeError:
            info["bf16"] = bool(torch.cuda.is_bf16_supported())
    # what "auto" runs as here (auto_precision: fp16 on Volta and Turing)
    info["autoPrecision"] = auto_precision()
    import inference  # every module a generation needs imports

    info["inference"] = inference.__name__
    return info


# fp16 models whose encoder side runs in fp32 (encoder_fp32): id(model) -> the fp32 stand-in that
# Mapperatorinator's encoder precompute reads in place of the model
_ENCODERS32: dict[int, object] = {}
_PRECOMPUTE_PATCHED = False


def encoder_shadow(model, encoder32, parts: dict, dtype) -> object:
    """What osuT5's server.precompute_encoder_outputs reads of a model, with the fp32 encoder and
    embedders (`parts`) in place of the model's; `dtype` is what it casts the mel spectrogram and the
    conditioning to before them."""
    flags = {k: getattr(model, k) for k in ("do_style_embed", "do_difficulty_embed", "do_mapper_embed", "do_song_position_embed", "project_encoder_input")}
    return types.SimpleNamespace(
        device=model.device, eval=lambda: None, spectrogram=model.spectrogram, num_classes=model.num_classes,
        transformer=types.SimpleNamespace(dtype=dtype, model=types.SimpleNamespace(encoder=encoder32)), **flags, **parts,
    )


def _patch_precompute(server_module, processor_module, dtype) -> None:
    """Routes server.precompute_encoder_outputs (and the processor's imported name for it) through the
    fp32 stand-in of a model in _ENCODERS32, casting the hidden states it returns to `dtype` for the
    decoder; other models pass through untouched. Once per process."""
    global _PRECOMPUTE_PATCHED
    if _PRECOMPUTE_PATCHED:
        return
    original = server_module.precompute_encoder_outputs

    def precompute(model, frames, cond_kwargs, song_positions=None, batch_size=16):
        shadow = _ENCODERS32.get(id(model))
        if shadow is None:
            return original(model, frames, cond_kwargs, song_positions, batch_size)
        return original(shadow, frames, cond_kwargs, song_positions, batch_size).to(dtype)

    server_module.precompute_encoder_outputs = precompute
    processor_module.precompute_encoder_outputs = precompute
    _PRECOMPUTE_PATCHED = True


#: the encoder side's modules besides the encoder: the conditioning embedders and the input projection
ENCODER_PARTS = ("style_embedder", "difficulty_embedder", "mapper_embedder", "song_pos_embedder", "encoder_embedder")


def _encoder_moved():
    from torch import nn

    class EncoderMoved(nn.Module):
        """Where a fp16 model's encoder was before encoder_fp32 took it: no weights (so the model's
        dtype, its first floating parameter's, stays the decoder's fp16), and an error if anything
        runs it in place of the fp32 stand-in."""

        def forward(self, *args, **kwargs):
            raise RuntimeError("encoder_fp32: the encoder runs through its fp32 stand-in")

    return EncoderMoved()


def encoder_to_fp32(model) -> tuple[object, dict]:
    """The encoder side of a fp16 model turned to fp32 in place, not copied (encoder_fp32):

    the encoder leaves the model's module tree (Hugging Face's model.dtype is its first floating
    parameter's, the encoder's: fp32 there would turn the decoder's caches, CUDA graphs and inputs
    fp32 too) and is returned; the embedders and the input projection, registered after the
    backbone, are turned fp32 where they are. On a 6 GB GPU this is the fp16 copy of the encoder
    (and its embedders) that a deepcopy kept resident for nothing: a whisper-small encoder per model,
    the timing pass's and the notes'. The values are the fp16 weights' exactly, as the copy's were."""
    from torch import nn

    backbone = model.transformer.model
    encoder32 = backbone.encoder.float().eval()
    backbone.encoder = _encoder_moved()
    parts = {}
    for name in ENCODER_PARTS:
        module = getattr(model, name, None)
        if isinstance(module, nn.Module):
            parts[name] = module.float().eval()
    return encoder32, parts


def encoder_fp32(model) -> None:
    """A fp16 model's encoder side in fp32; the decoder stays fp16.

    Mapperatorinator casts the whole model to fp16 for precision fp16. The encoder's input is a power
    mel spectrogram of peak-normalised audio (no log): values in the thousands in loud passages. The
    model was trained in bf16, whose range is fp32's; fp16 ends at 65504. So the mel projection and
    the convolutions at the front of the encoder can overflow in loud passages (inf, then clamped or
    NaN activations), and the notes of those windows come out as nonsense; seen at home on an RTX
    2060 in the last, loudest part of a song (docs/MAPPERATORINATOR.md). The encoder is one batched
    pass over the windows before decoding (seconds); the decoder, where the minutes go, keeps fp16.

    Two paths run the encoder, both covered: the sequential loop's precompute (osuT5's
    server.precompute_encoder_outputs, routed through a fp32 stand-in of the model) and HF generate's
    model.get_encoder() (parallel mode; replaced on the instance by an encoder made of the fp32
    modules whose hidden states are cast to fp16). The fp32 modules are the model's own, turned in
    place (encoder_to_fp32): no second copy stays on the GPU.
    """
    import torch
    from torch import nn
    from osuT5.osuT5.inference import processor as processor_module
    from osuT5.osuT5.inference import server as server_module

    if model.dtype != torch.float16 or id(model) in _ENCODERS32:
        return
    encoder32, parts = encoder_to_fp32(model)
    # the encoder's weights, for the GRG fork's encoder cache key (encoder_cache._inputs); not a
    # registered submodule (it would count in model.dtype and model.parameters())
    object.__setattr__(model, "_grg_encoder32", encoder32)
    _ENCODERS32[id(model)] = encoder_shadow(model, encoder32, parts, torch.float32)
    _patch_precompute(server_module, processor_module, torch.float16)

    original_get_encoder = model.get_encoder

    class Encoder32(nn.Module):
        """Mapperatorinator's OsuTEncoder with the fp32 parts: fp16 conditioning in (model_generate
        casts it to the model's dtype), fp16 hidden states out (the decoder's dtype)."""

        def __init__(self, inner):
            super().__init__()
            self.inner = inner

        def forward(self, frames, beatmap_idx=None, difficulty=None, mapper_idx=None, song_position=None,
                    output_attentions=False, output_hidden_states=False, return_dict=False):
            def f32(t):
                return t.float() if isinstance(t, torch.Tensor) and t.is_floating_point() else t

            out = self.inner(
                f32(frames), beatmap_idx=beatmap_idx, difficulty=f32(difficulty), mapper_idx=mapper_idx, song_position=f32(song_position),
                output_attentions=output_attentions, output_hidden_states=output_hidden_states, return_dict=return_dict,
            )
            if return_dict:
                out["last_hidden_state"] = out.last_hidden_state.to(torch.float16)
                return out
            return (out[0].to(torch.float16),) + tuple(out[1:])

    def get_encoder():
        inner = original_get_encoder()
        inner.base = encoder32
        for name, module in parts.items():
            setattr(inner, name, module)
        return Encoder32(inner)

    model.get_encoder = get_encoder


# The timing and mania passes use different weight files. Transformers
# also constructs default configs during model loading, including the base
# Whisper config when loading v32. Only the tiny config files are
# needed from OpenAI's repositories.
_BACKBONES = {
    "OliBomby/Mapperatorinator-v32-mini": ("openai/whisper-base",),
    "OliBomby/Mapperatorinator-v32": ("openai/whisper-base", "openai/whisper-small"),
}


def download(repo: str) -> dict:
    from huggingface_hub import hf_hub_download, snapshot_download

    patterns = ["gamemode=3/*", "*.json"]
    if repo in _BACKBONES:
        patterns.append("model.safetensors")
    path = snapshot_download(repo, allow_patterns=patterns)
    for name in _BACKBONES.get(repo, ()):
        hf_hub_download(name, "config.json")
    return {"path": path}


def _local_checkpoint(repo: str, auto_select: bool) -> str:
    """Use a complete installed snapshot without per-file network probes.

    A missing file keeps the regular Hub flow. Preserve the repo id for
    custom models and allow explicit refresh during installation.
    """
    if repo not in _BACKBONES:
        return repo
    from huggingface_hub import try_to_load_from_cache

    subdir = "gamemode=3/" if auto_select else ""
    cached = try_to_load_from_cache(repo, subdir + "model.safetensors")
    if not isinstance(cached, str):
        return repo
    folder = Path(cached).parent
    if not all((folder / f).is_file() for f in
               ("config.json", "generation_config.json", "tokenizer.json", "model.safetensors")):
        return repo
    return str(folder.parent if auto_select else folder)


def _half_star_classes(args, model, tokenizer) -> bool:
    """Lane-only adapters also leave the discrete difficulty input unchanged."""
    train = getattr(args, "train", None)
    return bool(
        getattr(args, "model_path", None) in _BACKBONES
        and (not getattr(args, "lora_path", None) or getattr(args, "grg_lane_head", False))
        and getattr(getattr(train, "data", None), "add_diff_token", False)
        and not getattr(getattr(train, "model", None), "do_difficulty_embed", True)
        and not getattr(model, "do_difficulty_embed", True)
        and getattr(tokenizer, "num_diff_classes", None) == 24
        and getattr(tokenizer, "max_difficulty", None) == 12
    )


def _check_lane_checkpoint(args, metadata, checkpoint, subfolder) -> None:
    """A PEFT shape match alone cannot distinguish two revisions of the same checkpoint."""
    import hashlib
    from safetensors import safe_open

    spec = (metadata or {}).get("grg") or {}
    expected = spec.get("baseHeadSha256")
    if (spec.get("keys") != args.keycount or spec.get("type") != "lane-head-v1"
            or args.model_path != f"OliBomby/Mapperatorinator-{spec.get('model')}" or not expected):
        raise ValueError("건반 배치 학습값의 키 수나 대상 모델이 다릅니다.")
    file = Path(checkpoint) / (subfolder or "") / "model.safetensors"
    if not file.is_file():
        from transformers.utils import cached_file

        file = Path(cached_file(checkpoint, "model.safetensors", subfolder=subfolder or ""))
    # Read just the output projection at cold load, before any fp16 conversion or PEFT merge.
    with safe_open(str(file), framework="np") as weights:
        head = weights.get_tensor("transformer.proj_out.weight")
        if hashlib.sha256(head.astype("<f4", copy=False).tobytes()).hexdigest() != expected:
            raise ValueError("건반 배치 학습에 쓴 모델과 현재 모델의 버전이 다릅니다. 채보 생성 설정에서 건반 배치 학습값을 끌 수 있습니다.")


def _lane_source(args, source: str, auto_select: bool) -> tuple | None:
    """Only the local, single-output GRG pack can keep the backbone in memory: the CPU's in fp32, a
    GPU's in fp32 or fp16 (the swap copies into the live head there: _swap_lane_head)."""
    device = str(args.device)
    if not (auto_select and getattr(args, "grg_lane_head", False) and getattr(args, "grg_accelerate", False)
            and args.gamemode == 3 and args.model_path in _BACKBONES
            and ((device == "cpu" and args.precision == "fp32")
                 or (device.startswith("cuda") and args.precision in ("fp32", "fp16")))):
        return None
    checkpoint = Path(source) / "gamemode=3"
    folder = Path(args.lora_path)
    from safetensors import safe_open

    try:
        cfg = json.loads((folder / "adapter_config.json").read_text(encoding="utf-8"))
        if (cfg.get("peft_type") != "LORA" or cfg.get("target_modules") != ["transformer.proj_out"]
                or cfg.get("bias") != "none" or any(cfg.get(k) for k in (
                    "modules_to_save", "trainable_token_indices", "layer_replication", "target_parameters",
                    "use_dora", "lora_bias", "task_type", "ensure_weight_tying"))):
            return None
        with safe_open(str(folder / "adapter_model.safetensors"), framework="np") as tensors:
            if set(tensors.keys()) != {f"base_model.model.transformer.proj_out.lora_{k}.weight" for k in "AB"}:
                return None
        # A Hub revision change (or a changed local file) invalidates the whole model.
        files = [checkpoint / name for name in
                 ("config.json", "generation_config.json", "tokenizer.json", "model.safetensors")]
        return (source, *((s.st_size, s.st_mtime_ns) for s in map(Path.stat, files)))
    except (OSError, ValueError, TypeError):
        return None


def _lane_projection(base, folder: str):
    """Merge on an isolated copy, so changes never stack or mutate the last good head."""
    from torch import nn
    from peft import PeftModel

    shell = nn.Module()
    shell.transformer = nn.Module()
    shell.transformer.proj_out = deepcopy(base)
    merged = PeftModel.from_pretrained(shell, folder, local_files_only=True).merge_and_unload()
    return merged.transformer.proj_out.eval()


def _swap_lane_head(model, base, folder: str) -> None:
    """Another key count's lane head on a loaded model. The CPU worker makes a fresh decoder every
    window, so the head is simply replaced. A GPU's CUDA graphs (the GRG fork's compiled_decode)
    hold the head's weight by its device address: the merged head is copied into that same storage,
    so the graphs and their static caches stay and replay with the new head. Both merge the same
    adapter onto the same untouched base head (_lane_projection): the same weights, bit for bit, as
    loading the model with the adapter."""
    merged = _lane_projection(base, folder)
    live = model.transformer.proj_out
    if (getattr(getattr(model, "device", None), "type", None) == "cuda" and live is not base
            and live.weight.shape == merged.weight.shape
            and live.weight.dtype == merged.weight.dtype and getattr(live, "bias", None) is None):
        import torch

        with torch.no_grad():
            live.weight.copy_(merged.weight)
        return
    model.transformer.proj_out = merged


def _files_signature(folder: Path) -> tuple:
    """The adapter's two files as they are (size and modification time): a replaced file differs."""
    out = []
    for name in ("adapter_config.json", "adapter_model.safetensors"):
        try:
            st = (folder / name).stat()
            out.append((name, st.st_size, st.st_mtime_ns))
        except OSError:
            out.append((name, -1, -1))
    return tuple(out)


#: GRG_PROFILE=1: seconds per stage of the last request (its answer's "profile"); every timed
#: stage synchronizes the GPU first, so profiled requests run a little slower
_STAGES: dict[str, float] = {}
_STAGES_PATCHED = False


def _profiling() -> bool:
    return os.environ.get("GRG_PROFILE") == "1"


def _memory_mark(stage: str) -> None:
    """GRG_PROFILE: the GPU's memory after a stage, as the driver sees it (every process, the CUDA
    context, the libraries' own allocations) next to PyTorch's reserved pool."""
    try:
        import torch

        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info()
            _STAGES[f"{stage}DeviceUsedMB"] = round((total - free) / 2**20)
            _STAGES[f"{stage}ReservedMB"] = round(torch.cuda.memory_reserved() / 2**20)
    except Exception:
        pass


def _sync() -> None:
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.synchronize()
    except Exception:
        pass


#: called with the timing pass's model once that pass is done (Generator.generate sets it for a
#: request: the model leaves the GPU before the notes' pass, see Generator._park)
_AFTER_TIMING = None


def _timed(name: str, fn):
    def wrapper(self, *args, **kwargs):
        stage = name
        if name == "decode":
            # the timing pass asks for TIMING alone; the notes' pass for MAP (and SV)
            contexts = kwargs.get("out_context") or []
            stage = "timingPass" if [getattr(c, "value", c) for c in contexts] == ["timing"] else "mapPass"
        profiling = _profiling()
        if profiling:
            _sync()
        t = time.perf_counter()
        try:
            result = fn(self, *args, **kwargs)
        finally:
            if profiling:
                _sync()
                _STAGES[stage] = _STAGES.get(stage, 0.0) + time.perf_counter() - t
                _memory_mark(stage)
        if stage == "timingPass" and _AFTER_TIMING is not None:
            _AFTER_TIMING(getattr(self, "model", None))
        return result
    return wrapper


def _patch_stages(inference) -> None:
    """Times Mapperatorinator's passes (Processor.generate: the timing pass and the notes' pass)
    and its postprocessing when GRG_PROFILE=1 at call time, and calls _AFTER_TIMING once a timing
    pass is done; once per process."""
    global _STAGES_PATCHED
    if _STAGES_PATCHED:
        return
    for cls, method, name in ((inference.Processor, "generate", "decode"), (inference.Postprocessor, "generate", "postprocess"),
                              (inference.Preprocessor, "load", "audio")):
        setattr(cls, method, _timed(name, getattr(cls, method)))
    _STAGES_PATCHED = True


def non_finite(error: BaseException) -> bool:
    """A decode stopped on a NaN sampling distribution: the GRG fork's NonFiniteLogits, or
    torch.multinomial's own refusal (the stock generate loop)."""
    return type(error).__name__ == "NonFiniteLogits" or "probability tensor contains" in str(error)


def _cuda_ready() -> bool:
    try:
        import torch

        return bool(torch.cuda.is_available())
    except Exception:
        return False


def out_of_memory(error: BaseException) -> bool:
    """The GPU had no room for an allocation (torch.OutOfMemoryError, or CUDA's own message)."""
    return type(error).__name__ == "OutOfMemoryError" or "CUDA out of memory" in str(error)


def _cuda_memory_gib() -> float:
    """The first CUDA card's memory (GiB; a 6 GB card is about 6.0), 0 without one."""
    try:
        import torch

        return torch.cuda.get_device_properties(0).total_memory / 2**30 if torch.cuda.is_available() else 0.
    except Exception:
        return 0.


#: GRG_GUARDED_FP16 as the worker was started with it: set, it is the developer's and stays; unset,
#: each request's gpuGuardedEncoder sets it (the fork reads it when it encodes)
_GUARD_ENV = os.environ.get("GRG_GUARDED_FP16")


def auto_precision(device: str = "auto") -> str:
    """What precision "auto" is on this machine. Mapperatorinator's own auto is bf16, fp32 where the
    GPU has no native bf16. On Volta and Turing (compute capability 7: RTX 20xx, GTX 16xx) fp16 runs
    at twice fp32's rate or more, and with the encoder in fp32 (encoder_fp32) and a decode that
    fails on a NaN made again in fp32 (Generator.generate) it is "auto" there: on an RTX 2060 the same
    requests took 32% less time and 27% less GPU memory than fp32, at the same quality (10 songs,
    docs/MAPPER_GPU_SPEED.md). Pascal and older run fp16 slowly and stay fp32."""
    if device not in ("auto", "cuda") and not device.startswith("cuda:"):
        return "fp32"
    try:
        import torch

        if not torch.cuda.is_available():
            return "fp32"
        try:
            bf16 = torch.cuda.is_bf16_supported(including_emulation=False)
        except TypeError:
            bf16 = torch.cuda.is_bf16_supported()
        if bf16:
            return "bf16"
        return "fp16" if torch.cuda.get_device_capability(0)[0] == 7 else "fp32"
    except Exception:
        return "fp32"


def _decoder_profile(reset: bool = False) -> dict:
    """The GRG fork's CUDA graph decoder stage times (compiled_decode.PROFILE); {} for a source
    without them."""
    try:
        from osuT5.osuT5.inference import compiled_decode
    except Exception:
        return {}
    stats = getattr(compiled_decode, "PROFILE", None)
    if not isinstance(stats, dict):
        return {}
    if reset:
        stats.clear()
        return {}
    return {k: round(v, 3) if isinstance(v, float) else v for k, v in stats.items()}


def _move(model, device) -> None:
    """A model, its encoder_fp32 stand-in's fp32 encoder (not in the model's module tree) and the
    stand-in's device, to `device`; exact copies of the weights either way."""
    model.to(device)
    encoder32 = getattr(model, "_grg_encoder32", None)
    if encoder32 is not None:
        encoder32.to(device)
    shadow = _ENCODERS32.get(id(model))
    if shadow is not None:
        shadow.device = model.device


def _release_graphs(model) -> None:
    """The decoder graphs the GRG fork keeps per model (compiled_decode.clear_decoder_cache) let go
    of the model before it is dropped; the original source has no such cache."""
    try:
        from osuT5.osuT5.inference.compiled_decode import clear_decoder_cache
    except Exception:
        return
    try:
        clear_decoder_cache(model)
    except Exception:
        traceback.print_exc()


class Generator:
    def __init__(self, src: Path):
        from hydra import compose, initialize_config_dir
        from omegaconf import OmegaConf

        import inference
        from osuT5.osuT5.tokenizer import ContextType

        self.src = src
        self.inference = inference
        self.ContextType = ContextType
        self._compose = compose
        self._initialize = initialize_config_dir
        self._omegaconf = OmegaConf
        self.models: dict[tuple, tuple] = {}
        self._lane_base = None
        self._cpu_threads = None
        self._defaults = {}
        _patch_stages(inference)

    def _fresh_config(self, name: str, reuse: bool):
        # A source/config change replaces the worker. Cache only the two
        # unmodified Hydra templates, never the per-song args compile_args mutates.
        if reuse and name in self._defaults:
            return deepcopy(self._defaults[name])
        with self._initialize(version_base="1.1", config_dir=str(self.src / "configs" / "inference")):
            cfg = self._compose(config_name=name)
        args = self._omegaconf.to_object(cfg)
        if reuse and name in ("v32", "v32-mini"):
            self._defaults[name] = deepcopy(args)
        return args

    def args_for(self, req: dict):
        args = self._fresh_config(str(req.get("model") or "v32"),
                                  req.get("device") == "cpu" and bool(req.get("accelerate")))
        args.audio_path = req["audio"]
        args.output_path = req["out"]
        args.beatmap_path = req.get("beatmap") or None
        args.gamemode = 3
        args.keycount = int(req["keycount"])
        args.difficulty = float(req["difficulty"])
        args.seed = int(req["seed"]) % (2**31)
        args.hold_note_ratio = req.get("holdNoteRatio")
        if req.get("accelerate") and hasattr(args, "grg_accelerate"):
            args.grg_accelerate = True
            args.grg_stats = {}
            if req.get("cues") and hasattr(args, "mania_melody"):
                from grg.repeats import melody_points, verified_repeats

                args.mania_melody = melody_points(req["cues"]) if req.get("useMelody", True) else []
                if args.hold_note_ratio is None and req.get("useRepeats", True):
                    args.mania_repeat_spans = verified_repeats(req["cues"], fragments=True)
                    args.mania_density = float(req.get("density") or 0.)
                args.grg_stats.update(melody=len(args.mania_melody), repeats=len(args.mania_repeat_spans))
        # hitsound and volume tokens are two of a mania note's five: off, the decode is that much
        # shorter (the app plays its own keysounds; the model then maps as for an unhitsounded map)
        args.hitsounded = bool(req.get("hitsounds", True))
        # how far each 16.4 s window advances: 1 - lookback - lookahead of itself (the defaults 0.5
        # and 0.4 see every second of music in ten windows)
        if req.get("lookback") is not None:
            args.lookback = float(req["lookback"])
        if req.get("lookahead") is not None:
            args.lookahead = float(req["lookahead"])
        # windows made independently, a batch at a time on the GPU (no context between windows)
        args.parallel = bool(req.get("parallel", False))
        if args.parallel:
            args.max_batch_size = int(req.get("batchSize") or 8)
        # the music's end (ms) when the song ends in a silence: no window is made past it, and
        # nothing later is kept (Mapperatorinator's own end_time)
        if req.get("endTime") is not None:
            args.end_time = int(req["endTime"])
        args.use_server = False
        args.export_osz = False
        args.add_to_beatmap = False
        args.generate_positions = False
        args.super_timing = False
        args.device = str(req.get("device") or "auto")
        if req.get("precision") not in (None, "", "auto"):
            args.precision = str(req["precision"])
        elif auto_precision(args.device) == "fp16":
            args.precision = "fp16"
        # GRG fork since acde19c (docs/MAPPER_GPU_SPEED.md): on a CUDA card with gpuSegmentsMinGiB or
        # more, a song of 90 s or more as gpuSegments stretches decoded side by side, each started
        # with a full window and joined at a quiet window start (time-first mania at beam 1; the fork
        # decodes it in one stretch where that does not hold); fp32 (also bf16 on a card without it,
        # which Mapperatorinator makes fp32) is left as one stretch: its memory was not measured. An
        # older source has no such argument and decodes as before.
        if hasattr(args, "grg_macro_batch"):
            rows = int(req.get("gpuSegments") or 1)
            half = args.precision == "fp16" or (args.precision == "bf16" and auto_precision(args.device) == "bf16")
            fits = (args.device != "cpu" and half and _cuda_ready()
                    and _cuda_memory_gib() >= float(req.get("gpuSegmentsMinGiB") or 0))
            args.grg_macro_batch = rows if 2 <= rows <= 4 and fits else 1
        # the fp16 encoder under autocast on its fp32 weights (encoder_fp32), a chunk that turns
        # non-finite encoded again in fp32: half the encoder's time (the fork's GRG_GUARDED_FP16)
        if "gpuGuardedEncoder" in req and _GUARD_ENV is None:
            os.environ["GRG_GUARDED_FP16"] = "1" if req["gpuGuardedEncoder"] else "0"
        if req.get("temperature") is not None:
            args.temperature = float(req["temperature"])
        # the model's other conditions (docs/MAPPER_LORA.md): the app sets none by default
        if req.get("descriptors"):
            args.descriptors = [str(d) for d in req["descriptors"]]
        if req.get("negativeDescriptors"):
            args.negative_descriptors = [str(d) for d in req["negativeDescriptors"]]
        if req.get("cfgScale") is not None:
            args.cfg_scale = float(req["cfgScale"])
        if req.get("columnTemperature") is not None:
            args.mania_column_temperature = float(req["columnTemperature"])
        if req.get("mapperId") is not None:
            args.mapper_id = int(req["mapperId"])
        if req.get("year") is not None:
            args.year = int(req["year"])
        # a LoRA adapter's folder (PEFT: adapter_config.json, adapter_model.safetensors), merged into
        # the model as it loads
        args.lora_path = str(req["lora"]) if req.get("lora") else None
        # what the adapter is (lora.py's tag: its weights and settings); the folder's files are
        # checked here as well, so an adapter replaced under the same name is never the old one
        args.lora_tag = str(req.get("loraTag") or "") if args.lora_path else ""
        args.grg_lane_head = bool(args.lora_path and req.get("laneHead"))
        args.title = req.get("title") or "Generative Rhythm"
        args.artist = req.get("artist") or ""
        args.creator = "Mapperatorinator"
        args.version = f"{args.keycount}K {args.difficulty:.2f}"
        args.tags = "generative-rhythm"
        # the notes only: the model's template is [TIMING, MAP, SV] and it makes each in its own
        # pass over the song; the app uses no scroll speed changes, so the SV pass is skipped
        # (asking for MAP alone makes the passes up to MAP), and the timing is given, not made
        args.output_type = [self.ContextType.MAP, self.ContextType.SV] if req.get("sv") else [self.ContextType.MAP]
        if args.beatmap_path:
            # the song's timing as given (the app's beats and bar lines); the model maps on it
            args.in_context = [self.ContextType.TIMING]
        else:
            args.in_context = [self.ContextType.NONE]
        self.inference.compile_args(args, verbose=False)
        return args

    def _model(self, args, auto_select: bool, lora: bool = True):
        lora_path = (args.lora_path or None) if lora else None
        # the adapter by its folder, its tag and its files as they are now (None for the base model)
        adapter = (lora_path, getattr(args, "lora_tag", ""), _files_signature(Path(lora_path))) if lora_path else None
        key = (args.model_path, args.gamemode, args.precision, args.device, args.attn_implementation, auto_select, adapter)
        if key not in self.models:
            source = args.model_path
            if args.gamemode == 3 and (getattr(args, "grg_lane_head", False)
                                       or (getattr(args, "grg_accelerate", False) and not lora_path)):
                source = _local_checkpoint(source, auto_select)
            if lora_path:
                self._lora_fits(args, auto_select, source)
            lane = _lane_source(args, source, auto_select) if lora_path else None
            previous = getattr(self, "_lane_base", None)
            if lane and previous:
                old, revision, base = previous
                if old[:6] == key[:6] and revision == lane and old in self.models:
                    model, tokenizer = self.models[old]
                    _swap_lane_head(model, base, lora_path)
                    self.models[key] = self.models.pop(old)
                    self._lane_base = key, lane, base
                    args.grg_stats["laneHeadReused"] = True
                    return self.models[key]
            # another model, precision or adapter (the settings or the key mode changed, or the
            # adapter's files did): the old ones leave the GPU first (the timing pass's base model,
            # auto_select False, stays)
            for old in [k for k in self.models if k[:5] != key[:5] or (k[5] == auto_select and k[6] != adapter)]:
                model = self.models.pop(old)[0]
                if previous and old == previous[0]:
                    self._lane_base = None
                _ENCODERS32.pop(id(model), None)
                _release_graphs(model)
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
            model, tokenizer = self.inference.load_model_with_server(
                source, args.train, args.device, max_batch_size=args.max_batch_size, use_server=False,
                precision=args.precision, attn_implementation=args.attn_implementation,
                lora_path=None if lane else lora_path,
                gamemode=args.gamemode, auto_select_gamemode_model=auto_select, fast_decoder_loop=args.fast_decoder_loop,
            )
            if lane:
                base = model.transformer.proj_out
                model.transformer.proj_out = _lane_projection(base, lora_path)
                self._lane_base = key, lane, base
            if args.precision == "fp16" and str(args.device).startswith("cuda"):
                encoder_fp32(model)
            self.models[key] = (model, tokenizer)
        model = self.models[key][0]
        if str(args.device).startswith("cuda") and model.device.type == "cpu":
            # parked after an earlier timing pass (_park): back to the GPU, a copy of what it was
            _move(model, args.device)
            if isinstance(getattr(args, "grg_stats", None), dict):
                args.grg_stats["timingModelRestored"] = True
        return self.models[key]

    def _park(self, model) -> None:
        """The timing pass's model leaves the GPU once its pass is done: its CUDA graphs and their
        static caches are let go and its weights wait in RAM, so the notes' pass (and the timing
        model's next song) never holds both models, their encoders and both sets of graphs on a
        6 GB card. Moving it back is a copy of its weights (_model); GRG_KEEP_TIMING_MODEL=1 keeps
        it on the GPU as before."""
        if model is None or getattr(model, "device", None) is None or model.device.type != "cuda":
            return
        if not any(entry[0] is model and key[5] is False for key, entry in self.models.items()):
            return  # only the separate timing model: a model that also makes the notes stays
        _release_graphs(model)
        _move(model, "cpu")
        try:
            import torch

            torch.cuda.empty_cache()
        except Exception:
            pass

    def _lora_fits(self, args, auto_select: bool, source: str) -> None:
        """Mapperatorinator skips, with a printed line only, an adapter whose metadata names other
        checkpoint subfolders (mapperatorinator_lora_metadata.json: one trained on gamemode=0 for the
        gamemode=3 model): the chart would be the base model's under the adapter's name. And PEFT
        would read a pickled adapter_model.bin where there is no safetensors file."""
        folder = Path(args.lora_path)
        if not (folder / "adapter_config.json").is_file() or not (folder / "adapter_model.safetensors").is_file():
            raise ValueError(f"LoRA 어댑터 폴더가 아닙니다 (adapter_config.json, adapter_model.safetensors): {folder}")
        ckpt, subfolder = self.inference.resolve_model_checkpoint_path(source, gamemode=args.gamemode, auto_select_gamemode_model=auto_select)
        fits, metadata = self.inference.resolve_compatible_lora_path(
            args.lora_path, ckpt_subfolder=self.inference.get_model_checkpoint_subfolder(ckpt, subfolder), verbose=False)
        if not fits:
            raise ValueError(f"LoRA 어댑터가 이 모델({args.model_path} gamemode={args.gamemode})의 것이 아닙니다: {folder}")
        if getattr(args, "grg_lane_head", False):
            _check_lane_checkpoint(args, metadata, ckpt, subfolder)

    def generate(self, req: dict) -> dict:
        try:
            return self._generate(req)
        except Exception as e:
            if out_of_memory(e) and int(req.get("gpuSegments") or 1) > 1 and not req.get("_fallback"):
                # the stretches side by side did not fit next to what else holds the card now (the
                # game, the stem separator): the same request in one stretch, as before acde19c
                traceback.print_exc()
                for model, _ in list(self.models.values()):
                    _release_graphs(model)
                try:
                    import torch

                    torch.cuda.empty_cache()
                except Exception:
                    pass
                answer = self.generate({**req, "gpuSegments": 1, "_fallback": True})
                answer["segmentsFallback"] = f"{type(e).__name__}: {e}"[:300]
                return answer
            precision = req.get("precision") or "auto"
            if precision == "auto":
                precision = auto_precision(str(req.get("device") or "auto"))
            if not (non_finite(e) and precision == "fp16" and _cuda_ready() and not req.get("_fallback")):
                raise
            # fp16's range ran out in the decoder (the encoder is fp32 already): the same request
            # in fp32, slower and in more memory, rather than no chart
            traceback.print_exc()
            answer = self._generate({**req, "precision": "fp32", "_fallback": True})
            answer["precisionFallback"] = {"from": "fp16", "reason": f"{type(e).__name__}: {e}"[:300]}
            return answer

    def _generate(self, req: dict) -> dict:
        t0 = time.time()
        profiling = _profiling()
        cuda = _cuda_ready()
        if cuda:
            import torch

            torch.cuda.reset_peak_memory_stats()
        if profiling:
            _STAGES.clear()
            _decoder_profile(reset=True)
        args = self.args_for(req)
        if str(args.device) == "cpu" and not (os.getenv("OMP_NUM_THREADS") or os.getenv("MKL_NUM_THREADS")):
            # Decoder steps are tiny, bandwidth-bound products. Avoid waking
            # every logical core for every token. Respect explicit overrides.
            import torch

            if self._cpu_threads is None:
                self._cpu_threads = torch.get_num_threads()
            if torch.get_num_threads() > 6:
                torch.set_num_threads(6)
        self.inference.setup_inference_environment(args.seed)
        loading = time.perf_counter()
        model, tokenizer = self._model(args, args.auto_select_gamemode_model)
        if (str(args.device) == "cpu" and getattr(args, "grg_accelerate", False) and self._cpu_threads
                and not (os.getenv("OMP_NUM_THREADS") or os.getenv("MKL_NUM_THREADS"))):
            # The fork uses this only around uncached batches of unconditioned audio.
            model._grg_encoder_threads = min(8, self._cpu_threads)
        timing_model = timing_tokenizer = None
        if self.inference.should_load_separate_timing_model(args):
            timing_model, timing_tokenizer = self._model(args, False, lora=False)
        global _AFTER_TIMING
        _AFTER_TIMING = self._park if timing_model is not None and os.getenv("GRG_KEEP_TIMING_MODEL") != "1" else None
        if profiling:
            _sync()
            _STAGES["load"] = time.perf_counter() - loading
        generation_config, beatmap_config = self.inference.get_config(args)
        # PEFT initializes temporary layers on a cache miss. Their random draws
        # must not change the first sampled token of an otherwise identical chart.
        from accelerate.utils import set_seed

        set_seed(args.seed)
        try:
            _, path = self.inference.generate(
                args, generation_config=generation_config, beatmap_config=beatmap_config, model=model, tokenizer=tokenizer,
                timing_model=timing_model, timing_tokenizer=timing_tokenizer, verbose=False,
            )
        finally:
            _AFTER_TIMING = None
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass
        answer = {"osu": str(path), "seconds": round(time.time() - t0, 2), "device": args.device, "precision": args.precision}
        if cuda:
            import torch

            # what this request held at most on the GPU (PyTorch's own: the CUDA context and other
            # processes are not counted; nvidia-smi shows those)
            answer["vram"] = {"peakMB": round(torch.cuda.max_memory_allocated() / 2**20),
                              "reservedMB": round(torch.cuda.max_memory_reserved() / 2**20)}
        if profiling:
            answer["profile"] = {**{k: round(v, 3) for k, v in _STAGES.items()}, "decoder": _decoder_profile()}
        if getattr(args, "grg_accelerate", False):
            answer["acceleration"] = args.grg_stats
            if _half_star_classes(args, model, tokenizer):
                answer["acceleration"]["difficultyStep"] = 0.5
        if id(model) in _ENCODERS32:
            answer["encoder"] = "fp32"
        if args.lora_path:
            answer["lora"] = args.lora_path
        return answer


def serve(src: Path, out) -> None:
    generator = None
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req: dict = {}
        try:
            req = json.loads(line)
            if generator is None:
                generator = Generator(src)
            answer = {"id": req.get("id"), "ok": True, **generator.generate(req)}
        except Exception as e:
            traceback.print_exc()
            answer = {"id": req.get("id"), "ok": False, "error": f"{type(e).__name__}: {e}"}
        out.write(json.dumps(answer, ensure_ascii=False) + "\n")
        out.flush()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    group = ap.add_mutually_exclusive_group(required=True)
    group.add_argument("--check", action="store_true")
    group.add_argument("--download")
    group.add_argument("--serve", action="store_true")
    a = ap.parse_args()
    out = _protocol()
    src = Path(a.src).resolve()
    _enter(src)
    if a.serve:
        serve(src, out)
        return
    try:
        result = {"ok": True, **(check() if a.check else download(a.download))}
    except Exception as e:
        traceback.print_exc()
        result = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    out.write(json.dumps(result, ensure_ascii=False) + "\n")
    out.flush()
    sys.exit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
