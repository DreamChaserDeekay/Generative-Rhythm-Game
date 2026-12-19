"""Makes the dataset a Mapperatorinator LoRA is trained on: the osu!mania charts of one or more key counts,
in the "mmrs" form its training reads (docs/MAPPER_LORA.md).

    <out>/metadata.parquet                 a row per chart
    <out>/data/<set>/audio.wav             the song (mono, 16 bit)
    <out>/data/<set>/<beatmap id>.osu      its charts of that key count

From the Hugging Face dataset the model was trained on (project-riz/osu-beatmaps: 74 tar files of
about 1 GB; every one has to be read through, but only the songs with a chart of the key count are
kept, a few GB):

    python make_dataset.py --keys 8 --out D:\\grg-lora\\8K

or from folders of your own, each holding a song and its .osu files (an osu! Songs folder):

    python make_dataset.py --keys 6 --out D:\\grg-lora\\6K --local "C:\\osu!\\Songs"

--keys 4,5,6,8 reads each input once and writes <out>/4K, <out>/5K, etc. A single key
keeps the original layout. --max-disk-gb limits total output bytes (decimal GB, including
existing files and temporary writes) and reserves at least 12 GiB free on the volume.

Stopped part way, the same command goes on from the last finished tar file. Runs in
Mapperatorinator's Python (the app's runtime folder) with soundfile and av added; nothing here loads the
model. What it downloads keeps the dataset's own terms (its card: "provided for research purposes
only"); nothing of it belongs in a public repository.

--min-column-share 0.5 leaves out charts whose emptiest column has less than half an even share of
the notes (8-key charts written as 7 keys and a scratch column), --statuses the ranked statuses kept
(1 ranked, 2 approved, 4 loved), --shards a part of the tar files (0-73), --osu-only no audio (to
count and measure the charts only).
"""

from __future__ import annotations

import argparse
import io
import json
import math
import shutil
import re
import sys
import tarfile
import urllib.request
from collections import Counter
from datetime import datetime
from pathlib import Path

REPO = "https://huggingface.co/datasets/project-riz/osu-beatmaps/resolve/main/compressed/data-{:06d}.tar"
SHARDS = 74
SPEEDS = (0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0)  # the clock rates of the StarRating column
AUDIO_TYPES = (".opus", ".mp3", ".ogg", ".wav", ".flac")
UNREAD: list[int] = []  # the songs whose audio no decoder read (left out)


def key_counts(value: str) -> tuple[int, ...]:
    keys = tuple(int(x) for x in value.split(","))
    if len(set(keys)) != len(keys) or not all(1 <= key <= 18 for key in keys):
        raise argparse.ArgumentTypeError("Expected unique key counts from 1 to 18")
    return keys


class DiskLimit(RuntimeError):
    pass


class Output:
    """Account across all keys. A part is a resume marker only after its atomic rename."""

    def __init__(self, root: Path, limit: float | None):
        self.limit = int(limit * 1_000_000_000) if limit is not None else None
        self.used = sum(p.stat().st_size for p in root.rglob("*") if p.is_file()) if limit else 0
        self.check(root, 0)

    def check(self, folder: Path, size: int):
        if self.limit is not None:
            if self.used + size > self.limit or shutil.disk_usage(folder).free - size < 12 * 2**30:
                raise DiskLimit("Disk budget exhausted. The current shard can be resumed with a larger budget.")

    def write(self, path: Path, data: bytes):
        path.parent.mkdir(parents=True, exist_ok=True)
        old = path.stat().st_size if path.exists() else 0
        if old == len(data) and path.is_file() and path.read_bytes() == data:
            return
        self.check(path.parent, len(data))
        temp = path.with_suffix(path.suffix + ".part")
        with temp.open("wb") as f:
            f.write(data)
        temp.replace(path)
        self.used += len(data) - old


def osu_info(text: str) -> dict:
    """What a .osu file says of itself: mode, key count, ids, and the notes' share by column."""
    def field(name: str, default: str = "") -> str:
        m = re.search(rf"^{name}\s*:(.*)$", text, re.M)
        return m.group(1).strip() if m else default

    keys = int(round(float(field("CircleSize", "0") or 0)))
    cols: Counter[int] = Counter()
    body = text.split("[HitObjects]", 1)[1] if "[HitObjects]" in text else ""
    for line in body.splitlines():
        f = line.split(",")
        if len(f) >= 4 and keys:
            try:
                cols[min(keys - 1, max(0, int(float(f[0]) * keys / 512)))] += 1
            except ValueError:
                pass
    notes = sum(cols.values())
    return {
        "mode": int(field("Mode", "0") or 0), "keys": keys, "notes": notes, "special": field("SpecialStyle", "0") == "1",
        "beatmap_id": int(field("BeatmapID", "0") or 0), "beatmapset_id": int(field("BeatmapSetID", "0") or 0),
        "audio": field("AudioFilename"), "title": field("Title"), "version": field("Version"),
        "min_share": min((cols.get(c, 0) / notes * keys for c in range(keys)), default=0.0) if notes else 0.0,
    }


def stars(text: str) -> list[float]:
    import rosu_pp_py as rosu

    beatmap = rosu.Beatmap(content=text)
    out = []
    for speed in SPEEDS:
        difficulty = rosu.Difficulty()
        difficulty.set_clock_rate(clock_rate=speed)
        out.append(round(float(difficulty.calculate(beatmap).stars), 2))
    return out


def decode(data: bytes) -> tuple["np.ndarray", int]:
    """A song's samples as mono floats and their rate: by soundfile, and by PyAV (ffmpeg) for the
    files soundfile calls malformed (some of the dataset's opus files)."""
    import soundfile as sf

    try:
        pcm, rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
        return pcm.mean(axis=1), rate
    except Exception as first:  # noqa: BLE001
        try:
            import av
            import numpy as np
        except ImportError:
            raise first from None
        with av.open(io.BytesIO(data)) as container:
            stream = container.streams.audio[0]
            rate = int(stream.rate)
            resampler = av.AudioResampler(format="flt", layout="mono", rate=rate)
            chunks = [out.to_ndarray().reshape(-1) for frame in container.decode(stream) for out in resampler.resample(frame)]
            chunks += [out.to_ndarray().reshape(-1) for out in resampler.resample(None)]
        return np.concatenate(chunks).astype("float32"), rate


def wav_bytes(data: bytes) -> bytes:
    """Decode once per set, including sets kept at more than one key count."""
    import soundfile as sf

    pcm, rate = decode(data)
    buf = io.BytesIO()
    sf.write(buf, pcm, rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def keep(info: dict, a: argparse.Namespace) -> bool:
    return info["mode"] == 3 and info["keys"] in a.keys and info["notes"] >= a.min_notes and info["min_share"] >= a.min_column_share


def add_set(a: argparse.Namespace, set_id: int, audio: bytes | None, charts: list[tuple[dict, str, dict]]) -> list[dict]:
    """One song's folder and its metadata rows; `charts`: (osu_info, .osu text, more columns)."""
    wav = None
    if audio is not None:
        try:
            wav = wav_bytes(audio)
        except Exception as e:  # noqa: BLE001  (an audio file soundfile cannot read: the song is left out)
            print(f"  set {set_id}: audio not read ({e})", file=sys.stderr)
            UNREAD.append(set_id)
            return []
    rows = []
    written = set()
    for info, text, more in charts:
        try:
            rating = stars(text)
        except Exception as e:  # noqa: BLE001
            print(f"  beatmap {info['beatmap_id']}: no star rating ({e})", file=sys.stderr)
            continue
        folder = a.folders[info["keys"]] / "data" / str(set_id)
        if wav is not None and folder not in written:
            a.output.write(folder / "audio.wav", wav)
            written.add(folder)
        a.output.write(folder / f"{info['beatmap_id']}.osu", text.encode("utf-8"))
        rows.append({
            "BeatmapSetId": set_id, "Id": info["beatmap_id"], "BeatmapSetFolder": str(set_id), "BeatmapFile": f"{info['beatmap_id']}.osu",
            "AudioFile": "audio.wav", "ModeInt": 3, "KeyCount": info["keys"], "StarRating": rating, "DifficultyRating": rating[2],
            "Ranked": 1, "RankedDate": "2020-01-01 00:00:00", "SubmittedDate": "2020-01-01 00:00:00", "UserId": 0,
            "Title": info["title"], "Version": info["version"], "Notes": info["notes"], "MinColumnShare": round(info["min_share"], 3),
            "SpecialStyle": info["special"], **more,
        })
    return rows


def from_shard(a: argparse.Namespace, index: int) -> list[dict]:
    """The wanted charts of one tar file of the Hugging Face dataset, read as it downloads."""
    rows: list[dict] = []
    audio: dict[str, bytes] = {}  # songs whose json has not come yet (the last few)
    wanted: dict[str, list] = {}  # picked charts whose song has not come yet
    nothing: set[str] = set()  # samples with no chart to keep

    def done(key: str) -> None:
        song, picked = audio.pop(key, None), wanted.pop(key)
        for set_id in sorted({info["beatmapset_id"] for info, _, _ in picked}):
            rows.extend(add_set(a, set_id, song, [c for c in picked if c[0]["beatmapset_id"] == set_id]))

    request = urllib.request.Request(REPO.format(index), headers={"User-Agent": "make_dataset.py"})
    with urllib.request.urlopen(request, timeout=120) as resp, tarfile.open(fileobj=resp, mode="r|") as tar:
        for member in tar:
            if not member.isfile():
                continue
            key, _, ext = member.name.rpartition(".")
            if ext == "json":
                picked = []
                for b in json.loads(tar.extractfile(member).read())["beatmaps"]:
                    if int(b.get("mode", 0)) != 3 or int(round(float(b.get("diff_size") or 0))) not in a.keys or int(b.get("approved", 1)) not in a.statuses:
                        continue
                    info = osu_info(b["content"])
                    info.update(beatmap_id=int(b["beatmap_id"]), beatmapset_id=int(b["beatmapset_id"]))
                    if keep(info, a):
                        picked.append((info, b["content"], {
                            "Ranked": int(b["approved"]), "RankedDate": b.get("approved_date") or b.get("submit_date"),
                            "SubmittedDate": b.get("submit_date"), "UserId": int(b.get("creator_id") or 0),
                        }))
                if not picked:
                    nothing.add(key)
                    audio.pop(key, None)
                    continue
                wanted[key] = picked
                if a.osu_only or key in audio:
                    done(key)
            elif "." + ext in AUDIO_TYPES and not a.osu_only and key not in nothing:
                audio[key] = tar.extractfile(member).read()
                if key in wanted:
                    done(key)
                while len(audio) > 3:  # its json came long ago or never will
                    del audio[next(iter(audio))]
    if wanted:
        # charts whose song never came in this tar file: left out, as before (a whole run is not lost to one)
        print(f"  tar {index}: no audio for {len(wanted)} picked samples, left out", file=sys.stderr)
    return rows


def from_local(a: argparse.Namespace) -> list[dict]:
    """Folders of a song and its .osu files (an osu! Songs folder): the charts of the key count."""
    rows: list[dict] = []
    for n, folder in enumerate(sorted(p for p in a.local.iterdir() if p.is_dir())):
        picked = []
        for osu in sorted(folder.glob("*.osu")):
            text = osu.read_text(encoding="utf-8-sig", errors="replace")
            info = osu_info(text)
            if keep(info, a):
                info["beatmap_id"] = info["beatmap_id"] or 900_000_000 + len(rows) + len(picked) + n * 100
                picked.append((info, text, {}))
        if not picked:
            continue
        song = folder / picked[0][0]["audio"]
        if not a.osu_only and not song.is_file():
            print(f"  {folder.name}: no audio file {picked[0][0]['audio']}", file=sys.stderr)
            continue
        set_id = picked[0][0]["beatmapset_id"] if picked[0][0]["beatmapset_id"] > 0 else 900_000_000 + n
        rows += add_set(a, set_id, None if a.osu_only else song.read_bytes(), picked)
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--keys", type=key_counts, required=True, help="Single key count or comma-separated list")
    ap.add_argument("--max-disk-gb", type=float, help="Output budget in decimal GB, reserve 12 GiB free")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--local", type=Path)
    ap.add_argument("--shards", default=f"0-{SHARDS - 1}")
    ap.add_argument("--statuses", type=int, nargs="+", default=[1, 2, 4])
    ap.add_argument("--min-column-share", type=float, default=0.0)
    ap.add_argument("--min-notes", type=int, default=50)
    ap.add_argument("--osu-only", action="store_true")
    a = ap.parse_args()
    if a.max_disk_gb is not None and (not math.isfinite(a.max_disk_gb) or a.max_disk_gb <= 0):
        ap.error("--max-disk-gb must be finite and positive")
    a.out.mkdir(parents=True, exist_ok=True)
    a.folders = {k: a.out / f"{k}K" if len(a.keys) > 1 else a.out for k in a.keys}
    try:
        a.output = Output(a.out, a.max_disk_gb)
        if a.local:
            jobs = [("local", None)]
        else:
            first, _, last = a.shards.partition("-")
            jobs = [(f"shard-{i:03d}", i) for i in range(int(first), int(last or first) + 1)]
        for name, index in jobs:
            paths = {k: folder / "parts" / f"{name}.json" for k, folder in a.folders.items()}
            missing = [k for k, path in paths.items() if a.local or not path.exists()]
            if not missing:
                continue
            pending = argparse.Namespace(**{**vars(a), "keys": missing})
            rows = from_local(pending) if index is None else from_shard(pending, index)
            for k in missing:
                selected = [r for r in rows if r["KeyCount"] == k]
                a.output.write(paths[k], json.dumps(selected).encode("utf-8"))
                print(f"{name} {k}K: {len(selected)} charts", flush=True)
        if not sum(metadata(folder, k, a.output) for k, folder in a.folders.items()):
            sys.exit("no chart of the requested key counts was found")
    except DiskLimit as exc:
        sys.exit(str(exc))


def metadata(folder: Path, key: int, output: Output) -> int:
    import pandas as pd

    rows = [r for part in sorted((folder / "parts").glob("*.json")) for r in json.loads(part.read_text(encoding="utf-8"))]
    if not rows:
        print(f"{key}K: no charts")
        return 0
    if any(r["KeyCount"] != key for r in rows):
        raise ValueError(f"Different key count in {folder}. Use a fresh output directory.")
    df = pd.DataFrame(rows).drop_duplicates("Id")
    for column in ("RankedDate", "SubmittedDate"):
        df[column] = pd.to_datetime(df[column], errors="coerce").fillna(datetime(2020, 1, 1))
    output.write(folder / "metadata.parquet", df.to_parquet(index=False))
    sets = df["BeatmapSetId"].nunique()
    print(json.dumps({"charts": len(df), "songs": sets, "keys": key, "medianStars": round(float(df["DifficultyRating"].median()), 2),
                      "specialStyle": int(df["SpecialStyle"].sum()), "audioNotRead": len(UNREAD), "out": str(folder)}))
    print(f"train with: train_dataset_end={sets}")
    return len(df)


if __name__ == "__main__":
    main()
