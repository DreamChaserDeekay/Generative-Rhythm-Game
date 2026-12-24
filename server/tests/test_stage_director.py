"""Unit and FastAPI integration tests for Phase 3 Gemini AI Stage Director & caching."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from rhythm_server.api.app import create_app
from rhythm_server.api.library import Library
from rhythm_server.stage_director import (
    ARCHITECTURES,
    DEFAULT_GEMINI_MODEL,
    LASER_PATTERNS,
    MOODS,
    STAGE_SCRIPT_VERSION,
    VISUAL_PROFILES,
    _extract_json_text,
    _resolve_gemini_endpoint,
    build_fallback_stage_script,
    classify_visual_profile,
    classify_visual_profile_from_tag,
    generate_stage_script_with_gemini,
    get_or_create_stage_script,
    reset_gemini_backoff,
    sanitize_stage_script,
)


@pytest.fixture(autouse=True)
def _clean_gemini_backoff() -> Any:
    reset_gemini_backoff()
    yield
    reset_gemini_backoff()

SAMPLE_SONG = {"id": "0123456789abcdef", "title": "Cyber Horizon", "artist": "SynthLab", "bpm": 172.0, "durationMs": 120_000}
SAMPLE_ANALYSIS = {
    "bpm": 172.0,
    "sections": [
        {"startBeat": 0, "endBeat": 16, "label": "intro", "energy": 0.2},
        {"startBeat": 16, "endBeat": 32, "label": "pre-chorus", "energy": 0.7},
        {"startBeat": 32, "endBeat": 64, "label": "drop", "energy": 1.0},
    ],
}


def test_fallback_stage_script_is_deterministic_and_structurally_valid() -> None:
    a = build_fallback_stage_script(SAMPLE_SONG, SAMPLE_ANALYSIS)
    b = build_fallback_stage_script(SAMPLE_SONG, SAMPLE_ANALYSIS)
    assert a == b
    assert a["version"] == STAGE_SCRIPT_VERSION
    assert a["source"] == "fallback"
    assert a["mood"] in MOODS
    assert a["visualProfile"] in VISUAL_PROFILES
    assert a["visualProfile"] == "electronic_cyber"
    assert a["architecture"] in ARCHITECTURES
    assert a["laserPattern"] in LASER_PATTERNS
    assert len(a["sections"]) == 3
    assert a["sections"][2]["laserIntensity"] > a["sections"][0]["laserIntensity"]


def test_sanitize_stage_script_clamps_out_of_range_and_malformed_llm_values() -> None:
    fb = build_fallback_stage_script(SAMPLE_SONG, SAMPLE_ANALYSIS)
    malformed = {
        "mood": "unknown",
        "architecture": "invalid",
        "laserPattern": "bogus",
        "palette": {"primary": "not-hex", "secondary": "#AA22FF", "accent": "#fff"},
        "gateDensity": 5.0,
        "warpBias": -2.0,
        "eqSensitivity": "NaN",
        "sections": [
            {"startBeat": 20, "endBeat": 10, "label": "bad"},
            {
                "startBeat": 0,
                "endBeat": 32,
                "label": "drop",
                "laserIntensity": 9.0,
                "gateSpeed": 99.0,
                "warpIntensity": -1.0,
                "spotlightMood": "strobe",
                "hueShift": -999,
            },
        ],
    }
    clean = sanitize_stage_script(malformed, fb, source="gemini", model="gemini-2.5-flash")
    assert clean["source"] == "gemini"
    assert clean["mood"] == fb["mood"]
    assert clean["palette"]["primary"] == fb["palette"]["primary"]
    assert clean["palette"]["secondary"] == "#aa22ff"

    # WCAG 2.3.1 saturated-red guard: R/(R+G+B) >= 0.78 is neutralized to safe rose-crimson (< 0.80)
    red_clean = sanitize_stage_script({"palette": {"primary": "#ff0000", "secondary": "#ee1010", "accent": "#37e2ff"}}, fb)
    for k in ("primary", "secondary"):
        hx = red_clean["palette"][k]
        r, g, b = int(hx[1:3], 16), int(hx[3:5], 16), int(hx[5:7], 16)
        assert r / (r + g + b) < 0.75
    assert red_clean["palette"]["accent"] == "#37e2ff"
    assert clean["gateDensity"] == 1.0
    assert clean["warpBias"] == 0.0
    assert len(clean["sections"]) == 1
    assert clean["sections"][0]["laserIntensity"] == 1.0
    assert clean["sections"][0]["gateSpeed"] == 1.8
    assert clean["sections"][0]["warpIntensity"] == 0.0
    assert clean["sections"][0]["hueShift"] == -60.0


def test_gemini_endpoint_resolution_has_no_hardcoded_project_and_supports_vertex_and_aistudio(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_CLOUD_PROJECT", raising=False)
    monkeypatch.delenv("VERTEX_PROJECT", raising=False)
    monkeypatch.delenv("GRG_STAGE_ENDPOINT", raising=False)
    assert _resolve_gemini_endpoint("gemini-2.5-flash") is None

    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    ep, key = _resolve_gemini_endpoint("gemini-2.5-flash") or ("", "")
    assert "generativelanguage.googleapis.com" in ep
    assert key == "test-key"

    monkeypatch.setenv("GOOGLE_CLOUD_PROJECT", "my-custom-proj")
    ep2, _ = _resolve_gemini_endpoint("gemini-2.5-flash") or ("", "")
    assert "aiplatform.googleapis.com" in ep2
    assert "/projects/my-custom-proj/" in ep2

    # Explicit opt-out disables Gemini even when API key is configured
    monkeypatch.setenv("GRG_STAGE_AI", "0")
    assert _resolve_gemini_endpoint("gemini-2.5-flash") is None
    monkeypatch.delenv("GRG_STAGE_AI", raising=False)


def test_gemini_generation_parses_valid_json_and_falls_back_on_error(monkeypatch: pytest.MonkeyPatch) -> None:
    fb = build_fallback_stage_script(SAMPLE_SONG, SAMPLE_ANALYSIS)
    monkeypatch.setenv("GOOGLE_API_KEY", "fake-key")
    monkeypatch.delenv("GOOGLE_CLOUD_PROJECT", raising=False)

    fake_script = {
        "mood": "neon-euphoria",
        "architecture": "orbital-ring",
        "palette": {"primary": "#00ffee", "secondary": "#ff00cc", "accent": "#ffee00"},
        "laserPattern": "cross",
        "gateDensity": 0.9,
        "warpBias": 0.85,
        "eqSensitivity": 1.1,
        "sections": [
            {"startBeat": 0, "endBeat": 32, "label": "intro", "laserIntensity": 0.3, "gateSpeed": 0.7, "warpIntensity": 0.1, "spotlightMood": "ambient", "hueShift": 5},
            {"startBeat": 32, "endBeat": 64, "label": "drop", "laserIntensity": 0.95, "gateSpeed": 1.5, "warpIntensity": 0.9, "spotlightMood": "rave", "hueShift": -10},
        ],
    }

    class FakeResp:
        def __enter__(self) -> "FakeResp":
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def read(self) -> bytes:
            return json.dumps({"candidates": [{"content": {"parts": [{"text": json.dumps(fake_script)}]}}]}).encode("utf-8")

    seen_reqs: list[Any] = []

    def fake_urlopen(req: Any, timeout: float = 0) -> FakeResp:
        seen_reqs.append(req)
        return FakeResp()

    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
        got = generate_stage_script_with_gemini(SAMPLE_SONG, SAMPLE_ANALYSIS, fb)
    assert got["source"] == "gemini"
    assert got["architecture"] == "orbital-ring"
    assert got["palette"]["primary"] == "#00ffee"

    # Privacy & security invariants: key sent ONLY in x-goog-api-key header (never URL query), and NO title/artist in prompt
    assert len(seen_reqs) == 1
    req = seen_reqs[0]
    assert "key=" not in req.full_url
    assert req.get_header("X-goog-api-key") == "fake-key"
    body_text = req.data.decode("utf-8")
    assert SAMPLE_SONG["title"] not in body_text
    assert SAMPLE_SONG["artist"] not in body_text

    with patch("urllib.request.urlopen", side_effect=TimeoutError("timed out")):
        fell_back = generate_stage_script_with_gemini(SAMPLE_SONG, SAMPLE_ANALYSIS, fb)
    assert fell_back["source"] == "fallback"


def test_gemini3_default_model_thought_filtering_and_failure_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    assert DEFAULT_GEMINI_MODEL == "gemini-3-flash-preview"
    # Reasoning thought parts emitted before JSON are skipped cleanly
    extracted = _extract_json_text(
        {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {"thought": True, "text": "Let me design the lighting..."},
                            {"text": '{"mood": "cyber-surge"}'},
                        ]
                    }
                }
            ]
        }
    )
    assert extracted == '{"mood": "cyber-surge"}'

    fb = build_fallback_stage_script(SAMPLE_SONG, SAMPLE_ANALYSIS)
    monkeypatch.setenv("GOOGLE_API_KEY", "fake-key")
    monkeypatch.delenv("GOOGLE_CLOUD_PROJECT", raising=False)
    monkeypatch.delenv("GRG_STAGE_MODEL", raising=False)

    # First failure triggers in-memory backoff; immediate retry skips network call
    with patch("urllib.request.urlopen", side_effect=TimeoutError("boom")) as mock_err:
        res1 = generate_stage_script_with_gemini(SAMPLE_SONG, SAMPLE_ANALYSIS, fb)
        res2 = generate_stage_script_with_gemini(SAMPLE_SONG, SAMPLE_ANALYSIS, fb)
        assert res1["source"] == "fallback"
        assert res2["source"] == "fallback"
        assert mock_err.call_count == 1

        # Request sent thinkingConfig minimal for gemini-3
        sent_req = mock_err.call_args[0][0]
        sent_body = json.loads(sent_req.data.decode("utf-8"))
        assert sent_body["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "MINIMAL"}

    # Explicit ignore_backoff (manual refresh) bypasses cooldown
    with patch("urllib.request.urlopen", side_effect=TimeoutError("still down")) as mock_refresh:
        generate_stage_script_with_gemini(SAMPLE_SONG, SAMPLE_ANALYSIS, fb, ignore_backoff=True)
        assert mock_refresh.call_count == 1


def test_stage_script_disk_cache_and_fastapi_route(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GRG_STAGE_AI", raising=False)

    lib = Library(tmp_path)
    song_id = SAMPLE_SONG["id"]
    lib.song_dir(song_id).mkdir(parents=True, exist_ok=True)
    with lib._lock:
        lib._db.execute(
            "INSERT INTO songs (id, title, artist, album, original_name, audio_hash, duration_ms, status, bpm, created_at) "
            "VALUES (?, ?, ?, '', 'a.wav', 'h', 120000, 'ready', 172.0, 1.0)",
            (song_id, SAMPLE_SONG["title"], SAMPLE_SONG["artist"]),
        )
        lib._db.commit()
    lib.save_analysis(song_id, SAMPLE_ANALYSIS)

    # Without API key: deterministic fallback is returned, NOT permanently locked on disk
    script1, cached1 = get_or_create_stage_script(lib, song_id)
    assert cached1 is False
    assert script1["source"] == "fallback"
    assert not lib.stage_script_path(song_id).exists()

    # Once API key becomes available, Gemini is called and cached to stage_script.json; subsequent calls hit cache
    monkeypatch.setenv("GOOGLE_API_KEY", "fake-upgrade-key")
    monkeypatch.delenv("GOOGLE_CLOUD_PROJECT", raising=False)
    fake_ai = {
        "mood": "neon-euphoria",
        "architecture": "orbital-ring",
        "palette": {"primary": "#00ffee", "secondary": "#ff00cc", "accent": "#ffee00"},
        "laserPattern": "cross",
        "gateDensity": 0.9,
        "warpBias": 0.8,
        "eqSensitivity": 1.0,
        "sections": [
            {"startBeat": 0, "endBeat": 64, "label": "drop", "laserIntensity": 0.9, "gateSpeed": 1.4, "warpIntensity": 0.8, "spotlightMood": "rave", "hueShift": 0}
        ],
    }

    class FakeResp:
        def __enter__(self) -> "FakeResp":
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def read(self) -> bytes:
            return json.dumps({"candidates": [{"content": {"parts": [{"text": json.dumps(fake_ai)}]}}]}).encode("utf-8")

    with patch("urllib.request.urlopen", return_value=FakeResp()) as mock_open:
        script2, cached2 = get_or_create_stage_script(lib, song_id)
        assert cached2 is False
        assert script2["source"] == "gemini"
        assert lib.stage_script_path(song_id).exists()
        assert mock_open.call_count == 1

        script3, cached3 = get_or_create_stage_script(lib, song_id)
        assert cached3 is True
        assert script3 == script2
        assert mock_open.call_count == 1

    app = create_app(root=tmp_path, synchronous_jobs=True)
    with TestClient(app) as client:
        res = client.get(f"/api/songs/{song_id}/stage-script")
        assert res.status_code == 200
        body = res.json()
        assert body["cached"] is True
        assert body["script"]["source"] == "gemini"
        assert body["script"]["version"] == STAGE_SCRIPT_VERSION
        assert body["script"]["visualProfile"] in VISUAL_PROFILES
        assert client.get("/api/songs/ffffffffffffffff/stage-script").status_code == 404


def test_a_profile_kept_from_before_its_tag_was_understood_is_put_right(tmp_path: Path) -> None:
    lib = Library(tmp_path)
    songs = [("a" * 16, "가요", "melodic_pop"), ("b" * 16, "", "electronic_cyber"), ("c" * 16, "펑크", "electronic_cyber")]
    for song_id, genre, expected in songs:
        lib.song_dir(song_id).mkdir(parents=True, exist_ok=True)
        with lib._lock:
            lib._db.execute(
                "INSERT INTO songs (id, title, artist, album, original_name, audio_hash, duration_ms, status, bpm, created_at, genre, visual_profile) "
                "VALUES (?, 't', 'a', '', 'a.wav', 'h', 120000, 'ready', 104.0, 1.0, ?, 'electronic_cyber')",
                (song_id, genre),
            )
            lib._db.commit()
        lib.save_analysis(song_id, SAMPLE_ANALYSIS)
        get_or_create_stage_script(lib, song_id, allow_gemini=False)
        assert lib.get_song(song_id)["visualProfile"] == expected, genre


def test_offline_genre_and_acoustic_visual_profile_classification() -> None:
    # 1) Explicit metadata genre tags (including Korean tags and classic-rock disambiguation)
    assert classify_visual_profile_from_tag("Classical") == "classical"
    assert classify_visual_profile_from_tag("Solo Piano") == "classical"
    assert classify_visual_profile_from_tag("Acoustic") == "classical"
    assert classify_visual_profile_from_tag("어쿠스틱") == "classical"
    assert classify_visual_profile_from_tag("클래식") == "classical"
    assert classify_visual_profile_from_tag("Classic Rock") == "melodic_pop"
    assert classify_visual_profile_from_tag("Hip Hop") == "melodic_pop"
    assert classify_visual_profile_from_tag("Synthpop") == "melodic_pop"
    assert classify_visual_profile_from_tag("Electronica") == "electronic_cyber"
    assert classify_visual_profile_from_tag("Jazz Lounge") == "jazz_lounge"
    assert classify_visual_profile_from_tag("Lo-Fi Chill") == "jazz_lounge"
    assert classify_visual_profile_from_tag("J-Pop") == "melodic_pop"
    assert classify_visual_profile_from_tag("UK Hardcore / Trance") == "electronic_cyber"
    for tag in ("가요", "성인가요", "랩/힙합", "인디/락", "트로트"):
        assert classify_visual_profile_from_tag(tag) == "melodic_pop", tag
    for tag in ("댄스", "가요 / 댄스", "하우스", "게임음악"):
        assert classify_visual_profile_from_tag(tag) == "electronic_cyber", tag
    for tag in ("알앤비/소울", "포크", "뉴에이지"):
        assert classify_visual_profile_from_tag(tag) == "jazz_lounge", tag
    assert classify_visual_profile_from_tag("트랩") is None
    assert classify_visual_profile_from_tag("펑크") is None
    # Word-boundary guard: 'Trap' must not match 'rap', 'Ghost' must not match 'ost'
    assert classify_visual_profile_from_tag("Trap") is None
    assert classify_visual_profile_from_tag("Ghost") is None

    # 2) Pure acoustic DSP/ML stem + harmonicity + tempo classification (no genre tag!)
    piano_analysis = {
        "durationMs": 180_000,
        "tempo": {"bpm": 88.0, "constant": False},
        "stems": {"energyShare": [0.04, 0.08, 0.05, 0.83]},  # drums, bass, vocals, other
        "onsets": [{"harmonic": 0.82}] * 200,
    }
    assert classify_visual_profile({"id": "a", "bpm": 88.0, "genre": ""}, piano_analysis) == "classical"

    jazz_analysis = {
        "durationMs": 180_000,
        "tempo": {"bpm": 106.0, "constant": True},
        "stems": {"energyShare": [0.22, 0.24, 0.14, 0.40]},
        "onsets": [{"harmonic": 0.58}] * 500,
    }
    assert classify_visual_profile({"id": "b", "bpm": 106.0, "genre": ""}, jazz_analysis) == "jazz_lounge"

    pop_analysis = {
        "durationMs": 180_000,
        "tempo": {"bpm": 128.0, "constant": True},
        "stems": {"energyShare": [0.26, 0.18, 0.34, 0.22]},
        "onsets": [{"harmonic": 0.42}] * 700,
    }
    assert classify_visual_profile({"id": "c", "bpm": 128.0, "genre": ""}, pop_analysis) == "melodic_pop"

    edm_analysis = {
        "durationMs": 180_000,
        "tempo": {"bpm": 152.0, "constant": True},
        "stems": {"energyShare": [0.38, 0.32, 0.08, 0.22]},
        "onsets": [{"harmonic": 0.24}] * 1100,
    }
    assert classify_visual_profile({"id": "d", "bpm": 152.0, "genre": ""}, edm_analysis) == "electronic_cyber"

    # 3) Classical fallback script calms warpBias, gateDensity, and section warp/spotlight
    classical_script = build_fallback_stage_script({"id": "p", "bpm": 88.0, "genre": "Classical"}, piano_analysis)
    assert classical_script["visualProfile"] == "classical"
    assert classical_script["warpBias"] <= 0.30
    assert classical_script["sections"][0]["spotlightMood"] == "ambient"
