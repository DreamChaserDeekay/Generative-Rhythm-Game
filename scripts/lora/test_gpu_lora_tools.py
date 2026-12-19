"""Offline tests. No dataset, model weights or network access required."""
import hashlib
import io
import json
import random
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pandas as pd
import torch

import extract_lane_states as extract
import make_dataset as dataset


def shard(audio_first=False):
    charts = []
    for k in (4, 5, 6, 8, 9):
        text = f"Mode:3\nCircleSize:{k}\n[HitObjects]\n16,192,125,1,0\n"
        charts.append(dict(content=text, beatmap_id=k, beatmapset_id=17, mode=3, diff_size=k, approved=1))
    files = [("s.json", json.dumps({"beatmaps": charts}).encode()), ("s.wav", b"fixture")]
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w") as tar:
        for name, content in reversed(files) if audio_first else files:
            member = tarfile.TarInfo(name)
            member.size = len(content)
            tar.addfile(member, io.BytesIO(content))
    data.seek(0)
    return data


class DatasetTest(unittest.TestCase):
    def run_command(self, folder, keys, limit=1, reverse=False):
        args = ["make_dataset.py", "--keys", keys, "--shards", "0-0", "--out", str(folder),
                "--min-notes", "1", "--max-disk-gb", str(limit)]
        with patch.object(sys, "argv", args), \
                patch.object(dataset.urllib.request, "urlopen", return_value=shard(reverse)) as fetch, \
                patch.object(dataset, "wav_bytes", return_value=b"pcm") as decode, \
                patch.object(dataset, "stars", return_value=[1., 2., 3.]):
            dataset.main()
            return fetch.call_count, decode.call_count

    def test_one_pass_four_keys_resume_and_audio_hash(self):
        with tempfile.TemporaryDirectory() as td:
            folder = Path(td)
            self.assertEqual(self.run_command(folder, "4,5,6,8"), (1, 1))
            self.assertEqual(self.run_command(folder, "4,5,6,8"), (0, 0))
            for k in (4, 5, 6, 8):
                root = folder / f"{k}K"
                self.assertEqual(pd.read_parquet(root / "metadata.parquet").KeyCount.tolist(), [k])
                saved = (root / "data/17/audio.wav").read_bytes()
                self.assertEqual(hashlib.sha256(saved).digest(), hashlib.sha256(b"pcm").digest())
            self.assertFalse((folder / "9K").exists())

    def test_single_key_layout_and_reverse_member_order(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            self.assertEqual(self.run_command(root, "4", reverse=True), (1, 1))
            self.assertTrue((root / "metadata.parquet").exists())
            self.assertTrue((root / "data/17/4.osu").exists())

    def test_over_budget_never_marks_shard_complete(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            with self.assertRaisesRegex(SystemExit, "budget"):
                self.run_command(root, "4,5", 2e-9)
            self.assertFalse(any(root.rglob("*.json")))
            self.assertFalse(any(root.rglob("*.wav")))
            self.assertEqual(self.run_command(root, "4,5"), (1, 1))

    def test_existing_files_and_reserve_count(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "exists").write_bytes(b"stored")
            with self.assertRaises(dataset.DiskLimit):
                dataset.Output(root, 5e-9)
            with patch.object(dataset.shutil, "disk_usage") as usage:
                usage.return_value.free = 12 * 2**30
                with self.assertRaises(dataset.DiskLimit):
                    dataset.Output(root, 1.).write(root / "a", b"1")


class FeaturesTest(unittest.TestCase):
    def test_all_windows_and_train_mirroring(self):
        rec = dict(k=4, id="sample", split="train", clips=[[(1, 1, 0)]] * 30, bpm=120)
        for aug in (0, 1):
            groups = list(extract.windows(rec, aug))
            self.assertGreater(len(groups), 5)
            self.assertEqual([n[1] for ns, *_ in groups for n in ns], [1 + aug] * 30)

    def test_packed_windows_are_bounded_by_tempo_and_tokens(self):
        rec = dict(k=4, id="high", split="train", clips=[[(0, 1, 384)]] * 16, bpm=260)
        batches = list(extract.windows(rec, 0, pack=True))
        self.assertEqual([len(ns) for ns, *_ in batches], [8, 8])
        self.assertTrue(all(t + d < 16376 for ns, *_ in batches for t, _, d in ns))
        dense = [[(i * 4, 1, 2) for i in range(90)]] * 8
        self.assertEqual(extract.packed_count(dense, 260), 1)

    def test_capture_uses_teacher_positions_in_forward_order(self):
        ext = extract.Extractor.__new__(extract.Extractor)
        ext.cache = {}
        ext.target_positions = torch.tensor([1, 3])
        states = torch.arange(20).view(1, 5, 4)
        for i in [2, 3]:
            ext.capture_layer(i)(None, (states + i,))
        self.assertTrue(ext.cache[2].equal(states[0, [1, 3]] + 2))
        self.assertEqual(torch.stack(list(ext.cache.values()), dim=1).shape, (2, 2, 4))

    def check_forward(self, device, precision):
        # Real tensor path with a tiny frozen teacher; no download or song.
        ext = extract.Extractor.__new__(extract.Extractor)
        ext.device = torch.device(device)
        ext.precision = precision
        ext.tok = SimpleNamespace(pad_id=0)
        ext.debug = False
        ext.sr, ext.frames = 16000, 16000
        ext.cache, ext.ids, ext.layer_ids = {}, list(range(3, 11)), [0, 1]
        ext.teacher = lambda *_: (torch.tensor([[1, 3, 12, 5, 14]]),
                                  np.asarray([[0, 0, 0], [2, 2, 0]]), {"key": torch.tensor([2])})
        head = torch.nn.Linear(16, 32, bias=False).to(device)
        head.register_forward_pre_hook(ext.before_head)
        ext.weight = head.weight.detach()[ext.ids].cpu()

        def teacher(frames, decoder_input_ids, decoder_attention_mask, key, use_cache):
            for t in (frames, decoder_input_ids, decoder_attention_mask, key):
                self.assertEqual(t.device.type, device)
            x = torch.nn.functional.one_hot(decoder_input_ids, 16).float()
            for layer in ext.layer_ids:
                ext.capture_layer(layer)(None, (x + layer,))
            return SimpleNamespace(logits=head(x))

        ext.model = teacher
        out = ext.forward(4, [(200, 0, 0)], 200, 500, random.Random(1))
        self.assertEqual(out["x_layers"].shape, (2, 2, 16))
        np.testing.assert_array_equal(out["x_layers"][:, 0], out["x"])
        np.testing.assert_array_equal(out["y"], [0, 2])
        self.assertFalse(ext.cache)

    def test_cpu_forward(self):
        self.check_forward("cpu", "fp32")

    @unittest.skipUnless(torch.cuda.is_available(), "requires CUDA")
    def test_cuda_forward(self):
        self.check_forward("cuda", "fp16")

    def test_invalid_precision_does_not_load_model(self):
        with self.assertRaisesRegex(ValueError, "CUDA"):
            extract.Extractor(None, None, None, precision="fp16")


if __name__ == "__main__":
    unittest.main()
