"""Makes the stage's house pictures with the image model: the pictures the play's backdrop (client/src/stage/backdrop.ts)
is made of for a song that has no jacket. The backdrop mirrors, tiles and bends its picture and turns its colours by the
song, so each is an abstract picture with no subject: light, gas, liquid, glass. What comes back is kept in
assets-src/backdrops/_tries/ (not in the repository) with a record of its prompt; the one picked is stored as
assets-src/backdrops/<name>.jpg and built into the game's pictures by build_backdrops.py.

    GOOGLE_API_KEY=... python scripts/assets/make_backdrops.py make <name> [...]     # e.g. make bokeh aurora
    python scripts/assets/make_backdrops.py pick <name> <try number>
    python scripts/assets/make_backdrops.py names

The key is GOOGLE_API_KEY (or GEMINI_API_KEY). Where the request goes is the environment's, never this file's:
the Gemini API as it comes; Vertex AI with GOOGLE_CLOUD_PROJECT set (that project's number or id; its place is
GOOGLE_CLOUD_LOCATION, "global" as it comes); or GRG_IMAGE_ENDPOINT, a whole address with {model} in it.

Nothing is sent with the prompts: no picture, no logo, no name of a game, a company or an artist; everything is described
in words. Each try costs money: it runs only for the names given. Needs Pillow for `pick`.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "assets-src" / "backdrops"
TRIES = OUT / "_tries"
#: the image model (GRG_IMAGE_MODEL: another one)
MODEL = os.environ.get("GRG_IMAGE_MODEL", "gemini-nano-banana-3")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
VERTEX_URL = "https://aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent"
ASPECT = "1:1"
SIZE = "1K"
#: the picked pictures are stored with their side this long, as JPEG to keep the repository small
STORED = 1024
#: how many requests run at once (the model's quota is by the minute)
AT_ONCE = 4

# What every picture is, whatever it shows.
COMMON = """A square abstract picture, used as a texture behind a rhythm game's play field. The game mirrors it, tiles it, bends it into a tunnel and turns its colours, so it must work as a texture:
- no subject and no single centre of attention: detail of the same richness everywhere, right up to all four edges;
- shapes at several scales at once: a few large ones, many middle-sized ones, a great many fine ones;
- about half of the picture dark (near black), the rest glowing with rich, saturated colour; strong contrast between neighbours;
- crisp and finely detailed, like a photograph taken with a very good lens; no blur over the whole picture, no noise, no film grain.
No text, no letters, no numbers, no symbols, no logo, no watermark, no signature, no frame, no border, no vignette. No people, no faces, no hands, no animals, no buildings, no vehicles, no instruments, no recognizable objects of any kind, no horizon, no ground.

What it shows: """

# name: what it shows
PICTURES: dict[str, str] = {
    "bokeh": "points of light at night far out of focus. Hundreds of glowing discs of light of many sizes: a few very large, faint and translucent ones overlapping one another, many middle-sized ones with a slightly brighter rim, and a great many small sharp bright ones, scattered over the whole picture with no pattern; thin short streaks of light here and there between them. Colours: hot magenta, electric cyan and a little warm amber, on a deep navy black.",
    "aurora": "curtains of aurora light. Several luminous ribbons fold and flow across the whole picture in long, crossing S-curves, from every edge to every edge; inside each ribbon, fine parallel rays stand close together like the threads of a curtain; between the ribbons, a dark sky with a great many small sharp stars. Colours: emerald green, teal and violet, on a near-black blue.",
    "liquid": "iridescent liquid seen from straight above. Thick, glossy, marbled swirls of liquid metal and oil-film colour: tight curls, wide slow bends, thin veins drawn out long, small round cells where two colours meet; sharp bright highlights run along the folds, and the hollows between them fall to near black. Colours: holographic pink, turquoise, deep blue and gold.",
    "crystal": "the inside of a cut gemstone seen very close. Hundreds of flat, sharp-edged facets of many sizes at many angles, each catching the light differently: some bright, some deep and dark; thin bright lines along their edges, tiny star-like sparkles at some corners, and narrow rainbow-coloured refractions in a few. Colours: sapphire blue, violet and icy white with small prismatic glints, the deep facets near black.",
    "lasers": "beams of coloured light in thin haze. Dozens of thin, perfectly straight beams and a few wide, soft shafts of light cross one another at many different angles over the whole picture, some sharp and near, some faint and far; thin smoke drifts through them and shows in the light; small bright points where beams cross. Colours: red, electric blue and white, on black.",
    "nebula": "a cloud of glowing gas and dust in space. Billowing luminous clouds with dark lanes of dust winding through them, long filaments, bright knots and hollow bubbles; thousands of tiny sharp stars over all of it and a few brighter ones. Colours: orange, teal and purple, on black.",
    "ink": "coloured ink blooming in dark water. Plumes and curling tendrils of dense pigment unfold in every direction over the whole picture: mushroom-like blooms, thin threads trailing off them, fine feathery edges, soft veils where the ink has thinned; some plumes are lit from behind and glow. Colours: crimson, indigo and gold, in near-black water.",
    "neon": "trails of neon light. Many glowing lines of light drawn in smooth loops, wide arcs, tight zigzags and bundles of parallel bands that cross one another over the whole picture, from every edge to every edge; each line has a thin white-hot core and a soft coloured glow round it; some are thick and near, many thin and far. Colours: cyan, magenta and yellow, on black.",
}


def endpoint(model: str, env: dict[str, str] | None = None) -> str:
    """Where a request for `model` goes, by the environment (see the file's head)."""
    env = os.environ if env is None else env
    if env.get("GRG_IMAGE_ENDPOINT"):
        return env["GRG_IMAGE_ENDPOINT"].format(model=model)
    project = env.get("GOOGLE_CLOUD_PROJECT")
    if project:
        return VERTEX_URL.format(project=project, location=env.get("GOOGLE_CLOUD_LOCATION") or "global", model=model)
    return GEMINI_URL.format(model=model)


def api_key(env: dict[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    key = env.get("GOOGLE_API_KEY") or env.get("GEMINI_API_KEY")
    if not key:
        raise SystemExit("GOOGLE_API_KEY (or GEMINI_API_KEY) is not set: nothing was made")
    return key


def generate(prompt: str, model: str) -> tuple[bytes, dict]:
    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"responseModalities": ["IMAGE"], "imageConfig": {"aspectRatio": ASPECT, "imageSize": SIZE}, "thinkingConfig": {"thinkingLevel": "MEDIUM"}},
    }
    req = urllib.request.Request(endpoint(model), data=json.dumps(body).encode(), method="POST")
    req.add_header("x-goog-api-key", api_key())
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            out = json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{e.code}: {e.read().decode(errors='replace')[:300]}") from None
    for cand in out.get("candidates", []):
        for part in cand.get("content", {}).get("parts", []):
            if "inlineData" in part:
                return base64.b64decode(part["inlineData"]["data"]), out.get("usageMetadata", {})
    raise RuntimeError("no image in the answer: " + json.dumps(out)[:300])


def load(path: Path) -> dict:
    return json.loads(path.read_text()) if path.exists() else {}


def make(names: list[str]) -> None:
    api_key()  # (said before anything is asked for, once, not as every picture failing)
    TRIES.mkdir(parents=True, exist_ok=True)
    record_file = TRIES / "record.json"
    record = load(record_file)
    jobs = []
    for name in names:
        n = 1 + sum(1 for k in record if k.rsplit("-", 1)[0] == name) + sum(1 for j in jobs if j[0] == name)
        jobs.append((name, n, COMMON + PICTURES[name]))

    def run(job: tuple[str, int, str]) -> tuple[str, int, str, bytes | None, dict | str]:
        name, n, prompt = job
        try:
            png, usage = generate(prompt, MODEL)
            return name, n, prompt, png, usage
        except Exception as e:  # one picture failing does not stop the others
            return name, n, prompt, None, str(e)[:400]

    with ThreadPoolExecutor(AT_ONCE) as pool:
        for name, n, prompt, png, usage in pool.map(run, jobs):
            if png is None:
                print("failed:", name, usage)
                continue
            key = f"{name}-{n}"
            (TRIES / f"{key}.png").write_bytes(png)
            record[key] = {"model": MODEL, "aspect": ASPECT, "size": SIZE, "prompt": prompt, "made": time.strftime("%Y-%m-%d %H:%M:%S %z"), "bytes": len(png), "sha256": hashlib.sha256(png).hexdigest(), "usage": usage}
            record_file.write_text(json.dumps(record, ensure_ascii=False, indent=1))
            print("made:", key, len(png), usage.get("totalTokenCount") if isinstance(usage, dict) else "")


def pick(name: str, n: int) -> None:
    from PIL import Image

    record = load(TRIES / "record.json")
    key = f"{name}-{n}"
    entry = record[key]
    picture = Image.open(TRIES / f"{key}.png").convert("RGB")
    if max(picture.size) > STORED:
        scale = STORED / max(picture.size)
        picture = picture.resize((round(picture.width * scale), round(picture.height * scale)), Image.LANCZOS)
    picture.save(OUT / f"{name}.jpg", "JPEG", quality=92, subsampling=0)
    picks_file = OUT / "picks.json"
    picks = load(picks_file)
    picks[name] = {"try": n, "tries": sum(1 for k in record if k.rsplit("-", 1)[0] == name), **entry}
    picks_file.write_text(json.dumps(picks, ensure_ascii=False, indent=1) + "\n")
    print("picked:", key, "->", OUT / f"{name}.jpg", picture.size)


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "make":
        make(sys.argv[2:])
    elif len(sys.argv) == 4 and sys.argv[1] == "pick":
        pick(sys.argv[2], int(sys.argv[3]))
    elif len(sys.argv) == 2 and sys.argv[1] == "names":
        print(" ".join(PICTURES))
    else:
        print(__doc__)


if __name__ == "__main__":
    main()
