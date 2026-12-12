"""Guards the asset tools, the server and the client against a cloud project or a key written into the code.

Every Gemini / Vertex AI request takes where it goes and its key from the environment (GOOGLE_CLOUD_PROJECT,
GOOGLE_CLOUD_LOCATION, GRG_IMAGE_ENDPOINT, GOOGLE_API_KEY / GEMINI_API_KEY): an address with its project written
in, or anything shaped like a Google API key, fails here. The image tools' `endpoint()` is checked to route by
the environment as scripts/assets/make_backdrops.py does.
"""

from __future__ import annotations

import ast
import os
import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCANNED = ("scripts", "design-mockups/tools", "server/rhythm_server", "client/src", "client/e2e")
SUFFIXES = {".py", ".ts", ".tsx", ".js", ".mjs", ".ps1", ".sh"}
SKIPPED_DIRS = {"node_modules", "__pycache__", ".venv"}
# a Vertex AI address with its project written in ({project} and the like are placeholders, fine)
LITERAL_PROJECT = re.compile(r"projects/(?!\{)[A-Za-z0-9_-]+/locations/")
GOOGLE_KEY = re.compile(r"AIza[0-9A-Za-z_-]{30,}")


def _sources() -> list[Path]:
    found: list[Path] = []
    for top in SCANNED:
        base = REPO_ROOT / top
        if not base.is_dir():
            continue
        for path in base.rglob("*"):
            if path.is_file() and path.suffix in SUFFIXES and not SKIPPED_DIRS.intersection(path.parts):
                found.append(path)
    return found


def test_no_source_writes_in_a_cloud_project_or_a_google_key():
    sources = _sources()
    assert len(sources) > 50, "the scan found too few files: has the layout moved?"
    offenders: list[str] = []
    for path in sources:
        text = path.read_text(encoding="utf-8", errors="replace")
        for pattern, what in ((LITERAL_PROJECT, "a literal project in a Vertex AI address"), (GOOGLE_KEY, "a Google API key")):
            for match in pattern.finditer(text):
                line = text.count("\n", 0, match.start()) + 1
                offenders.append(f"{path.relative_to(REPO_ROOT).as_posix()}:{line}: {what}")
    assert not offenders, "\n".join(offenders)


IMAGE_TOOLS = (
    "scripts/assets/make_backdrops.py",
    "scripts/assets/make_vfx_textures.py",
    "scripts/assets/make_emblems.py",
    "scripts/assets/make_end_fx.py",
    "scripts/assets/make_skin_fx.py",
    "scripts/assets/make_sky_pictures.py",
    "scripts/assets/deck_panels/generate.py",
    "scripts/assets/stage_cutout/cutout.py",
    "design-mockups/tools/make_covers.py",
    "design-mockups/tools/make_gear_concepts.py",
    "design-mockups/tools/make_gear_round2.py",
)


def _endpoint_of(path: Path):
    """The tool's `endpoint()` with only the constants it reads (importing a tool would run it, or need POSIX)."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    names = {"GEMINI_URL", "VERTEX_URL"}
    keep = [
        node
        for node in tree.body
        if (isinstance(node, ast.FunctionDef) and node.name == "endpoint")
        or (isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in names for t in node.targets))
    ]
    namespace: dict[str, object] = {"os": os}
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(path), "exec"), namespace)
    endpoint = namespace.get("endpoint")
    assert callable(endpoint), f"{path.name} has no endpoint()"
    return endpoint


@pytest.mark.parametrize("tool", IMAGE_TOOLS)
def test_image_tool_routes_by_the_environment(tool: str):
    endpoint = _endpoint_of(REPO_ROOT / tool)
    assert endpoint("m-1", {}) == "https://generativelanguage.googleapis.com/v1beta/models/m-1:generateContent"
    vertex = endpoint("m-1", {"GOOGLE_CLOUD_PROJECT": "p-test"})
    assert vertex == "https://aiplatform.googleapis.com/v1/projects/p-test/locations/global/publishers/google/models/m-1:generateContent"
    assert "/locations/us-central1/" in endpoint("m-1", {"GOOGLE_CLOUD_PROJECT": "p-test", "GOOGLE_CLOUD_LOCATION": "us-central1"})
    assert endpoint("m-1", {"GRG_IMAGE_ENDPOINT": "https://proxy.test/{model}", "GOOGLE_CLOUD_PROJECT": "p-test"}) == "https://proxy.test/m-1"
