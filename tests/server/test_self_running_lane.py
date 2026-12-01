"""Tests for the self-running correction lane (hq 0034 D1, D2, D4; contract
v1.34): the policy file's standing block and the self-flip, edit orders, the
review row with Merge and Discard, and the mirror's standing field. Invented
fixtures only: this repo is public. The bridge is mocked and every file is in
a temp folder; nothing reaches the real policy file or work-order queue."""

from __future__ import annotations

import asyncio
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import pytest

pytest.importorskip("fastapi", reason="openjarvis[server] not installed")

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from openjarvis.server import commerce_routes as cr
from openjarvis.server import dispatch_routes as dr
from openjarvis.server import fixes_routes as fr
from openjarvis.server import g1_routes
from openjarvis.server import waiting_routes as wr

_RULES = "b" * 64
_CLASS = {"store": "store-a", "rule": "4", "field": "descriptionHtml"}
_OTHER = {"store": "store-b", "rule": "seo:sample", "field": "seo.title"}
NOW = datetime.now(timezone.utc)
WO = "wo-20260101-sample-edit-order-0a1b2c"
WO2 = "wo-20260101-sample-read-order-3d4e5f"


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------- Part 1: the standing block and the self-flip ----------


@pytest.fixture
def policy(tmp_path, monkeypatch):
    path = tmp_path / "policy" / "autofix-policy.json"
    monkeypatch.setattr(
        fr,
        "get_tool_credential",
        lambda tool, key: str(path) if key == fr.POLICY_KEY else None,
    )
    return path


def _write(path: Path, doc: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc), encoding="utf-8")


def _read(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _klass(**over):
    return {
        **_CLASS,
        "eligible": True,
        "rules_sha256": _RULES,
        "family": "code",
        "demotions_30d": 0,
        "verified": 6,
        **over,
    }


def _bridge(classes: list[dict]):
    """A mocked bridge serving one catalog_fixes document; records requests."""
    seen: list[httpx.Request] = []
    real = httpx.AsyncClient

    def handler(req):
        seen.append(req)
        return httpx.Response(
            200,
            json={
                "feed": "catalog_fixes",
                "generated_at": "2026-01-02T06:00:00Z",
                "data": {"patches": [], "classes": classes},
            },
        )

    def fake(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real(*args, **kwargs)

    return patch.object(fr.httpx, "AsyncClient", side_effect=fake), seen


def _policy_client(host="127.0.0.1"):
    app = FastAPI()
    app.include_router(fr.fixes_router)
    return TestClient(app, client=(host, 50000))


def test_the_block_is_written_once_and_keeps_the_file(policy, tmp_path):
    entry = {**_CLASS, "tier": 1, "since": "2026-01-01T00:00:00Z", "note": "mine"}
    _write(policy, {"version": 1, "classes": [entry], "hand": {"kept": True}})
    marker = tmp_path / "home" / fr.SEEDED_MARK
    assert fr.ensure_standing(marker) is True
    doc = _read(policy)
    assert doc["standing"] == {
        "autoFlip": ["code", "foundry-copy", "model-copy"],
        "set_by": "operator",
        "set_at": "2026-11-30",
        "decision": "0034 D1",
    }
    assert doc["classes"] == [entry] and doc["hand"] == {"kept": True}
    assert marker.is_file()
    # The operator deletes the block by hand: the next start leaves it deleted.
    del doc["standing"]
    _write(policy, doc)
    assert fr.ensure_standing(marker) is False
    assert "standing" not in _read(policy)


def test_a_block_already_there_is_left_alone(policy, tmp_path):
    block = {"autoFlip": ["code"], "set_by": "operator", "set_at": "2026-01-01"}
    _write(policy, {"version": 1, "classes": [], "standing": block})
    assert fr.ensure_standing(tmp_path / "mark") is False
    assert _read(policy)["standing"] == block


def test_an_unreadable_file_gets_no_block_and_no_marker(policy, tmp_path):
    policy.parent.mkdir()
    policy.write_text("{not json", encoding="utf-8")
    marker = tmp_path / "mark"
    assert fr.ensure_standing(marker) is False
    assert policy.read_text(encoding="utf-8") == "{not json"
    assert not marker.exists()


def test_every_later_write_keeps_the_block_and_unknown_keys(policy):
    block = dict(fr.STANDING_DEFAULT)
    other = {**_OTHER, "tier": 1, "since": "2026-01-01T00:00:00Z", "extra": 1}
    _write(policy, {"version": 1, "classes": [other], "standing": block, "hand": 7})
    patcher, _ = _bridge([_klass()])
    client = _policy_client()
    with patcher:
        raised = client.post(
            "/api/commerce/fixes/policy",
            json={**_CLASS, "tier": 1, "rules_sha256": _RULES},
        )
    assert raised.status_code == 200 and raised.json()["standing"] == block
    doc = _read(policy)
    assert doc["standing"] == block and doc["hand"] == 7
    assert other in doc["classes"] and len(doc["classes"]) == 2
    lowered = client.post("/api/commerce/fixes/policy", json={**_CLASS, "tier": 0})
    assert lowered.status_code == 200
    doc = _read(policy)
    assert doc["standing"] == block and doc["hand"] == 7
    assert doc["classes"] == [other]


def test_the_toggle_changes_one_family_and_is_loopback_only(policy):
    block = {**fr.STANDING_DEFAULT, "mine": "kept"}
    _write(policy, {"version": 1, "classes": [], "standing": block, "hand": 7})
    url = "/api/commerce/fixes/standing"
    far = _policy_client("10.0.0.5").post(url, json={"family": "code", "on": False})
    assert far.status_code == 403
    client = _policy_client()
    off = client.post(url, json={"family": "model-copy", "on": False})
    assert off.status_code == 200
    doc = _read(policy)
    assert doc["standing"]["autoFlip"] == ["code", "foundry-copy"]
    assert doc["standing"]["mine"] == "kept" and doc["hand"] == 7
    assert doc["standing"]["decision"] == "0034 D1"
    on = client.post(url, json={"family": "model-copy", "on": True})
    assert on.json()["standing"]["autoFlip"] == list(fr.FAMILIES)
    assert client.post(url, json={"family": "other", "on": True}).status_code == 422


def test_the_job_raises_only_eligible_listed_classes_under_two_demotions(policy):
    block = {**fr.STANDING_DEFAULT, "autoFlip": ["code", "foundry-copy"]}
    listed = {**_OTHER, "tier": 1, "since": "2026-01-01T00:00:00Z"}
    _write(policy, {"version": 1, "classes": [listed], "standing": block})
    classes = [
        _klass(),  # flips
        _klass(rule="5", eligible=False),
        _klass(rule="6", family="model-copy"),  # family not listed
        _klass(rule="7", demotions_30d=2),  # demoted twice in 30 days
        _klass(rule="8", family=None),  # a feed from before the family field
        _klass(rule="9", family="foundry-copy", demotions_30d=1),  # flips
        _klass(rule="10", demotions_30d=None),
        _klass(rule="11", rules_sha256=None),  # the Raise refuses it
        {**_klass(), **_OTHER},  # already in force
    ]
    patcher, seen = _bridge(classes)
    with patcher:
        flipped = asyncio.run(fr.run_standing_flips())
    assert [f["rule"] for f in flipped] == ["4", "9"]
    doc = _read(policy)
    assert doc["standing"] == block
    by_rule = {c["rule"]: c for c in doc["classes"]}
    assert set(by_rule) == {"seo:sample", "4", "9"}
    assert by_rule["seo:sample"] == listed
    for rule in ("4", "9"):
        entry = by_rule[rule]
        assert entry["flipped_by"] == "standing" and entry["tier"] == 1
        assert entry["rules_sha256"] == _RULES and entry["since"]
    # The Raise path: one feed read for the pass, one fresh read per class.
    assert all(r.method == "GET" for r in seen)
    assert all(r.url.path == "/panels/catalog_fixes" for r in seen)
    assert len(seen) == 1 + 3


def test_a_demoted_listed_class_flips_again_once(policy):
    listed = {**_CLASS, "tier": 1, "since": "2026-01-01T00:00:00Z"}
    _write(
        policy,
        {"version": 1, "classes": [listed], "standing": dict(fr.STANDING_DEFAULT)},
    )
    demoted = {"at": "2026-01-02T00:00:00Z", "reason": "revert"}
    patcher, _ = _bridge([_klass(demoted=demoted, demotions_30d=1)])
    with patcher:
        flipped = asyncio.run(fr.run_standing_flips())
    assert len(flipped) == 1
    (entry,) = _read(policy)["classes"]
    assert entry["flipped_by"] == "standing" and entry["since"] != listed["since"]


def test_the_job_never_creates_the_file_and_stops_without_the_block(policy):
    patcher, seen = _bridge([_klass()])
    with patcher:
        assert asyncio.run(fr.run_standing_flips()) == []
        assert not policy.exists()
        _write(policy, {"version": 1, "classes": []})
        assert asyncio.run(fr.run_standing_flips()) == []
        _write(
            policy,
            {"version": 1, "classes": [], "standing": {"autoFlip": []}},
        )
        assert asyncio.run(fr.run_standing_flips()) == []
    assert seen == [] and _read(policy)["classes"] == []


def test_a_self_flip_is_one_filed_row(policy, monkeypatch):
    entry = {
        **_CLASS,
        "tier": 1,
        "since": _iso(NOW - timedelta(hours=2)),
        "rules_sha256": _RULES,
        "flipped_by": "standing",
    }
    old = {**entry, **_OTHER, "since": _iso(NOW - timedelta(days=30))}
    by_hand = {**entry, "rule": "5", "flipped_by": None}
    _write(policy, {"version": 1, "classes": [entry, old, by_hand]})

    async def feed(name):
        assert name == "catalog_fixes"
        return {"classes": [_klass()]}

    monkeypatch.setattr(cr, "get_feed", feed)
    rows = asyncio.run(wr.autoflip_rows(NOW))
    assert [r["title"] for r in rows] == ["Auto-apply on: store-a 4 (code, 6 verified)"]


# ---------- Part 2: edit orders ----------


REC = {
    "kind": "rec",
    "id": "abc123abc123",
    "source_feed": "ecom_recommendations",
    "scope": "store-a",
    "title": "Rewrite the sample collection page intro",
    "detail": "short action",
    "link": {"page": "/commerce", "focus": "abc123abc123"},
    "lane": "delegate",
    "delegate": {"target": "workorder", "repo": "foundry", "scope": "read-only"},
}
HERMES_ROW = {
    **REC,
    "id": "def456def456",
    "delegate": {"target": "workorder", "repo": "hermes", "scope": "read-only"},
}


@pytest.fixture
def queue(tmp_path: Path, monkeypatch):
    root = tmp_path / "workorders"
    for state in ("pending", "running", "done", "blocked"):
        (root / state).mkdir(parents=True)
    state = {"edit": False, "root": root, "data": tmp_path}

    async def index(_msg):
        return {"items": [REC, HERMES_ROW]}

    async def feed(_name):
        return {"open": []}

    async def decide(rec_id, decision, body=None):
        from fastapi.responses import JSONResponse

        return JSONResponse(status_code=202, content={"queued": True})

    monkeypatch.setattr(wr.approvals_panel, "get", index)
    monkeypatch.setattr(cr, "get_feed", feed)
    monkeypatch.setattr(cr, "decide", decide)
    monkeypatch.setattr(dr, "_data_dir", lambda: tmp_path)
    monkeypatch.setattr(wr, "_data_dir", lambda: tmp_path)
    monkeypatch.setattr(dr, "edit_scope_allowed", lambda: state["edit"])
    return state


def _app(host: str = "127.0.0.1"):
    app = FastAPI()
    app.include_router(dr.dispatch_router)
    app.include_router(wr.waiting_router)
    return TestClient(app, client=(host, 50000))


def _pending(root: Path) -> list[dict]:
    return [
        json.loads(f.read_text(encoding="utf-8"))
        for f in sorted((root / "pending").iterdir())
    ]


def test_fix_on_a_branch_is_refused_while_the_switch_is_off(queue):
    r = _app().post("/api/dispatch", json={**REC, "mode": "edit"})
    assert r.status_code == 403
    assert _pending(queue["root"]) == []


def test_fix_on_a_branch_writes_an_operator_edit_order(queue):
    queue["edit"] = True
    r = _app().post("/api/dispatch", json={**REC, "mode": "edit"})
    assert r.status_code == 200, r.text
    (order,) = _pending(queue["root"])
    assert order["scope"] == "edit" and order["repo"] == "foundry"
    assert order["issuedBy"] == "operator"
    assert order["planRef"] == "approvals:rec:abc123abc123"


def test_investigate_stays_read_only_with_the_switch_on(queue):
    queue["edit"] = True
    r = _app().post("/api/dispatch", json={**REC, "mode": "investigate"})
    assert r.status_code == 200 and r.json()["scope"] == "read-only"


def test_an_edit_order_is_for_foundry_rows_only(queue):
    queue["edit"] = True
    r = _app().post("/api/dispatch", json={**HERMES_ROW, "mode": "edit"})
    assert r.status_code == 400
    assert _pending(queue["root"]) == []


def _finished(root: Path, order_id: str, *, scope="read-only", repo="foundry", **over):
    """A finished order and its report in done/, as the dispatcher leaves them."""
    order = {
        "id": order_id,
        "createdAt": "2026-01-01T00:00:00Z",
        "issuedBy": "operator",
        "planRef": "approvals:rec:abc123abc123",
        "repo": repo,
        "scope": scope,
        "priority": "normal",
        "goal": "Investigate the sample page and report; change nothing.\nTitle: x",
        "acceptance": ["Report names each affected page"],
        "context": "row: approvals:rec:abc123abc123",
    }
    report = {
        "id": order_id,
        "status": "done",
        "dispatchedAt": _iso(NOW),
        "finishedAt": _iso(NOW - timedelta(hours=1)),
        "issuedBy": "operator",
        "repo": repo,
        "scope": scope,
        "claude": {"status": "done", "summary": "The sample intro repeats the title."},
        **over,
    }
    (root / "done" / f"{order_id}.json").write_text(json.dumps(order), "utf-8")
    (root / "done" / f"{order_id}.report.json").write_text(json.dumps(report), "utf-8")
    return order, report


def test_build_it_carries_the_report_summary_under_the_heading(queue):
    _finished(queue["root"], WO2)
    off = _app().post("/api/dispatch/build", json={"report_id": WO2})
    assert off.status_code == 403 and _pending(queue["root"]) == []
    # The report says so too: Build it is only offered with the switch on.
    assert _app().get(f"/api/workorders/reports/{WO2}").json()["buildable"] is False
    queue["edit"] = True
    assert _app().get(f"/api/workorders/reports/{WO2}").json()["buildable"] is True
    r = _app().post("/api/dispatch/build", json={"report_id": WO2})
    assert r.status_code == 200, r.text
    (order,) = _pending(queue["root"])
    assert order["scope"] == "edit" and order["issuedBy"] == "operator"
    assert order["planRef"] == "approvals:rec:abc123abc123"
    assert order["context"].endswith(
        f"The investigation found (report {WO2}):\nThe sample intro repeats the title."
    )
    assert order["context"].startswith("row: approvals:rec:abc123abc123")
    assert len(order["goal"]) <= dr.GOAL_MAX and len(order["context"]) <= dr.CONTEXT_MAX
    # A second click finds the edit order already waiting.
    again = _app().post("/api/dispatch/build", json={"report_id": WO2})
    assert again.status_code == 409
    assert _app().get(f"/api/workorders/reports/{WO2}").json()["buildable"] is False


def test_build_it_refuses_what_is_not_a_recs_foundry_investigation(queue):
    queue["edit"] = True
    client = _app()
    assert (
        client.post("/api/dispatch/build", json={"report_id": "x"}).status_code == 400
    )
    assert (
        client.post("/api/dispatch/build", json={"report_id": WO2}).status_code == 404
    )
    _finished(queue["root"], WO2, repo="hermes")
    assert (
        client.post("/api/dispatch/build", json={"report_id": WO2}).status_code == 400
    )
    _finished(queue["root"], WO, scope="edit")
    assert client.post("/api/dispatch/build", json={"report_id": WO}).status_code == 400
    assert _pending(queue["root"]) == []


def test_a_done_investigation_does_not_block_an_edit_order(queue):
    _finished(queue["root"], WO2)
    root = queue["root"]
    assert dr.find_duplicate(root, "approvals:rec:abc123abc123") == WO2
    assert dr.find_duplicate(root, "approvals:rec:abc123abc123", "edit") is None
    _finished(root, WO, scope="edit")
    assert dr.find_duplicate(root, "approvals:rec:abc123abc123", "edit") == WO


# ---------- Part 2: the review row, Merge and Discard ----------


DIFF = {
    "stat": " brands/sample/copy.json | 4 ++--\n 1 file changed, 2 insertions(+),"
    " 2 deletions(-)",
    "patch": "diff --git a/brands/sample/copy.json b/brands/sample/copy.json\n"
    "-  old line\n+  new line\n",
}


def _edit_report(root: Path, **over):
    return _finished(
        root,
        WO,
        scope="edit",
        branch=f"wo/{WO}",
        commit="0123abcd4567",
        diff=DIFF,
        **over,
    )


@pytest.fixture
def listing(queue, monkeypatch):
    async def none():
        return None, None

    async def recs():
        return None

    monkeypatch.setattr(wr, "_hermes", none)
    monkeypatch.setattr(wr, "_trading", none)
    monkeypatch.setattr(wr, "_g1", none)
    monkeypatch.setattr(wr, "_recs", recs)
    return queue


def _waiting():
    return _app().get("/api/waiting").json()


def test_a_finished_edit_order_is_one_review_row_with_its_diff(listing):
    _edit_report(listing["root"])
    body = _waiting()
    (row,) = [i for i in body["items"] if i["kind"] == "review"]
    assert row["id"] == WO and row["lane"] == "act" and row["opens"] == "workorder"
    assert row["title"] == (
        "Review: Investigate the sample page and report; change nothing."
    )
    assert row["detail"] == "The sample intro repeats the title."
    assert row["review"] == {
        "stat": "1 file changed, 2 insertions(+), 2 deletions(-)",
        "refused": None,
        "requested": None,
    }
    c = body["counts"]
    assert c["review"] == 1 and c["workorder"] == 0 and c["workorder_done"] == 0
    assert c["act"] == 1
    # The patch comes with the one report, not the list.
    listed = _app().get("/api/workorders/reports").json()["reports"][0]
    assert listed["diff"] == {"stat": DIFF["stat"]} and listed["review"] == "review"
    one = _app().get(f"/api/workorders/reports/{WO}").json()
    assert one["diff"] == DIFF and one["commit"] == "0123abcd4567"


def test_a_review_row_does_not_age_out(listing):
    _edit_report(listing["root"], finishedAt=_iso(NOW - timedelta(days=40)))
    assert [i["kind"] for i in _waiting()["items"]] == ["review"]


def test_merge_and_discard_write_only_their_own_empty_file(listing):
    root = listing["root"]
    _edit_report(root)
    client = _app()
    far = _app("10.0.0.5").post(f"/api/workorders/{WO}/merge")
    assert far.status_code == 403 and not (root / "approvals").exists()
    assert client.post(f"/api/workorders/{WO}/merge").status_code == 200
    target = root / "approvals" / f"merge-{WO}.ok"
    assert target.read_bytes() == b""
    assert [f.name for f in (root / "approvals").iterdir()] == [f"merge-{WO}.ok"]
    assert _waiting()["items"][0]["review"]["requested"] == "merge"
    # A repeat click rewrites the file, so its time changes.
    os.utime(target, (1_000_000, 1_000_000))
    assert client.post(f"/api/workorders/{WO}/merge").status_code == 200
    assert target.stat().st_mtime > 1_000_000
    assert client.post(f"/api/workorders/{WO}/discard").status_code == 200
    assert sorted(f.name for f in (root / "approvals").iterdir()) == [
        f"discard-{WO}.ok",
        f"merge-{WO}.ok",
    ]
    assert client.post(f"/api/workorders/{WO}/approve").status_code == 400
    assert client.post("/api/workorders/..%2Fx/merge").status_code in (400, 404)


def test_merge_is_only_for_an_edit_order_still_waiting(listing):
    root = listing["root"]
    client = _app()
    assert client.post(f"/api/workorders/{WO}/merge").status_code == 404
    _finished(root, WO2)  # read-only: nothing to merge
    assert client.post(f"/api/workorders/{WO2}/merge").status_code == 400
    _edit_report(
        root, merge={"result": "merged", "at": _iso(NOW), "commit": "fedcba98"}
    )
    assert client.post(f"/api/workorders/{WO}/merge").status_code == 409
    assert client.post(f"/api/workorders/{WO}/discard").status_code == 409
    assert not (root / "approvals").exists()


def test_a_refused_merge_shows_its_reason_and_offers_merge_again(listing):
    root = listing["root"]
    _edit_report(root)
    _app().post(f"/api/workorders/{WO}/merge")
    stamp = (root / "approvals" / f"merge-{WO}.ok").stat().st_mtime * 1000
    refused = {
        "result": "refused",
        "at": _iso(NOW),
        "reason": "foundry has uncommitted changes",
        "approval": stamp,
    }
    _edit_report(root, merge=refused)
    (row,) = _waiting()["items"]
    assert row["review"]["refused"] == "foundry has uncommitted changes"
    assert row["review"]["requested"] is None  # that click was answered
    assert _app().post(f"/api/workorders/{WO}/merge").status_code == 200


def test_a_merged_order_leaves_the_list_for_filed(listing):
    _edit_report(
        listing["root"],
        merge={"result": "merged", "at": _iso(NOW), "commit": "fedcba9876543210"},
    )
    body = _waiting()
    assert body["items"] == []
    assert body["filed"]["merged"] == [
        {
            "id": WO,
            "store": "foundry",
            "title": "Merged fedcba9",
            "note": "Investigate the sample page and report; change nothing.",
        }
    ]
    c = body["counts"]
    assert c["workorder_merged"] == 1 and c["fyi"] == 1 and c["act"] == 0


def test_a_blocked_order_hermes_started_is_filed_unless_it_needs_the_operator(
    listing, monkeypatch
):
    root = listing["root"]

    def blocked(name, issued="hermes", **claude):
        doc = {
            "id": name,
            "status": "blocked",
            "dispatchedAt": _iso(NOW),
            "finishedAt": _iso(NOW - timedelta(hours=1)),
            "issuedBy": issued,
            "repo": "foundry",
            "scope": "read-only",
            "reason": "could not read the sample file",
            "claude": {"status": "blocked", "summary": "s", **claude},
        }
        (root / "blocked" / f"{name}.report.json").write_text(json.dumps(doc), "utf-8")

    quiet = "wo-20260101-sample-quiet-order-aaaaaa"
    needs = "wo-20260101-sample-needs-order-bbbbbb"
    plain = "wo-20260101-sample-plain-order-cccccc"
    mine = "wo-20260101-sample-mine-order-dddddd"
    blocked(quiet)  # no needsHuman at all
    blocked(needs, needsHuman="DECIDE whether to rewrite or unpublish the post")
    # A needsHuman line that names no operator action is still filed.
    blocked(plain, needsHuman="The sample file was not in the run's tree")
    # An operator-issued blocked report keeps today's lane, whatever it says.
    blocked(mine, issued="operator", needsHuman="The sample file was missing")

    async def hermes():
        item = {**REC, "lane": "fyi", "workorder": {"id": plain, "state": "blocked"}}
        return {"counts": {}, "items": [item]}, None

    monkeypatch.setattr(wr, "_hermes", hermes)
    body = _waiting()
    rows = sorted(i["id"] for i in body["items"] if i["kind"] == "workorder")
    assert rows == sorted([needs, mine])
    assert sorted(r["id"] for r in body["filed"]["blocked"]) == sorted([quiet, plain])
    assert body["counts"]["workorder_blocked_fyi"] == 2
    # Hermes's own workorder field passes through untouched (Part 3).
    (rec,) = [i for i in body["items"] if i["kind"] == "rec"]
    assert rec["workorder"] == {"id": plain, "state": "blocked"}


@pytest.mark.parametrize(
    "line, acts",
    [
        ("Decide which copy to keep", True),
        ("This needs your decision", True),
        ("Approve the rewrite", True),
        ("Awaiting approval", True),
        ("Choose one of the three options", True),
        ("Please confirm the takedown", True),
        ("Needs confirmation", True),
        ("Authorise the scope", True),
        ("An authorization is missing", True),
        ("Needs a sign-off", True),
        ("Needs sign off", True),
        ("No permission to read the folder", True),
        ("The credentials expired", True),
        ("Grant the sample scope", True),
        ("The page list was not in the tree", False),
        ("Undecided", False),
        ("", False),
    ],
)
def test_the_operator_action_word_list(line, acts):
    assert bool(wr.OPERATOR_ACTION.search(line)) is acts


def test_the_list_says_whether_edit_orders_are_on(listing):
    assert _waiting()["edit_scope"] is False
    listing["edit"] = True
    assert _waiting()["edit_scope"] is True


# ---------- Part 4: the mirror's standing field ----------


def test_the_g1_proxy_passes_standing_through():
    standing = {
        "publishAt": "2026-01-02T18:00:00Z",
        "lane": "alpha:short",
        "streak": 20,
    }
    item = {"approvalId": "a-1", "standing": standing, "stillUrl": "https://x/y"}
    out = g1_routes.public_item(item)
    assert out["standing"] == standing and "stillUrl" not in out
    assert g1_routes.public_item({"approvalId": "a-2"})["standing"] is None
