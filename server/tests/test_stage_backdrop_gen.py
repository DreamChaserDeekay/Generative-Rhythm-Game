"""Unit and FastAPI integration tests for per-song AI high-res 16:9 stage backdrop generation & caching."""

from __future__ import annotations

import base64
import http.client
import io
import json
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from rhythm_server.api.app import create_app
from rhythm_server.api.library import Library
from rhythm_server.stage_backdrop_gen import (
    DEFAULT_GEMINI_IMAGE_MODEL,
    DEFAULT_VERTEX_IMAGE_MODEL,
    STAGE_BACKDROP_VERSION,
    TARGET_HEIGHT,
    TARGET_WIDTH,
    _call_image_api,
    endpoint,
    get_or_create_stage_backdrop,
    reset_backdrop_gen_backoff,
)


@pytest.fixture(autouse=True)
def _clean_backoff() -> Any:
    reset_backdrop_gen_backoff()
    yield
    reset_backdrop_gen_backoff()


def _make_jpeg_bytes(color: tuple[int, int, int], size: tuple[int, int] = (256, 256)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="JPEG", quality=90)
    return buf.getvalue()


def _make_png_bytes(color: tuple[int, int, int], size: tuple[int, int] = (640, 360)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _insert_song(lib: Library, song_id: str) -> None:
    lib.song_dir(song_id).mkdir(parents=True, exist_ok=True)
    with lib._lock:
        lib._db.execute(
            "INSERT INTO songs (id, title, artist, album, original_name, audio_hash, duration_ms, status, bpm, created_at) "
            "VALUES (?, 'Neon Pulse', 'SynthLab', '', 'a.wav', 'h', 120000, 'ready', 165.0, 1.0)",
            (song_id,),
        )
        lib._db.commit()


def test_endpoint_routes_strictly_from_env() -> None:
    gemini_url = endpoint(DEFAULT_GEMINI_IMAGE_MODEL, {})
    assert "generativelanguage.googleapis.com" in gemini_url
    assert DEFAULT_GEMINI_IMAGE_MODEL in gemini_url

    vertex_url = endpoint(
        DEFAULT_VERTEX_IMAGE_MODEL,
        {"GOOGLE_CLOUD_PROJECT": "demo-proj", "GOOGLE_CLOUD_LOCATION": "us-central1"},
    )
    assert "aiplatform.googleapis.com/v1/projects/demo-proj/locations/us-central1/" in vertex_url
    assert DEFAULT_VERTEX_IMAGE_MODEL in vertex_url

    custom_url = endpoint("custom-m", {"GRG_IMAGE_ENDPOINT": "https://example.invalid/{model}:gen"})
    assert custom_url == "https://example.invalid/custom-m:gen"


def test_call_image_api_respects_disabled_flag_missing_key_and_backoff() -> None:
    cover = _make_jpeg_bytes((40, 180, 240))
    assert _call_image_api(cover, env={}) is None
    assert _call_image_api(cover, env={"GOOGLE_API_KEY": "fake", "GRG_STAGE_AI": "0"}) is None

    # Failure activates in-memory backoff so repeated calls skip hitting the network
    with patch("urllib.request.urlopen", side_effect=TimeoutError("net down")) as mock_err:
        assert _call_image_api(cover, env={"GOOGLE_API_KEY": "fake"}) is None
        assert _call_image_api(cover, env={"GOOGLE_API_KEY": "fake"}) is None
        assert mock_err.call_count == 1

    # Mid-read socket disconnects (RemoteDisconnected / OSError) must return None cleanly & activate backoff
    for err in (http.client.RemoteDisconnected("closed mid-read"), ConnectionResetError("reset by peer")):
        reset_backdrop_gen_backoff()
        with patch("urllib.request.urlopen", side_effect=err) as mock_disc:
            assert _call_image_api(cover, env={"GOOGLE_API_KEY": "fake"}) is None
            assert _call_image_api(cover, env={"GOOGLE_API_KEY": "fake"}) is None
            assert mock_disc.call_count == 1


def test_disk_cache_invalidation_and_fastapi_route(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_CLOUD_PROJECT", raising=False)
    monkeypatch.delenv("GRG_STAGE_AI", raising=False)

    lib = Library(tmp_path)
    song_id = "0123456789abcdef"
    _insert_song(lib, song_id)
    lib.save_cover(song_id, _make_jpeg_bytes((20, 210, 255)), ".jpg")

    # Without API key: returns None cleanly and FastAPI returns 204 No Content
    assert get_or_create_stage_backdrop(lib, song_id) is None
    app = create_app(root=tmp_path, synchronous_jobs=True)
    with TestClient(app) as client:
        res_no_key = client.get(f"/api/songs/{song_id}/stage-backdrop")
        assert res_no_key.status_code == 204
        assert client.get("/api/songs/ffffffffffffffff/stage-backdrop").status_code == 404

    # With API key: generates normalized 1920x1080 WebP, caches on disk, reuses cache on 2nd call
    monkeypatch.setenv("GOOGLE_API_KEY", "fake-key-for-test")
    raw_png_b64 = base64.b64encode(_make_png_bytes((255, 64, 200), (800, 450))).decode("ascii")

    class FakeResp:
        def __enter__(self) -> "FakeResp":
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def read(self) -> bytes:
            return json.dumps(
                {"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/png", "data": raw_png_b64}}]}}]}
            ).encode("utf-8")

    with patch("urllib.request.urlopen", return_value=FakeResp()) as mock_open:
        first = get_or_create_stage_backdrop(lib, song_id)
        assert first is not None
        img_path, src1 = first
        assert src1 == "gemini"
        assert img_path.exists()
        assert mock_open.call_count == 1

        # Verify request sent multimodal inlineData + prompt + 16:9 config via x-goog-api-key header
        sent_req = mock_open.call_args[0][0]
        assert sent_req.headers.get("X-goog-api-key") == "fake-key-for-test"
        sent_body = json.loads(sent_req.data.decode("utf-8"))
        parts = sent_body["contents"][0]["parts"]
        assert any("inlineData" in p for p in parts)
        assert sent_body["generationConfig"]["imageConfig"]["aspectRatio"] == "16:9"

        # Output normalized to crisp 1920x1080 WebP
        with Image.open(img_path) as out_img:
            assert out_img.format == "WEBP"
            assert out_img.size == (TARGET_WIDTH, TARGET_HEIGHT)
        meta = json.loads(lib.stage_backdrop_meta_path(song_id).read_text(encoding="utf-8"))
        assert meta["version"] == STAGE_BACKDROP_VERSION
        assert meta["width"] == TARGET_WIDTH
        assert meta["height"] == TARGET_HEIGHT

        # Second call hits disk cache (API call count stays 1)
        second = get_or_create_stage_backdrop(lib, song_id)
        assert second is not None
        assert second[1] == "cached"
        assert mock_open.call_count == 1

        # FastAPI serves 200 image/webp from cache with X-Backdrop-Source: cached
        with TestClient(app) as client:
            res_ok = client.get(f"/api/songs/{song_id}/stage-backdrop")
            assert res_ok.status_code == 200
            assert res_ok.headers["content-type"].startswith("image/webp")
            assert res_ok.headers["x-backdrop-source"] == "cached"
            assert len(res_ok.content) > 100

        # Replacing the song's cover automatically invalidates cached backdrop so new cover triggers regeneration
        lib.save_cover(song_id, _make_jpeg_bytes((240, 190, 40)), ".jpg")
        assert not lib.stage_backdrop_path(song_id).exists()
        assert not lib.stage_backdrop_meta_path(song_id).exists()

        third = get_or_create_stage_backdrop(lib, song_id)
        assert third is not None
        assert third[1] == "gemini"
        assert mock_open.call_count == 2

        # Deleting cover removes cached backdrop too
        lib.delete_cover(song_id)
        assert not lib.stage_backdrop_path(song_id).exists()
        assert get_or_create_stage_backdrop(lib, song_id) is None
