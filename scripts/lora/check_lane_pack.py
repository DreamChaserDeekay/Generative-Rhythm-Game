"""Run directly in the mapper Python. Tests need no model downloads or song files."""

import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
import torch
from compare_lane_packs import group_report, previous_splits
from extract_lane_states import packed_count, validate_partition, windows
from fit_lane_lora import batch, evaluate_adapter, read_index, write_adapter
from fit_lane_pack import (
    coordinates,
    fit,
    nested_training_set,
    objective,
    training_set,
    weights,
)
from torch.nn import functional as F


class PhraseChecks(unittest.TestCase):
    def test_packing_preserves_heads_and_mirrored_holds_at_extreme_tempos(self):
        for k in (4, 5, 6, 8):
            segment = [[0, 0, 100], [20, k - 1, 0], [224, 1, 160]]
            for bpm in (50, 85, 122, 155, 260):
                d = {"k": k, "id": "stable", "bpm": bpm, "clips": [segment] * 5}
                for flip in (0, 1):
                    groups = list(windows(d, flip, pack=True))
                    self.assertEqual(15, sum(len(notes) for notes, *_ in groups))
                    for notes, _, beat, _ in groups:
                        self.assertEqual(k - 1 if flip else 0, notes[0][1])
                        self.assertLess(max(t + length for t, _, length in notes), 16376)
                        self.assertEqual(round(beat * 100 / 48), notes[0][2])
                        self.assertLessEqual(60000 / beat, bpm * 1.081)
        self.assertEqual(packed_count([segment] * 5, 160), 5)
        # Every hold costs two column decisions. A dense batch must be split.
        self.assertEqual(packed_count([[[i * 4, 1, 2] for i in range(90)]] * 5, 180), 1)

    def test_mirror_and_song_leakage_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            r = {
                "id": "a",
                "sid": "song",
                "game": "a",
                "k": 4,
                "bpm": 140,
                "split": "train",
                "clips": [[[0, 1, 24]]],
            }
            (root / "a.json").write_text(json.dumps(r))
            for sid, tick, col in (("other", 0, 2), ("song", 6, 1)):
                b = dict(r, id="b", sid=sid, split="test", clips=[[[tick, col, 24]]])
                (root / "b.json").write_text(json.dumps(b))
                with self.assertRaisesRegex(ValueError, "Shared song"):
                    validate_partition(list(root.glob("*.json")), root / "out")


class ComparisonChecks(unittest.TestCase):
    def test_rejects_previous_training_and_validation_titles(self):
        old = [{"sid": s, "split": split} for s, split in zip("abc", ("train", "val", "test"))]
        for sid in ("a", "b"):
            with self.assertRaisesRegex(ValueError, "training/selection"):
                previous_splits(old, [{"sid": sid, "uid": "entirely-new"}])
        prior = previous_splits(old, [{"sid": "c"}, {"sid": "new"}])
        self.assertEqual(prior["c"], "test")
        self.assertNotIn("new", prior)

    def test_bootstrap_draws_whole_songs_and_preserves_pairing(self):
        # A tiny song improved and a much larger one regressed. Resampling
        # individual notes would not span the two per-song extremes.
        titles = {
            "short": np.array([2, 1, 1, 2, 2, 2, 1]),
            "long": np.array([200, 140, 150, 140, 120, 120, 124]),
        }
        stats = group_report(titles, 3)
        self.assertEqual(stats["heads"], 202)
        self.assertEqual(stats["current"]["hits"], 142)
        self.assertAlmostEqual(stats["current"]["top1"], 142 / 202)
        self.assertAlmostEqual(stats["current"]["songMeanTop1"], 0.85)
        self.assertEqual(stats["vsPrevious"]["top1Points95"], [-5.0, 50.0])
        self.assertEqual(stats["vsPrevious"]["titlesMoreHits"], 1)
        self.assertEqual(stats["vsPrevious"]["titlesFewerHits"], 1)
        self.assertEqual(stats, group_report(dict(reversed(list(titles.items()))), 3))


class SolverChecks(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        state = np.random.default_rng(42)
        for i in range(10):
            split = "train" if i < 6 else "val"
            n = 100 + 5 * i
            x = state.standard_normal((n, 16)).astype("f2")
            y = np.argmax(x[:, :4], axis=1).astype("i2")
            np.savez(
                self.root / f"{i}.npz",
                id=str(i),
                sid=str(i if i != 1 else 0),
                game="b" if i % 3 == 2 else "a",
                split=split,
                k=4,
                windows=1,
                x=x,
                y=y,
                cat=(np.arange(n) % 4).astype("i2"),
                ref=state.standard_normal((32, 16)).astype("f2"),
            )
        # No activations at all in the test record. Even fitting all candidates must succeed.
        np.savez(self.root / "blind.npz", id="blind", sid="never", game="b", split="test", k=4, windows=1)
        self.index = read_index(self.root)

    def test_size_controls_keep_reference_ids_and_all_validation_and_test_records(self):
        anchor = [r for r in self.index if r["uid"] in ("0", "2", "7")]
        sizes = [nested_training_set(self.index, anchor, size) for size in (2, 4, 6)]
        fixed = [r for r in self.index if r["split"] != "train"]
        for control in sizes:
            self.assertEqual([r for r in control if r["split"] != "train"], fixed)
        train = [{r["uid"] for r in rows if r["split"] == "train"} for rows in sizes]
        self.assertEqual(train[0], {"0", "2"})
        self.assertEqual(len(train[1]), 4)
        self.assertTrue(train[0] < train[1] < train[2])
        self.assertEqual(sizes[-1], self.index)
        self.assertEqual(nested_training_set(self.index[::-1], anchor, 4), sizes[1][::-1])
        with self.assertRaisesRegex(ValueError, "missing"):
            nested_training_set(self.index, [dict(anchor[0], uid="blind")], 4)
        with self.assertRaisesRegex(ValueError, "count"):
            nested_training_set(self.index, anchor, 1)
        with self.assertRaisesRegex(ValueError, "original partition"):
            nested_training_set(self.index, [*anchor, {"sid": "4", "split": "test"}], 4)

    def test_reference_covariance_and_weights(self):
        train = training_set(self.index, 4, 16)
        ref = batch(self.index, 4, "train")["ref"]
        torch.testing.assert_close(train["refs"], ref.T @ ref / len(ref))
        w = weights(train, 1.6)
        for i in range(2):
            self.assertAlmostEqual(float(w[train["game"] == i].sum()), 0.5, places=5)
        self.assertEqual(train["versions"].tolist(), [2, 2, 1, 1, 1, 1])
        for k in (4, 5, 6, 8):
            b, _ = coordinates(k, train)
            torch.testing.assert_close(b.sum(0), torch.zeros(k - 1))
            torch.testing.assert_close(b.T @ b, torch.eye(k - 1))

    def test_fit_generalizes_and_only_writes_legal_rows(self):
        w = torch.zeros(4, 16)
        train = training_set(self.index, 4, 16)
        val = batch(self.index, 4, "val")
        a, b, _ = fit(4, w, train, val, 20)
        delta = b @ a
        torch.testing.assert_close(delta.sum(0), torch.zeros(16))
        self.assertTrue((F.linear(val["x"], delta).argmax(1) == val["y"]).float().mean() > 0.75)
        self.assertLess(objective(val, w, -delta), 0)
        base = {"shape": [64, 16], "ids": np.arange(11, 19), "digest": "test", "model": "v32-mini"}
        path = self.root / "adapter"
        write_adapter(path, base, 4, a, b, "v32-mini")
        torch.testing.assert_close(evaluate_adapter(path, base, 4), delta)


if __name__ == "__main__":
    torch.set_num_threads(1)
    unittest.main()
