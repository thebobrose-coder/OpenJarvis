"""Dismiss on a compliance finding (hq 0034 A2, contract v1.35 §10.6).

Neutral fixtures only: this repo is public. The findings feed is stubbed, so
no test reaches the bridge.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from openjarvis.server import compliance_routes as cr
from openjarvis.server import waiting_routes as wr

OPEN_A = "a" * 32
OPEN_B = "b" * 32
OLD_1 = "1" * 32
OLD_2 = "2" * 32
# The file as hq keeps it: one entry per line, an extra key and a non-ASCII
# character that an append must leave alone.
EXISTING = (
    "[\n"
    f'  {{"id": "{OLD_1}", "reason": "A sample reason under §8", '
    '"dismissed_at": "2026-01-01"},\n'
    f'  {{"id": "{OLD_2}", "reason": "Another", "dismissed_at": "2026-01-02", '
    '"by": "hand"}\n'
    "]\n"
)


@pytest.fixture
def data(tmp_path: Path, monkeypatch) -> Path:
    (tmp_path / "compliance").mkdir()
    (tmp_path / "compliance" / "dismissed.json").write_bytes(EXISTING.encode("utf-8"))
    state = {"open": {OPEN_A, OPEN_B}}

    async def open_ids():
        return state["open"]

    monkeypatch.setattr(wr, "_data_dir", lambda: tmp_path)
    monkeypatch.setattr(cr, "_open_ids", open_ids)
    return tmp_path


def _client(host: str = "127.0.0.1"):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(cr.compliance_router)
    return TestClient(app, client=(host, 50000))


def _path(data: Path) -> Path:
    return data / "compliance" / "dismissed.json"


def _post(finding_id: str, reason: str | None = "A false positive", **kw):
    body = None if reason is None else {"reason": reason}
    return _client(**kw).post(
        f"/api/compliance/findings/{finding_id}/dismiss", json=body
    )


def test_dismiss_appends_one_entry_and_keeps_the_rest(data):
    r = _post(OPEN_A, "  False positive per work order wo-sample  ")
    assert r.status_code == 200, r.text
    entry = r.json()
    assert entry["id"] == OPEN_A
    assert entry["reason"] == "False positive per work order wo-sample"
    assert entry["dismissed_at"] == cr.central_day(datetime.now(timezone.utc))
    raw = _path(data).read_bytes().decode("utf-8")
    # Every byte before the old closing bracket is still there, in place.
    kept = EXISTING.rstrip()[:-1].rstrip()
    assert raw.startswith(kept + ",\n")
    assert raw.endswith("\n]\n")
    doc = json.loads(raw)
    assert doc[:2] == json.loads(EXISTING)
    assert doc[2] == entry and list(doc[2]) == ["id", "reason", "dismissed_at"]
    assert len(doc) == 3
    assert [p.name for p in (data / "compliance").iterdir()] == ["dismissed.json"]


def test_a_repeat_is_409_and_writes_nothing(data):
    assert _post(OPEN_A).status_code == 200
    before = _path(data).read_bytes()
    assert _post(OPEN_A, "again").status_code == 409
    # Listed by hand before the app: 409 too, even though it is not open.
    assert _post(OLD_1).status_code == 409
    assert _path(data).read_bytes() == before


def test_an_unknown_id_or_a_bad_reason_is_400(data):
    before = _path(data).read_bytes()
    assert _post("c" * 32).status_code == 400  # not in open_findings
    assert _post("not-an-id").status_code == 400
    assert _post("..%2Fsecret").status_code in (400, 404)
    assert _post(OPEN_A, None).status_code == 400
    assert _post(OPEN_A, "   ").status_code == 400
    assert _post(OPEN_A, "two\nlines").status_code == 400
    assert _post(OPEN_A, "x" * 201).status_code == 400
    assert _path(data).read_bytes() == before
    assert _post(OPEN_A, "x" * 200).status_code == 200


def test_routes_are_loopback_only(data):
    before = _path(data).read_bytes()
    assert _post(OPEN_A, host="10.0.0.5").status_code == 403
    assert _client("10.0.0.5").get("/api/compliance/dismissed").status_code == 403
    assert _path(data).read_bytes() == before


def test_the_list_route_reads_the_file(data):
    _post(OPEN_B, "Sample")
    rows = _client().get("/api/compliance/dismissed").json()["dismissed"]
    assert [r["id"] for r in rows] == [OLD_1, OLD_2, OPEN_B]
    assert rows[2]["reason"] == "Sample" and set(rows[1]) == {
        "id",
        "reason",
        "dismissed_at",
    }


def test_crlf_and_a_missing_or_empty_file(data):
    _path(data).write_bytes(EXISTING.replace("\n", "\r\n").encode("utf-8"))
    assert _post(OPEN_A).status_code == 200
    raw = _path(data).read_bytes().decode("utf-8")
    assert "\n" not in raw.replace("\r\n", "") and len(json.loads(raw)) == 3
    for start in (None, b"", b"[]\n"):
        if start is None:
            _path(data).unlink()
        else:
            _path(data).write_bytes(start)
        assert _post(OPEN_B).status_code == 200
        doc = json.loads(_path(data).read_text(encoding="utf-8"))
        assert [e["id"] for e in doc] == [OPEN_B]


def test_a_file_that_is_not_a_list_is_refused_untouched(data):
    for bad in (b'{"id": "x"}', b"[ not json"):
        _path(data).write_bytes(bad)
        assert _post(OPEN_A).status_code == 500
        assert _path(data).read_bytes() == bad


def test_no_feed_no_folder_no_config(data, monkeypatch):
    from fastapi import HTTPException

    async def down():
        raise HTTPException(status_code=503, detail="feed down")

    monkeypatch.setattr(cr, "_open_ids", down)
    before = _path(data).read_bytes()
    assert _post(OPEN_A).status_code == 503
    assert _path(data).read_bytes() == before
    monkeypatch.setattr(wr, "_data_dir", lambda: None)
    assert _post(OPEN_A).status_code == 404
    assert _client().get("/api/compliance/dismissed").status_code == 404


def test_open_ids_come_from_the_commerce_copy_of_the_feed(monkeypatch):
    import asyncio

    from openjarvis.server import commerce_routes

    async def feed(name):
        assert name == "compliance_findings"
        return {"open_findings": [{"id": OPEN_A}, {"id": OPEN_B}, "junk"]}

    monkeypatch.setattr(commerce_routes._feeds, "get_feed", feed)
    assert asyncio.run(cr._open_ids()) == {OPEN_A, OPEN_B}
