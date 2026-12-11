"""Tests for /api/studio (the Content page's Episodes surface, hq 0019 Part B).

Invented fixtures in a temp folder only: this repo is public, and nothing
here touches the real studio or its scheduled task."""

from __future__ import annotations

import json
import os
import subprocess
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

pytest.importorskip("fastapi", reason="openjarvis[server] not installed")

from openjarvis.server import studio_routes as sr

EID = "01ABCDEFGHJKMNPQRSTVWXYZ00"
OTHER = "01ABCDEFGHJKMNPQRSTVWXYZ11"
NOW = datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _manifest(stage="awaiting-g0", **over) -> dict:
    at = _iso(NOW - timedelta(minutes=5))
    doc = {
        "schemaVersion": 1,
        "episodeId": EID,
        "propertyId": "alpha",
        "channel": "youtube",
        "episodeClass": "sample-class",
        "targetMinutes": 8,
        "sources": ["https://example.com/a"],
        "topic": "Sample topic about budget rigs",
        "title": "SAMPLE TITLE",
        "operatorEdited": False,
        "stage": stage,
        "stages": [
            {"stage": "scripted", "at": at, "ok": True, "note": "1 pass"},
            {"stage": stage, "at": at, "ok": True},
        ],
        "cloud": {"capEpisodeUsd": 2, "spentUsd": 0, "omniAllowed": False, "items": []},
        "gpuMinutes": 3.5,
        "rewrites": 0,
    }
    return {**doc, **over}


CLAIMS = [
    {
        "id": "c1",
        "beat": 1,
        "text": "A sample fact.",
        "source": "https://example.com/a",
        "kind": "fact",
    },
    {
        "id": "c2",
        "beat": 2,
        "text": "A sample uncited fact.",
        "source": "unsourced",
        "kind": "fact",
    },
]
SCRIPT = (
    "## [Beat 1: ONE]\n\nSample beat one.\n\n## [Beat 2: TWO]\n\nSample beat two.\n"
)


def _old(path: Path) -> None:
    """Back-date a file to before the G0 stage entry, as the studio wrote it."""
    t = (NOW - timedelta(minutes=10)).timestamp()
    os.utime(path, (t, t))


@pytest.fixture
def studio(tmp_path, monkeypatch):
    data = tmp_path / "data"
    root = data / "studio"
    folder = root / "alpha" / EID
    folder.mkdir(parents=True)
    (folder / "manifest.json").write_text(json.dumps(_manifest()), encoding="utf-8")
    (folder / "script.md").write_text(SCRIPT, encoding="utf-8")
    (folder / "claims.json").write_text(json.dumps(CLAIMS), encoding="utf-8")
    (folder / "plan.json").write_text(
        json.dumps({"beats": [{"beat": 1}, {"beat": 2}]}), encoding="utf-8"
    )
    for name in ("script.md", "claims.json", "plan.json"):
        _old(folder / name)
    (root / "status.json").write_text(
        json.dumps(
            {
                "generatedAt": _iso(datetime.now(timezone.utc)),
                "paused": {"alpha": False},
                "lanes": [
                    {
                        "propertyId": "alpha",
                        "queued": 0,
                        "inProduction": 1,
                        "published30d": 0,
                        "runwayDays": 7,
                    }
                ],
                "inFlight": [
                    {
                        "episodeId": EID,
                        "propertyId": "alpha",
                        "stage": "awaiting-g0",
                        "since": _iso(NOW),
                    }
                ],
                "spend": {
                    "month": "2026-01",
                    "alpha": {"usd": 0, "capUsd": 20, "gpuMinutes": 3.5},
                },
                "lastRun": {
                    "at": _iso(datetime.now(timezone.utc)),
                    "ok": True,
                    "advanced": 1,
                },
            }
        ),
        encoding="utf-8",
    )
    (data / "foundry").mkdir()
    (data / "foundry" / "foundry-bundle.json").write_text(
        json.dumps(
            {
                "properties": [
                    {
                        "id": "alpha",
                        "commerce": {"secret": "never-read"},
                        "studio": {
                            "channelName": "SAMPLE CHANNEL",
                            "lanePerWeek": 1,
                            "cloudCapUsdPerEpisode": 2,
                            "cloudCapUsdPerMonth": 20,
                            "gpuMinutesCap": 45,
                            "firstUnlisted": 5,
                            "episodeClasses": [
                                {"id": "sample-class", "name": "Sample Class"}
                            ],
                        },
                    },
                    {"id": "beta", "studio": None},
                ]
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(sr, "_data_dir", lambda: data)
    monkeypatch.setattr(sr, "_run_last", None)
    return folder


def _client(host: str = "127.0.0.1"):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(sr.studio_router)
    return TestClient(app, client=(host, 50000))


def _set_stage(folder: Path, stage: str, **over) -> None:
    (folder / "manifest.json").write_text(
        json.dumps(_manifest(stage, **over)), encoding="utf-8"
    )


# -- reads -------------------------------------------------------------------


def test_every_route_refuses_other_hosts(studio):
    client = _client("10.0.0.5")
    for method, path in (
        ("get", "/api/studio/status"),
        ("get", "/api/studio/episodes"),
        ("get", f"/api/studio/episodes/{EID}"),
        ("get", f"/api/studio/episodes/{EID}/media/cut.mp4"),
        ("post", f"/api/studio/episodes/{EID}/g0"),
        ("post", "/api/studio/run"),
        ("post", "/api/studio/pause/alpha"),
        ("delete", "/api/studio/pause/alpha"),
        ("post", f"/api/studio/episodes/{EID}/action"),
    ):
        body = {"json": {"decision": "reject"}} if path.endswith("/g0") else {}
        if path.endswith("/action"):
            body = {"json": {"action": "reject"}}
        assert getattr(client, method)(path, **body).status_code == 403, path
    resp = client.put(
        f"/api/studio/episodes/{EID}/script", json={"version": "x", "script": "x"}
    )
    assert resp.status_code == 403


def test_unconfigured_data_dir_is_404(monkeypatch):
    monkeypatch.setattr(sr, "_data_dir", lambda: None)
    assert _client().get("/api/studio/status").status_code == 404


def test_status_adds_channels_flags_and_age_without_other_bundle_keys(studio):
    (studio.parent.parent / "pause").mkdir()
    (studio.parent.parent / "pause" / "alpha").write_text("x")
    body = _client().get("/api/studio/status").json()

    assert body["paused"] == {"alpha": True}  # the flag file wins over status.json
    assert body["published"] == {"alpha": 0}
    assert body["channels"]["alpha"]["channelName"] == "SAMPLE CHANNEL"
    assert body["channels"]["alpha"]["gpuMinutesCap"] == 45
    assert "beta" not in body["channels"]
    assert "never-read" not in json.dumps(body)
    assert body["stale"] is False and body["age_seconds"] < 60


def test_status_without_a_run_is_404(studio):
    (studio.parent.parent / "status.json").unlink()
    assert _client().get("/api/studio/status").status_code == 404


def test_episode_list_and_property_filter(studio):
    client = _client()
    rows = client.get("/api/studio/episodes").json()["episodes"]
    assert [r["episodeId"] for r in rows] == [EID]
    assert rows[0]["stage"] == "awaiting-g0" and rows[0]["g0Pending"] is False
    assert client.get("/api/studio/episodes?property=beta").json() == {"episodes": []}
    assert client.get("/api/studio/episodes?property=../x").status_code == 400


def test_episode_detail(studio):
    body = _client().get(f"/api/studio/episodes/{EID}").json()
    assert body["script"] == SCRIPT
    assert body["claims"] == CLAIMS
    assert body["edited"] is False
    assert body["visibility"] == {"visibility": "unlisted", "number": 1, "first": 5}
    assert body["media"] == {"cut": None, "short": None, "thumbs": [], "shorts": {}}
    assert len(body["version"]) == 64


def test_visibility_turns_public_after_the_first_five(studio):
    (studio.parent / "published.json").write_text(
        json.dumps([f"e{i}" for i in range(5)])
    )
    body = _client().get(f"/api/studio/episodes/{EID}").json()
    assert body["visibility"] == {"visibility": "public", "number": 6, "first": 5}


@pytest.mark.parametrize(
    "eid", ["not-an-id", "01abcdefghjkmnpqrstvwxyz00", "..%2F..%2Fx"]
)
def test_bad_episode_ids(studio, eid):
    assert _client().get(f"/api/studio/episodes/{eid}").status_code in (400, 404)


def test_unknown_episode_is_404(studio):
    assert _client().get(f"/api/studio/episodes/{OTHER}").status_code == 404


# -- media -------------------------------------------------------------------


def test_media_serves_only_the_episode_files(studio):
    (studio / "thumbs").mkdir()
    (studio / "thumbs" / "thumb-1.jpg").write_bytes(b"\xff\xd8sample")
    (studio / "short.mp4").write_bytes(b"sample-video")
    client = _client()

    resp = client.get(f"/api/studio/episodes/{EID}/media/thumbs/thumb-1.jpg")
    assert resp.status_code == 200 and resp.headers["content-type"] == "image/jpeg"
    resp = client.get(f"/api/studio/episodes/{EID}/media/short.mp4")
    assert resp.status_code == 200 and resp.content == b"sample-video"
    assert client.get(f"/api/studio/episodes/{EID}/media/cut.mp4").status_code == 404
    for bad in (
        "manifest.json",
        "script.md",
        "../../status.json",
        "thumbs/../manifest.json",
        "thumbs/x.txt",
        "a/b/c.jpg",
    ):
        assert client.get(f"/api/studio/episodes/{EID}/media/{bad}").status_code in (
            400,
            404,
        ), bad


# -- script edit -------------------------------------------------------------


def _version(client) -> str:
    return client.get(f"/api/studio/episodes/{EID}").json()["version"]


def test_script_edit_writes_atomically_and_marks_edited(studio):
    client = _client()
    new = SCRIPT.replace("Sample beat one.", "An edited beat one.")
    claims = [{**CLAIMS[0], "text": "An edited fact."}, CLAIMS[1]]
    resp = client.put(
        f"/api/studio/episodes/{EID}/script",
        json={"version": _version(client), "script": new, "claims": claims},
    )
    assert resp.status_code == 200
    assert (studio / "script.md").read_text(encoding="utf-8") == new
    assert (
        json.loads((studio / "claims.json").read_text())[0]["text"] == "An edited fact."
    )
    assert not list(studio.glob(".*.tmp"))
    assert client.get(f"/api/studio/episodes/{EID}").json()["edited"] is True


def test_script_edit_with_a_stale_version_is_409(studio):
    client = _client()
    resp = client.put(
        f"/api/studio/episodes/{EID}/script", json={"version": "0" * 64, "script": "x"}
    )
    assert resp.status_code == 409
    assert (studio / "script.md").read_text(encoding="utf-8") == SCRIPT


@pytest.mark.parametrize(
    "stage", ["scripting", "narrating", "at-g1", "rewrite-requested"]
)
def test_script_edit_only_at_g0(studio, stage):
    client = _client()
    version = _version(client)
    _set_stage(studio, stage)
    resp = client.put(
        f"/api/studio/episodes/{EID}/script", json={"version": version, "script": "x"}
    )
    assert resp.status_code == 409


@pytest.mark.parametrize(
    "claims",
    [
        [CLAIMS[0]],  # removed one
        [*CLAIMS, {**CLAIMS[0], "id": "c9"}],  # added one
        [{**CLAIMS[0], "kind": "rumour"}, CLAIMS[1]],
        [{**CLAIMS[0], "source": "http://example.com"}, CLAIMS[1]],
        [{**CLAIMS[0], "text": " "}, CLAIMS[1]],
    ],
)
def test_bad_claim_edits_are_400(studio, claims):
    client = _client()
    resp = client.put(
        f"/api/studio/episodes/{EID}/script",
        json={"version": _version(client), "claims": claims},
    )
    assert resp.status_code == 400
    assert json.loads((studio / "claims.json").read_text()) == CLAIMS


def test_claim_edit_keeps_the_studio_keys(studio):
    client = _client()
    claims = [{"id": "c1", "text": "Edited.", "source": "", "kind": "lore"}, CLAIMS[1]]
    client.put(
        f"/api/studio/episodes/{EID}/script",
        json={"version": _version(client), "claims": claims},
    )
    saved = json.loads((studio / "claims.json").read_text())[0]
    assert saved == {
        "id": "c1",
        "beat": 1,
        "text": "Edited.",
        "source": "",
        "kind": "lore",
    }


# -- G0 ----------------------------------------------------------------------


def _g0(client, **body):
    return client.post(f"/api/studio/episodes/{EID}/g0", json=body)


def test_approve_needs_every_claim_checked(studio):
    client = _client()
    resp = _g0(client, decision="approve", claimsChecked=["c1"])
    assert resp.status_code == 400
    assert not (studio / "g0.json").exists()


def test_approve_writes_g0_json(studio):
    resp = _g0(
        _client(),
        decision="approve",
        claimsChecked=["c1", "c2", "zz"],
        motion="off",
        note=" ok ",
    )
    assert resp.status_code == 200
    g0 = json.loads((studio / "g0.json").read_text())
    assert g0["decision"] == "approve"
    assert g0["claimsChecked"] == ["c1", "c2"]
    # v0.4: an unticked switch writes motion "off" and nothing else about motion.
    assert g0["motion"] == "off" and "omni" not in g0
    assert g0["note"] == "ok" and g0["edited"] is False
    assert datetime.fromisoformat(g0["at"].replace("Z", "+00:00"))


def test_a_ticked_switch_writes_no_motion_key_and_never_omni_false(studio):
    resp = _g0(_client(), decision="approve", claimsChecked=["c1", "c2"])
    assert resp.status_code == 200
    g0 = json.loads((studio / "g0.json").read_text())
    assert "motion" not in g0 and "omni" not in g0


def test_motion_on_is_kept_and_other_values_are_refused(studio):
    client = _client()
    assert (
        _g0(
            client, decision="approve", claimsChecked=["c1", "c2"], motion="maybe"
        ).status_code
        == 400
    )
    assert not (studio / "g0.json").exists()
    resp = _g0(client, decision="approve", claimsChecked=["c1", "c2"], motion="on")
    assert resp.status_code == 200 and resp.json()["motion"] == "on"


def test_an_edit_marks_the_decision_edited_even_after_a_reload(studio):
    (studio / "script.md").write_text(SCRIPT + "\n")  # mtime now, after the stage entry
    _g0(_client(), decision="reject")
    assert json.loads((studio / "g0.json").read_text())["edited"] is True


def test_rewrite_needs_a_note_and_stops_at_two(studio):
    client = _client()
    assert _g0(client, decision="rewrite").status_code == 400
    _set_stage(studio, "awaiting-g0", rewrites=2)
    assert _g0(client, decision="rewrite", note="tighter").status_code == 409
    _set_stage(studio, "awaiting-g0", rewrites=1)
    resp = _g0(client, decision="rewrite", note="tighter", motion="off")
    assert resp.status_code == 200 and "motion" not in resp.json()


def test_a_waiting_decision_blocks_another_and_the_edit(studio):
    client = _client()
    version = _version(client)
    assert _g0(client, decision="reject").status_code == 200
    assert _g0(client, decision="reject").status_code == 409
    resp = client.put(
        f"/api/studio/episodes/{EID}/script", json={"version": version, "script": "x"}
    )
    assert resp.status_code == 409


@pytest.mark.parametrize("stage", ["queued", "narrating", "at-g1", "published"])
def test_g0_only_at_g0(studio, stage):
    _set_stage(studio, stage)
    assert _g0(_client(), decision="reject").status_code == 409


def test_g0_refuses_unknown_decisions_and_long_notes(studio):
    client = _client()
    assert _g0(client, decision="publish").status_code == 400
    assert _g0(client, decision="reject", note="x" * 1001).status_code == 400


# -- publish.json ------------------------------------------------------------

PUBLISH = {
    "title": "  Sample   title ",
    "description": "A sample.",
    "tags": ["one", " two "],
    "thumbnail": "thumb-2.jpg",
}


def _thumbs(folder: Path) -> None:
    (folder / "thumbs").mkdir()
    for i in (1, 2, 3):
        (folder / "thumbs" / f"thumb-{i}.jpg").write_bytes(b"x")


def test_publish_writes_the_file_foundry_reads(studio):
    _thumbs(studio)
    _set_stage(studio, "assembling", assembledAt=_iso(NOW))
    resp = _client().put(f"/api/studio/episodes/{EID}/publish", json=PUBLISH)
    assert resp.status_code == 200
    assert json.loads((studio / "publish.json").read_text()) == {
        "title": "Sample title",
        "description": "A sample.",
        "tags": ["one", "two"],
        "thumbnail": "thumb-2.jpg",
    }


def test_publish_waits_for_thumbnails(studio):
    assert (
        _client().put(f"/api/studio/episodes/{EID}/publish", json=PUBLISH).status_code
        == 409
    )


@pytest.mark.parametrize(
    "bad",
    [
        {"title": "x"},
        {"title": "x" * 101},
        {"title": "A <b> title"},
        {"description": "x" * 5001},
        {"description": "a > b"},
        {"tags": ["x" * 90] * 6},
        {"thumbnail": "thumb-9.jpg"},
        {"thumbnail": "../manifest.json"},
    ],
)
def test_publish_checks_as_submit_does(studio, bad):
    _thumbs(studio)
    resp = _client().put(f"/api/studio/episodes/{EID}/publish", json={**PUBLISH, **bad})
    assert resp.status_code == 400
    assert not (studio / "publish.json").exists()


@pytest.mark.parametrize(
    "stage", ["scanning", "at-g1", "publishing", "published", "rejected"]
)
def test_publish_only_before_g1(studio, stage):
    _thumbs(studio)
    _set_stage(studio, stage)
    assert (
        _client().put(f"/api/studio/episodes/{EID}/publish", json=PUBLISH).status_code
        == 409
    )


def test_publish_after_submit_is_refused_even_when_stopped(studio):
    _thumbs(studio)
    _set_stage(studio, "stopped", executionArn="arn:sample")
    assert (
        _client().put(f"/api/studio/episodes/{EID}/publish", json=PUBLISH).status_code
        == 409
    )


# -- controls ----------------------------------------------------------------


def test_pause_and_resume_write_the_flag_file(studio):
    client = _client()
    flag = studio.parent.parent / "pause" / "alpha"
    assert client.post("/api/studio/pause/alpha").json() == {
        "propertyId": "alpha",
        "paused": True,
    }
    assert flag.is_file()
    assert client.post("/api/studio/pause/alpha").status_code == 200  # idempotent
    assert client.delete("/api/studio/pause/alpha").json()["paused"] is False
    assert not flag.exists()
    assert client.delete("/api/studio/pause/alpha").status_code == 200


def test_pause_refuses_unknown_channels(studio):
    client = _client()
    assert client.post("/api/studio/pause/beta").status_code == 404
    assert client.post("/api/studio/pause/..").status_code in (400, 404)
    assert not (studio.parent.parent / "pause" / "beta").exists()


class _Done:
    returncode = 0
    stdout = "SUCCESS"
    stderr = ""


def test_run_starts_the_task_then_cools_down(studio, monkeypatch):
    calls = []
    monkeypatch.setattr(sr.sys, "platform", "win32")
    monkeypatch.setattr(
        sr.subprocess, "run", lambda args, **kw: calls.append(args) or _Done()
    )
    client = _client()

    assert client.post("/api/studio/run").status_code == 202
    assert calls == [["schtasks", "/Run", "/TN", sr.STUDIO_TASK]]
    resp = client.post("/api/studio/run")
    assert resp.status_code == 429 and int(resp.headers["Retry-After"]) > 0
    assert len(calls) == 1

    monkeypatch.setattr(sr, "_run_last", time.monotonic() - sr.RUN_COOLDOWN_S - 1)
    assert client.post("/api/studio/run").status_code == 202


def test_run_reports_an_unregistered_task(studio, monkeypatch):
    class Missing:
        returncode = 1
        stdout = ""
        stderr = "ERROR: The system cannot find the file specified.\r\n"

    monkeypatch.setattr(sr.sys, "platform", "win32")
    monkeypatch.setattr(sr.subprocess, "run", lambda *a, **k: Missing())
    resp = _client().post("/api/studio/run")
    assert resp.status_code == 503
    assert "cannot find" in resp.json()["detail"]
    assert sr._run_last is None  # a failed start doesn't start the cooldown


def test_run_timeout_is_503(studio, monkeypatch):
    def boom(*a, **k):
        raise subprocess.TimeoutExpired("schtasks", 10)

    monkeypatch.setattr(sr.sys, "platform", "win32")
    monkeypatch.setattr(sr.subprocess, "run", boom)
    assert _client().post("/api/studio/run").status_code == 503


# -- v0.1.3 / v0.1.4 additions -------------------------------------------------


def test_the_card_carries_the_studio_wait_note(studio):
    m = _manifest("visualizing")
    m["stages"].append(
        {
            "stage": "visualizing",
            "at": m["stages"][-1]["at"],
            "ok": True,
            "note": "waiting for the fixed text",
        }
    )
    (studio / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
    row = _client().get("/api/studio/episodes").json()["episodes"][0]
    assert row["stageNote"] == "waiting for the fixed text"


def test_no_note_from_an_earlier_stage(studio):
    row = _client().get("/api/studio/episodes").json()["episodes"][0]
    assert row["stageNote"] is None  # "1 pass" belongs to scripted, not awaiting-g0


def test_the_card_names_the_seed_and_proposal_it_came_from(studio):
    """v1.37.1: the Content page ties a queued proposal to its episode."""
    row = _client().get("/api/studio/episodes").json()["episodes"][0]
    assert row["signalId"] is None and row["proposalId"] is None

    m = _manifest("narrating")
    m["signalId"] = "sig-1"
    m["proposalId"] = "00000000-0000-4000-8000-000000000001"
    (studio / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
    row = _client().get("/api/studio/episodes").json()["episodes"][0]
    assert row["signalId"] == "sig-1"
    assert row["proposalId"] == "00000000-0000-4000-8000-000000000001"

    m["signalId"] = {"not": "text"}
    (studio / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
    assert (
        _client().get("/api/studio/episodes").json()["episodes"][0]["signalId"] is None
    )


def test_source_index_names_the_sources_when_the_snapshot_exists(studio):
    client = _client()
    assert client.get(f"/api/studio/episodes/{EID}").json()["sourceIndex"] is None
    (studio / "sources").mkdir()
    (studio / "sources" / "index.json").write_text(
        json.dumps(
            [{"n": 1, "url": "https://example.com/a", "fetchedAt": "x", "chars": 9}]
        )
    )
    body = client.get(f"/api/studio/episodes/{EID}").json()
    assert body["sourceIndex"] == [{"n": 1, "url": "https://example.com/a"}]


# -- v0.4.5: action.json and the lane queue ----------------------------------


def _hold(root: Path, episode_id: str = EID) -> None:
    """status.json names the episode's seed as still held (v0.4.5)."""
    status = json.loads((root / "status.json").read_text(encoding="utf-8"))
    status["lanes"][0]["heldSeeds"] = [
        {"episodeId": episode_id, "signalId": "sig-1", "stage": "stopped", "title": "T"}
    ]
    status["lanes"][0]["queue"] = [
        {
            "signalId": "sig-2",
            "title": "Sample queued topic",
            "episodeClass": "sample-class",
            "createdAt": _iso(NOW),
            "source": "operator",
            "waitingForPost": True,
        }
    ]
    (root / "status.json").write_text(json.dumps(status), encoding="utf-8")


def _action(client, **body):
    return client.post(f"/api/studio/episodes/{EID}/action", json=body)


def test_retry_writes_exactly_action_note_and_at(studio):
    _set_stage(studio, "stopped", stoppedReason="narration failed")
    resp = _action(_client(), action="retry", note="  try  again ")
    assert resp.status_code == 200
    doc = json.loads((studio / "action.json").read_text(encoding="utf-8"))
    assert list(doc) == ["action", "note", "at"]
    assert doc["action"] == "retry" and doc["note"] == "try again"
    assert doc["at"].endswith("Z") and resp.json() == doc
    assert not list(studio.glob(".action.json.*"))  # written atomically


def test_an_empty_note_is_left_out(studio):
    _set_stage(studio, "stopped")
    assert _action(_client(), action="reject").status_code == 200
    doc = json.loads((studio / "action.json").read_text(encoding="utf-8"))
    assert list(doc) == ["action", "at"]


@pytest.mark.parametrize(
    "action,stage,why",
    [
        ("retry", "awaiting-g0", "stopped"),
        ("retry", "rejected", "stopped"),
        ("reject", "scanning", "reject it at G1"),
        ("reject", "at-g1", "reject it at G1"),
        ("reject", "publishing", "reject it at G1"),
        ("reject", "published", "already published"),
        ("reject", "rejected", "already rejected"),
        ("requeue", "narrating", "rejected or stopped"),
        ("requeue", "published", "rejected or stopped"),
    ],
)
def test_the_stage_rules_refuse_an_action(studio, action, stage, why):
    _set_stage(studio, stage)
    _hold(studio.parent.parent)
    resp = _action(_client(), action=action)
    assert resp.status_code == 400 and why in resp.json()["detail"]
    assert not (studio / "action.json").exists()


@pytest.mark.parametrize(
    "stage",
    [
        "queued",
        "scripting",
        "scripted",
        "awaiting-g0",
        "rewrite-requested",
        "narrating",
        "visualizing",
        "assembling",
        "stopped",
    ],
)
def test_reject_is_allowed_before_the_pipeline_and_when_stopped(studio, stage):
    _set_stage(studio, stage)
    assert _action(_client(), action="reject", note="n").status_code == 200


def test_requeue_needs_the_seed_still_held(studio):
    client = _client()
    _set_stage(studio, "rejected")
    resp = _action(client, action="requeue")
    assert resp.status_code == 400 and "no longer holds" in resp.json()["detail"]
    _hold(studio.parent.parent)
    assert _action(client, action="requeue").status_code == 200
    (studio / "action.json").unlink()
    _set_stage(studio, "rejected", seedReleasedAt=_iso(NOW))
    resp = _action(client, action="requeue")
    assert resp.status_code == 400 and "already back" in resp.json()["detail"]


def test_a_second_action_waits_for_the_first(studio):
    client = _client()
    _set_stage(studio, "stopped")
    assert _action(client, action="retry").status_code == 200
    resp = _action(client, action="reject")
    assert resp.status_code == 409
    assert (
        resp.json()["detail"]
        == "an action is already waiting for the studio's next run"
    )
    doc = json.loads((studio / "action.json").read_text(encoding="utf-8"))
    assert doc["action"] == "retry"


def test_unknown_actions_and_long_notes_are_400(studio):
    client = _client()
    _set_stage(studio, "stopped")
    assert _action(client, action="pause").status_code == 400
    assert _action(client, action="retry", note="x" * 1001).status_code == 400
    assert not (studio / "action.json").exists()


def test_the_summary_carries_the_pending_action_and_the_held_seed(studio):
    client = _client()
    _set_stage(studio, "stopped", stoppedReason="render failed")
    row = client.get("/api/studio/episodes").json()["episodes"][0]
    assert row["actionPending"] is None and row["seedHeld"] is False
    _hold(studio.parent.parent)
    _action(client, action="retry", note="again")
    row = client.get("/api/studio/episodes").json()["episodes"][0]
    assert row["actionPending"]["action"] == "retry"
    assert row["actionPending"]["note"] == "again"
    assert row["seedHeld"] is True
    detail = client.get(f"/api/studio/episodes/{EID}").json()
    assert detail["summary"]["actionPending"]["action"] == "retry"
    assert detail["actionHistory"] == []
    # The studio consumed it: renamed, and the outcome is the last stage note.
    (studio / "action.json").rename(studio / "action.2026-01-01T00-00-00Z.json")
    detail = client.get(f"/api/studio/episodes/{EID}").json()
    assert detail["summary"]["actionPending"] is None
    assert detail["actionHistory"][0]["action"] == "retry"


def test_status_passes_the_lane_queue_and_held_seeds_through(studio):
    _hold(studio.parent.parent)
    lane = _client().get("/api/studio/status").json()["lanes"][0]
    assert lane["queue"][0]["waitingForPost"] is True
    assert lane["heldSeeds"][0]["episodeId"] == EID


# -- v0.5: canon claims, the link action, per-beat Shorts, pause reasons ------

CANON = "canon:kernel/sample-canon.md#Sample heading"


def _canon_episode(folder: Path) -> list[dict]:
    """An episode with one web fact and one canon claim (v0.5 F3)."""
    claims = [CLAIMS[0], {**CLAIMS[1], "source": CANON, "kind": "canon"}]
    (folder / "claims.json").write_text(json.dumps(claims), encoding="utf-8")
    _old(folder / "claims.json")
    _set_stage(folder, "awaiting-g0", canonSources=[CANON.removeprefix("canon:")])
    (folder / "sources").mkdir(exist_ok=True)
    (folder / "sources" / "index.json").write_text(
        json.dumps(
            [
                {"n": 1, "url": CANON, "fetchedAt": _iso(NOW), "chars": 10},
                {"n": 2, "url": "https://example.com/a", "fetchedAt": _iso(NOW)},
            ]
        ),
        encoding="utf-8",
    )
    return claims


def test_a_canon_claim_keeps_its_kind_and_source_through_an_edit(studio):
    claims = _canon_episode(studio)
    client = _client()
    detail = client.get(f"/api/studio/episodes/{EID}").json()
    assert detail["claims"][1]["kind"] == "canon"
    assert {"n": 1, "url": CANON} in detail["sourceIndex"]
    edited = [claims[0], {**claims[1], "text": "An edited canon line."}]
    resp = client.put(
        f"/api/studio/episodes/{EID}/script",
        json={"version": _version(client), "claims": edited, "script": SCRIPT + "x"},
    )
    assert resp.status_code == 200
    saved = json.loads((studio / "claims.json").read_text(encoding="utf-8"))
    assert saved[1] == {
        "id": "c2",
        "beat": 2,
        "text": "An edited canon line.",
        "source": CANON,
        "kind": "canon",
    }
    resp = _g0(client, decision="approve", claimsChecked=["c1", "c2"])
    assert resp.status_code == 200
    assert json.loads((studio / "claims.json").read_text())[1]["kind"] == "canon"


@pytest.mark.parametrize(
    "change",
    [
        {"kind": "fact"},  # a canon: source with another kind
        {"kind": "lore"},
        {"source": "canon:kernel/elsewhere.md"},  # not this episode's canon
        {"source": "https://example.com/a"},  # canon needs a canon: source
    ],
)
def test_bad_canon_edits_are_400(studio, change):
    claims = _canon_episode(studio)
    client = _client()
    resp = client.put(
        f"/api/studio/episodes/{EID}/script",
        json={
            "version": _version(client),
            "claims": [claims[0], {**claims[1], **change}],
        },
    )
    assert resp.status_code == 400
    assert json.loads((studio / "claims.json").read_text()) == claims


def test_a_fact_may_become_canon_on_one_of_the_episodes_canon_sources(studio):
    claims = _canon_episode(studio)
    client = _client()
    fact = {**claims[0], "kind": "canon", "source": CANON}
    resp = client.put(
        f"/api/studio/episodes/{EID}/script",
        json={"version": _version(client), "claims": [fact, claims[1]]},
    )
    assert resp.status_code == 200


SHORTS = [
    {"beat": 2, "heading": "TWO", "state": "pending", "attempt": 0, "at": "x"},
    {"beat": 3, "heading": "THREE", "state": "failed", "attempt": 1, "at": "x"},
]


@pytest.mark.parametrize(
    "url",
    [
        "https://www.youtube.com/watch?v=abc123XYZ",
        "https://youtube.com/watch?v=abc123XYZ&t=4",
        "https://youtu.be/abc123XYZ",
    ],
)
def test_link_writes_the_url_on_a_published_episode_with_shorts(studio, url):
    _set_stage(studio, "published", shorts=SHORTS)
    resp = _action(_client(), action="link", url=f" {url} ")
    assert resp.status_code == 200
    doc = json.loads((studio / "action.json").read_text(encoding="utf-8"))
    assert list(doc) == ["action", "url", "at"]
    assert doc["action"] == "link" and doc["url"] == url


@pytest.mark.parametrize(
    "url,why",
    [
        ("https://www.youtube.com/shorts/abc123XYZ", "Shorts URL"),
        ("https://example.com/watch?v=abc123XYZ", "watch or youtu.be"),
        ("http://youtu.be/abc123XYZ", "watch or youtu.be"),
        ("https://www.youtube.com/watch?v=", "watch or youtu.be"),
        ("", "watch or youtu.be"),
    ],
)
def test_link_refuses_shorts_and_non_youtube_urls(studio, url, why):
    _set_stage(studio, "published", shorts=SHORTS)
    resp = _action(_client(), action="link", url=url)
    assert resp.status_code == 400 and why in resp.json()["detail"]
    assert not (studio / "action.json").exists()


@pytest.mark.parametrize(
    "stage,over,why",
    [
        ("at-g1", {"shorts": SHORTS}, "only a published episode"),
        ("published", {}, "no Short beats"),
        (
            "published",
            {"shorts": SHORTS, "episodeUrl": "https://youtu.be/a1b2c3"},
            "already linked",
        ),
    ],
)
def test_link_is_offered_only_on_an_unlinked_published_episode(
    studio, stage, over, why
):
    _set_stage(studio, stage, **over)
    resp = _action(_client(), action="link", url="https://youtu.be/abc123XYZ")
    assert resp.status_code == 400 and why in resp.json()["detail"]


def test_retry_on_a_published_episode_needs_a_failed_short(studio):
    client = _client()
    _set_stage(studio, "published", shorts=[SHORTS[0]])
    resp = _action(client, action="retry")
    assert resp.status_code == 400 and "no failed Short" in resp.json()["detail"]
    _set_stage(studio, "published", shorts=SHORTS)
    assert _action(client, action="retry").status_code == 200


@pytest.mark.parametrize("stage", ["submitted", "upload-failed"])
def test_link_confirms_a_hand_upload_waiting_on_postiz(studio, stage):
    # v0.5.1: link works from both Postiz stages, Shorts or not.
    _set_stage(studio, stage)
    resp = _action(_client(), action="link", url="https://youtu.be/abc123XYZ")
    assert resp.status_code == 200
    doc = json.loads((studio / "action.json").read_text(encoding="utf-8"))
    assert doc["action"] == "link"


@pytest.mark.parametrize(
    "action,stage,why",
    [
        ("retry", "submitted", "Postiz already has its post"),
        ("retry", "upload-failed", "Postiz already has its post"),
        ("reject", "submitted", "Delete it in Postiz first"),
        ("requeue", "upload-failed", "rejected or stopped"),
    ],
)
def test_postiz_stages_refuse_as_the_studio_does(studio, action, stage, why):
    _set_stage(studio, stage)
    resp = _action(_client(), action=action)
    assert resp.status_code == 400 and why in resp.json()["detail"]
    assert not (studio / "action.json").exists()


def test_reject_is_allowed_once_the_upload_failed(studio):
    _set_stage(studio, "upload-failed")
    assert _action(_client(), action="reject").status_code == 200


def test_shorts_media_is_listed_and_served(studio):
    shorts = studio / "shorts"
    shorts.mkdir()
    (shorts / "beat-2.mp4").write_bytes(b"short-two")
    (shorts / "beat-2-card.png").write_bytes(b"\x89PNG")
    (shorts / "notes.txt").write_text("no")
    client = _client()
    _set_stage(studio, "published", shorts=SHORTS, episodeUrl="https://youtu.be/a1b2c3")
    detail = client.get(f"/api/studio/episodes/{EID}").json()
    assert detail["media"]["shorts"] == {"beat-2-card.png": 4, "beat-2.mp4": 9}
    assert detail["summary"]["shortStates"] == ["pending", "failed"]
    assert detail["summary"]["episodeUrl"] == "https://youtu.be/a1b2c3"
    resp = client.get(f"/api/studio/episodes/{EID}/media/shorts/beat-2.mp4")
    assert resp.status_code == 200 and resp.content == b"short-two"
    resp = client.get(f"/api/studio/episodes/{EID}/media/shorts/beat-2-card.png")
    assert resp.headers["content-type"] == "image/png"
    for bad in ("shorts/notes.txt", "shorts/../manifest.json", "shorts/a/b.mp4"):
        assert client.get(f"/api/studio/episodes/{EID}/media/{bad}").status_code in (
            400,
            404,
        ), bad


def test_status_carries_the_pause_flags_first_line(studio):
    root = studio.parent.parent
    client = _client()
    assert client.get("/api/studio/status").json()["pauseReasons"] == {}
    (root / "pause").mkdir()
    (root / "pause" / "alpha").write_text(
        "\n2026-01-20 sample-ledger-line 81%\nmore\n", encoding="utf-8"
    )
    doc = client.get("/api/studio/status").json()
    assert doc["paused"]["alpha"] is True
    assert doc["pauseReasons"] == {"alpha": "2026-01-20 sample-ledger-line 81%"}


# -- the visual plan at G0 and render again (v0.7) ---------------------------

PLAN = {
    "episodeId": EID,
    "title": "SAMPLE TITLE",
    "shortBeat": 2,
    "pullQuote": {"beat": 1, "text": "A sample line."},
    "beats": [
        {
            "beat": 1,
            "heading": "ONE",
            "words": 120,
            "visual": {
                "kind": "motion",
                "scene": "A sample workshop at dusk.",
                "shots": ["wide from the door", "the bench up close", "from above"],
                "motion": True,
            },
            "sound": "room tone",
            "claimIds": ["c1"],
        },
        {
            "beat": 2,
            "heading": "TWO",
            "visual": {
                "kind": "scene",
                "scene": "A sample road at noon.",
                "shots": ["wide", "the verge"],
                "motion": False,
                "overlay": {"kind": "chart", "chart": {"rows": [1, 2.5]}},
            },
        },
        {"beat": 3, "heading": "THREE", "visual": {"kind": "chart", "chart": {}}},
    ],
    "salesLine": "kept as read",
}
SHOTS = ["a new wide", "a new close", "a new high angle"]


def _plan(folder: Path) -> None:
    (folder / "plan.json").write_text(json.dumps(PLAN), encoding="utf-8")
    _old(folder / "plan.json")


def _put_plan(client, beats, version=None):
    return client.put(
        f"/api/studio/episodes/{EID}/plan",
        json={"version": version or _version(client), "beats": beats},
    )


def test_a_plan_edit_changes_only_the_scene_and_the_sub_scenes(studio):
    _plan(studio)
    client = _client()
    before = client.get(f"/api/studio/episodes/{EID}").json()
    assert before["edited"] is False and before["planEdited"] is False
    resp = _put_plan(
        client,
        [{"beat": 2, "scene": "  An edited road at dawn. ", "shots": SHOTS}],
        before["version"],
    )
    assert resp.status_code == 200
    assert resp.json()["edited"] is True
    assert resp.json()["version"] != before["version"]
    saved = json.loads((studio / "plan.json").read_text(encoding="utf-8"))
    want = json.loads(json.dumps(PLAN))
    want["beats"][1]["visual"]["scene"] = "An edited road at dawn."
    want["beats"][1]["visual"]["shots"] = SHOTS
    assert saved == want
    # Every key stays where the studio put it.
    assert list(saved) == list(PLAN)
    assert list(saved["beats"][1]["visual"]) == list(PLAN["beats"][1]["visual"])
    assert not list(studio.glob(".*.tmp"))
    after = client.get(f"/api/studio/episodes/{EID}").json()
    assert after["edited"] is True and after["planEdited"] is True
    assert after["version"] == resp.json()["version"]


def test_one_version_carries_from_the_plan_editor_to_the_script_editor(studio):
    _plan(studio)
    client = _client()
    first = _version(client)
    edit = [{"beat": 1, "scene": "An edited workshop.", "shots": SHOTS}]
    second = _put_plan(client, edit, first).json()["version"]
    stale = client.put(
        f"/api/studio/episodes/{EID}/script", json={"version": first, "script": "x"}
    )
    assert stale.status_code == 409
    saved = client.put(
        f"/api/studio/episodes/{EID}/script",
        json={"version": second, "script": SCRIPT + "more\n"},
    )
    assert saved.status_code == 200
    # ... and back: the plan editor's old version is stale after a script save.
    assert _put_plan(client, edit, second).status_code == 409
    assert _put_plan(client, edit, saved.json()["version"]).status_code == 200


@pytest.mark.parametrize(
    "beat,why",
    [
        ({"beat": 9, "scene": "s", "shots": SHOTS}, "Beat 9 is not in the plan"),
        ({"beat": 3, "scene": "s", "shots": SHOTS}, "only scene and motion"),
        ({"beat": 2, "scene": "  ", "shots": SHOTS}, "the main scene is empty"),
        ({"beat": 2, "scene": "s", "shots": SHOTS[:2]}, "three sub-scenes, not 2"),
        ({"beat": 2, "scene": "s", "shots": [*SHOTS, "d"]}, "sub-scenes, not 4"),
        ({"beat": 2, "scene": "s", "shots": ["a", "", "c"]}, "sub-scene 2 is empty"),
        ({"beat": 2, "scene": "a\nb", "shots": SHOTS}, "main scene is one line"),
        ({"beat": 2, "scene": "s", "shots": ["a", "b", "c\rd"]}, "3 is one line"),
        ({"beat": 2, "scene": "x" * 301, "shots": SHOTS}, "at most 300"),
        ({"beat": 2, "scene": "s", "shots": ["a", "x" * 121, "c"]}, "at most 120"),
        ({"scene": "s", "shots": SHOTS}, "names its beat"),
    ],
)
def test_a_bad_plan_edit_is_400_in_plain_words(studio, beat, why):
    _plan(studio)
    resp = _put_plan(_client(), [beat])
    assert resp.status_code == 400 and why in resp.json()["detail"]
    assert json.loads((studio / "plan.json").read_text(encoding="utf-8")) == PLAN


def test_a_plan_edit_needs_a_beat_and_never_names_one_twice(studio):
    _plan(studio)
    client = _client()
    assert _put_plan(client, []).status_code == 400
    one = {"beat": 1, "scene": "s", "shots": SHOTS}
    resp = _put_plan(client, [one, one])
    assert resp.status_code == 400 and "named twice" in resp.json()["detail"]


@pytest.mark.parametrize("stage", ["scripted", "narrating", "assembling", "at-g1"])
def test_a_plan_edit_only_at_g0(studio, stage):
    _plan(studio)
    client = _client()
    version = _version(client)
    _set_stage(studio, stage)
    resp = _put_plan(client, [{"beat": 1, "scene": "s", "shots": SHOTS}], version)
    assert resp.status_code == 409
    assert json.loads((studio / "plan.json").read_text(encoding="utf-8")) == PLAN


def test_a_plan_edit_waits_behind_a_g0_decision_and_a_stale_version(studio):
    _plan(studio)
    client = _client()
    edit = [{"beat": 1, "scene": "s", "shots": SHOTS}]
    assert _put_plan(client, edit, "0" * 64).status_code == 409
    (studio / "g0.json").write_text("{}", encoding="utf-8")
    resp = _put_plan(client, edit)
    assert resp.status_code == 409 and "already waiting" in resp.json()["detail"]
    assert json.loads((studio / "plan.json").read_text(encoding="utf-8")) == PLAN


def test_a_plan_edit_marks_the_g0_decision_edited(studio):
    _plan(studio)
    client = _client()
    _put_plan(client, [{"beat": 1, "scene": "An edited workshop.", "shots": SHOTS}])
    resp = _g0(client, decision="approve", claimsChecked=["c1", "c2"])
    assert resp.status_code == 200 and resp.json()["edited"] is True


def test_rerender_writes_the_beats_at_assembling(studio):
    _plan(studio)
    _set_stage(studio, "assembling")
    beats = [
        {"beat": 1, "scene": " A new workshop. ", "shots": SHOTS, "opener": "new"},
        {"beat": 2, "scene": "A sample road at noon.", "shots": SHOTS},
    ]
    resp = _action(_client(), action="rerender", beats=beats, note="second try")
    assert resp.status_code == 200
    doc = json.loads((studio / "action.json").read_text(encoding="utf-8"))
    assert list(doc) == ["action", "beats", "note", "at"]
    assert doc["beats"] == [
        {"beat": 1, "scene": "A new workshop.", "shots": SHOTS, "opener": "new"},
        {"beat": 2, "scene": "A sample road at noon.", "shots": SHOTS},
    ]
    # plan.json stays the studio's after G0.
    assert json.loads((studio / "plan.json").read_text(encoding="utf-8")) == PLAN
    summary = _client().get(f"/api/studio/episodes/{EID}").json()["summary"]
    assert summary["actionPending"]["action"] == "rerender"


@pytest.mark.parametrize(
    "stage,why",
    [
        ("awaiting-g0", "edited at G0"),
        ("scripted", "edited at G0"),
        ("narrating", "no pictures to replace yet"),
        ("visualizing", "a render is running"),
        ("stopped", "retry it first"),
        ("scanning", "reject it at G1 instead"),
        ("at-g1", "reject it at G1 instead"),
        ("submitted", "past G1"),
        ("published", "past G1"),
        ("rejected", "past G1"),
    ],
)
def test_rerender_only_at_assembling(studio, stage, why):
    _plan(studio)
    _set_stage(studio, stage)
    resp = _action(
        _client(),
        action="rerender",
        beats=[{"beat": 1, "scene": "s", "shots": SHOTS}],
    )
    assert resp.status_code == 400 and why in resp.json()["detail"]
    assert not (studio / "action.json").exists()


@pytest.mark.parametrize(
    "beats,why",
    [
        ([], "at least one beat"),
        ([{"beat": 3, "scene": "s", "shots": SHOTS}], "only scene and motion"),
        ([{"beat": 2, "scene": "s", "shots": SHOTS[:2]}], "three sub-scenes"),
        ([{"beat": 2, "scene": "s", "shots": SHOTS, "opener": "old"}], "opener"),
    ],
)
def test_rerender_holds_the_plan_edits_limits(studio, beats, why):
    _plan(studio)
    _set_stage(studio, "assembling")
    resp = _action(_client(), action="rerender", beats=beats)
    assert resp.status_code == 400 and why in resp.json()["detail"]
    assert not (studio / "action.json").exists()


def test_rerender_waits_behind_another_action(studio):
    _plan(studio)
    _set_stage(studio, "assembling")
    client = _client()
    beats = [{"beat": 2, "scene": "A sample road at noon.", "shots": SHOTS}]
    assert _action(client, action="rerender", beats=beats).status_code == 200
    assert _action(client, action="rerender", beats=beats).status_code == 409
