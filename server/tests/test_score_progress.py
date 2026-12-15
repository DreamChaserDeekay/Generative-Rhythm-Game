"""The per-mode section history is aggregated from the existing score detail."""
import numpy as np

from rhythm_server.api.library import Library
from rhythm_server.config import TIERS_SYSTEM


def test_section_history_keeps_the_score_leader_separate_from_clean_runs(tmp_path):
    library = Library(tmp_path)
    sid = library.add_generated_song(np.zeros(8192, dtype=np.float32), "Reprise", "Test")["id"]
    cid = "c" + "1" * 20
    library.save_chart(
        {"meta": {"chartId": cid, "keyMode": "4K", "difficulty": "NORMAL", "level": 4, "difficultySystem": TIERS_SYSTEM}, "notes": []},
        sid,
    )

    def save(score, breaks, detail, mode="NORMAL"):
        return library.add_score(dict(chartId=cid, songId=sid, score=score, rate=score / 10000,
                                      maxCombo=10, lamp="CLEAR", judgementMode=mode, breaks=breaks, detail=detail))

    save(780000, 8, {})
    best = save(990000, 3, {"sectionBreaks": {"0-4000": 2, "4000-8000": 1}})
    save(960000, 1, {"sectionBreaks": {"0-4000": 0, "4000-8000": 1}})
    save(720000, 1, {"failedAtMs": 3800, "sectionBreaks": {"0-4000": 1}}, "HARD")
    normal = library.best_scores(sid)[0]["byMode"]["NORMAL"]
    assert normal["plays"] == 3 and normal["bestScoreId"] == best and normal["minBreaks"] == 1
    assert normal["progress"] == {
        "tracked": 2, "bestBreaks": 3, "bestFailedAtMs": None,
        "bestSections": {"0-4000": 2, "4000-8000": 1}, "sectionMin": {"0-4000": 0, "4000-8000": 1},
    }
    assert library.best_scores(sid)[0]["byMode"]["HARD"]["progress"]["bestFailedAtMs"] == 3800
    assert "byMode" not in library.list_songs()[0]["records"][0]
    save(995000, 0, {"sectionBreaks": {"0-4000": None}})
    updated = library.best_scores(sid)[0]["byMode"]["NORMAL"]["progress"]
    assert "bestSections" not in updated and updated["tracked"] == 2 and updated["bestBreaks"] == 0
