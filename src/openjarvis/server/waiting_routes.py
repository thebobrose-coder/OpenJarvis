"""FastAPI routes for "Waiting on you" and the Decisions drawer (hq 0020 P1).

One list of everything waiting on the operator, for the bell and the
Dashboard panel. It is an index, not a queue: every row links to the page
that already holds the action, and nothing here decides anything.

Sources, merged per request (the page polls every 60 s):
- Hermes's ``approvals`` feed (contract v1.17 block 2) through the bridge;
- x402 from ``trading_status``: a KILL, a failing heartbeat, a stale status;
- G0: studio manifests at ``awaiting-g0`` (foundry-studio.md);
- decision boxes: unticked ``- [ ] **Dn.`` lines in the inbox briefs (0020 A5);
- blocked work orders and failed orders from the dispatcher's reports;
- the day's outreach round per brand, from the Outreach store (hq 0031 D4);
- G1 and G2 rows from Foundry's G1 mirror (foundry-g1-mirror.md), when its URL
  and AWS profile are configured (``g1_routes``); they open the G1 drawer.

Every row carries a lane (hq 0023, contract v1.22): ``act`` (only the operator
can), ``delegate`` (the Dispatch action can hand it off) or ``fyi`` (counted
and filed, never listed). Hermes assigns its own; the local kinds take theirs
from ``LOCAL_LANES``. Hermes has sent a lane on every item since v1.22.

The local folders come from one setting, the private workspace's data root
(credentials.toml ``[desks] WORKSPACE_DATA_DIR``). Without it the local kinds
are simply absent. A missing or broken source never fails the list: its
entry in ``sources`` carries the error instead.

Two writes: ``POST /api/decisions/decide`` stamps one decision box (tick in
exactly the A5 form; decline, which keeps the box unticked and records that
the default was kept; defer, unticked until a date; ``/decisions/tick`` is the
tick alone), and ``POST /api/workorders/<id>/dismiss`` records that the
operator has read a work-order report (hq 0024 J4); ``DELETE`` on the same
path takes that mark back (hq 0034 A2). Neither dismisses a compliance
finding: that is ``compliance_routes``. Every route answers only requests
from this machine.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from openjarvis.core.credentials import get_tool_credential
from openjarvis.server._time import parse_time
from openjarvis.server.hermes_panel import HermesPanel
from openjarvis.server.stack_routes import _local_only

waiting_router = APIRouter(prefix="/api", tags=["waiting"])

TOOL = "desks"
DATA_KEY = "WORKSPACE_DATA_DIR"
approvals_panel = HermesPanel("approvals", "HERMES_APPROVALS_URL")

TRADING_STALE_S = 15 * 60  # the Trading view's own threshold
WORKORDER_DAYS = 7
DECIDED_DAYS = 14
DECIDED_MAX = 30
NOTE_MAX = 500
HERMES_KINDS = (
    "proposal",
    "thesis_prompt",
    "patch",
    "follow_up",
    "rec",
    "notice",
    "spend_cap",
    "spark",
)
# v1.29 (hq 0028): a spend_cap item opens its line in the Commerce page's spend
# ledger, a spark item the Content page's spark block. Hermes links both to
# its own /ops, which has no view here; a page OpenJarvis serves is kept.
OWN_PAGES = (
    "/content",
    "/commerce",
    "/bizdev",
    "/trading",
    "/dashboard",
    "/outreach",
)
LEDGER_LINKS = {"spend_cap": "/commerce", "spark": "/content"}
# v1.27 (hq 0026 D5): a company-site notice. The approvals item says which
# kind only in its title, so the kind is read from Hermes's titles first and
# from entity_watch's notices by id only for a title not listed here (the
# Waiting poll then reads entity_watch only when it has to). The row opens the
# Company sites card here (Hermes's page, /ops, has no view in OpenJarvis) and
# has no action.
NOTICE_KINDS = ("serve_failed", "privacy_changed", "last_modified_changed")
NOTICE_TITLES = {
    "Company site not serving": "serve_failed",
    "Company privacy page changed": "privacy_changed",
    "Company site page updated": "last_modified_changed",
}
LOCAL_KINDS = ("g0", "decision", "x402", "workorder", "review", "g1", "outreach")
LANES = ("act", "delegate", "fyi")
LOCAL_SOURCES = (
    "trading_status",
    "inbox",
    "studio",
    "workorders",
    "g1_mirror",
    "social",
)
# hq 0023 "Lane rules" for the local kinds; a work order goes by its report's
# status. No match is ``act``: a missing rule never hides a decision.
LOCAL_LANES = {
    "g0": "act",
    "g1": "act",
    "decision": "act",
    "x402": "act",
    # v1.31 (hq 0031 D4): the day's hand outreach round, one row per brand.
    "outreach": "act",
}
WORKORDER_LANES = {"blocked": "act", "rejected": "act", "failed": "act", "done": "fyi"}
# The order-id form both issuers use (``wo-<yyyymmdd>-<slug>-<hex6>``).
ORDER_ID = re.compile(r"^wo-\d{8}-[a-z0-9-]{1,40}-[0-9a-f]{6}$")
DISMISS_NOTE_MAX = 200
THEME_NOTE = "needs the theme"
THEME_MAX = 50


def _data_dir() -> Path | None:
    value = get_tool_credential(TOOL, DATA_KEY)
    return Path(value).expanduser() if value else None


def _iso(dt: datetime) -> str:
    return (
        dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    )


def _mtime(path: Path) -> datetime:
    return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)


def _source(at: datetime | None, now: datetime, **extra: Any) -> dict[str, Any]:
    age = None if at is None else max(0, int((now - at).total_seconds()))
    return {"generated_at": _iso(at) if at else None, "age_seconds": age, **extra}


def _clip(text: Any, n: int) -> str:
    s = " ".join(str(text or "").split())
    return s if len(s) <= n else s[: n - 1] + "…"


# ---------- decision boxes (0020 A5) ----------

BOX = re.compile(r"^(\s*[-*]\s+)\[([ xX])\](\s+\*\*D(\d+)\.)")
_BOLD_END = re.compile(r"\*\*")
_ALT = re.compile(r"[*_]{0,2}\bAlternatives?:[*_]{0,2}\s*", re.I)
_DEFAULT = re.compile(r"[*_]{0,2}\bDefault:[*_]{0,2}\s*", re.I)
# The stamps the app writes (A5 and its amendment): DECIDED on a ticked box,
# DECLINED (the default kept) and DEFERRED on an unticked one. A line may
# carry more than one (a deferral that was later decided); the last one rules.
_STAMP = re.compile(
    r"\*\*(?P<verb>DECIDED|DECLINED|DEFERRED)\b(?:\s+until\s+(?P<until>\d{4}-\d{2}-\d{2}))?",
    re.I,
)
_DECIDED = _STAMP
DEFER_MAX_DAYS = 90
# The third form, "**Dn.** Text. Default if unticked[: ...]." (the bold holds
# only the number): the first sentence is the decision.
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[A-Z`*_(\"'])")
_UNTICKED = re.compile(
    r"\bDefault if unticked\b(?::\s*(?P<what>[^\n]*?))?\s*(?:\.\s|\.$|$)"
    r"|\bunticked means (?P<means>[^\n]*?)\s*(?:\.\s|\.$|$)",
    re.I,
)


def _title(text: str, fallback: str) -> str:
    for line in text.splitlines():
        if line.startswith("# "):
            return line[2:].strip()
    return fallback


def _paragraph(lines: list[str], i: int) -> str:
    """The non-blank block around line ``i``, without the other boxes in it."""
    start = i
    while start > 0 and lines[start - 1].strip() and not BOX.match(lines[start - 1]):
        start -= 1
    end = i + 1
    while end < len(lines) and lines[end].strip() and not BOX.match(lines[end]):
        end += 1
    return "\n".join(line.rstrip("\r\n") for line in lines[start:end]).strip()


def _box(line: str) -> dict[str, Any] | None:
    m = BOX.match(line)
    if not m:
        return None
    rest = line[m.end() :].rstrip("\r\n")
    close = _BOLD_END.search(rest)
    decision = (rest[: close.start()] if close else rest).strip().rstrip(".").strip()
    after = rest[close.end() :] if close else ""
    stamps = list(_STAMP.finditer(after))
    decided = stamps[0] if stamps else None
    last = stamps[-1] if stamps else None
    body = after[: decided.start()] if decided else after
    ticked = m.group(2) != " "
    # The box's standing: the tick rules; else the last stamp.
    status, until = ("decided" if ticked else "open"), None
    if not ticked and last:
        verb = last.group("verb").upper()
        if verb == "DECLINED":
            status = "declined"
        elif verb == "DEFERRED" and last.group("until"):
            status, until = "deferred", last.group("until")
    alt = _ALT.search(body)
    alternative = body[alt.end() :].strip().rstrip(".;,_").strip() if alt else ""
    head = body[: alt.start()] if alt else body
    # Two forms: "**Dn. The proposal** ... Alternative: ..." (the bold part is
    # the default) and "**Dn. Topic.** *Default:* ... *Alternative:* ...".
    dflt = _DEFAULT.search(head)
    default = head[dflt.end() :].strip().rstrip(".;,_").strip() if dflt else ""
    if not decision:
        # Third form: the decision is the first sentence after the bold, and
        # the default is what "Default if unticked" says ("Default if
        # unticked." alone means this box is the default). No such words:
        # no default, rather than a guess.
        text = head.strip()
        end = _SENTENCE_END.search(text)
        decision = (text[: end.start()] if end else text).strip().rstrip(".").strip()
        unticked = _UNTICKED.search(text)
        if unticked and unticked.group("means"):
            default = "Leave it: " + unticked.group("means").strip().rstrip(".;,")
        elif unticked and unticked.group("what"):
            default = unticked.group("what").strip().rstrip(".;,")
        elif unticked:
            default = decision
        else:
            default = ""
    else:
        default = default or decision
    return {
        "number": int(m.group(4)),
        "ticked": ticked,
        "status": status,
        "deferred_until": until,
        "decision": decision,
        "default": default,
        "alternative": alternative or None,
        "text": rest.strip(),
        "decided_note": after[decided.start() :].strip() if decided else None,
    }


def _settled(box: dict[str, Any], today: str) -> str:
    """``open``, ``decided``, ``declined`` or ``deferred`` as of ``today``: a
    deferral whose date has come is open again."""
    if box["status"] == "deferred" and box["deferred_until"] <= today:
        return "open"
    return box["status"]


def _md_files(root: Path) -> list[Path]:
    return sorted(p for p in root.glob("*/*.md") if p.is_file())


def _result_empty(lines: list[str]) -> bool:
    """No ``## Result`` yet, or the heading with nothing under it."""
    for i, line in enumerate(lines):
        if line.strip().lower() == "## result":
            for nxt in lines[i + 1 :]:
                if nxt.startswith("## "):
                    return True
                if nxt.strip():
                    return False
            return True
    return True


def _today() -> str:
    return datetime.now().astimezone().strftime("%Y-%m-%d")


def read_decisions(
    data: Path, now: datetime | None = None, today: str | None = None
) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    today = today or _today()
    inbox, archive = data / "inbox", data / "archive"
    open_boxes, decided, deferred, waiting = [], [], [], []
    for path in _md_files(inbox) if inbox.is_dir() else []:
        raw = path.read_bytes()
        text = raw.decode("utf-8", errors="replace")
        lines = text.splitlines(keepends=True)
        rel = path.relative_to(inbox).as_posix()
        brief = {
            "file": rel,
            "folder": path.parent.name,
            "title": _title(text, path.stem),
            "modified_at": _iso(_mtime(path)),
        }
        sha = hashlib.sha256(raw).hexdigest()
        for i, line in enumerate(lines):
            box = _box(line)
            if box is None:
                continue
            row = {**brief, **box, "line": i + 1, "hash": sha}
            standing = _settled(box, today)
            if standing in ("decided", "declined"):
                decided.append({**row, "archived": False})
            elif standing == "deferred":
                deferred.append(row)
            else:
                open_boxes.append({**row, "paragraph": _paragraph(lines, i)})
        if _result_empty(lines):
            waiting.append(brief)
    cutoff = now - timedelta(days=DECIDED_DAYS)
    for path in _md_files(archive) if archive.is_dir() else []:
        if _mtime(path) < cutoff:
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        for i, line in enumerate(text.splitlines()):
            box = _box(line)
            if box and box["status"] in ("decided", "declined"):
                decided.append(
                    {
                        "file": path.relative_to(archive).as_posix(),
                        "folder": path.parent.name,
                        "title": _title(text, path.stem),
                        "modified_at": _iso(_mtime(path)),
                        **box,
                        "line": i + 1,
                        "archived": True,
                    }
                )
    decided.sort(key=lambda r: r["modified_at"], reverse=True)
    deferred.sort(key=lambda r: r["deferred_until"])
    return {
        "open": open_boxes,
        "waiting_briefs": waiting,
        "recently_decided": decided[:DECIDED_MAX],
        "deferred": deferred,
    }


CHOICES = ("tick", "decline", "defer")


def stamp_line(
    line: str, choice: str, today: str, note: str, until: str | None = None
) -> str:
    """One box line, stamped. ``tick``: ``- [ ]`` to ``- [x]`` plus
    ``**DECIDED <today> (app)**`` (A5). ``decline``: the box stays unticked and
    gains ``**DECLINED <today> (app)**`` (the default, kept on purpose).
    ``defer``: unticked, ``**DEFERRED until <until> (app)**``. The note, when
    given, follows the stamp."""
    m = BOX.match(line)
    if not m or m.group(2) != " ":
        raise ValueError("not an unticked decision box")
    body = line.rstrip("\r\n")
    ending = line[len(body) :]
    if choice == "tick":
        mark, verb = "[x]", f"DECIDED {today}"
    elif choice == "decline":
        mark, verb = "[ ]", f"DECLINED {today}"
    elif choice == "defer" and until:
        mark, verb = "[ ]", f"DEFERRED until {until}"
    else:
        raise ValueError("choice is tick, decline or defer (with a date)")
    stamp = f" **{verb} (app)**" + (f" {note}" if note else "")
    return f"{m.group(1)}{mark}{body[m.end(2) + 1 :]}{stamp}{ending}"


def tick_line(line: str, today: str, note: str) -> str:
    return stamp_line(line, "tick", today, note)


def _check_until(until: str | None, today: str) -> str:
    try:
        day = datetime.strptime(until or "", "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(
            status_code=400, detail="Defer needs a date, YYYY-MM-DD"
        ) from None
    first = datetime.strptime(today, "%Y-%m-%d").date()
    if not first < day <= first + timedelta(days=DEFER_MAX_DAYS):
        raise HTTPException(
            status_code=400,
            detail=f"Defer to a later day, at most {DEFER_MAX_DAYS} days out",
        )
    return until


def decide_box(
    data: Path,
    file: str,
    line_no: int,
    expected_hash: str,
    choice: str,
    note: str,
    today: str,
    until: str | None = None,
) -> dict[str, Any]:
    """Stamp one box under ``<data>/inbox`` (tick, decline or defer); 409 when
    the file changed or the box is already settled, 400 for anything outside
    the inbox or a bad choice."""
    if choice not in CHOICES:
        raise HTTPException(status_code=400, detail="choice is tick, decline or defer")
    if choice == "defer":
        until = _check_until(until, today)
    inbox = (data / "inbox").resolve()
    rel = Path(file)
    if (
        rel.is_absolute()
        or ".." in rel.parts
        or rel.suffix.lower() != ".md"
        or len(rel.parts) != 2
    ):
        raise HTTPException(
            status_code=400, detail="Only an inbox brief (<folder>/<name>.md)"
        )
    path = (inbox / rel).resolve()
    if not path.is_relative_to(inbox) or not path.is_file():
        raise HTTPException(
            status_code=400, detail="Only an inbox brief (<folder>/<name>.md)"
        )
    note = (note or "").strip()
    if "\n" in note or "\r" in note or len(note) > NOTE_MAX:
        raise HTTPException(
            status_code=400,
            detail=f"The note is one line, at most {NOTE_MAX} characters",
        )
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected_hash:
        raise HTTPException(
            status_code=409, detail="The brief changed since it was listed; reload"
        )
    lines = raw.decode("utf-8").splitlines(keepends=True)
    if not 1 <= line_no <= len(lines):
        raise HTTPException(status_code=409, detail="That line is gone; reload")
    box = _box(lines[line_no - 1])
    if box is None:
        raise HTTPException(
            status_code=409, detail="That line is not a decision box; reload"
        )
    standing = _settled(box, today)
    if standing == "decided":
        raise HTTPException(status_code=409, detail="Already decided")
    if standing == "declined":
        raise HTTPException(status_code=409, detail="Already declined; reload")
    if standing == "deferred":
        raise HTTPException(
            status_code=409, detail=f"Deferred until {box['deferred_until']}; reload"
        )
    lines[line_no - 1] = stamp_line(lines[line_no - 1], choice, today, note, until)
    out = "".join(lines).encode("utf-8")
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_bytes(out)
    os.replace(tmp, path)
    return {
        "file": file,
        "line": line_no,
        "choice": choice,
        "text": lines[line_no - 1].rstrip("\r\n"),
        "hash": hashlib.sha256(out).hexdigest(),
    }


def tick_box(
    data: Path, file: str, line_no: int, expected_hash: str, note: str, today: str
) -> dict[str, Any]:
    return decide_box(data, file, line_no, expected_hash, "tick", note, today)


# ---------- local kinds ----------


def _decision_items(decisions: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {
            "kind": "decision",
            "id": f"{b['file']}:{b['line']}",
            "source_feed": "inbox",
            "scope": b["folder"],
            "title": _clip(f"D{b['number']}. {b['decision']}", 140),
            "detail": _clip(b["title"], 280),
            "created_at": b["modified_at"],
            "due": None,
            "priority": None,
            "link": None,
            "opens": "decisions",
        }
        for b in decisions["open"]
    ]


def _g0_items(data: Path) -> tuple[list[dict[str, Any]], datetime | None]:
    studio = data / "studio"
    items, newest = [], None
    if not studio.is_dir():
        return items, None
    for manifest in studio.glob("*/*/manifest.json"):
        try:
            doc = json.loads(manifest.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        at = _mtime(manifest)
        newest = max(newest, at) if newest else at
        if not isinstance(doc, dict) or doc.get("stage") != "awaiting-g0":
            continue
        stages = doc.get("stages") if isinstance(doc.get("stages"), list) else []
        since = next(
            (
                s.get("at")
                for s in reversed(stages)
                if isinstance(s, dict) and s.get("stage") == "awaiting-g0"
            ),
            None,
        )
        eid = str(doc.get("episodeId") or manifest.parent.name)
        items.append(
            {
                "kind": "g0",
                "id": eid,
                "source_feed": "studio",
                "scope": doc.get("propertyId") or manifest.parent.parent.name,
                "title": _clip(doc.get("title") or f"Episode {eid}", 140),
                "detail": _clip(
                    f"Script review: {doc.get('episodeClass') or 'episode'}", 280
                ),
                "created_at": since or _iso(at),
                "due": None,
                "priority": None,
                "link": {"page": "/content", "focus": eid},
            }
        )
    return items, newest


STAT_MAX = 4000
PATCH_MAX = 21000  # the dispatcher cuts the patch at 20,000 plus a closing note
MERGE_ACTIONS = ("merge", "discard")


def review_state(doc: dict[str, Any]) -> str | None:
    """Where a finished edit order stands (hq 0034 D2): ``review`` while its
    commit waits on the operator's Merge or Discard, then ``merged`` or
    ``discarded``. ``None`` for every other report."""
    if doc.get("status") != "done" or doc.get("scope") != "edit":
        return None
    if not doc.get("commit"):
        return None
    merge = doc.get("merge") if isinstance(doc.get("merge"), dict) else {}
    result = merge.get("result")
    return result if result in ("merged", "discarded") else "review"


def _order_beside(path: Path, rid: str) -> dict[str, Any]:
    """The order file the dispatcher keeps next to its report."""
    try:
        doc = json.loads(path.with_name(f"{rid}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return doc if isinstance(doc, dict) else {}


# v1.35 (hq 0034 A2): a finding order's planRef names one finding, and its
# goal lists every finding on the page as "- finding <id> | rule: ...".
FINDING_REF = re.compile(r"^approvals:finding:([0-9a-f]{8,64})$")
_NAMED_FINDING = re.compile(r"\bfinding ([0-9a-f]{8,64})\b")
FINDINGS_MAX = 20


def finding_ids(order: dict[str, Any]) -> list[str]:
    """The compliance findings a finding order is about: the one in its
    ``planRef``, then the others its goal lists. Empty for any other order."""
    ref = FINDING_REF.match(str(order.get("planRef") or ""))
    if not ref:
        return []
    ids = [ref.group(1)]
    for fid in _NAMED_FINDING.findall(str(order.get("goal") or "")):
        if fid not in ids:
            ids.append(fid)
    return ids[:FINDINGS_MAX]


def merge_requested(root: Path, rid: str, merge: dict[str, Any]) -> str | None:
    """The operator's click the dispatcher has not acted on yet: ``merge`` or
    ``discard``, the newer file when both are there. A click already answered
    with ``refused`` (the report holds that file's time) no longer waits."""
    newest: tuple[float, str] | None = None
    for action in MERGE_ACTIONS:
        try:
            ms = (root / "approvals" / f"{action}-{rid}.ok").stat().st_mtime * 1000
        except OSError:
            continue
        answered = merge.get("approval")
        if (
            action == "merge"
            and merge.get("result") == "refused"
            and isinstance(answered, (int, float))
            and abs(ms - answered) < 2
        ):
            continue
        if newest is None or ms > newest[0]:
            newest = (ms, action)
    return newest[1] if newest else None


def _report_entry(
    doc: dict[str, Any],
    path: Path,
    at: datetime,
    dismissed: dict[str, dict],
    *,
    full: bool = False,
) -> dict[str, Any]:
    """One report as the drawer shows it. ``full`` (one report by id) adds the
    commit's patch and whether Build it applies."""
    claude = doc.get("claude") if isinstance(doc.get("claude"), dict) else {}
    rid = str(doc.get("id") or path.name.split(".")[0])
    gone = dismissed.get(rid) or {}
    state = review_state(doc)
    merge = doc.get("merge") if isinstance(doc.get("merge"), dict) else {}
    diff = doc.get("diff") if isinstance(doc.get("diff"), dict) else {}
    entry = {
        "id": rid,
        "status": doc.get("status"),
        "repo": doc.get("repo") or None,
        "scope": doc.get("scope") or None,
        "branch": doc.get("branch") or None,
        "costUsd": doc.get("costUsd"),
        "finishedAt": _iso(at),
        "reason": _clip(doc.get("reason"), 1000) or None,
        "needsHuman": _clip(claude.get("needsHuman"), 1000) or None,
        "summary": _clip(claude.get("summary"), 2000) or None,
        "dismissedAt": gone.get("dismissedAt") or None,
        "dismissNote": gone.get("note") or None,
        # v1.34 (hq 0034): who issued it, and the edit order's review state.
        "issuedBy": doc.get("issuedBy") or None,
        "commit": doc.get("commit") or None,
        "review": state,
        "merge": None,
        "mergeRequested": None,
        "goal": None,
        "diff": None,
    }
    order = _order_beside(path, rid)
    # v1.35 (hq 0034 A2): the findings a finding order names, so the drawer
    # can offer Dismiss on each.
    entry["findings"] = finding_ids(order) or None
    if state:
        goal = str(order.get("goal") or "").strip().split("\n", 1)[0]
        entry["goal"] = _clip(goal, 200) or None
        entry["diff"] = {"stat": str(diff.get("stat") or "")[:STAT_MAX]}
        if full:
            entry["diff"]["patch"] = str(diff.get("patch") or "")[:PATCH_MAX]
        if merge.get("result"):
            entry["merge"] = {
                "result": merge.get("result"),
                "at": merge.get("at"),
                "reason": _clip(merge.get("reason"), 500) or None,
                "commit": merge.get("commit") or None,
            }
        if state == "review":
            entry["mergeRequested"] = merge_requested(path.parent.parent, rid, merge)
    if full:
        entry["buildable"] = _buildable(path.parent.parent, rid)
    return entry


def _buildable(root: Path, rid: str) -> bool:
    """Whether Build it applies to this report now (hq 0034 D2): the switch
    is on, it is a rec's finished read-only Foundry investigation, and no edit
    order for the same row is waiting or done."""
    from openjarvis.server import dispatch_routes as dr

    if not dr.edit_scope_allowed():
        return False
    try:
        order, _report = dr.buildable(root, rid)
    except HTTPException:
        return False
    return dr.find_duplicate(root, order["planRef"], "edit") is None


REPORT_FOLDERS = (
    ("blocked", frozenset({"blocked", "rejected"})),
    ("done", frozenset({"done", "failed"})),
)


def read_reports(
    data: Path, now: datetime
) -> tuple[list[dict[str, Any]], datetime | None]:
    """The dispatcher's reports from the last 7 days, newest first: blocked and
    rejected (``blocked/``), done and failed (``done/``). Each is the drawer's
    read-only view: no links, no actions."""
    root = data / "workorders"
    reports, newest = [], None
    cutoff = now - timedelta(days=WORKORDER_DAYS)
    dismissed = read_dismissed(data)
    for folder, wanted in REPORT_FOLDERS:
        for report in (
            (root / folder).glob("*.report.json") if (root / folder).is_dir() else []
        ):
            try:
                doc = json.loads(report.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            at = parse_time(doc.get("finishedAt")) if isinstance(doc, dict) else None
            at = at or _mtime(report)
            newest = max(newest, at) if newest else at
            if not isinstance(doc, dict) or doc.get("status") not in wanted:
                continue
            # A branch waiting on Merge or Discard never ages out of the list.
            if at < cutoff and review_state(doc) != "review":
                continue
            reports.append(_report_entry(doc, report, at, dismissed))
    reports.sort(key=lambda r: r["finishedAt"], reverse=True)
    return reports, newest


def read_report(data: Path, order_id: str) -> dict[str, Any] | None:
    """One report by order id, at any age (hq 0027 D6 A1): a "plan ready" rec
    points at an order that can be older than the 7-day list. ``None`` when
    the id is malformed or neither folder holds it."""
    if not ORDER_ID.fullmatch(order_id):
        return None
    root = data / "workorders"
    for folder, wanted in REPORT_FOLDERS:
        path = root / folder / f"{order_id}.report.json"
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(doc, dict) or doc.get("status") not in wanted:
            continue
        at = parse_time(doc.get("finishedAt")) or _mtime(path)
        return _report_entry(doc, path, at, read_dismissed(data), full=True)
    return None


def request_merge(data: Path, order_id: str, action: str) -> dict[str, Any]:
    """The operator's Merge or Discard (hq 0034 D2): an empty
    ``workorders/approvals/<action>-<id>.ok``, written atomically. A repeat
    click replaces the file, so its time changes and the dispatcher tries
    again. Only for an edit order whose commit still waits; nothing else
    under ``approvals/`` is ever written here."""
    if action not in MERGE_ACTIONS:
        raise HTTPException(status_code=400, detail="Invalid action")
    if not ORDER_ID.fullmatch(order_id):
        raise HTTPException(status_code=400, detail="Invalid work-order id")
    root = data / "workorders"
    try:
        doc = json.loads(
            (root / "done" / f"{order_id}.report.json").read_text(encoding="utf-8")
        )
    except (OSError, ValueError):
        raise HTTPException(status_code=404, detail="No report for that work order")
    state = review_state(doc) if isinstance(doc, dict) else None
    if state is None:
        raise HTTPException(
            status_code=400, detail="Only a finished edit order with a commit"
        )
    if state != "review":
        raise HTTPException(status_code=409, detail=f"Already {state}")
    folder = root / "approvals"
    folder.mkdir(exist_ok=True)
    target = folder / f"{action}-{order_id}.ok"
    tmp = folder / f".{action}-{order_id}.tmp"
    tmp.write_bytes(b"")
    try:
        os.replace(tmp, target)
    finally:
        if tmp.exists():
            tmp.unlink()
    return {"id": order_id, "action": action, "requested": True}


def read_dismissed(data: Path) -> dict[str, dict[str, Any]]:
    """The operator's dismissals (hq 0024 J4), by order id. Only this app
    reads ``workorders/dismissed/``; the dispatcher and Hermes never do."""
    folder = data / "workorders" / "dismissed"
    out: dict[str, dict[str, Any]] = {}
    for f in folder.glob("wo-*.json") if folder.is_dir() else []:
        try:
            doc = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(doc, dict):
            out[f.stem] = doc
    return out


def dismiss_order(data: Path, order_id: str, note: str, now: datetime) -> dict:
    """Write ``workorders/dismissed/<id>.json`` once: atomic, never
    overwriting (a second dismiss is 409). It names a report in ``blocked/``
    or ``done/``, and touches no order, report or ``approvals/`` file."""
    if not ORDER_ID.fullmatch(order_id):
        raise HTTPException(status_code=400, detail="Invalid work-order id")
    root = data / "workorders"
    if not any(
        (root / folder / f"{order_id}.report.json").is_file()
        for folder in ("blocked", "done")
    ):
        raise HTTPException(status_code=400, detail="No report for that work order")
    folder = root / "dismissed"
    folder.mkdir(exist_ok=True)
    target = folder / f"{order_id}.json"
    if target.exists():
        raise HTTPException(status_code=409, detail="Already dismissed")
    doc = {"id": order_id, "dismissedAt": _iso(now), "note": note}
    tmp = folder / f".{order_id}.tmp"
    tmp.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    try:
        try:
            os.link(tmp, target)  # fails if the target exists
        except FileExistsError:
            raise HTTPException(status_code=409, detail="Already dismissed")
        except OSError:
            if target.exists():
                raise HTTPException(status_code=409, detail="Already dismissed")
            os.replace(tmp, target)
    finally:
        if tmp.exists():
            tmp.unlink()
    return doc


def undismiss_order(data: Path, order_id: str) -> dict[str, Any]:
    """Undo a dismissal (hq 0034 A2): remove ``workorders/dismissed/<id>.json``
    and nothing else. 404 when there is no such mark."""
    if not ORDER_ID.fullmatch(order_id):
        raise HTTPException(status_code=400, detail="Invalid work-order id")
    target = data / "workorders" / "dismissed" / f"{order_id}.json"
    try:
        target.unlink()
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Not dismissed") from None
    return {"id": order_id, "dismissed": False}


def review_row(r: dict[str, Any]) -> dict[str, Any]:
    """An edit order's commit waiting on the operator (hq 0034 D2): one
    ``act`` row that opens the report, where Merge and Discard are."""
    merge = r.get("merge") or {}
    stat = [s for s in str((r.get("diff") or {}).get("stat") or "").split("\n") if s]
    return {
        "kind": "review",
        "id": r["id"],
        "source_feed": "workorders",
        "scope": r["repo"],
        "title": _clip(f"Review: {r.get('goal') or r['id']}", 140),
        "detail": _clip(r["summary"], 280) or None,
        "created_at": r["finishedAt"],
        "due": None,
        "priority": None,
        "link": None,
        "opens": "workorder",
        "lane": "act",
        "delegate": None,
        "review": {
            # git's closing line: "3 files changed, 10 insertions(+), ..."
            "stat": _clip(stat[-1], 200) if stat else None,
            "refused": merge.get("reason")
            if merge.get("result") == "refused"
            else None,
            "requested": r.get("mergeRequested"),
        },
    }


# v1.34.1 (hq 0034 D3): what makes a Hermes-started blocked report the
# operator's to act on. Hermes's own word list (its `approvals_index`
# OPERATOR_ACTION), so a rec item and a work-order row read alike.
OPERATOR_ACTION = re.compile(
    r"\b(decide|decision|approv\w*|choose|confirm\w*|authori[sz]\w*|sign[- ]off"
    r"|permission|credential\w*|grant\w*)\b",
    re.I,
)


def _workorder_items(
    data: Path, now: datetime
) -> tuple[list[dict[str, Any]], int, int, datetime | None, dict[str, list]]:
    """Rows for blocked, rejected and failed orders (``act``), the count of
    done ones (``fyi``: counted, not listed) and of dismissed ones (in no lane,
    counted apart so Filed can still open the report). Every row opens the
    report.

    v1.34 (hq 0034): an edit order's unmerged commit is a ``review`` row; a
    merged one is listed in Filed (``merged``). A blocked report of an order
    Hermes started (``issuedBy: "hermes"``) is ``fyi`` (``blocked``, listed
    in Filed) unless its ``needsHuman`` names an operator action
    (``OPERATOR_ACTION``), then ``act``. A finding order has no item in
    Hermes's index, so this row is the only place its state shows. An
    operator-issued report keeps its lane."""
    reports, newest = read_reports(data, now)
    items, filed, dismissed = [], 0, 0
    extra: dict[str, list] = {"merged": [], "blocked": []}
    for r in reports:
        # A branch waiting on the operator is never hidden by a dismissal.
        if r.get("review") == "review":
            items.append(review_row(r))
            continue
        if r.get("dismissedAt"):
            dismissed += 1
            continue
        if r.get("review") == "merged":
            commit = str((r.get("merge") or {}).get("commit") or r.get("commit") or "")
            extra["merged"].append(
                {
                    "id": r["id"],
                    "store": r["repo"],
                    "title": f"Merged {commit[:7]}".strip(),
                    "note": r.get("goal") or r["id"],
                }
            )
            continue
        lane = WORKORDER_LANES.get(r["status"], "act")
        if r["status"] == "blocked" and r.get("issuedBy") == "hermes":
            lane = "act" if OPERATOR_ACTION.search(r["needsHuman"] or "") else "fyi"
            if lane != "act":
                extra["blocked"].append(
                    {
                        "id": r["id"],
                        "store": r["repo"],
                        "title": f"Work order {r['id']}: blocked",
                        "note": _clip(r["reason"] or r["summary"], 200)
                        or "No reason in the report.",
                    }
                )
                continue
        if lane == "fyi":
            filed += 1
            continue
        items.append(
            {
                "kind": "workorder",
                "id": r["id"],
                "source_feed": "workorders",
                "scope": r["repo"],
                "title": _clip(f"Work order {r['id']}: {r['status']}", 140),
                "detail": _clip(r["needsHuman"] or r["reason"] or r["summary"], 280)
                or None,
                "created_at": r["finishedAt"],
                "due": None,
                "priority": None,
                "link": None,
                "opens": "workorder",
                "lane": lane,
                "delegate": None,
            }
        )
    return items, filed, dismissed, newest, extra


async def autoflip_rows(now: datetime) -> list[dict[str, Any]]:
    """One Filed row per class the standing block turned on in the last 7
    days (hq 0034 D1): "Auto-apply on: <store> <rule> (<family>, <n>
    verified)". The policy file says which; the family and the verified count
    are the fixes feed's, left out when the feed can't say."""
    from openjarvis.server import fixes_routes

    flips = fixes_routes.standing_flips(
        fixes_routes.read_policy_quiet(), now - timedelta(days=WORKORDER_DAYS)
    )
    if not flips:
        return []
    from openjarvis.server.commerce_routes import get_feed

    try:
        feed = await get_feed("catalog_fixes")
    except HTTPException:
        feed = {}
    by_key = {
        (c.get("store"), c.get("rule"), c.get("field")): c
        for c in feed.get("classes") or []
        if isinstance(c, dict)
    }
    rows = []
    for f in flips:
        key = (f.get("store"), f.get("rule"), f.get("field"))
        c = by_key.get(key) or {}
        words = [str(c["family"])] if c.get("family") else []
        if isinstance(c.get("verified"), int):
            words.append(f"{c['verified']} verified")
        tail = f" ({', '.join(words)})" if words else ""
        rows.append(
            {
                "id": "|".join(str(k) for k in key),
                "store": f.get("store"),
                "title": _clip(f"Auto-apply on: {key[0]} {key[1]}{tail}", 140),
                "note": f"turned on {f.get('since')} by your standing rule",
            }
        )
    return rows


def x402_items(status: dict[str, Any] | None, now: datetime) -> list[dict[str, Any]]:
    """What should ring for the trader: a KILL, a failing heartbeat, a stale status."""
    if not status:
        return []
    at = status.get("generated_at") or _iso(now)
    rows: list[tuple[str, str, str | None]] = []
    sleeves = status.get("sleeves") if isinstance(status.get("sleeves"), dict) else {}
    killed = [
        n
        for n, s in sleeves.items()
        if isinstance(s, dict) and s.get("halt_state") == "KILL"
    ]
    for name in killed:
        rows.append((f"kill-{name}", f"KILL: {name}", None))
    kill = status.get("kill") if isinstance(status.get("kill"), dict) else {}
    if not killed and (kill.get("local_file") is True or kill.get("aws_flag") is True):
        rows.append(("kill", "Kill switch set", kill.get("last_cause")))
    hb = status.get("heartbeat") if isinstance(status.get("heartbeat"), dict) else {}
    # The Trading view's rule: `alarm` is the CloudWatch state (OK / ALARM).
    if hb.get("last_ok") is False or hb.get("alarm") == "ALARM":
        rows.append(("heartbeat", "Trader heartbeat failing", "Not reporting to AWS"))
    written = parse_time(status.get("written_at"))
    age = status.get("age_seconds")
    if (
        status.get("stale")
        or (written and (now - written).total_seconds() > TRADING_STALE_S)
        or (isinstance(age, int) and age > TRADING_STALE_S)
    ):
        rows.append(("stale", "Trading status is stale", status.get("stale_reason")))
    return [
        {
            "kind": "x402",
            "id": rid,
            "source_feed": "trading_status",
            "scope": None,
            "title": title,
            "detail": _clip(detail, 280) or None,
            "created_at": at,
            "due": None,
            "priority": 1,
            "link": {"page": "/trading", "focus": None},
        }
        for rid, title, detail in rows
    ]


# Mirror v0.2.1: a flagged card's severity, and the order its rows list in
# (block, then unrated, then fix, then none; hq 0024, 2026-11-30).
G1_SEVERITY_RANK = {"block": 0, "unrated": 1, "fix": 2}
G1_SEVERITY_WORDS = {
    "block": "BLOCK",
    "unrated": "not rated (read as a possible block)",
    "fix": "fix only",
}


def g1_items(listing: dict[str, Any]) -> list[dict[str, Any]]:
    """The mirror's rows as "Waiting on you" rows: the card's headline, never
    its links. G2 rows are listed for reading; they're decided in Telegram.
    A flagged row carries its ``severity`` and names it in the detail line;
    rows sort block, unrated, fix, then none, each group in the mirror's order."""
    rows = []
    for item in listing.get("items") or []:
        episode = item.get("contentType") == "episode"
        decidable = bool(item.get("decidable"))
        title = item.get("headline") or item.get("executionName") or "Approval"
        severity = item.get("severity")
        if severity not in G1_SEVERITY_RANK:
            severity = None
        if decidable:
            detail = "Episode for YouTube" if episode else item.get("contentType")
        elif severity:
            detail = (
                f"G2: compliance flagged, {G1_SEVERITY_WORDS[severity]},"
                " decide in Telegram"
            )
        else:
            detail = "G2: compliance flagged, decide in Telegram"
        rows.append(
            {
                "kind": "g1",
                "id": str(item.get("approvalId")),
                "source_feed": "g1_mirror",
                "scope": item.get("propertyId"),
                "title": _clip(f"Episode: {title}" if episode else title, 140),
                "detail": _clip(detail, 280) or None,
                "created_at": item.get("createdAt"),
                "due": item.get("expiresAt"),
                "priority": 1 if decidable else None,
                "link": None,
                "opens": "g1",
                "severity": severity,
            }
        )
    # sorted() is stable: each severity keeps the mirror's order.
    return sorted(rows, key=lambda r: G1_SEVERITY_RANK.get(r["severity"], 3))


async def _g1() -> tuple[dict[str, Any] | None, str | None]:
    """The mirror's listing (None when not configured) or the error text."""
    from openjarvis.server.g1_routes import MirrorError, listing

    try:
        return await listing(), None
    except MirrorError as exc:
        return None, str(exc)


# ---------- the merged list ----------


async def _hermes() -> tuple[dict[str, Any] | None, str | None]:
    try:
        return await approvals_panel.get("No approvals index yet"), None
    except HTTPException as exc:
        return None, str(exc.detail)


async def _recs() -> dict[str, Any] | None:
    from openjarvis.server.commerce_routes import get_feed

    try:
        return await get_feed("ecom_recommendations")
    except HTTPException:
        return None


def theme_recs(feed: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Open recs filed as needing the theme (hq 0024 D3): ``fyi``, so not in
    ``approvals``; their note is on the ledger item's ``detail.note``."""
    rows = []
    for item in (feed or {}).get("open") or []:
        if not isinstance(item, dict):
            continue
        detail = item.get("detail") if isinstance(item.get("detail"), dict) else {}
        note = detail.get("note")
        if isinstance(note, str) and note.startswith(THEME_NOTE):
            rows.append(
                {
                    "id": item.get("id"),
                    "store": item.get("store"),
                    "title": _clip(item.get("title"), 140),
                    "note": _clip(note, 200),
                    "fix_patch_id": item.get("fix_patch_id"),
                }
            )
    return rows[:THEME_MAX]


async def _trading() -> tuple[dict[str, Any] | None, str | None]:
    from openjarvis.server.trading_routes import get_feed

    try:
        return await get_feed("trading_status"), None
    except HTTPException as exc:
        return None, str(exc.detail)


async def _entity_watch() -> dict[str, Any] | None:
    from openjarvis.server.commerce_routes import get_feed

    try:
        return await get_feed("entity_watch")
    except HTTPException:
        return None


def notice_rows(
    items: list[dict[str, Any]], watch: dict[str, Any] | None
) -> list[dict[str, Any]]:
    """Each ``notice`` item with its ``notice_kind`` (from Hermes's title, else
    from the feed's notices by id; null when neither says) and ``opens``
    set to the Company sites card. Other kinds pass through unchanged."""
    by_id = {
        str(n.get("id")): n.get("kind")
        for n in (watch or {}).get("notices") or []
        if isinstance(n, dict) and n.get("kind") in NOTICE_KINDS
    }
    out = []
    for item in items:
        if item.get("kind") != "notice":
            out.append(item)
            continue
        kind = NOTICE_TITLES.get(item.get("title")) or by_id.get(str(item.get("id")))
        out.append({**item, "notice_kind": kind, "opens": "sites", "delegate": None})
    return out


def ledger_links(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """v1.29: point a ``spend_cap`` row at its ledger line on /commerce
    (``spend-<line>``) and a ``spark`` row at its flight's spark block on
    /content (``spark-<flight>``), when Hermes's page is not one of ours.
    Hermes's own page stays in ``hermes_page``. Other kinds pass through."""
    out = []
    for item in items:
        page = LEDGER_LINKS.get(str(item.get("kind")))
        link = item.get("link") if isinstance(item.get("link"), dict) else {}
        theirs = str(link.get("page") or "")
        if page is None or theirs.split("#")[0].split("?")[0] in OWN_PAGES:
            out.append(item)
            continue
        prefix = "spend" if item["kind"] == "spend_cap" else "spark"
        scope = item.get("scope")
        out.append(
            {
                **item,
                "link": {
                    "page": page,
                    "focus": f"{prefix}-{scope}" if scope else f"{prefix}-block",
                },
                "hermes_page": theirs or None,
            }
        )
    return out


def _hermes_lanes(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Hermes's items with the v1.22 fields always present, ``delegate`` only on
    the delegate lane. The v1.22 default (``act`` for a feed with no ``lane``)
    is gone: Hermes sends a lane on every item at v1.28.1, and the only copy
    the proxy can serve is one this process read from that bridge."""
    out = []
    for item in items:
        lane = item.get("lane")
        out.append(
            {
                **item,
                "lane": lane,
                "delegate": item.get("delegate") if lane == "delegate" else None,
                "times_seen": item.get("times_seen"),
                "last_seen": item.get("last_seen"),
            }
        )
    return out


def _local_lane(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            **r,
            "lane": r.get("lane") or LOCAL_LANES.get(r["kind"], "act"),
            "delegate": r.get("delegate"),
        }
        for r in rows
    ]


async def build_waiting(now: datetime | None = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    counts = {k: 0 for k in (*HERMES_KINDS, *LOCAL_KINDS)}
    lanes = {k: 0 for k in LANES}
    items: list[dict[str, Any]] = []
    sources: dict[str, Any] = {}
    hermes_total = None

    hermes, error = await _hermes()
    if hermes:
        hc = hermes.get("counts") if isinstance(hermes.get("counts"), dict) else {}
        for k in HERMES_KINDS:
            counts[k] = int(hc.get(k) or 0)
        counts["patch_class"] = int(hc.get("patch_class") or 0)
        rows = ledger_links(
            _hermes_lanes([i for i in hermes.get("items") or [] if isinstance(i, dict)])
        )
        if any(
            r.get("kind") == "notice" and r.get("title") not in NOTICE_TITLES
            for r in rows
        ):
            rows = notice_rows(rows, await _entity_watch())
        else:
            rows = notice_rows(rows, None)
        items += rows
        if all(isinstance(hc.get(k), int) for k in LANES):
            for k in LANES:
                lanes[k] = hc[k]
            hermes_total = hc.get("total") if isinstance(hc.get("total"), int) else None
        else:  # an older feed: every listed item is act
            lanes["act"] = len(rows)
        sources["approvals"] = {
            "generated_at": hermes.get("generated_at"),
            "age_seconds": hermes.get("age_seconds"),
            "stale": bool(hermes.get("stale")),
            "feeds": hermes.get("sources") or {},
        }
    else:
        sources["approvals"] = {
            "generated_at": None,
            "age_seconds": None,
            "stale": True,
            "error": error,
        }
    theme = theme_recs(await _recs())
    filed: dict[str, list] = {"theme": theme}
    # v1.34 (hq 0034 D1): the classes the standing block turned on.
    try:
        filed["autoflip"] = await autoflip_rows(now)
    except OSError:
        filed["autoflip"] = []
    counts["autoflip"] = len(filed["autoflip"])
    lanes["fyi"] += counts["autoflip"]

    trading, error = await _trading()
    x402 = _local_lane(x402_items(trading, now))
    counts["x402"] = len(x402)
    items += x402
    sources["trading_status"] = (
        {
            "generated_at": trading.get("generated_at"),
            "age_seconds": trading.get("age_seconds"),
            "stale": bool(trading.get("stale")),
        }
        if trading
        else {"generated_at": None, "age_seconds": None, "stale": True, "error": error}
    )

    data = _data_dir()
    if data is not None:
        try:
            decisions = read_decisions(data, now)
            rows = _local_lane(_decision_items(decisions))
            counts["decision"] = len(rows)
            items += rows
            sources["inbox"] = _source(now, now)
        except OSError as exc:
            sources["inbox"] = {"generated_at": None, "error": type(exc).__name__}
        try:
            rows, newest = _g0_items(data)
            rows = _local_lane(rows)
            counts["g0"] = len(rows)
            items += rows
            sources["studio"] = _source(newest, now)
        except OSError as exc:
            sources["studio"] = {"generated_at": None, "error": type(exc).__name__}
        try:
            rows, done, dismissed, newest, extra = _workorder_items(data, now)
            counts["review"] = sum(1 for r in rows if r["kind"] == "review")
            counts["workorder"] = len(rows) - counts["review"]
            counts["workorder_done"] = done
            counts["workorder_dismissed"] = dismissed
            filed.update(extra)
            counts["workorder_merged"] = len(extra["merged"])
            counts["workorder_blocked_fyi"] = len(extra["blocked"])
            lanes["fyi"] += done + len(extra["merged"]) + len(extra["blocked"])
            items += rows
            sources["workorders"] = _source(newest, now)
        except OSError as exc:
            sources["workorders"] = {"generated_at": None, "error": type(exc).__name__}
        # v1.31 (hq 0031 D4): the outreach rounds, from OpenJarvis's own store.
        from openjarvis.server import outreach_routes

        brands = outreach_routes.brand_ids()
        if brands:
            try:
                rows = _local_lane(
                    outreach_routes.waiting_items(data / "social", brands, now)
                )
                counts["outreach"] = len(rows)
                items += rows
                sources["social"] = _source(now, now)
            except (OSError, outreach_routes.StoreError) as exc:
                sources["social"] = {"generated_at": None, "error": type(exc).__name__}

    g1, error = await _g1()
    if g1 is not None:
        rows = _local_lane(g1_items(g1))
        counts["g1"] = len(rows)
        items += rows
        at = parse_time(g1.get("generatedAt"))
        sources["g1_mirror"] = _source(at or now, now)
    elif error:
        sources["g1_mirror"] = {"generated_at": None, "error": error}

    local = sum(counts[k] for k in LOCAL_KINDS)
    for row in items:
        if row.get("source_feed") in LOCAL_SOURCES:
            lanes[row["lane"]] += 1
    counts.update(lanes)
    # Hermes's total is every item its index knows (fyi included, v1.22).
    hermes_sum = sum(counts[k] for k in HERMES_KINDS)
    counts["total"] = (hermes_total if hermes_total is not None else hermes_sum) + (
        local
        + counts.get("workorder_done", 0)
        + counts.get("workorder_merged", 0)
        + counts.get("workorder_blocked_fyi", 0)
        + counts["autoflip"]
    )
    from openjarvis.server.dispatch_routes import edit_scope_allowed

    return {
        "generated_at": _iso(now),
        "counts": counts,
        "items": items,
        "sources": sources,
        "local": data is not None,
        # Filed rows with a note and no action: theme recs (0024 J1, in
        # Hermes's fyi count) and, v1.34, self-flips, merged branches and
        # Hermes-started orders that came back blocked (local).
        "filed": filed,
        # v1.34: whether "Fix on a branch" and "Build it" are offered.
        "edit_scope": edit_scope_allowed(),
    }


@waiting_router.get("/waiting")
async def get_waiting(request: Request):
    _local_only(request)
    return await build_waiting()


@waiting_router.get("/workorders/reports")
def get_reports(request: Request):
    """The dispatcher's reports from the last 7 days, read-only (0023 O4)."""
    _local_only(request)
    data = _data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    reports, _ = read_reports(data, datetime.now(timezone.utc))
    return {"reports": reports}


@waiting_router.get("/workorders/reports/{order_id}")
def get_report(order_id: str, request: Request):
    """One report by id with no age limit, read-only (hq 0027 D6 A1)."""
    _local_only(request)
    data = _data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    report = read_report(data, order_id)
    if report is None:
        raise HTTPException(status_code=404, detail="No report for that order")
    return report


class DismissBody(BaseModel):
    note: str = ""


@waiting_router.post("/workorders/{order_id}/dismiss")
def post_dismiss(order_id: str, request: Request, body: DismissBody | None = None):
    """The operator has read a report (hq 0024 J4): its row leaves For you.
    Not a decision: nothing is re-issued and Dispatch is not blocked."""
    _local_only(request)
    note = (body.note if body else "").strip()
    if "\n" in note or "\r" in note or len(note) > DISMISS_NOTE_MAX:
        raise HTTPException(
            status_code=400, detail="The note is one line of at most 200 characters"
        )
    data = _data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    return dismiss_order(data, order_id, note, datetime.now(timezone.utc))


@waiting_router.delete("/workorders/{order_id}/dismiss")
def delete_dismiss(order_id: str, request: Request):
    """Undo (hq 0034 A2): the report is back where it was before the mark."""
    _local_only(request)
    data = _data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    return undismiss_order(data, order_id)


@waiting_router.post("/workorders/{order_id}/{action}")
def post_merge(order_id: str, action: str, request: Request):
    """Merge or Discard an edit order's branch (hq 0034 D2): the operator's
    click, written as a file the dispatcher acts on within a minute."""
    _local_only(request)
    data = _data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    return request_merge(data, order_id, action)


@waiting_router.get("/decisions")
def get_decisions(request: Request):
    _local_only(request)
    data = _data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    return read_decisions(data)


class TickBody(BaseModel):
    file: str
    line: int
    hash: str
    note: str = ""


class DecideBody(TickBody):
    choice: str = "tick"
    until: str | None = None


def _decide(body: DecideBody, request: Request):
    _local_only(request)
    data = _data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    return decide_box(
        data,
        body.file,
        body.line,
        body.hash,
        body.choice,
        body.note,
        _today(),
        body.until,
    )


@waiting_router.post("/decisions/tick")
def post_tick(body: TickBody, request: Request):
    """A5's tick alone, kept for older callers."""
    return _decide(DecideBody(**body.model_dump(), choice="tick"), request)


@waiting_router.post("/decisions/decide")
def post_decide(body: DecideBody, request: Request):
    """Tick, decline (keep the default) or defer (``until``) one box."""
    return _decide(body, request)


# ---------- the local chat's grounding header (0023 D8) ----------

HEADER_MAX = 1200
HEADER_TTL_S = 60
HEADER_TIMEOUT_S = 3.0
HEADER_TOP = 5
HEADER_MARK = "[Waiting on you]"
MANIFEST = (
    "What you can do here: read the dashboard panels and this list; open pages"
    " and desks. You cannot write code, send email, trade or change Shopify."
    " Hermes turns are capped and counted at GET /v1/hermes/usage."
)
HEADER_RULE = (
    "When the operator asks what is waiting on them, answer from this block"
    " only: give the three counts below as numbers, then the listed titles."
    " Add no news, markets or advice unless asked."
)
KIND_WORDS = {
    "rec": "store recommendation",
    "proposal": "content proposal",
    "thesis_prompt": "thesis prompt",
    "patch": "catalog fix",
    "patch_class": "invalid patches",
    "follow_up": "BD follow-up",
    "g0": "episode script (G0)",
    "g1": "post to approve (G1)",
    "decision": "decision box",
    "x402": "trading alert",
    "workorder": "work order",
    "review": "branch to review",
    "notice": "company site notices",
    "outreach": "outreach round",
}
_header_cache: dict[str, Any] = {"at": 0.0, "text": None}


def _age_words(iso: Any, now: datetime) -> str:
    at = parse_time(iso)
    if at is None:
        return "age unknown"
    m = max(0, int((now - at).total_seconds() // 60))
    if m < 60:
        return f"{m}m old"
    h = m // 60
    return f"{h}h old" if h < 48 else f"{h // 24}d old"


def format_header(w: dict[str, Any] | None, now: datetime | None = None) -> str:
    """A plain-text block of at most 1,200 characters: the lane counts, the
    top five ``act`` titles, one line per stale source, and the manifest. With
    no list, the manifest alone."""
    now = now or datetime.now(timezone.utc)
    if not w:
        return f"{HEADER_MARK}\nThe list is unavailable right now.\n{MANIFEST}"
    c = w.get("counts") or {}
    # Spelled out for a small local model: a bare "dispatchable: 62" was read
    # as "60 minutes", and without the rule it padded the answer with news.
    lines = [
        HEADER_MARK,
        HEADER_RULE,
        f"Items waiting for the operator to act on: {c.get('act', 0)}.",
        f"Items that can be handed to Claude Code or a desk: {c.get('delegate', 0)}.",
        f"Items filed, no action needed: {c.get('fyi', 0)}.",
        "The first items for the operator, in list order:",
    ]
    act = [i for i in w.get("items") or [] if i.get("lane", "act") == "act"]
    for item in act[:HEADER_TOP]:
        kind = KIND_WORDS.get(item.get("kind"), item.get("kind"))
        lines.append(
            f"- {kind}: {_clip(item.get('title'), 110)}"
            f" ({_age_words(item.get('created_at'), now)})"
        )
    for name, src in (w.get("sources") or {}).items():
        if src.get("error"):
            lines.append(f"Source {name}: unavailable.")
        elif src.get("stale"):
            lines.append(f"Source {name}: stale.")
    tail = "\n" + MANIFEST
    text = "\n".join(lines)
    if len(text) + len(tail) > HEADER_MAX:
        text = text[: HEADER_MAX - len(tail) - 1].rstrip() + "…"
    return text + tail


async def waiting_header() -> str:
    """The header for a local turn, cached 60 s from ``build_waiting()``. A
    slow or failed list gives the manifest alone; it never fails the turn."""
    import time

    mono = time.monotonic()
    if _header_cache["text"] and mono - _header_cache["at"] < HEADER_TTL_S:
        return _header_cache["text"]
    try:
        w = await asyncio.wait_for(build_waiting(), HEADER_TIMEOUT_S)
    except Exception:
        w = None
    text = format_header(w)
    _header_cache.update(at=mono, text=text)
    return text


# ---------- "what's waiting on me?" in the chat: a fixed answer ----------

# The whole message only, like the morning-greeting rule: a mention inside a
# longer sentence goes to the model as usual. qwen 9B misread the header's
# counts (33 as 3), so this one question never reaches a model.
_WAITING_REQUEST = re.compile(
    r"(?:"
    r"(?:what(?:'|’)?s|what\s+is|is\s+(?:there\s+)?anything|anything)"
    r"\s+waiting(?:\s+(?:on|for)\s+me)?"
    r"|what\s+(?:needs|is\s+waiting\s+for)\s+me"
    r")"
    r"(?:\s+(?:today|now|right\s+now))?"
    r"(?:[\s,]+(?:jarvis|sir|please))*"
    r"[\s.!?]*"
)


def is_waiting_request(text: str) -> bool:
    """True when the whole message asks what is waiting on the operator."""
    folded = " ".join(text.strip().casefold().split())
    return _WAITING_REQUEST.fullmatch(folded) is not None


def _days_words(iso: Any, now: datetime) -> str:
    at = parse_time(iso)
    if at is None:
        return ""
    days = max(0, (now - at).days)
    if days == 0:
        return "today"
    return "1 day old" if days == 1 else f"{days} days old"


def format_answer(w: dict[str, Any] | None, now: datetime | None = None) -> str:
    """The chat's answer, built from the list itself: exact counts, the first
    five For you rows in list order, and any source that is down or stale."""
    now = now or datetime.now(timezone.utc)
    if not w:
        return (
            "The Waiting on you list is unavailable right now;"
            " the bell shows the last copy."
        )
    c = w.get("counts") or {}
    act, delegate, fyi = c.get("act", 0), c.get("delegate", 0), c.get("fyi", 0)
    lines = [
        f"**{act}** item{'' if act == 1 else 's'} waiting for you to act on."
        f" **{delegate}** can be handed to Claude Code or a desk, and **{fyi}**"
        f" {'is' if fyi == 1 else 'are'} filed with no action needed."
    ]
    rows = [i for i in w.get("items") or [] if i.get("lane", "act") == "act"]
    if rows:
        lines += ["", "First in the list:"]
        for n, item in enumerate(rows[:HEADER_TOP], 1):
            kind = KIND_WORDS.get(item.get("kind"), item.get("kind") or "item")
            age = _days_words(item.get("created_at"), now)
            lines.append(
                f"{n}. {kind[:1].upper()}{kind[1:]}: {_clip(item.get('title'), 140)}"
                + (f" ({age})" if age else "")
            )
    down = [
        name
        for name, src in (w.get("sources") or {}).items()
        if src.get("error") or src.get("stale")
    ]
    if down:
        lines += ["", f"Stale or unavailable: {', '.join(down)}."]
    lines += ["", "The bell has the full list, with Dispatch and Snooze."]
    return "\n".join(lines)


async def waiting_answer() -> str:
    try:
        w = await asyncio.wait_for(build_waiting(), HEADER_TIMEOUT_S)
    except Exception:
        w = None
    return format_answer(w)
