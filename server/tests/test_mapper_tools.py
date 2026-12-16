"""No model downloads or private inputs are required for these checks."""
from __future__ import annotations

import math
import runpy
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"


def test_benchmark_reports_paired_work_and_keeps_failures_separate():
    summarize = runpy.run_path(str(SCRIPTS / "mapper_benchmark.py"))["summarize"]

    def row(i, wall, tries, **extra):
        return dict(row=i, wall=wall, tries=tries, seed=333 + i, mode="4K", tier="NORMAL",
                    model="v32-mini", device="cpu", fixed=True, **extra)

    base = [row(0, 60., 2), row(1, 3., 1, error="ValueError"), row(2, 24., 1)]
    fast = [row(0, 20., 1), row(1, 12., 1), row(2, 12., 1)]
    assert summarize(base, fast) == dict(total=3, paired=2, failed=[1, 0], seconds=[84., 32.],
                                         speedup=2.625, medianSpeedup=2.5, attempts=[3, 2])
    with pytest.raises(ValueError):
        summarize(base, fast[:2])
    for key, value in (("seed", 0), ("model", "v32"), ("device", "cuda"), ("fixed", False)):
        with pytest.raises(ValueError):
            summarize(base, [{**fast[0], key: value}, *fast[1:]])


def test_benchmark_pairs_only_share_eligible_counts():
    summarize = runpy.run_path(str(SCRIPTS / "mapper_benchmark.py"))["summarize"]

    def row(i, hits, pairs):
        return dict(row=i, wall=1., tries=1, seed=1, mode="6K", tier="NORMAL", model="v32", device="cpu",
                    fixed=False, counts={"melody": [hits, pairs], "sameSize": [0, 0]},
                    firstDraw={"counts": {"melody": [0, 2], "sameSize": [1, 4]}})

    base = [row(0, 1, 1), row(1, 11, 15), row(2, 5, 7)]
    fast = [row(0, 0, 0), row(1, 8, 9), dict(row(2, 0, 0), error="ValueError")]
    result = summarize(base, fast)
    assert result["firstDraw"]["sameSize"] == [[2, 8], [2, 8]]
    assert result["final"]["melody"] == [[12, 16], [8, 9]]
    assert result["final"]["sameSize"] == [[0, 0], [0, 0]]


def test_benchmark_exposes_uncertain_hold_durations_and_keyboard_only_counts():
    measure = runpy.run_path(str(SCRIPTS / "mapper_benchmark.py"))["measures"]
    notes = [dict(t=0, type="hold", lane=0, endT=200), dict(t=0, type="hold", lane=1, endT=200),
             dict(t=300, type="tap", lane=3)]
    report = measure(notes, {"onsets": [{"t": 0}]}, "4K+FX", "HARD")
    assert report["counts"]["held"] == [1, 2]
    assert report["holds"]["unknownSustain"] == 1
    assert report["metrics"]["holdsOnMeasuredShortSound"] is None


def test_density_fit_merges_reversed_levels_and_omits_retired_variants():
    tools = runpy.run_path(str(SCRIPTS / "fit_mapper_density.py"))
    sample = dict(id=27, playTime="02:00", patterns={"standard": {"4K": {
        "NM": dict(level=6, note=240), "HD": None, "SHD": dict(level=21, note=1200),
    }}})
    rows = tools["examples"]([sample, dict(sample, isDeleted=True), dict(sample, isCourseOnly=True),
                              dict(sample, playTime="00:00")], "4K")
    assert list(rows) == [(27, 6, math.log(2))]
    data = [(i, i, math.log(i)) for i in range(1, 21)]
    data[6] = (7, 7, math.log(10))
    result = tools["fit"](data)
    assert result == sorted(result) and result[6] == result[7]
    assert result[:6] == list(range(1, 7)) and result[-1] == 20
    assert tools["fit_tempo"](data, {i: 0. for i in range(1, 21)}) == (result, 0.)
    with pytest.raises(ValueError):
        tools["fit"](data[1:])
