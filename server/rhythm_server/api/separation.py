"""Optional, local six-track keysounds. Chart requests have priority.

The four-stem cache, analysis, charts and scores are immutable here. Publish
only a complete set, and keep serving the original audio while it is built.
"""

from __future__ import annotations

import json
import logging
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import numpy as np

from ..analysis import clean_stems
from ..analysis.backends import installed, ml_config, ml_enabled, roformer_backend
from ..config import SAMPLE_RATE
from ..mapper import Mapper
from ..mapper.runtime import NO_WINDOW, Runtime
from .library import Library

log = logging.getLogger(__name__)
VERSION = "bs-sw-stereo-1"


class Cancelled(Exception):
    pass


class DeviceMemoryError(RuntimeError):
    pass


class _ZipBuffer:
    """Unseekable output. zipfile emits a descriptor after each FLAC file."""

    def __init__(self):
        self.data = bytearray()

    def write(self, block: bytes) -> int:
        self.data.extend(block)
        return len(block)

    def flush(self) -> None:
        pass

    def take(self) -> bytes:
        block = bytes(self.data)
        self.data.clear()
        return block


class Worker:
    """One model load for all windows, without linking torch into the server."""

    def __init__(self, runtime: Runtime, device: str, path: Path, options: dict, local: bool = False):
        script = Path(roformer_backend.__file__).with_name("stem_worker.py")
        python = sys.executable if local else str(runtime.venv_python)
        self.errors = tempfile.TemporaryFile()
        try:
            self.proc = subprocess.Popen(
                [python, "-s", str(script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=self.errors, cwd=script.parent, env=runtime.env(), creationflags=NO_WINDOW,
            )
        except Exception:
            self.errors.close()
            raise
        self.header = json.dumps({"device": device, "path": str(path.resolve()), "model": options["model"]}).encode() + b"\n"

    def predict(self, part: np.ndarray) -> np.ndarray:
        inp, out = self.proc.stdin, self.proc.stdout
        assert inp is not None and out is not None
        data = np.ascontiguousarray(part, dtype=np.float32)
        estimates = np.empty((len(clean_stems.TRACKS), len(part), 2), dtype=np.float32)
        try:
            inp.write(self.header + struct.pack("<I", len(part)))
            self.header = b""
            inp.write(memoryview(data).cast("B"))
            inp.flush()
            if out.readinto(estimates) == estimates.nbytes:
                return estimates
        except (BrokenPipeError, OSError):
            pass
        self.errors.seek(0)
        detail = self.errors.read().decode("utf-8", errors="replace")[-1500:]
        log.error("Stem worker stopped: %s", detail)
        if "out of memory" in detail.lower():
            raise DeviceMemoryError("분리할 메모리가 부족합니다. 다른 GPU 작업을 종료한 뒤 다시 시도하세요.")
        raise RuntimeError("분리 작업이 중단됐습니다. 채보 생성 환경과 서버 로그를 확인하세요.")

    def interrupt(self) -> None:
        if self.proc.poll() is None:
            self.proc.kill()

    def close(self) -> None:
        self.interrupt()
        self.proc.wait()
        for stream in (self.proc.stdin, self.proc.stdout, self.errors):
            if stream:
                stream.close()


class Separation:
    def __init__(self, library: Library, mapper: Mapper):
        self.library = library
        self.mapper = mapper
        self.lock = threading.RLock()
        self.cancelled = threading.Event()
        self.active: str | None = None
        self.thread: threading.Thread | None = None
        self.worker: Worker | None = None
        self.chart_busy = False
        self.interrupted = False
        self.progress: dict[str, Any] = {}
        self.failures: dict[str, str] = {}

    def _folder(self, sid: str) -> Path:
        return self.library.song_dir(sid) / VERSION

    def _environment(self) -> tuple[str | None, bool]:
        """Installed game: prefer the chart venv. Source: also support the ML extra."""
        state = self.mapper.runtime.state()
        if state and state.get("device") in ("cuda", "cpu"):
            return state["device"], False
        if not getattr(sys, "frozen", False) and ml_enabled() and installed("roformer"):
            mode = ml_config()["models"]["roformer"].get("device", "auto")
            use_cuda = mode in ("auto", "cuda") and roformer_backend._cuda()
            return "cuda" if use_cuda else "cpu", True
        return None, False

    def track(self, sid: str, name: str) -> Path:
        if name not in clean_stems.TRACKS:
            raise FileNotFoundError(name)
        return self._folder(sid) / (name + ".flac")

    def archive(self, sid: str) -> Iterator[bytes]:
        """Stream a complete set without keeping a second copy on disk or in RAM."""
        buf = _ZipBuffer()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as bundle:
            for name in clean_stems.TRACKS:
                path = self.track(sid, name)
                with path.open("rb") as source, bundle.open(path.name, "w", force_zip64=True) as target:
                    while block := source.read(1 << 20):
                        target.write(block)
                        yield buf.take()
        yield buf.take()

    def _saved(self, song: dict) -> dict | None:
        sid = song["id"]
        try:
            meta = json.loads((self._folder(sid) / "manifest.json").read_text("utf-8"))
            if (meta["audioHash"] != song["audioHash"] or meta["names"] != list(clean_stems.TRACKS)
                    or meta["sampleRate"] != SAMPLE_RATE or meta["hopMs"] != clean_stems.HOP_MS
                    or meta["device"] not in ("cpu", "cuda") or not isinstance(meta["revision"], str)
                    or not meta["revision"].startswith(VERSION + "-")
                    or not isinstance(meta["frames"], int) or meta["frames"] <= 0
                    or not isinstance(meta["melody"], str) or set(meta["melody"]) - set("ogp")
                    or len(meta["melody"]) != (meta["frames"] + clean_stems.HOP - 1) // clean_stems.HOP
                    or meta["sha256"] != ml_config()["models"]["roformer"]["sha256"]
                    or not all(self.track(sid, k).stat().st_size == meta["sizes"][k] > 0 for k in clean_stems.TRACKS)):
                return None
            return meta
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def status(self, song: dict, routes: bool = False) -> dict:
        sid = song["id"]
        with self.lock:
            if self.active == sid:
                return {"state": "running", **self.progress}
            saved = self._saved(song)
            if saved:
                enabled = not (self._folder(sid) / "disabled").exists()
                result = {"state": "ready", "enabled": enabled, "names": saved["names"],
                          "revision": saved["revision"], "device": saved["device"]}
                if routes and enabled:
                    result.update(melody=saved["melody"], hopMs=saved["hopMs"])
                return result
            device, _ = self._environment()
            return {"state": "idle", "available": device is not None, "busy": self.active is not None,
                    "device": device, "error": self.failures.get(sid),
                    "downloadBytes": ml_config()["models"]["roformer"]["bytes"]}

    def start(self, song: dict) -> None:
        with self.lock:
            sid = song["id"]
            if self.active == sid or self._saved(song):
                return
            if self.active:
                raise ValueError("다른 곡을 분리하고 있습니다.")
            device, local = self._environment()
            if not device or song["status"] != "ready":
                raise ValueError("곡 분석과 채보 생성 환경 설치를 먼저 마쳐야 합니다.")
            self.cancelled.clear()
            self.failures.pop(sid, None)
            self.active = sid
            self.progress = {"step": "모델 확인", "fraction": 0, "device": device}
            self.thread = threading.Thread(target=self._run, args=(song, device, local), name="stem-separation", daemon=True)
            self.thread.start()

    def enable(self, song: dict, use: bool) -> None:
        with self.lock:
            if not self._saved(song):
                raise ValueError("정밀 분리된 트랙이 없습니다.")
            flag = self._folder(song["id"]) / "disabled"
            if use:
                flag.unlink(missing_ok=True)
            else:
                flag.touch()

    def cancel(self, sid: str | None = None) -> None:
        with self.lock:
            if self.active and (sid is None or self.active == sid):
                self.cancelled.set()
                self.progress["step"] = "취소 중"
                if self.worker:
                    self.worker.interrupt()

    def close(self) -> None:
        self.cancel()
        if self.thread:
            self.thread.join(timeout=3)

    def generate(self, *args: Any) -> dict:
        """The chart queue is serial. Never put a chart behind an entire separation."""
        with self.lock:
            self.chart_busy = True
            if self.worker:
                self.interrupted = True
                self.worker.interrupt()
        try:
            return self.mapper.generate(*args)
        finally:
            with self.lock:
                self.chart_busy = False

    def _report(self, step: str, fraction: float | None = None) -> None:
        with self.lock:
            if self.cancelled.is_set():
                raise Cancelled()
            self.progress["step"] = step
            if fraction is not None:
                self.progress["fraction"] = round(fraction, 4)

    def _predict(self, part: np.ndarray, model: Path, device: str, opts: dict, local: bool) -> np.ndarray:
        while True:
            with self.lock:
                if not self.chart_busy:
                    self._report("악기 분리")
                    if self.interrupted and self.worker:
                        self.worker.close()
                        self.worker = None
                    if self.worker is None:
                        self.interrupted = False
                        if device == "cuda" and self.mapper.service.loaded():
                            self.mapper.service.restart()
                        self.worker = Worker(self.mapper.runtime, device, model, opts, local)
                    worker = self.worker
                else:
                    self._report("채보 생성 후 계속")
                    worker = None
            if worker is None:
                self.cancelled.wait(0.3)
                continue
            try:
                return worker.predict(part)
            except Exception:
                with self.lock:
                    if not self.interrupted:
                        raise
                # The chart queue interrupted this window. Retry only that window.

    def _run(self, song: dict, device: str, local: bool) -> None:
        sid = song["id"]
        try:
            opts = ml_config()["models"]["roformer"]
            if tuple(opts["instruments"]) != clean_stems.TRACKS:
                raise ValueError("분리 모델의 트랙 순서를 확인하세요.")
            directory = None if local else Path(os.environ.get("GRG_MODEL_DIR") or self.mapper.runtime.root / "stems")
            model = roformer_backend.weights(
                opts, directory=directory,
                progress=lambda n: self._report("모델 다운로드", 0.1 * n / opts["bytes"]),
            )
            self._report("모델 준비", 0.1)
            self.library.wait_audio(sid)
            with tempfile.TemporaryDirectory(dir=self.library.root / "tmp", prefix="stems-") as tmp:
                folder = Path(tmp)

                def render(chunk: int) -> dict:
                    return clean_stems.render(
                        self.library.audio_path(sid), folder, lambda p: self._predict(p, model, device, opts, local),
                        chunk, lambda p: self._report("악기 분리", 0.1 + 0.89 * p),
                    )

                chunk = int(opts["chunk"])
                try:
                    result = render(chunk)
                except DeviceMemoryError:
                    # A full window may not fit on a shared GPU. Release the
                    # failed process before retrying with less context.
                    smaller = int(opts.get("dmlChunk", chunk))
                    if device != "cuda" or smaller >= chunk:
                        raise
                    with self.lock:
                        self._report("GPU 메모리 조정", 0.1)
                        if self.worker:
                            self.worker.close()
                            self.worker = None
                    chunk = smaller
                    result = render(chunk)
                result.update(audioHash=song["audioHash"], sampleRate=SAMPLE_RATE, device=device,
                              chunk=chunk,
                              revision=f"{VERSION}-{time.time_ns()}", sha256=opts["sha256"],
                              sizes={k: (folder / f"{k}.flac").stat().st_size for k in clean_stems.TRACKS})
                (folder / "manifest.json").write_text(json.dumps(result), encoding="utf-8")
                with self.lock:
                    self._report("저장", 0.995)
                    dest = self._folder(sid)
                    dest.mkdir(exist_ok=True)
                    # Readers require the manifest. A failed retry or an app exit
                    # cannot publish a partial set or overwrite the ordinary cache.
                    (dest / "manifest.json").unlink(missing_ok=True)
                    for k in clean_stems.TRACKS:
                        (folder / f"{k}.flac").replace(self.track(sid, k))
                    (dest / "disabled").unlink(missing_ok=True)
                    (folder / "manifest.json").replace(dest / "manifest.json")
        except Cancelled:
            pass
        except Exception as e:
            if not self.cancelled.is_set():
                log.exception("Separation of %s failed", sid)
                with self.lock:
                    self.failures[sid] = str(e) if isinstance(e, RuntimeError) else "분리 실패 · 네트워크와 저장 공간을 확인하세요."
        finally:
            with self.lock:
                worker, self.worker = self.worker, None
                self.active = None
            if worker:
                worker.close()
