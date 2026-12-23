"""Song library: SQLite metadata + files under the data directory."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np

import soundfile as sf

from .. import audio_io
from ..analysis.stems import STEM_NAMES
from ..config import SAMPLE_RATE, TIERS_SYSTEM, key_modes, load_config, saved_chart_tier
from ..chart.keysounds import default_seed

SCHEMA = """
CREATE TABLE IF NOT EXISTS songs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  original_name TEXT NOT NULL DEFAULT '',
  audio_hash TEXT NOT NULL,
  duration_ms REAL NOT NULL DEFAULT 0,
  has_cover INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  progress REAL NOT NULL DEFAULT 0,
  progress_label TEXT NOT NULL DEFAULT '',
  error TEXT,
  bpm REAL,
  bpm_min REAL,
  bpm_max REAL,
  preview_ms REAL,
  overrides TEXT NOT NULL DEFAULT '{}',
  created_at REAL NOT NULL,
  analyzed_at REAL
);
CREATE TABLE IF NOT EXISTS charts (
  id TEXT PRIMARY KEY,
  song_id TEXT NOT NULL,
  key_mode TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  level INTEGER NOT NULL,
  seed INTEGER NOT NULL,
  note_count INTEGER NOT NULL,
  generator_version TEXT NOT NULL,
  created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chart_id TEXT NOT NULL,
  song_id TEXT NOT NULL,
  played_at REAL NOT NULL,
  score INTEGER NOT NULL,
  rate REAL NOT NULL,
  max_combo INTEGER NOT NULL,
  lamp TEXT NOT NULL,
  judgement_mode TEXT NOT NULL,
  breaks INTEGER NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_charts_song ON charts(song_id);
CREATE INDEX IF NOT EXISTS idx_scores_chart ON scores(chart_id);
"""

# Worst to best; the client sends one of these with every score (config/gauge.json is the source).
LAMP_ORDER: list[str] = load_config("gauge")["lampOrder"]


def lamp_rank(lamp: str) -> int:
    return LAMP_ORDER.index(lamp) if lamp in LAMP_ORDER else 0


# Columns added after the first release; created on start-up when an older library is opened.
MIGRATIONS = {
    "analyzer": "TEXT NOT NULL DEFAULT '{}'",
    "bga_ext": "TEXT",
    "bga_offset_ms": "REAL NOT NULL DEFAULT 0",
    "bga_youtube": "TEXT",
    "sections": "TEXT",  # the user's section edits (JSON list), null = the analysed sections
    "cover_at": "REAL",  # when the cover was last set or removed (the client's cache key)
    "genre": "TEXT NOT NULL DEFAULT ''",  # container/stream audio genre tag (ID3/Vorbis/MP4)
    "visual_profile": "TEXT NOT NULL DEFAULT ''",  # genre/mood visual direction profile (classical | jazz_lounge | melodic_pop | electronic_cyber)
}
# charts: where a chart came from (generated / edited / imported), its display name, and the
# difficulty system of a chart made before the DJMAX and EZ2ON systems were taken out (2026-10-27;
# null = not read yet from the chart file, done when its records are first listed): their records
# are left out
GRG_SYSTEM = "GRG"
# the tiers of 2026-11-19 (EASY 1-5 · NORMAL 6-10 · HARD 11-14 · EXPERT 15-18 · ELITE 19-20): the
# charts the generator makes on them carry this system; the plays of a chart it made on the tiers
# before (NORMAL 1-4 … MASTER 17-20, system GRG) are no record any more (they stay in the database,
# their files on disk: retired_tier_records counts them). Edited and imported charts keep theirs.
RECORD_SYSTEMS = {"generated": (TIERS_SYSTEM,), "edited": (GRG_SYSTEM, TIERS_SYSTEM), "imported": (GRG_SYSTEM, TIERS_SYSTEM)}
CHART_MIGRATIONS = {
    "kind": "TEXT NOT NULL DEFAULT 'generated'",
    "name": "TEXT NOT NULL DEFAULT ''",
    "system": "TEXT",
    # the level an imported chart's file gives it (BMS #PLAYLEVEL), as it writes it
    "source_level": "TEXT",
}
SCORE_MIGRATIONS = {"has_replay": "INTEGER NOT NULL DEFAULT 0"}
SAVED_CHART_KINDS = ("edited", "imported")
CHART_FORMATS = ("osu", "bms", "bmson")
BGA_EXTENSIONS = {".mp4": "video/mp4", ".webm": "video/webm", ".m4v": "video/mp4", ".mov": "video/quicktime", ".ogv": "video/ogg"}

SONG_ID = re.compile(r"^[0-9a-f]{16}$")
# what is left in tmp by an upload or import the server stopped halfway is cleared once this old (s)
TMP_KEPT_S = 24 * 3600

log = logging.getLogger(__name__)
CHART_ID = re.compile(r"^c[0-9a-f]{20}$")


class SongNotFound(KeyError):
    pass


def _checked(pattern: re.Pattern[str], value: str) -> str:
    """IDs become file names; reject anything that is not exactly the expected hex form."""
    if not pattern.fullmatch(value):
        raise SongNotFound(value)
    return value


class Library:
    def __init__(self, root: Path):
        self.root = root
        for sub in ("songs", "charts", "replays", "tmp"):
            (root / sub).mkdir(parents=True, exist_ok=True)
        self._sweep_tmp()
        self._lock = threading.RLock()
        # songs whose canonical audio is being written while their analysis already runs
        self._writing: dict[str, threading.Event] = {}
        self._db = sqlite3.connect(str(root / "library.sqlite3"), check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        with self._lock:
            self._db.executescript(SCHEMA)
            for table, migrations in (("songs", MIGRATIONS), ("charts", CHART_MIGRATIONS), ("scores", SCORE_MIGRATIONS)):
                have = {r["name"] for r in self._db.execute(f"PRAGMA table_info({table})")}
                for column, decl in migrations.items():
                    if column not in have:
                        self._db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")
            self._db.commit()

    # ---------- paths ----------
    def song_dir(self, song_id: str) -> Path:
        return self.root / "songs" / _checked(SONG_ID, song_id)

    def audio_path(self, song_id: str) -> Path:
        return self.song_dir(song_id) / "audio.flac"

    def analysis_path(self, song_id: str) -> Path:
        return self.song_dir(song_id) / "analysis.json"

    def stage_script_path(self, song_id: str) -> Path:
        return self.song_dir(song_id) / "stage_script.json"

    def cover_path(self, song_id: str) -> Path | None:
        for p in self.song_dir(song_id).glob("cover.*"):
            return p
        return None

    def original_path(self, song_id: str) -> Path | None:
        for p in self.song_dir(song_id).glob("original.*"):
            return p
        return None

    def save_cover(self, song_id: str, data: bytes, ext: str) -> None:
        """The song's picture (`ext` as its content says), in place of the one before."""
        song_dir = self.song_dir(song_id)
        for p in song_dir.glob("cover.*"):
            p.unlink(missing_ok=True)
        (song_dir / f"cover{ext}").write_bytes(data)
        self.update_song(song_id, has_cover=1, cover_at=time.time())

    def delete_cover(self, song_id: str) -> None:
        song_dir = self.song_dir(song_id)
        for p in song_dir.glob("cover.*"):
            p.unlink(missing_ok=True)
        self.update_song(song_id, has_cover=0, cover_at=time.time())

    def stems_dir(self, song_id: str) -> Path:
        return self.song_dir(song_id) / "stems"

    def stem_path(self, song_id: str, name: str) -> Path:
        if name not in STEM_NAMES:
            raise SongNotFound(name)
        return self.stems_dir(song_id) / f"{name}.flac"

    def bga_path(self, song_id: str) -> Path | None:
        row = self._row(_checked(SONG_ID, song_id))
        if row is None or not row["bga_ext"]:
            return None
        p = self.song_dir(song_id) / f"bga{row['bga_ext']}"
        return p if p.exists() else None

    def chart_path(self, chart_id: str) -> Path:
        return self.root / "charts" / f"{_checked(CHART_ID, chart_id)}.json"

    def replay_path(self, score_id: int) -> Path:
        return self.root / "replays" / f"{int(score_id)}.json"

    def load_replay(self, score_id: int) -> dict[str, Any] | None:
        p = self.replay_path(score_id)
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None

    def _drop_replays(self, where: str, value: str) -> None:
        with self._lock:
            ids = [r["id"] for r in self._db.execute(f"SELECT id FROM scores WHERE {where} = ? AND has_replay = 1", (value,))]
        for score_id in ids:
            self.replay_path(score_id).unlink(missing_ok=True)

    def _sweep_tmp(self, older_than_s: float = TMP_KEPT_S) -> None:
        """Uploads and imports a server stopped halfway (closed, crashed) leave in tmp: gone after a day."""
        cutoff = time.time() - older_than_s
        for entry in (self.root / "tmp").iterdir():
            try:
                if entry.stat().st_mtime > cutoff:
                    continue
                if entry.is_dir() and not entry.is_symlink():
                    shutil.rmtree(entry, ignore_errors=True)
                else:
                    entry.unlink(missing_ok=True)
            except OSError:
                log.warning("could not clear %s from tmp", entry.name)

    def tmp_path(self, suffix: str) -> Path:
        return self.root / "tmp" / f"{time.time_ns()}{suffix}"

    # ---------- songs ----------
    def add_song_file(
        self, src: Path, original_name: str, start: Callable[[str, np.ndarray], None] | None = None
    ) -> tuple[dict[str, Any], bool]:
        """Import an audio file. Returns (song, created); a duplicate file returns the existing song.
        `start(song_id, pcm)`: called with the decoded audio as the canonical file will give it back
        (audio_io.canonical_pcm), once the song is in the library and before that file is written:
        its analysis starts meanwhile (wait_audio waits for the file). Not called when that audio
        cannot be worked out here."""
        try:
            digest = audio_io.file_sha256(src)
            song_id = digest[:16]
            existing = self._row(song_id)
            if existing is not None:
                src.unlink(missing_ok=True)
                return self._song_json(existing), False
            song_dir = self.song_dir(song_id)
            song_dir.mkdir(parents=True, exist_ok=True)
            ext = Path(original_name).suffix.lower() or src.suffix.lower()
            original = song_dir / f"original{ext}"
            shutil.move(str(src), original)
        except BaseException:
            # the file handed in is the library's to remove (an upload's, an import's copy), read or not
            src.unlink(missing_ok=True)
            raise
        try:
            pcm = audio_io.decode_audio(original)
            early = audio_io.canonical_pcm(pcm) if start is not None else None
            if early is None:
                self._write_audio(song_id, pcm)
            tags = audio_io.read_tags(original)
            cover = audio_io.read_cover(original)
        except Exception:
            shutil.rmtree(song_dir, ignore_errors=True)
            raise
        if cover is not None:
            data, mime = cover
            (song_dir / ("cover.png" if "png" in mime else "cover.jpg")).write_bytes(data)
        title = tags.title or Path(original_name).stem or "Untitled"
        if early is not None:
            written = self._writing[song_id] = threading.Event()
        self._insert_song(
            song_id,
            title,
            tags.artist or "",
            tags.album or "",
            original_name,
            f"sha256:{digest}",
            len(pcm) / SAMPLE_RATE * 1000.0,
            cover is not None,
            tags.genre or "",
        )
        if early is not None:
            assert start is not None
            try:
                start(song_id, early)
                del early
                self._write_audio(song_id, pcm)
            except Exception:
                self.delete_song(song_id)
                raise
            finally:
                written.set()
                self._writing.pop(song_id, None)
        return self.get_song(song_id), True

    def _write_audio(self, song_id: str, pcm: np.ndarray) -> None:
        """The canonical audio, under its name only once whole (a song may be read while written)."""
        path = self.audio_path(song_id)
        part = path.with_name(path.name + ".part")
        audio_io.write_canonical(part, pcm)
        os.replace(part, path)

    def wait_audio(self, song_id: str, timeout: float = 300.0) -> None:
        """Returns once the song's canonical audio is written (an upload whose analysis started first)."""
        written = self._writing.get(song_id)
        if written is not None:
            written.wait(timeout)

    def add_generated_song(self, pcm: np.ndarray, title: str, artist: str) -> dict[str, Any]:
        """Import PCM made in-process (the synthetic demo track)."""
        digest = hashlib.sha256(np.ascontiguousarray(pcm).tobytes()).hexdigest()
        song_id = digest[:16]
        existing = self._row(song_id)
        if existing is not None:
            return self._song_json(existing)
        self.song_dir(song_id).mkdir(parents=True, exist_ok=True)
        audio_io.write_canonical(self.audio_path(song_id), pcm)
        self._insert_song(song_id, title, artist, "", "", f"sha256:{digest}", len(pcm) / SAMPLE_RATE * 1000.0, False)
        return self.get_song(song_id)

    def add_rendered_song(self, song_id: str, pcm: np.ndarray, title: str, artist: str, audio_hash: str) -> tuple[dict[str, Any], bool]:
        """A song whose audio we rendered (imported keysound charts), under a given id."""
        existing = self._row(_checked(SONG_ID, song_id))
        if existing is not None:
            return self._song_json(existing), False
        self.song_dir(song_id).mkdir(parents=True, exist_ok=True)
        audio_io.write_canonical(self.audio_path(song_id), pcm)
        self._insert_song(song_id, title, artist, "", "", audio_hash, len(pcm) / SAMPLE_RATE * 1000.0, False)
        return self.get_song(song_id), True

    def _insert_song(
        self,
        song_id: str,
        title: str,
        artist: str,
        album: str,
        original_name: str,
        audio_hash: str,
        duration_ms: float,
        has_cover: bool,
        genre: str = "",
    ) -> None:
        with self._lock:
            self._db.execute(
                "INSERT INTO songs (id, title, artist, album, original_name, audio_hash, duration_ms, has_cover, status, created_at, genre) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)",
                (song_id, title, artist, album, original_name, audio_hash, duration_ms, int(has_cover), time.time(), genre),
            )
            self._db.commit()

    def _row(self, song_id: str) -> sqlite3.Row | None:
        with self._lock:
            return self._db.execute("SELECT * FROM songs WHERE id = ?", (song_id,)).fetchone()

    def has_song(self, song_id: str) -> bool:
        return SONG_ID.fullmatch(song_id) is not None and self._row(song_id) is not None

    def get_song(self, song_id: str) -> dict[str, Any]:
        row = self._row(_checked(SONG_ID, song_id))
        if row is None:
            raise SongNotFound(song_id)
        return self._song_json(row)

    def list_songs(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._db.execute("SELECT * FROM songs ORDER BY created_at DESC").fetchall()
        bests = self._best_by_song()
        return [dict(self._song_json(r), records=bests.get(r["id"], [])) for r in rows]

    def update_song(self, song_id: str, **fields: Any) -> dict[str, Any]:
        allowed = {
            "title", "artist", "status", "progress", "progress_label", "error", "bpm", "bpm_min", "bpm_max",
            "preview_ms", "analyzed_at", "overrides", "analyzer", "bga_ext", "bga_offset_ms", "bga_youtube",
            "sections", "has_cover", "cover_at", "genre", "visual_profile",
        }  # fmt: skip
        sets = {k: v for k, v in fields.items() if k in allowed}
        for key in ("overrides", "analyzer", "sections"):
            if key in sets and sets[key] is not None and not isinstance(sets[key], str):
                sets[key] = json.dumps(sets[key])
        if sets:
            with self._lock:
                self._db.execute(
                    f"UPDATE songs SET {', '.join(f'{k} = ?' for k in sets)} WHERE id = ?",
                    (*sets.values(), song_id),
                )
                self._db.commit()
        return self.get_song(song_id)

    def delete_song(self, song_id: str) -> None:
        self._drop_replays("song_id", song_id)
        with self._lock:
            charts = [r["id"] for r in self._db.execute("SELECT id FROM charts WHERE song_id = ?", (song_id,))]
            self._db.execute("DELETE FROM scores WHERE song_id = ?", (song_id,))
            self._db.execute("DELETE FROM charts WHERE song_id = ?", (song_id,))
            self._db.execute("DELETE FROM songs WHERE id = ?", (song_id,))
            self._db.commit()
        for chart_id in charts:
            self.chart_path(chart_id).unlink(missing_ok=True)
            self.chart_backup_path(chart_id).unlink(missing_ok=True)
        shutil.rmtree(self.song_dir(song_id), ignore_errors=True)

    def pending_songs(self) -> list[str]:
        with self._lock:
            return [r["id"] for r in self._db.execute("SELECT id FROM songs WHERE status IN ('queued', 'analyzing')")]

    def _song_json(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "title": row["title"],
            "artist": row["artist"],
            "album": row["album"],
            "audioHash": row["audio_hash"],
            "durationMs": row["duration_ms"],
            "hasCover": bool(row["has_cover"]),
            "coverAt": row["cover_at"],
            "status": row["status"],
            "progress": row["progress"],
            "progressLabel": row["progress_label"],
            "error": row["error"],
            "bpm": row["bpm"],
            "bpmMin": row["bpm_min"],
            "bpmMax": row["bpm_max"],
            "previewMs": row["preview_ms"],
            "overrides": json.loads(row["overrides"] or "{}"),
            "createdAt": row["created_at"],
            "analyzedAt": row["analyzed_at"],
            "analyzer": json.loads(row["analyzer"] or "{}"),
            "hasBga": bool(row["bga_ext"]),
            "bgaYoutube": row["bga_youtube"],
            "sections": json.loads(row["sections"]) if row["sections"] else None,
            "bgaOffsetMs": row["bga_offset_ms"] or 0.0,
            "originalName": row["original_name"],
            "genre": row["genre"] or "",
            "visualProfile": row["visual_profile"] or "",
        }

    # ---------- analysis ----------
    def save_analysis(self, song_id: str, analysis: dict[str, Any]) -> None:
        tmp = self.analysis_path(song_id).with_suffix(".tmp")
        tmp.write_text(json.dumps(analysis, separators=(",", ":")), encoding="utf-8")
        tmp.replace(self.analysis_path(song_id))

    def load_analysis(self, song_id: str) -> dict[str, Any] | None:
        p = self.analysis_path(song_id)
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None

    # ---------- AI stage script ----------
    def save_stage_script(self, song_id: str, script: dict[str, Any]) -> None:
        p = self.stage_script_path(song_id)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(p)

    def load_stage_script(self, song_id: str) -> dict[str, Any] | None:
        p = self.stage_script_path(song_id)
        if not p.exists():
            return None
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    # ---------- stems ----------
    def mapper_timing_path(self, song_id: str) -> Path:
        return self.song_dir(song_id) / "mapper_timing.json"

    def mapper_timing(self, song_id: str, model: str) -> dict[str, Any] | None:
        """The timing Mapperatorinator found for the song with this model (its first chart's), which
        its other charts are made on; None before that chart."""
        try:
            kept = json.loads(self.mapper_timing_path(song_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return kept.get("timing") if kept.get("model") == model else None

    def mapper_timing_kept(self, song_id: str) -> dict[str, Any] | None:
        """The kept timing as it is on disk: {"model", "timing", "steady"} (`steady`: the form of
        mapper.steady it went through, absent before that)."""
        try:
            kept = json.loads(self.mapper_timing_path(song_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return kept if isinstance(kept, dict) and isinstance(kept.get("timing"), dict) else None

    def mapper_timing_record(self, song_id: str, model: str) -> dict[str, Any] | None:
        """The kept timing with what it went through, for this model: {"timing", "steady"}."""
        kept = self.mapper_timing_kept(song_id)
        if kept is None or kept.get("model") != model:
            return None
        return {"timing": kept["timing"], "steady": kept.get("steady"), "raw": kept.get("raw")}

    def mapper_fit_path(self, song_id: str) -> Path:
        return self.song_dir(_checked(SONG_ID, song_id)) / "mapper_fit.json"

    def mapper_fit_tries(self, song_id: str, key: str) -> list[list[float]]:
        """The (stars, rating) of the charts made of a song so far under `key` (a model and key mode,
        mapper.Mapper.fit_key): where the song's charts land at a star rating (mapper/fit.py)."""
        try:
            kept = json.loads(self.mapper_fit_path(song_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []
        return [[float(s), float(r)] for s, r in kept.get(key, [])]

    def add_mapper_fit_tries(self, song_id: str, key: str, tries: list[list[float]]) -> None:
        path = self.mapper_fit_path(song_id)
        with self._lock:
            try:
                kept = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                kept = {}
            # the latest 16 (a song's charts of a key mode, their tries)
            kept[key] = ([*kept.get(key, []), *([round(float(s), 3), round(float(r), 3)] for s, r in tries)])[-16:]
            tmp = path.with_suffix(".part")
            tmp.write_text(json.dumps(kept), encoding="utf-8")
            os.replace(tmp, path)

    def save_mapper_timing(
        self, song_id: str, model: str, timing: dict[str, Any], steady: int | None = None, raw: dict[str, Any] | None = None,
    ) -> None:
        """`raw`: the timing as the model found it (before mapper.steady settled it), kept so that it
        can be settled anew from that; the one kept before stays when none is given."""
        path = self.mapper_timing_path(song_id)
        if raw is None:
            raw = (self.mapper_timing_kept(song_id) or {}).get("raw")
        kept = {"model": model, "timing": timing, **({"steady": steady} if steady else {}), **({"raw": raw} if raw else {})}
        tmp = path.with_suffix(".part")
        tmp.write_text(json.dumps(kept, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)

    def stems_info(self, song_id: str) -> dict[str, Any] | None:
        p = self.stems_dir(song_id) / "stems.json"
        if not p.exists() or not all(self.stem_path(song_id, n).exists() for n in STEM_NAMES):
            return None
        return json.loads(p.read_text(encoding="utf-8"))

    def save_stems(self, song_id: str, stems: dict[str, np.ndarray], method: str) -> None:
        """Stores separated stems as 16-bit FLAC next to the canonical audio. The files are encoded
        side by side (libsndfile lets go of the GIL): a first play with keysounds waits for them."""
        d = self.stems_dir(song_id)
        d.mkdir(parents=True, exist_ok=True)

        def write(name: str) -> None:
            tmp = d / f"{name}.tmp.flac"
            sf.write(tmp, np.clip(stems[name], -1.0, 1.0), SAMPLE_RATE, subtype="PCM_16", format="FLAC")
            tmp.replace(self.stem_path(song_id, name))

        with ThreadPoolExecutor(len(STEM_NAMES), thread_name_prefix="stem-write") as writers:
            list(writers.map(write, STEM_NAMES))
        (d / "stems.json").write_text(json.dumps({"method": method, "names": list(STEM_NAMES), "createdAt": time.time()}), encoding="utf-8")

    def clear_stems(self, song_id: str) -> None:
        shutil.rmtree(self.stems_dir(song_id), ignore_errors=True)

    # ---------- keysounds (imported BMS/bmson) ----------
    def keysounds_dir(self, song_id: str) -> Path:
        return self.song_dir(song_id) / "keysounds"

    def save_keysounds(self, song_id: str, sprite: np.ndarray, index: dict[str, list[int]], gain: float) -> None:
        d = self.keysounds_dir(song_id)
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / "sprite.tmp.flac"
        sf.write(tmp, sprite, SAMPLE_RATE, subtype="PCM_16", format="FLAC")
        tmp.replace(d / "sprite.flac")
        (d / "sprite.json").write_text(json.dumps({"sampleRate": SAMPLE_RATE, "gain": gain, "sounds": index}), encoding="utf-8")

    def keysounds_info(self, song_id: str) -> dict[str, Any] | None:
        p = self.keysounds_dir(song_id) / "sprite.json"
        if not p.exists() or not (self.keysounds_dir(song_id) / "sprite.flac").exists():
            return None
        return json.loads(p.read_text(encoding="utf-8"))

    # ---------- background video: a file, or a YouTube video played by YouTube's own player ----------
    def save_bga(self, song_id: str, src: Path, ext: str) -> None:
        old = self.bga_path(song_id)
        if old is not None:
            old.unlink(missing_ok=True)
        shutil.move(str(src), self.song_dir(song_id) / f"bga{ext}")
        self.update_song(song_id, bga_ext=ext, bga_youtube=None)

    def set_bga_youtube(self, song_id: str, video_id: str) -> None:
        """A YouTube video as the background; it replaces a video file."""
        old = self.bga_path(song_id)
        if old is not None:
            old.unlink(missing_ok=True)
        self.update_song(song_id, bga_ext=None, bga_youtube=video_id)

    def delete_bga(self, song_id: str) -> None:
        old = self.bga_path(song_id)
        if old is not None:
            old.unlink(missing_ok=True)
        self.update_song(song_id, bga_ext=None, bga_youtube=None)

    # ---------- charts ----------
    def save_chart(self, chart: dict[str, Any], song_id: str) -> None:
        meta = chart["meta"]
        source = meta.get("source") or {}
        generator = meta.get("generator") or {}
        kind = source.get("kind", "generated")
        self.chart_path(meta["chartId"]).write_text(json.dumps(chart, separators=(",", ":")), encoding="utf-8")
        with self._lock:
            self._db.execute(
                "INSERT OR REPLACE INTO charts (id, song_id, key_mode, difficulty, level, seed, note_count, generator_version, created_at, kind, name, system, source_level) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    meta["chartId"], song_id, meta["keyMode"], meta["difficulty"], meta["level"], int(generator.get("seed", 0)),
                    len(chart["notes"]), generator.get("version", source.get("format", kind)), time.time(), kind, meta.get("chartName", ""),
                    meta.get("difficultySystem") or GRG_SYSTEM, meta.get("sourceLevel"),
                ),
            )
            self._db.commit()

    def list_charts(self, song_id: str, kinds: tuple[str, ...] = SAVED_CHART_KINDS) -> list[dict[str, Any]]:
        """Saved (edited / imported) charts of a song, newest first: the format of an imported one
        (the generator column holds it) and the level its file gives it. Those of a key mode the game
        no longer has are left out (retired_charts counts them): their files stay."""
        modes = key_modes()
        marks = ",".join("?" for _ in kinds)
        with self._lock:
            rows = self._db.execute(
                f"SELECT * FROM charts WHERE song_id = ? AND kind IN ({marks}) ORDER BY created_at DESC", (_checked(SONG_ID, song_id), *kinds)
            ).fetchall()
        return [
            {
                "chartId": r["id"], "songId": r["song_id"], "keyMode": r["key_mode"], "difficulty": saved_chart_tier(r["difficulty"], r["level"]), "level": r["level"],
                "noteCount": r["note_count"], "kind": r["kind"], "name": r["name"], "createdAt": r["created_at"],
                "format": r["generator_version"] if r["generator_version"] in CHART_FORMATS else None, "sourceLevel": r["source_level"],
            }
            for r in rows
            if r["key_mode"] in modes and self.chart_path(r["id"]).exists()
        ]  # fmt: skip

    def generated_charts(self, song_id: str, key_mode: str, difficulty: str, seed: int) -> list[tuple[str, float]]:
        """Mapperatorinator's charts of a tier of the song with that seed, whatever AI settings and
        version made them (each has its own id): (id, made at), the last one made first. Those of the
        tiers before 2026-11-19 are other tiers' (their names came back with other levels)."""
        with self._lock:
            rows = self._db.execute(
                "SELECT id, system, created_at FROM charts WHERE song_id = ? AND key_mode = ? AND difficulty = ? AND seed = ? AND kind = 'generated'"
                " AND generator_version LIKE 'mapperatorinator-%' ORDER BY created_at DESC, rowid DESC",
                (_checked(SONG_ID, song_id), key_mode, difficulty, int(seed)),
            ).fetchall()
        return [(r["id"], r["created_at"]) for r in rows if (r["system"] or self._chart_system(r["id"])) == TIERS_SYSTEM]

    def retired_charts(self, song_id: str, kinds: tuple[str, ...] = SAVED_CHART_KINDS) -> list[dict[str, Any]]:
        """A song's saved charts of key modes the game no longer has (7K+1S, taken out 2026-11-17),
        counted by key mode: kept on disk, not listed and not playable."""
        modes = key_modes()
        marks = ",".join("?" for _ in kinds)
        with self._lock:
            rows = self._db.execute(f"SELECT id, key_mode FROM charts WHERE song_id = ? AND kind IN ({marks})", (_checked(SONG_ID, song_id), *kinds)).fetchall()
        counts: dict[str, int] = {}
        for r in rows:
            if r["key_mode"] not in modes and self.chart_path(r["id"]).exists():
                counts[r["key_mode"]] = counts.get(r["key_mode"], 0) + 1
        return [{"keyMode": mode, "count": n} for mode, n in sorted(counts.items())]

    def retired_tier_records(self, song_id: str) -> int:
        """How many of a song's generated charts made on the tiers before 2026-11-19 (system GRG:
        NORMAL 1-4 … MASTER 17-20) were played: their plays are no record now (kept, not listed)."""
        with self._lock:
            rows = self._db.execute(
                "SELECT c.id, c.system, c.key_mode FROM charts c WHERE c.song_id = ? AND c.kind = 'generated'"
                " AND EXISTS (SELECT 1 FROM scores s WHERE s.chart_id = c.id)",
                (_checked(SONG_ID, song_id),),
            ).fetchall()
        modes = key_modes()
        return sum(1 for r in rows if r["key_mode"] in modes and (r["system"] or self._chart_system(r["id"])) == GRG_SYSTEM)

    def generated_chart_ids(self, song_id: str) -> list[str]:
        """The ids of a song's charts the generator made (not edited or imported ones)."""
        with self._lock:
            rows = self._db.execute("SELECT id FROM charts WHERE song_id = ? AND kind = 'generated'", (_checked(SONG_ID, song_id),)).fetchall()
        return [r["id"] for r in rows if self.chart_path(r["id"]).exists()]

    def chart_backup_path(self, chart_id: str) -> Path:
        """Where a chart's file is kept as it was before its timing was replaced (retime_chart)."""
        return self.root / "charts-before-retime" / f"{_checked(CHART_ID, chart_id)}.json"

    def retime_chart(self, chart: dict[str, Any]) -> None:
        """Writes a chart whose timing was replaced (mapper.steady.retimed_chart) over its file: the
        file as it was is kept first (once: the first one is the original), and the new one is
        written beside it and put in its place, so that no reader sees half of it. The chart's row
        (level, note count) stays: neither changed."""
        path = self.chart_path(chart["meta"]["chartId"])
        backup = self.chart_backup_path(chart["meta"]["chartId"])
        if not backup.exists():
            backup.parent.mkdir(parents=True, exist_ok=True)
            part = backup.with_suffix(".part")
            part.write_bytes(path.read_bytes())
            os.replace(part, backup)
        tmp = path.with_suffix(".part")
        tmp.write_text(json.dumps(chart, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, path)

    def chart_song(self, chart_id: str) -> str | None:
        with self._lock:
            row = self._db.execute("SELECT song_id FROM charts WHERE id = ?", (chart_id,)).fetchone()
        return row["song_id"] if row else None

    def delete_chart(self, chart_id: str) -> None:
        self._drop_replays("chart_id", chart_id)
        with self._lock:
            self._db.execute("DELETE FROM scores WHERE chart_id = ?", (chart_id,))
            self._db.execute("DELETE FROM charts WHERE id = ?", (chart_id,))
            self._db.commit()
        self.chart_path(chart_id).unlink(missing_ok=True)
        self.chart_backup_path(chart_id).unlink(missing_ok=True)

    def absent_path(self, chart_id: str) -> Path:
        """Where it is kept that a generated chart could not be made in its tier's range, the song
        being too calm for the tier (mapper/fit.py TierAbsent): the tier is absent for the song."""
        return self.root / "charts-absent" / f"{_checked(CHART_ID, chart_id)}.json"

    def save_absent(self, chart_id: str, detail: dict[str, Any]) -> None:
        path = self.absent_path(chart_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({**detail, "at": time.time()}, ensure_ascii=False), encoding="utf-8")

    def load_absent(self, chart_id: str) -> dict[str, Any] | None:
        if not CHART_ID.fullmatch(chart_id):
            return None
        path = self.absent_path(chart_id)
        try:
            return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
        except (OSError, ValueError):
            return None

    def load_chart(self, chart_id: str) -> dict[str, Any] | None:
        if not CHART_ID.fullmatch(chart_id):
            return None
        p = self.chart_path(chart_id)
        if not p.exists():
            return None
        chart = json.loads(p.read_text(encoding="utf-8"))
        meta = chart.get("meta") or {}
        if (meta.get("source") or {}).get("kind", "generated") != "generated":
            # an edited or imported chart of a tier there is no more shows under the tier of its level
            tier = saved_chart_tier(meta.get("difficulty"), meta.get("level"))
            if tier is not None:
                meta["difficulty"] = tier
        return chart

    # ---------- scores ----------
    def add_score(self, record: dict[str, Any], replay: dict[str, Any] | None = None) -> int:
        with self._lock:
            cur = self._db.execute(
                "INSERT INTO scores (chart_id, song_id, played_at, score, rate, max_combo, lamp, judgement_mode, breaks, detail, has_replay) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    record["chartId"],
                    record["songId"],
                    time.time(),
                    int(record["score"]),
                    float(record["rate"]),
                    int(record["maxCombo"]),
                    record["lamp"],
                    record.get("judgementMode", "NORMAL"),
                    int(record.get("breaks", 0)),
                    json.dumps(record.get("detail", {})),
                    int(replay is not None),
                ),
            )
            self._db.commit()
            score_id = int(cur.lastrowid)
        if replay is not None:
            self.replay_path(score_id).write_text(json.dumps(replay, separators=(",", ":")), encoding="utf-8")
        return score_id

    def best_scores(self, song_id: str) -> list[dict[str, Any]]:
        """A song's records, each with its bests under every judgement mode played (byMode)."""
        return self._best_by_song(song_id, by_mode=True).get(song_id, [])

    def _chart_system(self, chart_id: str) -> str:
        """The difficulty system of a chart saved before the column existed, read from its file
        once and stored."""
        try:
            chart = self.load_chart(chart_id)
        except (OSError, ValueError):
            chart = None
        system = ((chart or {}).get("meta") or {}).get("difficultySystem") or GRG_SYSTEM
        with self._lock:
            self._db.execute("UPDATE charts SET system = ? WHERE id = ?", (system, chart_id))
            self._db.commit()
        return system

    def _best_by_song(self, song_id: str | None = None, by_mode: bool = False) -> dict[str, list[dict[str, Any]]]:
        """The record of every chart played: its best play (highest base score) with its replay,
        the best lamp and MAX COMBO, the fewest BREAK of the plays that reached the end (None:
        none did), the best EX-SCORE and grade-weighted score of the plays under those score
        rules (None: none), plays and the last one; for a generated chart the generator that
        made it and whether it is the default pattern of its tier (no target level). With
        by_mode, the same bests of the plays under each judgement mode too (byMode), which a play
        is compared with (HARD and MAX JUDGEMENT score lower; the library's list leaves them out).
        The plays of a chart of a key mode the game no longer has are no record (they stay in the database)."""
        key_mode_ids = key_modes()
        query = (
            "SELECT s.*, c.key_mode, c.difficulty, c.level, c.seed, c.kind, c.name, c.system, c.source_level, c.generator_version, g.audio_hash"
            " FROM scores s JOIN charts c ON c.id = s.chart_id JOIN songs g ON g.id = s.song_id"
            + (" WHERE s.song_id = ?" if song_id else "")
        )
        with self._lock:
            rows = self._db.execute(query, (song_id,) if song_id else ()).fetchall()
        best: dict[str, dict[str, Any]] = {}
        for r in rows:
            cur = best.get(r["chart_id"])
            if cur is None:
                if r["key_mode"] not in key_mode_ids:
                    continue
                if (r["system"] or self._chart_system(r["chart_id"])) not in RECORD_SYSTEMS.get(r["kind"], (GRG_SYSTEM,)):
                    continue
                best[r["chart_id"]] = cur = {
                    "chartId": r["chart_id"],
                    "songId": r["song_id"],
                    "keyMode": r["key_mode"],
                    "difficulty": r["difficulty"] if r["kind"] == "generated" else saved_chart_tier(r["difficulty"], r["level"]),
                    "level": r["level"],
                    "seed": r["seed"],
                    "kind": r["kind"],
                    "name": r["name"],
                    "sourceLevel": r["source_level"],
                    "generatorVersion": r["generator_version"] if r["kind"] == "generated" else None,
                    "defaultSeed": r["kind"] == "generated" and r["seed"] == default_seed(r["audio_hash"], r["key_mode"], r["difficulty"], None),
                    **_bests_from(r),
                }
            detail = _detail(r["detail"])
            _add_play(cur, r, detail)
            if by_mode:
                modes = cur.setdefault("byMode", {})
                mode = modes.get(r["judgement_mode"])
                if mode is None:
                    modes[r["judgement_mode"]] = mode = _bests_from(r)
                _add_play(mode, r, detail)
                _add_progress(mode, r, detail)
        out: dict[str, list[dict[str, Any]]] = {}
        for rec in best.values():
            out.setdefault(rec["songId"], []).append(rec)
        return out


def _bests_from(r: sqlite3.Row) -> dict[str, Any]:
    """The bests of some plays of a chart, starting from one of them (_add_play adds each)."""
    return {
        "score": r["score"],
        "rate": r["rate"],
        "maxCombo": r["max_combo"],
        "lamp": r["lamp"],
        "minBreaks": None,
        "exScore": None,
        "weightedScore": None,
        "plays": 0,
        "bestScoreId": r["id"],
        "hasReplay": bool(r["has_replay"]),
        "lastPlayedAt": r["played_at"],
    }


def _add_play(bests: dict[str, Any], r: sqlite3.Row, detail: dict[str, Any]) -> None:
    """Counts a play into some bests: the best play by base score (with its replay), the best
    lamp and MAX COMBO, the fewest BREAK, the best EX-SCORE and weighted score under their rules.
    A run that failed partway (a gauge that stops it) is no fewest BREAK: the notes it never
    reached are no BREAK of its own, so it would stand under every later clear."""
    bests["plays"] += 1
    bests["lastPlayedAt"] = max(bests["lastPlayedAt"], r["played_at"])
    bests["maxCombo"] = max(bests["maxCombo"], r["max_combo"])
    if detail.get("failedAtMs") is None:
        least = bests["minBreaks"]
        bests["minBreaks"] = r["breaks"] if least is None else min(least, r["breaks"])
    if r["score"] > bests["score"]:
        bests.update(score=r["score"], rate=r["rate"], bestScoreId=r["id"], hasReplay=bool(r["has_replay"]))
    if lamp_rank(r["lamp"]) > lamp_rank(bests["lamp"]):
        bests["lamp"] = r["lamp"]
    for rule, key in (("EXSCORE", "exScore"), ("GRADE", "weightedScore")):
        value = detail.get(key)
        if detail.get("ruleset") == rule and isinstance(value, (int, float)):
            bests[key] = max(bests[key] if bests[key] is not None else 0, int(round(value)))


def _add_progress(mode: dict[str, Any], row: sqlite3.Row, detail: dict[str, Any]) -> None:
    """Compare with the score leader, but remember a clean section even on a lower score."""
    progress = mode.setdefault("progress", {"tracked": 0, "sectionMin": {}})
    sections = detail.get("sectionBreaks")
    if isinstance(sections, dict) and all(type(n) is int and n >= 0 for n in sections.values()):
        progress["tracked"] += 1
        minima = progress["sectionMin"]
        for key, n in sections.items():
            minima[key] = min(minima.get(key, n), n)
    else:
        sections = None
    if mode["bestScoreId"] == row["id"]:
        progress.update(bestBreaks=row["breaks"], bestFailedAtMs=detail.get("failedAtMs"))
        if sections is None:
            progress.pop("bestSections", None)
        else:
            progress["bestSections"] = sections


def _detail(text: str | None) -> dict[str, Any]:
    try:
        detail = json.loads(text or "{}")
    except ValueError:
        return {}
    return detail if isinstance(detail, dict) else {}
