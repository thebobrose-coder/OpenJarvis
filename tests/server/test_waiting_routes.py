"""Tests for /api/waiting and /api/decisions ("Waiting on you" and the
Decisions drawer, hq 0020 P1). Invented fixtures only: this repo is public.
The Hermes feeds are mocked; nothing reaches a bridge."""

from __future__ import annotations

import asyncio
import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

pytest.importorskip("fastapi", reason="openjarvis[server] not installed")

from fastapi import HTTPException

from openjarvis.server import waiting_routes as wr

NOW = datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


BRIEF = (
    "# Sample brief\r\n"
    "\r\n"
    "Some context about the sample.\r\n"
    "- [ ] **D1. Keep the sample default** (why). Alternative: the other way.\r\n"
    "- [ ] **D2. Sample topic.** *Default:* the usual. *Alternative:* do less.\r\n"
    "- [x] **D3. Already chosen** Alternative: no. **DECIDED 2026-01-02** fine\r\n"
    "\r\n"
    "## Result\r\n"
    "\r\n"
)


def _approvals(**over) -> dict:
    doc = {
        "counts": {
            "total": 3,
            "proposal": 1,
            "thesis_prompt": 0,
            "patch": 1,
            "follow_up": 0,
            "rec": 1,
        },
        "sources": {"content_proposals": _iso(NOW), "catalog_fixes": None},
        "items": [
            {
                "kind": "proposal",
                "id": "p-1",
                "source_feed": "content_proposals",
                "scope": "prop-a",
                "title": "A sample proposal",
                "detail": None,
                "created_at": _iso(NOW),
                "due": None,
                "priority": 1,
                "link": {"page": "/content", "focus": "p-1"},
                "lane": "act",
                "delegate": None,
            },
            {
                "kind": "patch",
                "id": "abcdef123456",
                "source_feed": "catalog_fixes",
                "scope": "store-a",
                "title": "Sample product · title",
                "detail": "proposed: rule",
                "created_at": _iso(NOW),
                "due": None,
                "priority": None,
                "link": {"page": "/commerce#fixes", "focus": "abcdef123456"},
                "lane": "act",
                "delegate": None,
            },
            {
                "kind": "rec",
                "id": "r-9",
                "source_feed": "ecom_recommendations",
                "scope": "store-a",
                "title": "A sample rec",
                "detail": None,
                "created_at": _iso(NOW),
                "due": None,
                "priority": 2,
                "link": {"page": "/commerce", "focus": "r-9"},
                "lane": "act",
                "delegate": None,
            },
        ],
        "generated_at": _iso(NOW),
        "age_seconds": 30,
        "stale": False,
    }
    doc.update(over)
    return doc


def _trading(**over) -> dict:
    doc = {
        "generated_at": _iso(NOW),
        "age_seconds": 60,
        "stale": False,
        "written_at": _iso(NOW - timedelta(minutes=1)),
        "kill": {"local_file": False, "aws_flag": False},
        "heartbeat": {"last_ok": True, "alarm": "OK"},
        "sleeves": {
            "equities": {"halt_state": "NORMAL"},
            "crypto": {"halt_state": "NORMAL"},
        },
    }
    doc.update(over)
    return doc


@pytest.fixture
def data(tmp_path: Path) -> Path:
    inbox = tmp_path / "inbox" / "sample"
    inbox.mkdir(parents=True)
    (inbox / "brief.md").write_bytes(BRIEF.encode())
    (inbox / "done.md").write_text(
        "# Done brief\n\n## Result\n\nBuilt.\n", encoding="utf-8"
    )
    archive = tmp_path / "archive" / "sample"
    archive.mkdir(parents=True)
    (archive / "old.md").write_text(
        "# Old\n- [x] **D1. An old call** **DECIDED 2026-01-01 (app)**\n",
        encoding="utf-8",
    )
    return tmp_path


@pytest.fixture
def wired(monkeypatch, data):
    state = {"approvals": _approvals(), "trading": _trading(), "data": data}

    async def hermes():
        a = state["approvals"]
        return (a, None) if a else (None, "Hermes approvals feed unavailable")

    async def trading():
        t = state["trading"]
        return (t, None) if t else (None, "No data yet")

    monkeypatch.setattr(wr, "_hermes", hermes)
    monkeypatch.setattr(wr, "_trading", trading)
    monkeypatch.setattr(wr, "_data_dir", lambda: state["data"])

    async def no_g1():
        return None, None  # the G1 mirror has its own tests

    monkeypatch.setattr(wr, "_g1", no_g1)

    async def recs():
        return state.get("recs")

    monkeypatch.setattr(wr, "_recs", recs)
    return state


def _client(host: str = "127.0.0.1"):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(wr.waiting_router)
    return TestClient(app, client=(host, 50000))


# ---------- the merged list ----------


def test_merge_counts_match_and_hermes_items_pass_through(wired):
    body = _client().get("/api/waiting").json()
    c = body["counts"]
    assert (c["proposal"], c["patch"], c["rec"]) == (1, 1, 1)
    assert c["decision"] == 2  # D1 and D2; D3 is ticked
    assert c["x402"] == 0 and c["g0"] == 0 and c["workorder"] == 0
    assert c["total"] == 5
    kinds = [i["kind"] for i in body["items"]]
    assert kinds.count("decision") == 2 and "proposal" in kinds
    assert body["sources"]["approvals"]["feeds"]["catalog_fixes"] is None


def test_hermes_counts_stay_uncapped(wired):
    wired["approvals"] = _approvals(counts={"total": 250, "rec": 250}, items=[])
    c = _client().get("/api/waiting").json()["counts"]
    assert c["rec"] == 250 and c["total"] == 252


def test_missing_sources_give_no_failure(wired):
    wired["approvals"] = None
    wired["trading"] = None
    wired["data"] = None
    body = _client().get("/api/waiting").json()
    assert body["counts"]["total"] == 0 and body["items"] == []
    assert body["sources"]["approvals"]["error"]
    assert body["sources"]["trading_status"]["error"]
    assert body["local"] is False


def test_missing_local_folders_give_no_failure(wired, tmp_path):
    wired["data"] = tmp_path / "nothing-here"
    body = _client().get("/api/waiting").json()
    assert body["counts"]["decision"] == 0 and body["counts"]["total"] == 3


def test_x402_rows_for_kill_heartbeat_and_stale(wired):
    wired["trading"] = _trading(
        sleeves={
            "crypto": {"halt_state": "KILL"},
            "equities": {"halt_state": "NORMAL"},
        },
        heartbeat={"last_ok": True, "alarm": "ALARM"},
        written_at=_iso(NOW - timedelta(minutes=40)),
    )
    rows = [
        i for i in _client().get("/api/waiting").json()["items"] if i["kind"] == "x402"
    ]
    assert [r["id"] for r in rows] == ["kill-crypto", "heartbeat", "stale"]
    assert all(r["link"] == {"page": "/trading", "focus": None} for r in rows)


def test_x402_quiet_when_normal():
    assert wr.x402_items(_trading(), NOW) == []
    assert wr.x402_items(None, NOW) == []


def test_g0_rows_from_studio_manifests(wired, data):
    ep = data / "studio" / "prop-a" / "EP1"
    ep.mkdir(parents=True)
    (ep / "manifest.json").write_text(
        json.dumps(
            {
                "episodeId": "EP1",
                "propertyId": "prop-a",
                "stage": "awaiting-g0",
                "title": "Sample episode",
                "stages": [
                    {"stage": "scripted", "at": _iso(NOW)},
                    {"stage": "awaiting-g0", "at": _iso(NOW)},
                ],
            }
        )
    )
    other = data / "studio" / "prop-a" / "EP2"
    other.mkdir(parents=True)
    (other / "manifest.json").write_text(
        json.dumps({"episodeId": "EP2", "stage": "narrating"})
    )
    body = _client().get("/api/waiting").json()
    rows = [i for i in body["items"] if i["kind"] == "g0"]
    assert [r["id"] for r in rows] == ["EP1"]
    assert rows[0]["link"] == {"page": "/content", "focus": "EP1"}
    assert body["sources"]["studio"]["age_seconds"] is not None


def test_workorders_blocked_and_failed_within_a_week(wired, data):
    for folder, name, status, days in (
        ("blocked", "wo-1", "blocked", 1),
        ("done", "wo-2", "failed", 2),
        ("done", "wo-3", "done", 1),
        ("done", "wo-4", "failed", 30),
    ):
        d = data / "workorders" / folder
        d.mkdir(parents=True, exist_ok=True)
        (d / f"{name}.report.json").write_text(
            json.dumps(
                {
                    "id": name,
                    "status": status,
                    "dispatchedAt": _iso(NOW),
                    "reason": "sample",
                    "finishedAt": _iso(NOW - timedelta(days=days)),
                    "claude": {
                        "status": status,
                        "summary": "s",
                        "needsHuman": "please look",
                    },
                }
            )
        )
    rows = [
        i
        for i in _client().get("/api/waiting").json()["items"]
        if i["kind"] == "workorder"
    ]
    assert sorted(r["id"] for r in rows) == ["wo-1", "wo-2"]
    assert all(r["detail"] == "please look" for r in rows)


def test_routes_are_loopback_only(wired):
    c = _client("10.0.0.5")
    assert c.get("/api/waiting").status_code == 403
    assert c.get("/api/decisions").status_code == 403
    assert (
        c.post(
            "/api/decisions/tick", json={"file": "x", "line": 1, "hash": "h"}
        ).status_code
        == 403
    )


# ---------- decisions ----------


def test_decisions_list_boxes_defaults_and_paragraph(wired):
    body = _client().get("/api/decisions").json()
    d1, d2 = body["open"]
    assert (d1["number"], d1["default"], d1["alternative"]) == (
        1,
        "Keep the sample default",
        "the other way",
    )
    assert (d2["decision"], d2["default"], d2["alternative"]) == (
        "Sample topic",
        "the usual",
        "do less",
    )
    assert d1["file"] == "sample/brief.md" and d1["line"] == 4
    assert "Some context" in d1["paragraph"] and "D2" not in d1["paragraph"]
    assert d1["title"] == "Sample brief"
    assert [w["file"] for w in body["waiting_briefs"]] == ["sample/brief.md"]
    decided = {(r["file"], r["archived"]) for r in body["recently_decided"]}
    assert decided == {("sample/brief.md", False), ("sample/old.md", True)}


def _tick(file="sample/brief.md", line=4, h=None, note="", data=None):
    raw = (data / "inbox" / file).read_bytes() if data and h is None else b""
    return {
        "file": file,
        "line": line,
        "hash": h or hashlib.sha256(raw).hexdigest(),
        "note": note,
    }


def test_tick_writes_the_a5_form_and_keeps_crlf(wired, data, monkeypatch):
    r = _client().post("/api/decisions/tick", json=_tick(note="go with it", data=data))
    assert r.status_code == 200, r.text
    raw = (data / "inbox" / "sample" / "brief.md").read_bytes()
    line = raw.split(b"\r\n")[3].decode()
    today = datetime.now().astimezone().strftime("%Y-%m-%d")
    assert line == (
        "- [x] **D1. Keep the sample default** (why). Alternative: the other way."
        f" **DECIDED {today} (app)** go with it"
    )
    assert raw.count(b"\r\n") == BRIEF.count("\r\n") and b"\n" not in raw.replace(
        b"\r\n", b""
    )
    # everything else is byte-for-byte the same
    assert raw.split(b"\r\n")[:3] == BRIEF.encode().split(b"\r\n")[:3]
    assert raw.split(b"\r\n")[4:] == BRIEF.encode().split(b"\r\n")[4:]
    assert r.json()["hash"] == hashlib.sha256(raw).hexdigest()


def test_tick_without_note(wired, data):
    _client().post("/api/decisions/tick", json=_tick(line=5, data=data))
    line = (
        (data / "inbox" / "sample" / "brief.md").read_bytes().split(b"\r\n")[4].decode()
    )
    assert line.startswith("- [x] **D2.") and line.endswith("(app)**")


def test_tick_refuses_already_ticked(wired, data):
    r = _client().post("/api/decisions/tick", json=_tick(line=6, data=data))
    assert r.status_code == 409 and "Already" in r.json()["detail"]


def test_tick_refuses_a_changed_file(wired, data):
    r = _client().post("/api/decisions/tick", json=_tick(h="0" * 64))
    assert r.status_code == 409
    assert b"[x] **D1" not in (data / "inbox" / "sample" / "brief.md").read_bytes()


def test_tick_refuses_a_line_that_is_not_a_box(wired, data):
    assert (
        _client().post("/api/decisions/tick", json=_tick(line=1, data=data)).status_code
        == 409
    )


@pytest.mark.parametrize(
    "file",
    [
        "../archive/sample/old.md",
        "sample/../../archive/sample/old.md",
        "sample/brief.txt",
        "brief.md",
        "C:/x/brief.md",
    ],
)
def test_tick_refuses_paths_outside_the_inbox(wired, file):
    r = _client().post(
        "/api/decisions/tick", json={"file": file, "line": 1, "hash": "0" * 64}
    )
    assert r.status_code == 400


def test_tick_refuses_a_multiline_or_long_note(wired, data):
    for note in ("two\nlines", "x" * 501):
        assert (
            _client()
            .post("/api/decisions/tick", json=_tick(note=note, data=data))
            .status_code
            == 400
        )


def test_tick_line_keeps_its_ending():
    assert (
        wr.tick_line("- [ ] **D9. X** y\n", "2026-01-01", "")
        == "- [x] **D9. X** y **DECIDED 2026-01-01 (app)**\n"
    )
    with pytest.raises(ValueError):
        wr.tick_line("- [x] **D9. X** y\n", "2026-01-01", "")


def _decide(choice, line=4, note="", until=None, data=None):
    return {**_tick(line=line, note=note, data=data), "choice": choice, "until": until}


def _brief_line(data, n):
    raw = (data / "inbox" / "sample" / "brief.md").read_bytes()
    return raw.split(b"\r\n")[n].decode()


def _local_today():
    return datetime.now().astimezone().date()


def test_decide_tick_is_the_a5_form(wired, data):
    r = _client().post(
        "/api/decisions/decide", json=_decide("tick", note="yes", data=data)
    )
    assert r.status_code == 200 and r.json()["choice"] == "tick"
    assert _brief_line(data, 3).endswith(f"**DECIDED {_local_today()} (app)** yes")
    assert _brief_line(data, 3).startswith("- [x] ")


def test_decline_keeps_the_box_unticked_and_lists_it_as_decided(wired, data):
    r = _client().post(
        "/api/decisions/decide", json=_decide("decline", note="not now", data=data)
    )
    assert r.status_code == 200, r.text
    assert _brief_line(data, 3) == (
        "- [ ] **D1. Keep the sample default** (why). Alternative: the other way."
        f" **DECLINED {_local_today()} (app)** not now"
    )
    body = _client().get("/api/decisions").json()
    assert [b["number"] for b in body["open"]] == [2]
    declined = next(b for b in body["recently_decided"] if b["number"] == 1)
    assert declined["status"] == "declined" and declined["ticked"] is False
    assert declined["decided_note"].startswith("**DECLINED")
    # the Waiting list no longer counts it
    assert asyncio.run(wr.build_waiting())["counts"]["decision"] == 1
    # and it cannot be stamped again
    again = _client().post("/api/decisions/decide", json=_decide("tick", data=data))
    assert again.status_code == 409 and "declined" in again.json()["detail"]


def test_defer_hides_the_box_until_its_date(wired, data):
    until = (_local_today() + timedelta(days=7)).isoformat()
    r = _client().post(
        "/api/decisions/decide",
        json=_decide("defer", until=until, note="after the run", data=data),
    )
    assert r.status_code == 200, r.text
    assert _brief_line(data, 3).endswith(
        f"**DEFERRED until {until} (app)** after the run"
    )
    assert _brief_line(data, 3).startswith("- [ ] ")
    body = _client().get("/api/decisions").json()
    assert [b["number"] for b in body["open"]] == [2]
    assert [(b["number"], b["deferred_until"]) for b in body["deferred"]] == [
        (1, until)
    ]
    assert not [
        b
        for b in body["recently_decided"]
        if (b["file"], b["number"]) == ("sample/brief.md", 1)
    ]
    again = _client().post("/api/decisions/decide", json=_decide("decline", data=data))
    assert again.status_code == 409 and until in again.json()["detail"]
    # the day it falls due it is open again, and a second stamp settles it
    due = wr.read_decisions(data, today=until)
    d1 = next(b for b in due["open"] if b["number"] == 1)
    assert d1["deferred_until"] == until and due["deferred"] == []
    stamped = wr.stamp_line(_brief_line(data, 3) + "\r\n", "tick", until, "now")
    assert stamped.startswith("- [x] ") and stamped.count("(app)**") == 2
    assert wr._box(stamped)["status"] == "decided"
    assert wr._box(stamped)["decided_note"].startswith("**DEFERRED until")


@pytest.mark.parametrize("until", [None, "", "soon", "2026-13-01", "2020-01-01"])
def test_defer_needs_a_later_date(wired, data, until):
    r = _client().post(
        "/api/decisions/decide", json=_decide("defer", until=until, data=data)
    )
    assert r.status_code == 400
    assert b"DEFERRED" not in (data / "inbox" / "sample" / "brief.md").read_bytes()


def test_defer_is_capped(wired, data):
    far = (_local_today() + timedelta(days=91)).isoformat()
    r = _client().post(
        "/api/decisions/decide", json=_decide("defer", until=far, data=data)
    )
    assert r.status_code == 400 and "90" in r.json()["detail"]


def test_decide_refuses_an_unknown_choice(wired, data):
    r = _client().post("/api/decisions/decide", json=_decide("maybe", data=data))
    assert r.status_code == 400


def test_a_declined_box_in_the_archive_is_recently_decided(wired, data):
    old = data / "archive" / "sample" / "old.md"
    with old.open("a", encoding="utf-8") as fh:
        fh.write("- [ ] **D7. Kept as is** x. **DECLINED 2026-01-03 (app)** no\n")
    body = _client().get("/api/decisions").json()
    row = next(b for b in body["recently_decided"] if b["number"] == 7)
    assert row["archived"] and row["status"] == "declined"


def test_stamp_line_forms():
    nl = chr(10)
    assert (
        wr.stamp_line(f"- [ ] **D9. X** y{nl}", "decline", "2026-01-01", "")
        == f"- [ ] **D9. X** y **DECLINED 2026-01-01 (app)**{nl}"
    )
    assert (
        wr.stamp_line(
            f"- [ ] **D9. X** y{nl}", "defer", "2026-01-01", "n", "2026-01-08"
        )
        == f"- [ ] **D9. X** y **DEFERRED until 2026-01-08 (app)** n{nl}"
    )
    with pytest.raises(ValueError):
        wr.stamp_line(f"- [ ] **D9. X** y{nl}", "defer", "2026-01-01", "")
    with pytest.raises(ValueError):
        wr.stamp_line(f"- [ ] **D9. X** y{nl}", "shrug", "2026-01-01", "")


def test_tick_box_without_config_is_404(monkeypatch):
    monkeypatch.setattr(wr, "_data_dir", lambda: None)
    r = _client().post(
        "/api/decisions/tick", json={"file": "a/b.md", "line": 1, "hash": "h"}
    )
    assert r.status_code == 404
    with pytest.raises(HTTPException):
        wr.tick_box(Path("."), "a/../b.md", 1, "h", "", "2026-01-01")


# ---------- lanes (hq 0023, v1.22) ----------


def _laned() -> dict:
    """A v1.22 index: lanes on every item, lane counts, a patch_class row."""
    a = _approvals()
    a["counts"].update(
        {"total": 6, "act": 2, "delegate": 2, "fyi": 2, "patch_class": 1}
    )
    a["items"][0].update(lane="act", delegate=None)
    a["items"][2].update(
        lane="delegate",
        delegate={"target": "desk", "desk": "commerce"},
        times_seen=3,
        last_seen=_iso(NOW),
    )
    a["items"][1].update(lane="act", delegate=None)
    a["items"].append(
        {
            "kind": "patch_class",
            "id": "store-a:seo:foundry",
            "source_feed": "catalog_fixes",
            "scope": "store-a",
            "title": "3 invalid seo:foundry patches on store-a",
            "detail": "specs: seo.description: sample",
            "created_at": _iso(NOW),
            "due": None,
            "priority": None,
            "link": {"page": "/commerce#fixes", "focus": "abcdef654321"},
            "lane": "delegate",
            "delegate": {
                "target": "workorder",
                "repo": "foundry",
                "scope": "read-only",
            },
            "times_seen": None,
            "last_seen": None,
        }
    )
    return a


def test_local_kinds_lane_table():
    assert wr.LOCAL_LANES == {
        "g0": "act",
        "g1": "act",
        "decision": "act",
        "x402": "act",
        "outreach": "act",
    }
    assert wr.WORKORDER_LANES == {
        "blocked": "act",
        "rejected": "act",
        "failed": "act",
        "done": "fyi",
    }


def test_lane_counts_add_the_local_rows(wired):
    wired["approvals"] = _laned()
    body = _client().get("/api/waiting").json()
    c = body["counts"]
    # Hermes's act 2 plus the two open decision boxes.
    assert (c["act"], c["delegate"], c["fyi"]) == (4, 2, 2)
    assert c["patch_class"] == 1
    assert c["total"] == 6 + 2
    rec = next(i for i in body["items"] if i["kind"] == "rec")
    assert rec["lane"] == "delegate" and rec["times_seen"] == 3
    assert rec["delegate"] == {"target": "desk", "desk": "commerce"}
    assert all(i["lane"] == "act" for i in body["items"] if i["kind"] == "decision")


def test_hermes_counts_without_lanes_put_every_listed_item_in_act(wired):
    body = _client().get("/api/waiting").json()
    c = body["counts"]
    assert (c["act"], c["delegate"], c["fyi"]) == (3 + 2, 0, 0)
    hermes = [i for i in body["items"] if i["source_feed"] != "inbox"]
    assert all(i["lane"] == "act" and i["delegate"] is None for i in hermes)
    assert all(i["times_seen"] is None for i in hermes)


def test_an_rfc_1123_trading_time_still_ages(wired):
    """The one clock (server/_time.py): a time in the RFC 1123 form some
    cloud rows carry ages like ISO; before, it parsed to no time at all."""
    written = (NOW - timedelta(hours=3)).strftime("%a, %d %b %Y %H:%M:%S GMT")
    wired["trading"] = _trading(written_at=written, age_seconds=60)
    rows = [i for i in _client().get("/api/waiting").json()["items"]]
    assert "Trading status is stale" in [i["title"] for i in rows]


def _report(data: Path, folder: str, name: str, status: str, days: float = 1):
    d = data / "workorders" / folder
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{name}.report.json").write_text(
        json.dumps(
            {
                "id": name,
                "status": status,
                "dispatchedAt": _iso(NOW),
                "finishedAt": _iso(NOW - timedelta(days=days)),
                "repo": "hermes",
                "scope": "read-only",
                "branch": None,
                "costUsd": 0.42,
                "claude": {"status": status, "summary": f"summary of {name}"},
            }
        )
    )


def test_done_reports_are_counted_as_fyi_and_not_listed(wired, data):
    _report(data, "done", "wo-a", "done")
    _report(data, "done", "wo-b", "done")
    _report(data, "done", "wo-c", "failed")
    _report(data, "blocked", "wo-d", "rejected")
    _report(data, "done", "wo-old", "done", days=30)
    body = _client().get("/api/waiting").json()
    rows = [i for i in body["items"] if i["kind"] == "workorder"]
    assert sorted(r["id"] for r in rows) == ["wo-c", "wo-d"]
    assert all(r["lane"] == "act" and r["opens"] == "workorder" for r in rows)
    c = body["counts"]
    assert c["workorder"] == 2 and c["workorder_done"] == 2
    assert c["fyi"] == 2 and c["act"] == 3 + 2 + 2


def test_reports_route_is_read_only_and_recent(wired, data):
    _report(data, "done", "wo-a", "done")
    _report(data, "blocked", "wo-d", "blocked", days=2)
    _report(data, "done", "wo-old", "done", days=30)
    body = _client().get("/api/workorders/reports").json()
    assert [r["id"] for r in body["reports"]] == ["wo-a", "wo-d"]
    first = body["reports"][0]
    assert first["summary"] == "summary of wo-a" and first["costUsd"] == 0.42
    assert _client("10.0.0.5").get("/api/workorders/reports").status_code == 403


WO_PLAN = "wo-20260101-sample-plan-order-0a1b2c"


def test_one_report_by_id_has_no_age_limit(wired, data):
    # hq 0027 D6 A1: a "plan ready" rec opens its report after the 7 days.
    _report(data, "done", WO_PLAN, "done", days=30)
    _report(data, "blocked", WO_BLOCKED, "blocked", days=40)
    assert _client().get("/api/workorders/reports").json()["reports"] == []
    one = _client().get(f"/api/workorders/reports/{WO_PLAN}")
    assert one.status_code == 200
    assert one.json()["id"] == WO_PLAN and one.json()["status"] == "done"
    assert one.json()["summary"] == f"summary of {WO_PLAN}"
    blocked = _client().get(f"/api/workorders/reports/{WO_BLOCKED}").json()
    assert blocked["status"] == "blocked"


def test_one_report_missing_or_malformed_is_404(wired, data):
    _report(data, "done", "wo-a", "done")
    assert _client().get(f"/api/workorders/reports/{WO_DONE}").status_code == 404
    # Not the order-id form: never read, even if a file has that name.
    assert _client().get("/api/workorders/reports/wo-a").status_code == 404
    assert _client().get("/api/workorders/reports/..%2Fsecret").status_code == 404
    path = f"/api/workorders/reports/{WO_PLAN}"
    assert _client("10.0.0.5").get(path).status_code == 403


def test_one_report_in_the_wrong_folder_status_is_404(wired, data):
    # done/ holds done and failed only, as in the 7-day list.
    _report(data, "done", WO_PLAN, "blocked")
    assert _client().get(f"/api/workorders/reports/{WO_PLAN}").status_code == 404


# ---------- Dismiss a work-order row (hq 0024 J4) ----------

WO_BLOCKED = "wo-20260101-sample-blocked-order-a1b2c3"
WO_DONE = "wo-20260101-sample-done-order-d4e5f6"


def _snapshot(root: Path) -> dict[str, bytes]:
    return {
        str(p.relative_to(root)): p.read_bytes()
        for folder in ("blocked", "done", "approvals")
        if (root / folder).is_dir()
        for p in (root / folder).rglob("*")
        if p.is_file()
    }


def test_dismiss_writes_once_then_409(wired, data):
    _report(data, "blocked", WO_BLOCKED, "blocked")
    root = data / "workorders"
    (root / "approvals").mkdir()
    (root / "approvals" / "sample.json").write_text("{}", encoding="utf-8")
    before = _snapshot(root)
    r = _client().post(
        f"/api/workorders/{WO_BLOCKED}/dismiss", json={"note": "read it"}
    )
    assert r.status_code == 200, r.text
    doc = json.loads(
        (root / "dismissed" / f"{WO_BLOCKED}.json").read_text(encoding="utf-8")
    )
    assert doc["id"] == WO_BLOCKED and doc["note"] == "read it"
    assert doc["dismissedAt"] == r.json()["dismissedAt"]
    assert [p.name for p in (root / "dismissed").iterdir()] == [f"{WO_BLOCKED}.json"]
    again = _client().post(f"/api/workorders/{WO_BLOCKED}/dismiss")
    assert again.status_code == 409
    # Nothing under blocked/, done/ or approvals/ changed.
    assert _snapshot(root) == before


def test_dismiss_refuses_a_bad_id_note_or_missing_report(wired, data):
    _report(data, "done", WO_DONE, "done")
    c = _client()
    for bad in ("wo-1", "..%2Fetc", "wo-20260101-x-zzzzzz", "WO-20260101-a-a1b2c3"):
        assert c.post(f"/api/workorders/{bad}/dismiss").status_code in (400, 404)
    missing = "wo-20260101-not-here-000000"
    assert c.post(f"/api/workorders/{missing}/dismiss").status_code == 400
    assert (
        c.post(
            f"/api/workorders/{WO_DONE}/dismiss", json={"note": "two\nlines"}
        ).status_code
        == 400
    )
    assert (
        c.post(
            f"/api/workorders/{WO_DONE}/dismiss", json={"note": "x" * 201}
        ).status_code
        == 400
    )
    assert not (data / "workorders" / "dismissed" / f"{WO_DONE}.json").exists()
    assert (
        _client("10.0.0.5").post(f"/api/workorders/{WO_DONE}/dismiss").status_code
        == 403
    )
    # A done report can be dismissed too.
    assert c.post(f"/api/workorders/{WO_DONE}/dismiss").status_code == 200


def test_a_dismissed_blocked_row_leaves_for_you_and_stays_in_reports(wired, data):
    _report(data, "blocked", WO_BLOCKED, "blocked")
    _report(data, "done", WO_DONE, "done")
    body = _client().get("/api/waiting").json()
    act_before = body["counts"]["act"]
    assert [i["id"] for i in body["items"] if i["kind"] == "workorder"] == [WO_BLOCKED]
    _client().post(f"/api/workorders/{WO_BLOCKED}/dismiss", json={"note": "moot"})
    body = _client().get("/api/waiting").json()
    assert [i for i in body["items"] if i["kind"] == "workorder"] == []
    assert body["counts"]["act"] == act_before - 1
    assert body["counts"]["workorder"] == 0 and body["counts"]["workorder_done"] == 1
    assert body["counts"]["workorder_dismissed"] == 1
    reports = _client().get("/api/workorders/reports").json()["reports"]
    gone = next(r for r in reports if r["id"] == WO_BLOCKED)
    assert gone["dismissedAt"] and gone["dismissNote"] == "moot"
    kept = next(r for r in reports if r["id"] == WO_DONE)
    assert kept["dismissedAt"] is None


# ---------- Undo a dismissal, and a finding order's findings (hq 0034 A2) ----------


def test_undo_removes_only_the_named_mark(wired, data):
    _report(data, "blocked", WO_BLOCKED, "blocked")
    _report(data, "done", WO_DONE, "done")
    root = data / "workorders"
    c = _client()
    c.post(f"/api/workorders/{WO_BLOCKED}/dismiss", json={"note": "by mistake"})
    c.post(f"/api/workorders/{WO_DONE}/dismiss")
    before = _snapshot(root)
    other = (root / "dismissed" / f"{WO_DONE}.json").read_bytes()
    r = c.delete(f"/api/workorders/{WO_BLOCKED}/dismiss")
    assert r.status_code == 200, r.text
    assert [p.name for p in (root / "dismissed").iterdir()] == [f"{WO_DONE}.json"]
    assert (root / "dismissed" / f"{WO_DONE}.json").read_bytes() == other
    assert _snapshot(root) == before
    # The report is back in Waiting on you.
    body = c.get("/api/waiting").json()
    assert [i["id"] for i in body["items"] if i["kind"] == "workorder"] == [WO_BLOCKED]
    assert body["counts"]["workorder_dismissed"] == 1
    # A second Undo, a bad id and another machine.
    assert c.delete(f"/api/workorders/{WO_BLOCKED}/dismiss").status_code == 404
    assert c.delete("/api/workorders/wo-1/dismiss").status_code == 400
    assert c.delete("/api/workorders/..%2Fetc/dismiss").status_code in (400, 404)
    far = _client("10.0.0.5").delete(f"/api/workorders/{WO_DONE}/dismiss")
    assert far.status_code == 403
    assert (root / "dismissed" / f"{WO_DONE}.json").exists()


def test_a_finding_order_report_lists_its_findings(wired, data):
    first, second = "a" * 32, "b" * 32
    _report(data, "done", WO_DONE, "done")
    _report(data, "blocked", WO_BLOCKED, "blocked")
    (data / "workorders" / "done" / f"{WO_DONE}.json").write_text(
        json.dumps(
            {
                "id": WO_DONE,
                "planRef": f"approvals:finding:{first}",
                "goal": "Investigate the findings on this page.\n"
                f"- finding {first} | rule: 1. Sample\n"
                f"- finding {second} | rule: 2. Sample",
            }
        ),
        encoding="utf-8",
    )
    (data / "workorders" / "blocked" / f"{WO_BLOCKED}.json").write_text(
        json.dumps({"id": WO_BLOCKED, "planRef": "approvals:rec:abc123abc123"}),
        encoding="utf-8",
    )
    one = _client().get(f"/api/workorders/reports/{WO_DONE}").json()
    assert one["findings"] == [first, second]
    reports = _client().get("/api/workorders/reports").json()["reports"]
    by_id = {r["id"]: r["findings"] for r in reports}
    assert by_id == {WO_DONE: [first, second], WO_BLOCKED: None}


# ---------- Filed: recs that need the theme (hq 0024 J1) ----------


def test_theme_recs_are_filed_with_their_note(wired):
    note = "needs the theme (hq 0024 D3)"
    wired["recs"] = {
        "open": [
            {
                "id": "aaa111aaa111",
                "store": "store-a",
                "title": "Add structured data to the sample product",
                "detail": {"category": "seo_technical", "note": note},
            },
            {"id": "bbb222bbb222", "store": "store-a", "title": "x", "detail": {}},
            {"id": "ccc333ccc333", "title": "y", "detail": "not a dict"},
        ]
    }
    body = _client().get("/api/waiting").json()
    assert body["filed"]["theme"] == [
        {
            "id": "aaa111aaa111",
            "store": "store-a",
            "title": "Add structured data to the sample product",
            "note": note,
            "fix_patch_id": None,
        }
    ]
    # The list itself is unchanged: a theme rec is fyi, never a row.
    assert all(i["id"] != "aaa111aaa111" for i in body["items"])
    wired["recs"] = None
    assert _client().get("/api/waiting").json()["filed"]["theme"] == []


# ---------- the local chat header (0023 D8) ----------


@pytest.fixture
def real_header(monkeypatch):
    """Undo the suite-wide stub (tests/conftest.py) and the 60 s cache."""
    monkeypatch.setattr(wr, "waiting_header", REAL_HEADER)
    wr._header_cache.update(at=0.0, text=None)
    yield
    wr._header_cache.update(at=0.0, text=None)


REAL_HEADER = wr.waiting_header


def test_header_counts_top_titles_stale_and_manifest(wired):
    wired["approvals"] = _laned()
    wired["approvals"]["stale"] = True
    import asyncio

    text = wr.format_header(asyncio.run(wr.build_waiting()))
    assert len(text) <= wr.HEADER_MAX
    assert "act on: 4." in text and "Claude Code or a desk: 2." in text
    assert "no action needed: 2." in text
    assert "- content proposal: A sample proposal" in text
    assert wr.HEADER_RULE in text
    assert "A sample rec" not in text  # a delegate row, not act
    assert "Source approvals: stale." in text
    assert text.endswith(wr.MANIFEST)


def test_header_stays_under_the_cap():
    items = [
        {"kind": "rec", "lane": "act", "title": "x" * 300, "created_at": None}
    ] * 10
    sources = {f"source-{n}-" + "y" * 40: {"error": "down"} for n in range(30)}
    text = wr.format_header({"counts": {"act": 10}, "items": items, "sources": sources})
    assert len(text) <= wr.HEADER_MAX and text.endswith(wr.MANIFEST)


def test_header_is_the_manifest_alone_when_the_list_fails(monkeypatch, real_header):
    import asyncio

    async def boom():
        raise RuntimeError("down")

    monkeypatch.setattr(wr, "build_waiting", boom)
    text = asyncio.run(wr.waiting_header())
    assert wr.MANIFEST in text and "For you" not in text


# ---------- company-site notices (contract v1.27, hq 0026 D5) ----------


def _notice(nid: str, title: str, detail: str) -> dict:
    return {
        "kind": "notice",
        "id": nid,
        "source_feed": "entity_watch",
        "scope": "site-a",
        "title": title,
        "detail": detail,
        "created_at": _iso(NOW),
        "due": None,
        "priority": None,
        "link": {"page": "/ops", "focus": nid},
        "lane": "act",
        "delegate": None,
        "times_seen": None,
        "last_seen": None,
    }


def _with_notices() -> dict:
    a = _laned()
    a["counts"].update({"notice": 2, "total": 8, "act": 4})
    a["items"] += [
        _notice(
            "aaaaaaaaaaaa",
            "Company site not serving",
            "https://alpha.example.test/app/privacy.html: status 503",
        ),
        _notice(
            "bbbbbbbbbbbb",
            "Company privacy page changed",
            "https://alpha.example.test/app/privacy.html: the page's text changed",
        ),
    ]
    a["sources"]["entity_watch"] = _iso(NOW)
    return a


@pytest.fixture
def watch(monkeypatch):
    state = {
        "feed": {
            "notices": [
                {"id": "aaaaaaaaaaaa", "kind": "serve_failed", "entity": "site-a"},
                {"id": "bbbbbbbbbbbb", "kind": "privacy_changed", "entity": "site-a"},
            ]
        },
        "calls": 0,
    }

    async def entity_watch():
        state["calls"] += 1
        return state["feed"]

    monkeypatch.setattr(wr, "_entity_watch", entity_watch)
    return state


def test_notices_are_counted_listed_act_and_open_the_card(wired, watch):
    wired["approvals"] = _with_notices()
    body = _client().get("/api/waiting").json()
    c = body["counts"]
    assert c["notice"] == 2
    assert c["total"] == 8 + 2  # Hermes's total holds both, plus two decisions
    rows = [i for i in body["items"] if i["kind"] == "notice"]
    assert [r["notice_kind"] for r in rows] == ["serve_failed", "privacy_changed"]
    assert all(r["lane"] == "act" and r["delegate"] is None for r in rows)
    assert all(r["opens"] == "sites" for r in rows)


def test_notice_kind_comes_from_the_title(wired, watch):
    wired["approvals"] = _with_notices()
    watch["feed"] = None  # entity_watch unavailable: the titles are enough
    rows = [
        i
        for i in _client().get("/api/waiting").json()["items"]
        if i["kind"] == "notice"
    ]
    assert [r["notice_kind"] for r in rows] == ["serve_failed", "privacy_changed"]


def test_no_notice_means_no_entity_watch_read(wired, watch):
    _client().get("/api/waiting")
    assert watch["calls"] == 0


def test_known_notice_titles_need_no_entity_watch_read(wired, watch):
    wired["approvals"] = _with_notices()
    _client().get("/api/waiting")
    assert watch["calls"] == 0


def test_an_unknown_notice_title_reads_entity_watch_by_id(wired, watch):
    a = _with_notices()
    a["items"][-1]["title"] = "A company site notice with a new title"
    wired["approvals"] = a
    rows = [
        i
        for i in _client().get("/api/waiting").json()["items"]
        if i["kind"] == "notice"
    ]
    assert watch["calls"] == 1
    assert [r["notice_kind"] for r in rows] == ["serve_failed", "privacy_changed"]


def test_notice_without_hermes_counts_is_in_the_fallback_total(wired, watch):
    a = _with_notices()
    a["counts"] = {"notice": 2}
    a["items"] = a["items"][-2:]
    wired["approvals"] = a
    c = _client().get("/api/waiting").json()["counts"]
    assert c["notice"] == 2 and c["total"] == 2 + 2


def test_a_serve_failed_notice_is_in_the_answer_through_kind_words(wired, watch):
    wired["approvals"] = _with_notices()
    import asyncio

    w = asyncio.run(wr.build_waiting())
    answer = wr.format_answer(w)
    assert "Company site notices: Company site not serving" in answer
    assert wr.KIND_WORDS["notice"] == "company site notices"


@pytest.mark.parametrize(
    "line, decision, default",
    [
        (
            "- [ ] **D1.** Split the sample in two. Status gets three lines. "
            "Default if unticked.",
            "Split the sample in two",
            "Split the sample in two",
        ),
        (
            "- [ ] **D2.** Keep one sample file; fix the headings. Smallest change.",
            "Keep one sample file; fix the headings",
            "",
        ),
        (
            "  - [ ] **D3.** The tool exports `sample.lanes` (from `LANES`). "
            "One line plus a test. Default if unticked: yes, on the next run; "
            "one additive line.",
            "The tool exports `sample.lanes` (from `LANES`)",
            "yes, on the next run; one additive line",
        ),
        (
            "  - [ ] **D4.** A rule exists but no row. Tick to add the row; "
            "unticked means the rule stays unused.",
            "A rule exists but no row",
            "Leave it: the rule stays unused",
        ),
    ],
)
def test_a_box_whose_bold_holds_only_the_number(line, decision, default):
    box = wr._box(line + "\r\n")
    assert (box["decision"], box["default"], box["alternative"]) == (
        decision,
        default,
        None,
    )
    assert box["text"].startswith("** ")


# -- v1.29: spend_cap and spark ------------------------------------------------


def _ledger_item(kind: str, iid: str, scope: str | None, page: str = "/ops") -> dict:
    return {
        "kind": kind,
        "id": iid,
        "source_feed": "spend_ledger" if kind == "spend_cap" else "youtube_performance",
        "scope": scope,
        "title": "A sample alert",
        "detail": None,
        "created_at": _iso(NOW),
        "due": None,
        "priority": None,
        "link": {"page": page, "focus": iid},
        "lane": "act",
        "delegate": None,
    }


def test_spend_cap_and_spark_rows_open_their_blocks_here(wired):
    doc = _approvals()
    doc["counts"].update({"spend_cap": 1, "spark": 1})
    doc["items"] += [
        _ledger_item(
            "spend_cap", "spend_cap:aws-total:2026-01:studio_paused", "aws-total"
        ),
        _ledger_item("spark", "spark:flight-a:vid123", "flight-a"),
    ]
    wired["approvals"] = doc
    body = _client().get("/api/waiting").json()
    assert body["counts"]["spend_cap"] == 1 and body["counts"]["spark"] == 1
    rows = {r["kind"]: r for r in body["items"] if r["kind"] in ("spend_cap", "spark")}
    assert rows["spend_cap"]["link"] == {
        "page": "/commerce",
        "focus": "spend-aws-total",
    }
    assert rows["spark"]["link"] == {"page": "/content", "focus": "spark-flight-a"}
    assert rows["spend_cap"]["hermes_page"] == "/ops"


def test_a_page_openjarvis_serves_is_kept(wired):
    doc = _approvals()
    doc["items"] += [_ledger_item("spend_cap", "x", "aws-total", page="/commerce")]
    wired["approvals"] = doc
    body = _client().get("/api/waiting").json()
    row = next(r for r in body["items"] if r["kind"] == "spend_cap")
    assert row["link"] == {"page": "/commerce", "focus": "x"}
    assert "hermes_page" not in row


def test_ledger_links_leave_other_kinds_alone():
    item = _ledger_item("spend_cap", "x", None)
    other = {**item, "kind": "notice"}
    out = wr.ledger_links([item, other])
    assert out[0]["link"]["focus"] == "spend-block"
    assert out[1] == other
