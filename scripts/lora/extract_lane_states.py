"""Generate decoder training features using the actual mania processor with synthetic audio.

No source song/audio or complete chart is required. The input is an offline set
of authorized short, anonymous rhythm contexts. Do not publish feature caches.

Every supplied clip is processed. --limit counts new records, not windows.
--device cuda uses fp16 autocast by default. --upper-layers N also stores
x_layers [targets, N, hidden] at the inputs of the last N decoder blocks,
in forward order. These frozen features do not themselves train a decoder.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import runpy
import tempfile
import time
import wave
from collections import Counter
from dataclasses import replace
from pathlib import Path

import numpy as np
import torch


def boot(worker, src, name, device="cpu"):
    api = runpy.run_path(str(worker))
    api["_enter"](src)
    gen = api["Generator"](src)
    with tempfile.TemporaryDirectory() as td:
        path = Path(td) / "silence.wav"
        with wave.open(str(path), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            wav.writeframes(bytes(32000))
        args = gen.args_for(
            {
                "audio": str(path),
                "out": td,
                "model": name,
                "keycount": 4,
                "difficulty": 3,
                "seed": 517,
                "device": device,
                # The worker moves fp16 encoders outside the model. Keep
                # master weights and the reference head digest in fp32.
                "precision": "fp32",
                "title": "training",
                "artist": "local",
                "accelerate": True,
            }
        )
    args.in_context = [gen.ContextType.TIMING]
    model, tok = gen._model(args, args.auto_select_gamemode_model)
    model.eval().requires_grad_(False)
    head = model.transformer.proj_out
    assert head.weight.data_ptr() != model.transformer.model.decoder.embed_tokens.weight.data_ptr()
    assert head.bias is None
    return gen, args, model, tok


def transient_audio(n_samples, sr, onset_ms, beat_ms, offset, rng):
    # No lane, key count, chord size, hand, LN length or target pitch in the audio.
    audio = np.zeros(n_samples, dtype=np.float32)
    p = np.random.default_rng(rng.getrandbits(63))
    beat_times = np.arange(offset, 1000 * n_samples / sr, beat_ms)
    for j, start in enumerate(beat_times):
        n = int(sr * start / 1000)
        v = audio[n : n + int(sr * 0.29)]
        t = np.arange(len(v)) / sr
        v += 0.59 * np.exp(-t * 18) * np.sin(2 * np.pi * (54 * t + 1.7 * (1 - np.exp(-t * 40))))
        if j % 2:
            v += p.normal(0, 0.09, len(v)) * np.exp(-t * 27)
    for start in sorted(set(onset_ms)):
        n = int(sr * start / 1000)
        v = audio[n : n + int(sr * 0.135)]
        t = np.arange(len(v)) / sr
        hz = rng.choice([220, 294, 330, 392, 440, 554])
        v += (0.26 * np.sin(2 * np.pi * hz * t) + p.normal(0, 0.13, len(v))) * np.exp(-t * 33)
    audio /= max(0.01, float(np.abs(audio).max()))
    return torch.from_numpy(audio).unsqueeze(0)


def context_map(notes, k, offset, beat_ms):
    from slider import Beatmap

    prefix = f"""osu file format v14

[General]
AudioFilename: synthetic.wav
Mode: 3

[Metadata]
Title:Local
Artist:Internal
Creator:Study
Version:short

[Difficulty]
HPDrainRate:5
CircleSize:{k}
OverallDifficulty:8
ApproachRate:9
SliderMultiplier:1.4
SliderTickRate:1

[TimingPoints]
{offset},{beat_ms},4,1,0,80,1,0

[HitObjects]
"""
    seq = []
    for t, c, d in notes:
        x = int((c + 0.5) * 512 / k)
        fields = f"128,0,{t + d}:0:0:0:0:" if d else "1,0,0:0:0:0:"
        seq.append(f"{x},192,{t},{fields}")
    return Beatmap.parse(prefix + "\n".join(seq) + "\n")


def packed_count(clips, bpm):
    """Balance short phrases across 16 s windows without cutting a chord or a hold."""
    if not clips:
        raise ValueError("Expected at least one phrase")
    # 8 beats * n / 15 s, with room for the start offset. Avoid speeding up
    # the unperturbed rhythm by more than 5% even on slower tracks.
    # Tempo and token budget bound the number of clips, even above five.
    limit = max(1, int(float(bpm) * 1.05 / 32))
    batches = (len(clips) + limit - 1) // limit
    count = (len(clips) + batches - 1) // batches
    # Budget for both the playable head and the release event, the timing
    # prefix and metadata. The exact token length is also checked in teacher().
    cost = 0
    for i, phrase in enumerate(clips[:count]):
        cost += len(phrase) + sum(length > 0 for _, _, length in phrase)
        if cost > 300:
            return max(1, i)
    return count


def windows(record, augmentation, *, pack=False):
    k = record["k"]
    rng = random.Random(record["id"] + "/" + str(augmentation))
    clips = record["clips"].copy()
    if augmentation:
        rng.shuffle(clips)
    while clips:
        if pack:
            count = packed_count(clips, record["bpm"])
        else:
            count = min(3 if record["bpm"] < 136 else 4, len(clips))
            if len(clips) == count + 1 and count >= 3:
                count -= 1
        bpm = max(32 * count, float(record["bpm"]) * (rng.uniform(0.92, 1.08) if augmentation else 1.0))
        beat = 60000 / bpm
        offset = rng.randint(200, 710)
        notes = []
        for index, clip in enumerate(clips[:count]):
            ns = []
            busy = {}
            for tick, col, length in sorted(clip):
                assert 0 <= col < k and 0 <= tick < 384 and 0 <= length <= 384 - tick
                assert busy.get(col, -1) < tick
                busy[col] = tick + length
                t = round(offset + (8 * index + tick / 48) * beat)
                d = round(beat * length / 48)
                ns.append((t, k - 1 - col if augmentation % 2 else col, d))
            # Mirror on train only. Re-sort chords into physical order.
            notes.extend(sorted(ns))
        clips = clips[count:]
        assert max(t + d for t, c, d in notes) < 16376
        yield notes, offset, beat, rng


class Extractor:
    def __init__(self, worker, src, name, *, device="cpu", precision=None, upper_layers=0):
        self.precision = precision or ("fp16" if device == "cuda" else "fp32")
        if self.precision not in ("fp16", "fp32") or (self.precision == "fp16" and device != "cuda"):
            raise ValueError("fp16 extraction requires CUDA")
        if device == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("CUDA is unavailable")
        self.gen, self.args, self.model, self.tok = boot(worker, src, name, device)
        self.device = self.model.device
        if self.device.type != device:
            raise RuntimeError(f"Requested {device}, loaded {self.device}")
        from osuT5.osuT5.tokenizer import Event, EventType

        self.p = self.gen.inference.Processor(self.args, self.model, self.tok)
        self.config = self.gen.inference.get_config(self.args)[0]
        self.output = self.model.transformer.proj_out
        self.ids = [self.tok.encode(Event(EventType.MANIA_COLUMN, i)) for i in range(8)]
        assert self.ids == list(range(self.ids[0], self.ids[0] + 8))
        self.ev = EventType
        self.ms = float(self.p.miliseconds_per_sequence)
        self.sr = self.args.train.data.sample_rate
        self.frames = (self.args.train.data.src_seq_len - 1) * self.args.train.data.hop_length
        self.weight = self.output.weight.detach()[self.ids].float().cpu()
        self.cache = {}
        self.handle = self.output.register_forward_pre_hook(self.before_head)
        blocks = self.model.transformer.model.decoder.layers
        if not 0 <= upper_layers <= len(blocks):
            raise ValueError(f"Expected 0 to {len(blocks)} upper layers")
        self.layer_ids = list(range(len(blocks) - upper_layers, len(blocks)))
        self.layer_handles = [blocks[i].register_forward_pre_hook(self.capture_layer(i)) for i in self.layer_ids]
        self.debug = True

    def capture_layer(self, index):
        def before_layer(module, inputs):
            # Keep only the states just before a target lane, not the whole sequence.
            self.cache[index] = inputs[0][0].index_select(0, self.target_positions)
        return before_layer

    def before_head(self, module, inputs):
        self.cache["h"] = inputs[0][0]

    def teacher(self, k, notes, offset, beat):
        p = self.p
        chart = context_map(notes, k, offset, beat)
        # The real inference prompt already contains timing. Never pass a MAP context here.
        extra = {self.gen.ContextType.TIMING: chart.timing_points}
        ic, oc, req = p._get_viable_template(self.args.in_context, self.args.output_type, extra, 3)
        length = 138000
        dur = max(2.0, (notes[-1][0] - notes[0][0]) / 1000)
        stars = min(5.5, max(1.3, 0.82 + len(notes) / dur * 0.25))
        gc = replace(self.config, keycount=k, circle_size=k, difficulty=stars)
        ctx_in = p.get_in_context(
            in_context=ic, beatmap_path=None, extra_in_context=extra, song_length=length
        )
        ctx_out = p.get_out_context(
            out_context=oc,
            generation_config=gc,
            given_context=self.args.in_context,
            beatmap_path=None,
            extra_in_context=extra,
            song_length=length,
            verbose=False,
        )
        prompt, _ = p.get_prompts(
            p.prepare_context_sequences(ctx_in, 0, False, req),
            p.prepare_context_sequences(ctx_out, 0, True, req),
        )
        events, times = p.parser.parse(chart, song_length=self.ms)
        tok = p._encode(events, 0)
        count = Counter(t for t, c, d in notes)
        head_at = {(t, c) for t, c, d in notes}
        seen = set()
        targets = []
        for j, (e, t) in enumerate(zip(events, times)):
            if e.type != self.ev.MANIA_COLUMN:
                continue
            # Zero-based decoder hidden state immediately BEFORE the column, never after it.
            cat = 3
            tail = events[j + 1].type in (self.ev.HOLD_NOTE_END, self.ev.HOLD_NOTE_SUSTAIN)
            if not tail and (t, e.value) in head_at:
                cat = 0 if count[t] == 1 else 2 if t in seen else 1
                seen.add(t)
            targets.append((prompt.shape[1] + j - 1, e.value, cat))
        assert sum(c < 3 for _, _, c in targets) == len(notes), (
            len(targets),
            len(notes),
            Counter(x[2] for x in targets),
            len(head_at),
            len(seen),
            len(set(count) - seen),
        )
        ids = torch.cat([prompt, tok], dim=1)
        assert ids.size(1) < p.tgt_seq_len
        if self.debug:
            print("prompt", prompt.shape, "events", len(events), "types", Counter(x[2] for x in targets))
        kwargs = p._get_model_cond_kwargs(gc)
        if p.do_song_position_embed:
            kwargs["song_position"] = torch.tensor([[0.0, self.ms / length]])
        return ids, np.asarray(targets, dtype=np.int64), kwargs

    @torch.inference_mode()
    def forward(self, k, notes, offset, beat, rng):
        ids, labels, conditions = self.teacher(k, notes, offset, beat)
        audio = transient_audio(self.frames, self.sr, [t for t, c, d in notes], beat, offset, rng)
        assert torch.equal(ids[0, labels[:, 0] + 1], torch.as_tensor(labels[:, 1] + self.ids[0]))
        self.target_positions = torch.as_tensor(labels[:, 0], device=self.device)
        ids = ids.to(self.device)
        conditions = {k: v.to(self.device) if torch.is_tensor(v) else v for k, v in conditions.items()}
        amp = self.precision == "fp16"
        with torch.autocast(self.device.type, enabled=amp, dtype=torch.float16):
            logits = self.model(
                frames=audio.to(self.device),
                decoder_input_ids=ids,
                decoder_attention_mask=ids.ne(self.tok.pad_id),
                use_cache=False,
                **conditions,
            ).logits[0]
        hidden = self.cache.pop("h")
        x = hidden.index_select(0, self.target_positions).float()
        expected = logits.index_select(0, self.target_positions)[:, self.ids].float()
        if not torch.isfinite(logits).all():
            raise FloatingPointError("Nonfinite logits. Retry in a new directory with --precision fp32.")
        projected = x.to(logits.dtype) @ self.weight.to(logits).T
        tolerance = 0.002 if amp else 1e-4
        torch.testing.assert_close(projected.float(), expected, rtol=tolerance, atol=tolerance)
        # Cross-entropy on legal columns. Also retain a small reference set of non-column states.
        prob = logits.float().softmax(-1)[:, self.ids].sum(dim=-1)
        neg = torch.where(prob < 0.2)[0][::12]
        if self.debug:
            correct = expected[:, :k].argmax(1).cpu() == torch.from_numpy(labels[:, 1])
            mass = float(prob[self.target_positions].mean())
            print(f"lane mass {mass:.3f} top1 {float(correct.float().mean()):.3f} shape {x.shape}")
            self.debug = False
        result = {
            "x": x.half().cpu().numpy(),
            "y": labels[:, 1].astype(np.int16),
            "cat": labels[:, 2].astype(np.int16),
            "ref": hidden[neg].half().cpu().numpy(),
        }

        if self.layer_ids:
            result["x_layers"] = torch.stack([self.cache.pop(i) for i in self.layer_ids], dim=1).half().cpu().numpy()
        if not all(np.isfinite(v).all() for v in result.values()):
            raise FloatingPointError("Nonfinite lane features. No feature file was written.")
        return result

    def record(self, record, repeats, *, pack=False):
        pieces = []
        for aug in range(repeats if record["split"] == "train" else 1):
            for notes, offset, beat, rng in windows(record, aug, pack=pack):
                v = self.forward(record["k"], notes, offset, beat, rng)
                pieces.append(v)
        return {k: np.concatenate([p[k] for p in pieces], axis=0) for k in pieces[0]}


def validate_partition(files, output):
    """Keep titles and two-bar phrases (including training mirrors) in a single fold."""
    partitions = {}
    ids = set()
    existing = {p.stem for p in output.glob("*.npz")} - {"base"}
    if not files or existing - {s.stem for s in files}:
        raise ValueError("Use non-empty local input and a matching feature directory")
    for f in files:
        if f.stem.lower() == "base":
            raise ValueError("Reserved feature filename: base.npz")
        data = json.loads(f.read_text(encoding="utf-8"))
        k = data["k"]
        split = data["split"]
        if (
            split not in ("train", "val", "test")
            or type(k) is not int
            or k not in (4, 5, 6, 8)
            or not all(isinstance(data.get(s), str) and data[s] for s in ("sid", "id", "game"))
            or data["id"] in ids
            or not data["clips"]
            or not 50 <= data["bpm"] <= 260
        ):
            raise ValueError(f"Invalid training record {f.name}")
        ids.add(data["id"])
        keys = [("song", data["sid"])]
        for clip in data["clips"]:
            if not 1 <= len(clip) <= 90:
                raise ValueError(f"Invalid two-bar context {f.name}")
            busy = [-1] * k
            if any(len(note) != 3 or any(type(z) is not int for z in note) for note in clip):
                raise ValueError(f"Expected integer triples in {f.name}")
            events = tuple(sorted(tuple(note) for note in clip))
            for tick, col, length in events:
                if not (0 <= col < k and busy[col] < tick < 384 and 0 <= length <= 384 - tick):
                    raise ValueError(f"Overlapping note or invalid lane, position or length in {f.name}")
                busy[col] = tick + length
            reflected = tuple(sorted((t, k - 1 - c, d) for t, c, d in events))
            keys.append((k, min(events, reflected)))
        for key in keys:
            if partitions.setdefault(key, split) != split:
                raise ValueError("Shared song or identical or mirrored phrase across partitions")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--worker", type=Path, required=True)
    ap.add_argument("--src", type=Path, required=True)
    ap.add_argument("--model", default="v32-mini", choices=["v32", "v32-mini"])
    ap.add_argument("--phrases", type=Path, required=True)
    ap.add_argument("--features", type=Path, required=True)
    ap.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    ap.add_argument("--precision", choices=("fp32", "fp16"), help="Default fp32 on CPU and fp16 on CUDA")
    ap.add_argument("--upper-layers", type=int, default=0, help="Also save inputs of the last N decoder blocks")
    ap.add_argument("--threads", type=int, default=6)
    ap.add_argument("--repeats", type=int, default=2)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--pack", action="store_true", help="Balance phrases by tempo and event count")
    a = ap.parse_args()
    a.phrases = a.phrases.resolve(strict=True)
    a.features = a.features.resolve()
    torch.set_num_threads(a.threads)
    torch.manual_seed(517)
    folder = a.features / a.model
    sources = sorted(a.phrases.glob("*.json"))
    validate_partition(sources, folder)
    if a.repeats < 1:
        ap.error("--repeats must be positive")
    ext = Extractor(a.worker.resolve(), a.src.resolve(), a.model, device=a.device,
                    precision=a.precision, upper_layers=a.upper_layers)
    folder.mkdir(parents=True, exist_ok=True)
    base = {
        "ids": ext.ids,
        "weight": ext.weight.numpy(),
        "shape": list(ext.output.weight.shape),
        "digest": hashlib.sha256(ext.output.weight.detach().float().cpu().numpy().tobytes()).hexdigest(),
        "model": a.model,
        "repeats": a.repeats,
    }
    if a.device != "cpu" or ext.layer_ids:
        base.update(device=a.device, precision=ext.precision, layer_ids=np.asarray(ext.layer_ids, dtype=np.int32))
    if a.pack:
        base["layout"] = "packed-v2"
    if (folder / "base.npz").is_file():
        with np.load(folder / "base.npz") as old:
            if set(old.files) != set(base) or not all(np.array_equal(old[k], v) for k, v in base.items()):
                raise ValueError("Model or augmentation changed. Use a fresh feature directory.")
    else:
        np.savez(folder / "base.npz", **base)
    start = time.perf_counter()
    done = 0
    for source in sources:
        path = folder / (source.stem + ".npz")
        record = json.loads(source.read_text(encoding="utf8"))
        sig = hashlib.sha256(source.read_bytes()).hexdigest()
        if path.is_file():
            with np.load(path) as check:
                if str(check["sig"]) == sig:
                    continue
        try:
            features = ext.record(record, a.repeats, pack=a.pack)
        except Exception:
            print("failed on", source.stem, flush=True)
            raise
        meta = {k: record[k] for k in ("split", "game", "k", "sid", "id")}
        with path.with_suffix(".part").open("wb") as out:
            np.savez(out, sig=sig, windows=len(record["clips"]), **features, **meta)
        path.with_suffix(".part").replace(path)
        done += 1
        if done <= 4 or done % 20 == 0:
            print(
                "processed",
                done,
                record["k"],
                features["x"].shape,
                "%.1f s" % (time.perf_counter() - start),
                flush=True,
            )
        if a.limit and done >= a.limit:
            break
    print("finished", done, "%.1f s" % (time.perf_counter() - start), flush=True)


if __name__ == "__main__":
    main()
