"""Bug reports filed in the app become real TaskWeave JSON task cards.

The mechanism under test is the write: the route must allocate an id from the
dev_tasks tree (scanning both .json and legacy .md files), land the file in
``<root>/todo/<area>/bug-N-<slug>.json`` with the TaskWeave v1 JSON schema, and
carry the evidence (image link, app state, picked elements) into the card. The
id race matters too: ``next_id`` is ``max + 1``, so two reports in the same
instant collide by construction and the loser has to retry rather than overwrite.
"""

import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from app import create_app
from routes import bug_reports_ops


def _app(tmp_path):
    root = tmp_path / "dev_tasks"
    images = tmp_path / "images" / "bug-reports"
    app = create_app({"TESTING": True, "DATA_DIR": str(tmp_path / "data")})
    app.config["DEV_TASKS_ROOT"] = str(root)
    app.config["BUG_REPORT_IMAGES_DIR"] = str(images)
    return app


def _png_bytes():
    """A real 1x1 PNG - enough for the handler, which stores bytes verbatim."""
    return (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
            b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
            b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82")


def _post(client, **fields):
    data = {k: v for k, v in fields.items() if v is not None}
    return client.post("/api/bugs/report", data=data,
                       content_type="multipart/form-data")


def _load_card(tmp_path, rel_path):
    path = tmp_path / "dev_tasks" / rel_path
    assert path.exists()
    assert path.suffix == ".json"
    return path, json.loads(path.read_text(encoding="utf-8"))


def test_report_writes_a_bug_task_file(tmp_path):
    client = _app(tmp_path).test_client()
    response = _post(
        client,
        message="The map cards overlap each other at high pitch.",
        area="ui",
        title="Map cards overlap",
        context=json.dumps({
            "layoutMode": "map",
            "mapSpacingPx": 583,
            "url": "http://localhost:5000/#map",
        }),
    )

    assert response.status_code == 200
    payload = response.get_json()
    assert payload["status"] == "success"
    assert payload["id"].startswith("bug-")

    _, card = _load_card(tmp_path, payload["path"])
    assert card["schema_version"] == 1
    assert card["id"] == payload["id"]
    assert card["kind"] == "bug"
    assert card["number"] == 1
    assert card["title"] == "Map cards overlap"
    assert card["status"] == "todo"
    assert card["priority"] == "medium"
    assert card["area"] == "ui"
    assert card["goal"] == "The map cards overlap each other at high pitch."
    assert card["sections"]["what"] == "The map cards overlap each other at high pitch."
    assert card["invalidation"] is None
    assert card["links"]["urls"] == ["http://localhost:5000/#map"]
    assert isinstance(card["history"], list) and len(card["history"]) == 1

    ctx_items = [e for e in card["evidence"] if e["kind"] == "app_context"]
    assert len(ctx_items) == 1
    assert ctx_items[0]["data"]["layoutMode"] == "map"
    assert ctx_items[0]["data"]["mapSpacingPx"] == 583


def test_report_carries_the_screenshot_into_the_task(tmp_path):
    client = _app(tmp_path).test_client()
    response = client.post(
        "/api/bugs/report",
        data={"message": "cramped", "area": "ui",
              "screenshot": (io.BytesIO(_png_bytes()), "shot.png")},
        content_type="multipart/form-data",
    )

    payload = response.get_json()
    assert payload["status"] == "success"
    # The directory is overridden to a tmp path here, so there is no honest
    # /static URL to hand back - the task file still links to the stored image.
    assert payload["image"] is None

    stored = tmp_path / "images" / "bug-reports"
    files = list(stored.glob("*.png"))
    assert len(files) == 1
    assert files[0].read_bytes() == _png_bytes()

    task_path, card = _load_card(tmp_path, payload["path"])
    shots = [e for e in card["evidence"] if e["kind"] == "screenshot"]
    assert len(shots) == 1
    resolved = (task_path.parent / shots[0]["path"]).resolve()
    assert resolved.is_file() and resolved.suffix == ".png"


def test_picked_elements_are_recorded_with_selector_and_markup(tmp_path):
    client = _app(tmp_path).test_client()
    elements = [{
        "selector": "#graph-container > canvas",
        "summary": "<canvas>",
        "rect": {"x": 0, "y": 0, "width": 800, "height": 600},
        "ancestors": ["#graph-container"],
        "computed": {"display": "block"},
        "text": "Road (world 6,3)",
        "outerHTML": "<canvas width='800' height='600'></canvas>",
    }]
    response = _post(client, message="labels collide", area="ui",
                     elements=json.dumps(elements))

    payload = response.get_json()
    _, card = _load_card(tmp_path, payload["path"])
    picked = [e for e in card["evidence"] if e["kind"] == "picked_elements"]
    assert len(picked) == 1
    item = picked[0]["items"][0]
    assert item["selector"] == "#graph-container > canvas"
    assert item["rect"] == {"x": 0, "y": 0, "width": 800, "height": 600}
    assert item["outerHTML"] == "<canvas width='800' height='600'></canvas>"


def test_two_reports_never_share_an_id(tmp_path):
    client = _app(tmp_path).test_client()
    first = _post(client, message="first problem", area="bugs").get_json()
    second = _post(client, message="second problem", area="bugs").get_json()
    assert first["id"] != second["id"]
    assert first["path"] != second["path"]


def test_a_lost_id_race_retries_instead_of_overwriting(tmp_path):
    """The exclusive create is what turns a collision into a retry."""
    app = _app(tmp_path)
    client = app.test_client()
    root = Path(app.config["DEV_TASKS_ROOT"])

    # Simulate the race: the id the allocator is about to hand out already exists
    # as either a legacy .md file or a .json file.
    assert bug_reports_ops.next_id(root, "bug") == 1
    squatter = root / "todo" / "bugs" / "bug-1-already-there.md"
    squatter.parent.mkdir(parents=True, exist_ok=True)
    squatter.write_text("occupied", encoding="utf-8")

    payload = _post(client, message="racing report", area="bugs").get_json()
    assert payload["id"] == "bug-2"
    assert squatter.read_text(encoding="utf-8") == "occupied"


def test_description_is_required(tmp_path):
    client = _app(tmp_path).test_client()
    response = _post(client, message="   ", area="bugs")
    assert response.status_code == 400
    assert "description" in response.get_json()["error"].lower()
    # Nothing was written: not even the tree.
    assert not (tmp_path / "dev_tasks").exists()


def test_unknown_area_is_rejected(tmp_path):
    client = _app(tmp_path).test_client()
    response = _post(client, message="something", area="not-an-area")
    assert response.status_code == 400
    assert "not-an-area" in response.get_json()["error"]


def test_title_defaults_to_the_first_line_of_the_description(tmp_path):
    client = _app(tmp_path).test_client()
    payload = _post(client, message="Cards touch each other.\n\nMore detail here.",
                    area="ui").get_json()
    _, card = _load_card(tmp_path, payload["path"])
    assert card["title"] == "Cards touch each other"
    assert "cards-touch-each-other" in payload["path"]


def test_non_image_attachment_is_rejected(tmp_path):
    client = _app(tmp_path).test_client()
    response = client.post(
        "/api/bugs/report",
        data={"message": "with a file", "area": "ui",
              "screenshot": (io.BytesIO(b"not an image"), "payload.exe")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 400
    assert "unsupported image type" in response.get_json()["error"]


def test_malformed_evidence_json_does_not_500(tmp_path):
    client = _app(tmp_path).test_client()
    response = _post(client, message="bad json", area="ui",
                     context="{not json", elements="<xml/>")
    assert response.status_code == 200
    payload = response.get_json()
    _, card = _load_card(tmp_path, payload["path"])
    assert card["evidence"] == []


def test_reporting_does_not_broadcast_a_world_change(tmp_path):
    """A report changes no world state, so it must not trigger a 2.48 MB refetch."""
    app = _app(tmp_path)
    published = []
    try:
        from engine import world_events
        original = world_events.hub.publish
        world_events.hub.publish = lambda event: published.append(event)
        _post(app.test_client(), message="quiet please", area="bugs")
    finally:
        from engine import world_events
        world_events.hub.publish = original
    assert published == []
