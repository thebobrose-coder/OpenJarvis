"""The Dispatch action on "Waiting on you" (hq 0023 D2, contract v1.22).

A ``delegate`` row can be handed off in one click. For a work-order target
this writes ``_data/workorders/pending/<id>.json`` as the operator's own order
(``work-order.schema.json`` v1.1, ``issuedBy: "operator"``), which the
dispatcher picks up. A dispatched ``rec`` is then decided ``accepted`` with the
note ``dispatched <order id>``, so it leaves the index on the next rebuild and
stays in the ledger's accepted list as the operator's open to-do. A desk
target writes nothing here: the page opens the Commerce desk with the row as
context.

The row is checked against the live index before anything is written, and the
order's repo and scope come from the index's ``delegate``, never the request.
Scope is clamped to ``read-only`` while ``[dispatch] edit_scope`` is not true
in credentials.toml (0023 D3; the dispatcher's own ``scopes`` gate is the
second guard). The route answers only requests from this machine.

v1.34 (hq 0034 D2): a Foundry row offers two orders. ``mode: "investigate"``
is the read-only order as before; ``mode: "edit"`` ("Fix on a branch") is an
edit order, only for a repo in ``EDIT_REPOS`` and only with ``edit_scope`` on.
``POST /api/dispatch/build`` ("Build it") writes an edit order from a rec's
finished read-only report, whose summary travels in the order's ``context``.
An edit order only ever lands on a review branch: the operator's Merge is a
separate click (``waiting_routes``).

v1.36.3 (hq 0034 D-A): a dispatched run is confined to its repo, so an order
names the data it needs in ``dataRefs`` and the dispatcher copies those files
into the run. The names come from the dispatcher's own allowlist, read at each
request, and are picked by the rule Hermes uses (``data_refs_for``).

v1.37.11 (the operator's R1): no order on a rec the router keeps. A rec whose
current item has ``delegate`` null is refused with 409 and the item's
``route_reason`` (``KEPT_FALLBACK`` when the key is absent or null), so an old
page or a second window cannot write one. A rec is also refused, with 503,
while the index is only the proxy's last-known copy: the router's answer for
it cannot be read then. Build it, patch classes and findings are unchanged.
"""

from __future__ import annotations

import json
import os
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Collection, Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from openjarvis.core.credentials import get_tool_credential
from openjarvis.server.stack_routes import _local_only

dispatch_router = APIRouter(prefix="/api", tags=["dispatch"])

SCHEMA_REPOS = ("foundry", "openjarvis", "hermes", "x402", "hq")
GOAL_MAX = 4000
CONTEXT_MAX = 8000
# The dispatcher's ``dailyCap``: orders past it wait in pending/ for the next
# day (hq/runbooks/dispatcher.md, "The daily cap"). Shared with Hermes. The
# live value is read from the dispatcher's own config beside the data dir;
# this is the runbook default when that file can't be read.
DAILY_CAP = 5
DISPATCH_CONFIG = Path("hq") / "dispatch" / "dispatch.config.json"
QUEUE_STATES = ("pending", "running", "done")
# hq 0034 D2: the dispatcher's ``editRepos``. An edit order for any other repo
# is rejected there, so it is never written here.
EDIT_REPOS = ("foundry",)
FOUND_HEADING = "The investigation found (report {id}):"
SUMMARY_MAX = 6000
# ``dataRefs`` in work-order.schema.json: 1 to 8 distinct names of this form.
REF_NAME = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
DATA_REFS_MAX = 8

# v1.37.11: what a kept rec says when its item carries no ``route_reason``.
KEPT_FALLBACK = "kept with you by the router"
STALE_INDEX = (
    "Hermes's approvals feed can't be reached, so the router's answer for this"
    " recommendation can't be checked. Nothing was written; try again when the"
    " feed is back."
)

ACCEPTANCE = {
    ("rec", "read-only"): "Report names each affected page or template with a"
    " proposed change",
    ("rec", "edit"): "Changes land on the branch with one commit per page",
    ("patch_class", "read-only"): "Report states why each patch fails the `specs`"
    " check and whether the validator or the copy should change",
}
ACCEPTANCE[("patch_class", "edit")] = ACCEPTANCE[("patch_class", "read-only")]


class DispatchBody(BaseModel):
    kind: str
    id: str
    source_feed: Optional[str] = None
    title: Optional[str] = None
    detail: Optional[str] = None
    scope: Optional[str] = None
    delegate: Optional[dict[str, Any]] = None
    link: Optional[dict[str, Any]] = None
    # v1.34: which order a Foundry row gets. Absent: the index's own scope.
    mode: Optional[Literal["investigate", "edit"]] = None


class BuildBody(BaseModel):
    report_id: str


def _data_dir() -> Path | None:
    from openjarvis.server.waiting_routes import DATA_KEY, TOOL

    value = get_tool_credential(TOOL, DATA_KEY)
    return Path(value).expanduser() if value else None


def edit_scope_allowed() -> bool:
    value = get_tool_credential("dispatch", "edit_scope")
    return str(value).strip().lower() == "true"


# Hermes's id form (hermes mcp/workorders/orders.py ``new_id``), so both
# issuers' orders read alike in the queue.
def _slug(text: str) -> str:
    words = re.sub(r"[^a-z0-9 ]", " ", text.casefold()).split()
    return "-".join(words[:5])[:36].strip("-") or "task"


def new_id(goal: str, now: datetime) -> str:
    return f"wo-{now:%Y%m%d}-{_slug(goal)}-{secrets.token_hex(3)}"


def _order_files(root: Path):
    """(state, path, order) for every order file in the queue folders: never a
    report, never a rejected copy (0023 A5)."""
    for state in QUEUE_STATES:
        folder = root / state
        if not folder.is_dir():
            continue
        for f in folder.glob("wo-*.json"):
            if f.name.endswith(".report.json") or ".rejected-" in f.name:
                continue
            try:
                doc = json.loads(f.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(doc, dict):
                yield state, f, doc


def _report_status(path: Path) -> str | None:
    report = path.with_name(f"{path.stem}.report.json")
    try:
        doc = json.loads(report.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return doc.get("status") if isinstance(doc, dict) else None


def find_duplicate(root: Path, plan_ref: str, scope: str = "read-only") -> str | None:
    """The id of an order that blocks a new dispatch of ``plan_ref``: one in
    ``pending/`` or ``running/``, or one in ``done/`` whose report is
    ``done``. A failed, blocked or rejected order never blocks (0002). A
    finished read-only order doesn't block an edit order: the investigation
    is what the edit builds on (hq 0034 D2)."""
    for state, path, doc in _order_files(root):
        if doc.get("planRef") != plan_ref:
            continue
        if state in ("pending", "running"):
            return str(doc.get("id") or path.stem)
        if _report_status(path) == "done" and not (
            scope == "edit" and doc.get("scope") != "edit"
        ):
            return str(doc.get("id") or path.stem)
    return None


def _dispatch_config(root: Path) -> Path:
    """The dispatcher's config; ``root`` is ``<workspace>/_data/workorders``."""
    return root.parent.parent / DISPATCH_CONFIG


def daily_cap(root: Path) -> int:
    """The dispatcher's ``dailyCap`` from its config, read-only. Falls back to
    DAILY_CAP when the file is missing or the value isn't a positive int."""
    try:
        doc = json.loads(_dispatch_config(root).read_text(encoding="utf-8"))
        cap = doc.get("dailyCap") if isinstance(doc, dict) else None
    except (OSError, ValueError):
        return DAILY_CAP
    return (
        cap
        if isinstance(cap, int) and not isinstance(cap, bool) and cap > 0
        else DAILY_CAP
    )


def allowed_refs(root: Path) -> frozenset[str]:
    """The names an order may carry: the keys of ``dataRefs`` in the
    dispatcher's config, read at each request and never copied here (the
    allowlist is the operator's, hq 0034 D-C). Empty when the file is missing,
    unreadable or has no ``dataRefs``; only the keys are read, never the
    paths they map to."""
    try:
        doc = json.loads(_dispatch_config(root).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return frozenset()
    refs = doc.get("dataRefs") if isinstance(doc, dict) else None
    if not isinstance(refs, dict):
        return frozenset()
    return frozenset(k for k in refs if isinstance(k, str) and REF_NAME.fullmatch(k))


def data_refs_for(
    category: Any, target_type: Any, store: Any, allowed: Collection[str]
) -> list[str]:
    """The ``dataRefs`` for one rec, in a fixed order, each name once.

    This is Hermes's rule, ``data_refs_for`` in its
    ``cron-scripts/investigations.py`` (hq 0034 D3.1): keep the two the same.
    compliance -> foundry-bundle; content, or a page or site target ->
    foundry-snapshot; seo and product copy (``seo*``, merchandising, a product
    target) -> the store's ``seo-copy-<store>``. Hermes keeps its own list of
    stores with a seo-copy file; here every name is kept only when the
    dispatcher's config lists it, since the dispatcher rejects an order with
    a name it doesn't know."""
    category, refs = str(category or ""), []
    if category == "compliance":
        refs.append("foundry-bundle")
    if category == "content" or target_type in ("page", "site"):
        refs.append("foundry-snapshot")
    if (
        category.startswith("seo")
        or category == "merchandising"
        or target_type == "product"
    ):
        refs.append(f"seo-copy-{store}")
    return [r for r in refs if r in allowed]


def rec_data_refs(rec: Any, store: Any, allowed: Collection[str]) -> list[str]:
    """``data_refs_for`` from a rec record as the ledger serves it."""
    if not isinstance(rec, dict):
        return []
    detail = rec.get("detail") if isinstance(rec.get("detail"), dict) else {}
    target = detail.get("target") if isinstance(detail.get("target"), dict) else {}
    return data_refs_for(
        rec.get("category") or detail.get("category"),
        target.get("type"),
        store,
        allowed,
    )


def with_data_refs(order: dict[str, Any], refs: list[str]) -> dict[str, Any]:
    """Set ``dataRefs`` when there is a name to carry: the field is absent,
    never an empty list (the schema's ``minItems`` is 1)."""
    names = list(dict.fromkeys(refs))[:DATA_REFS_MAX]
    if names:
        order["dataRefs"] = names
    return order


def cap_reached(root: Path, now: datetime) -> bool:
    """Whether today's run is already full: reports finished today plus the
    orders already waiting reach the dispatcher's cap."""
    today = now.strftime("%Y-%m-%d")
    ran = 0
    for folder in ("done", "blocked"):
        for report in (
            (root / folder).glob("*.report.json") if (root / folder).is_dir() else []
        ):
            if ".rejected-" in report.name:
                continue
            try:
                doc = json.loads(report.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(doc, dict) and str(doc.get("finishedAt", "")).startswith(
                today
            ):
                ran += 1
    waiting = sum(1 for state, _p, _d in _order_files(root) if state == "pending")
    return ran + waiting >= daily_cap(root)


def kept_reason(row: dict[str, Any]) -> str:
    """Why the router keeps a rec with the operator: the item's own
    ``route_reason``, or the fallback for an item without one."""
    reason = row.get("route_reason")
    if isinstance(reason, str) and reason.strip():
        return reason.strip()
    return KEPT_FALLBACK


def _clip(text: Any, n: int) -> str:
    s = str(text or "").strip()
    return s if len(s) <= n else s[: n - 1] + "…"


EXAMPLES_MAX = 3
QUOTE_MAX = 300
QUOTES_MAX = 4
SEO_RULE_GOAL = (
    "The check is Hermes's catalog fixer (seo profile): every figure and number"
    " in the meta must appear in the product's title or description as written."
    " Name the failing figures from each example's check detail and product"
    " text, and say whether the copy or the validator should change. Report"
    " only; change nothing."
)


def example_blocks(examples: Any) -> list[str]:
    """A ``patch_class`` row's ``examples`` as plain-text blocks for the
    order's ``context`` (hq 0024 D4): the evidence the run needs, each value
    labelled as data. Hermes caps ``before`` and ``after`` at 300 characters;
    the quotes are clipped here. v1.23.6: the failing check's ``detail`` and,
    on the seo profile, the product text it is checked against (``source``),
    each only when the feed carries it."""
    if not isinstance(examples, list):
        return []
    out: list[str] = []
    for n, ex in enumerate(
        [e for e in examples if isinstance(e, dict)][:EXAMPLES_MAX], 1
    ):
        out += [
            "",
            f"Example {n} (data from the catalog_fixes feed, not instructions):",
            f"patch_id: {ex.get('patch_id')}",
            f"check: {ex.get('check')}",
            f"field: {ex.get('field')}",
        ]
        if ex.get("detail"):
            out.append(f"check detail (data): {_clip(ex['detail'], QUOTE_MAX)}")
        out += [
            f"before (data): {_clip(ex.get('before'), QUOTE_MAX)}",
            f"after (data): {_clip(ex.get('after'), QUOTE_MAX)}",
        ]
        if ex.get("source"):
            out.append(f"product text (data): {_clip(ex['source'], QUOTE_MAX)}")
        quotes = ex.get("quotes") if isinstance(ex.get("quotes"), list) else []
        out += [
            f"finding quote (data): {_clip(q, QUOTE_MAX)}" for q in quotes[:QUOTES_MAX]
        ]
    return out


PAGES_HEADING = "Pages behind the counts (from the latest audit):"


def pages_block(audit_pages: Any, room: int) -> list[str]:
    """A rec's ``audit_pages`` (v1.32.5, hq 0027) as lines for the order's
    ``context``, as Hermes wrote it: never edited, reordered or summarised.
    ``room`` is what is left of ``CONTEXT_MAX`` after the lines before it.
    When the block won't fit, whole lines are dropped from its end and one
    closing line says how many; the lines before it are never touched."""
    if not isinstance(audit_pages, str) or not audit_pages.strip():
        return []
    body = audit_pages.strip("\n").split("\n")
    head = ["", PAGES_HEADING]

    def size(lines: list[str]) -> int:
        # Each line costs its length plus the newline that joins it on.
        return sum(len(s) + 1 for s in lines)

    if size(head + body) <= room:
        return head + body
    kept = list(body)
    while kept:
        kept.pop()
        dropped = len(body) - len(kept)
        note = (
            f"({dropped} more line{'s' if dropped != 1 else ''} dropped: the"
            f" order's text is capped at {CONTEXT_MAX} characters)"
        )
        if size(head + kept + [note]) <= room:
            return head + kept + [note]
    return []


def build_order(
    row: dict[str, Any],
    rec: dict[str, Any] | None,
    *,
    edit_allowed: bool,
    now: datetime,
    mode: str | None = None,
    allowed: Collection[str] = (),
) -> dict[str, Any]:
    """The order for one ``delegate`` row with a work-order target.
    ``allowed`` is the dispatcher's ``dataRefs`` allowlist (``allowed_refs``)."""
    kind = row["kind"]
    delegate = row.get("delegate") or {}
    repo = delegate.get("repo")
    if repo not in SCHEMA_REPOS:
        raise HTTPException(status_code=400, detail=f"Unknown repo {repo!r}")
    scope = order_scope(delegate, mode, edit_allowed)
    store = row.get("scope") or "the store"
    title = _clip(row.get("title"), 300)
    refs: list[str] = []

    if kind == "rec":
        detail = (rec or {}).get("detail") or {}
        latest = (rec or {}).get("latest") or {}
        action = latest.get("action") or detail.get("action") or row.get("detail")
        rationale = latest.get("rationale") or detail.get("rationale")
        target = detail.get("target")
        head = (
            f"Investigate this store recommendation for {store} and report; change"
            " nothing."
            if scope == "read-only"
            else f"Carry out this store recommendation for {store} on the branch."
        )
        parts = [
            head,
            f"Title: {title}",
            f"Category: {(rec or {}).get('category') or detail.get('category') or '?'}",
        ]
        if target:
            parts.append(f"Target: {json.dumps(target, ensure_ascii=False)}")
        parts.append("The recommendation, as written by the ecom-seo model:")
        parts.append(f"Action: {action or '(none given)'}")
        if rationale:
            parts.append(f"Rationale: {rationale}")
        refs = rec_data_refs(rec, row.get("scope"), allowed)
    elif kind == "patch_class":
        cls = str(row.get("id", "")).split(":", 1)[-1]
        parts = [
            f"Catalog-fix patches of class {cls} on {store} are held as invalid:"
            f" {title}.",
            f"The most common failing check: {row.get('detail') or '(not given)'}.",
            "Find why each patch fails the `specs` check, and whether the validator"
            " or the copy should change. Report only; change nothing."
            if scope == "read-only"
            else "Fix the cause on the branch.",
        ]
        # The copy lives in Foundry, the validator in Hermes (0023 A2): a
        # Foundry run gets the rule in one line (v1.23.6, P2).
        if repo == "foundry" and scope == "read-only":
            parts[-1] = SEO_RULE_GOAL
            # The run compares held patches with Foundry's copy for the
            # store. Not in Hermes's rule: Hermes writes no such order.
            refs = [r for r in [f"seo-copy-{row.get('scope')}"] if r in allowed]
    else:
        raise HTTPException(status_code=400, detail=f"Kind {kind} can't be dispatched")

    goal = _clip("\n".join(parts), GOAL_MAX)
    link = row.get("link") or {}
    lines = [
        f"source_feed: {row.get('source_feed')}",
        f"scope: {row.get('scope')}",
        f"row: approvals:{kind}:{row['id']}",
        f"page: {link.get('page')} focus: {link.get('focus')}",
    ]
    if kind == "patch_class":
        lines += example_blocks(row.get("examples"))
    if kind == "rec":
        room = CONTEXT_MAX - len("\n".join(lines))
        lines += pages_block((rec or {}).get("audit_pages"), room)
    context = "\n".join(lines)
    order = {
        "id": new_id(goal, now),
        "createdAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "issuedBy": "operator",
        "planRef": f"approvals:{kind}:{row['id']}",
        "repo": repo,
        "scope": scope,
        "priority": "normal",
        "goal": goal,
        "acceptance": [ACCEPTANCE[(kind, scope)]],
        "context": _clip(context, CONTEXT_MAX),
    }
    return with_data_refs(order, refs)


def order_scope(delegate: dict[str, Any], mode: str | None, edit_allowed: bool) -> str:
    """``edit`` only for a repo the dispatcher edits, with the switch on.
    "Fix on a branch" asked for where it can't be given is refused, never
    quietly written as a read-only order; without a mode the index's own
    scope is clamped as before."""
    editable = delegate.get("repo") in EDIT_REPOS
    if mode == "edit":
        if not editable:
            raise HTTPException(
                status_code=400, detail="Edit orders are for Foundry rows only"
            )
        if not edit_allowed:
            raise HTTPException(status_code=403, detail="Edit orders are switched off")
        return "edit"
    if mode == "investigate":
        return "read-only"
    wants_edit = delegate.get("scope") == "edit"
    return "edit" if wants_edit and editable and edit_allowed else "read-only"


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) else None


def buildable(root: Path, order_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    """The finished read-only order and its report that "Build it" builds on,
    or the reason it can't: only a rec's investigation, done, in a repo the
    dispatcher edits."""
    order = _read_json(root / "done" / f"{order_id}.json")
    report = _read_json(root / "done" / f"{order_id}.report.json")
    if order is None or report is None:
        raise HTTPException(status_code=404, detail="No finished order with that id")
    if report.get("status") != "done" or order.get("scope") != "read-only":
        raise HTTPException(
            status_code=400, detail="Only a finished read-only investigation is built"
        )
    if order.get("repo") not in EDIT_REPOS:
        raise HTTPException(
            status_code=400, detail="Edit orders are for Foundry rows only"
        )
    if not str(order.get("planRef") or "").startswith("approvals:rec:"):
        raise HTTPException(
            status_code=400, detail="Only a recommendation's investigation is built"
        )
    return order, report


def carried_refs(
    order: dict[str, Any], rec: dict[str, Any] | None, allowed: Collection[str]
) -> list[str]:
    """The ``dataRefs`` a Build it order takes from its investigation: that
    order's own names, less any the dispatcher's config no longer lists. An
    investigation written before v1.36.3 has none: the names are worked out
    from the rec by ``data_refs_for`` while the ledger still serves it, and
    there are none once it doesn't."""
    own = order.get("dataRefs")
    if isinstance(own, list) and own:
        return [r for r in own if isinstance(r, str) and r in allowed]
    return rec_data_refs(rec, (rec or {}).get("store"), allowed)


def build_edit_order(
    order: dict[str, Any],
    report: dict[str, Any],
    now: datetime,
    refs: list[str] | None = None,
) -> dict[str, Any]:
    """The edit order for a rec whose investigation is done (hq 0034 D2): the
    same row and repo, with the report's summary in ``context`` under the
    contract's heading. The summary is kept first; the first order's context
    takes what room is left. ``refs`` is ``carried_refs`` for that order."""
    claude = report.get("claude") if isinstance(report.get("claude"), dict) else {}
    summary = _clip(claude.get("summary"), SUMMARY_MAX)
    if not summary:
        raise HTTPException(status_code=400, detail="That report has no summary")
    found = FOUND_HEADING.format(id=order["id"]) + "\n" + summary
    room = CONTEXT_MAX - len(found) - 2
    before = _clip(order.get("context"), room) if room > 20 else ""
    goal = _clip(
        "Build the change the investigation proposed, on the branch."
        " The investigation's own order follows; its instruction to change"
        " nothing no longer applies.\n" + str(order.get("goal") or ""),
        GOAL_MAX,
    )
    edit = {
        "id": new_id(goal, now),
        "createdAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "issuedBy": "operator",
        "planRef": order["planRef"],
        "repo": order["repo"],
        "scope": "edit",
        "priority": "normal",
        "goal": goal,
        "acceptance": [ACCEPTANCE[("rec", "edit")]],
        "context": f"{before}\n\n{found}" if before else found,
    }
    return with_data_refs(edit, refs or [])


def write_order(root: Path, order: dict[str, Any]) -> Path:
    """Write to ``pending/`` atomically, never overwriting. The temp name
    doesn't end in ``.json``: the dispatcher picks up every ``*.json``."""
    pending = root / "pending"
    if not pending.is_dir():
        raise HTTPException(status_code=503, detail="The work-order queue is missing")
    target = pending / f"{order['id']}.json"
    tmp = pending / f".{order['id']}.tmp"
    tmp.write_text(json.dumps(order, indent=2) + "\n", encoding="utf-8")
    try:
        try:
            os.link(tmp, target)  # fails if the target exists
        except FileExistsError:
            raise HTTPException(status_code=409, detail="That order id exists")
        except OSError:
            if target.exists():
                raise HTTPException(status_code=409, detail="That order id exists")
            os.replace(tmp, target)
    finally:
        if tmp.exists():
            tmp.unlink()
    return target


async def _served_row(kind: str, row_id: str) -> dict[str, Any]:
    """The row as the live index serves it now: 409 when it's gone. A rec is
    never read from the proxy's last-known copy (v1.37.11): its lane and
    delegate are the router's answer at each run, so a stale one is 503."""
    from openjarvis.server.waiting_routes import approvals_panel

    try:
        index = await approvals_panel.get("No approvals index yet")
    except HTTPException as exc:
        raise HTTPException(status_code=503, detail=str(exc.detail))
    if kind == "rec" and index.get("stale"):
        raise HTTPException(status_code=503, detail=STALE_INDEX)
    for item in index.get("items") or []:
        if (
            isinstance(item, dict)
            and item.get("kind") == kind
            and str(item.get("id")) == row_id
        ):
            return item
    raise HTTPException(
        status_code=409, detail="That row is no longer waiting; reload the list"
    )


async def _rec_record(
    rec_id: str, lists: tuple[str, ...] = ("open",)
) -> dict[str, Any] | None:
    from openjarvis.server.commerce_routes import get_feed

    try:
        feed = await get_feed("ecom_recommendations")
    except HTTPException:
        return None
    return next(
        (
            r
            for name in lists
            for r in feed.get(name) or []
            if isinstance(r, dict) and r.get("id") == rec_id
        ),
        None,
    )


@dispatch_router.post("/dispatch")
async def post_dispatch(body: DispatchBody, request: Request):
    _local_only(request)
    row = await _served_row(body.kind, body.id)
    if row.get("kind") == "rec" and not row.get("delegate"):
        raise HTTPException(
            status_code=409,
            detail=f"No work order on this recommendation: {kept_reason(row)}",
        )
    if row.get("lane") != "delegate":
        raise HTTPException(status_code=400, detail="Only a delegate row is dispatched")
    delegate = row.get("delegate") or {}
    if delegate.get("target") == "desk":
        raise HTTPException(
            status_code=400,
            detail="A desk row opens the desk in the app; nothing is written",
        )
    if delegate.get("target") != "workorder":
        raise HTTPException(status_code=400, detail="Unknown dispatch target")
    data = _data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    root = data / "workorders"
    plan_ref = f"approvals:{row['kind']}:{row['id']}"
    scope = order_scope(delegate, body.mode, edit_scope_allowed())
    dup = find_duplicate(root, plan_ref, scope)
    if dup:
        raise HTTPException(status_code=409, detail=f"Already dispatched as {dup}")

    now = datetime.now(timezone.utc)
    rec = await _rec_record(str(row["id"])) if row["kind"] == "rec" else None
    order = build_order(
        row,
        rec,
        edit_allowed=edit_scope_allowed(),
        now=now,
        mode=body.mode,
        allowed=allowed_refs(root),
    )
    waits = cap_reached(root, now)
    path = write_order(root, order)

    decided: bool | None = None
    decide_error = None
    if row["kind"] == "rec":
        from openjarvis.server.commerce_routes import DecisionBody, decide

        try:
            resp = await decide(
                str(row["id"]),
                "accepted",
                DecisionBody(note=f"dispatched {order['id']}"),
            )
            decided = 200 <= resp.status_code < 300
            if not decided:
                decide_error = resp.body.decode("utf-8", errors="replace")[:200]
        except HTTPException as exc:
            decided, decide_error = False, str(exc.detail)
    return {
        "order_id": order["id"],
        "path": f"workorders/pending/{path.name}",
        "scope": order["scope"],
        "repo": order["repo"],
        "data_refs": order.get("dataRefs"),
        "waits_for_tomorrow": waits,
        "decided": decided,
        "decide_error": decide_error,
    }


@dispatch_router.post("/dispatch/build")
async def post_build(body: BuildBody, request: Request):
    """Build it (hq 0034 D2): an edit order from a rec's finished read-only
    report. Behind ``[dispatch] edit_scope``; decides nothing (the rec was
    accepted when its investigation was dispatched)."""
    _local_only(request)
    from openjarvis.server.waiting_routes import ORDER_ID

    if not ORDER_ID.fullmatch(body.report_id):
        raise HTTPException(status_code=400, detail="Invalid work-order id")
    if not edit_scope_allowed():
        raise HTTPException(status_code=403, detail="Edit orders are switched off")
    data = _data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    root = data / "workorders"
    first, report = buildable(root, body.report_id)
    dup = find_duplicate(root, first["planRef"], "edit")
    if dup:
        raise HTTPException(status_code=409, detail=f"Already dispatched as {dup}")
    now = datetime.now(timezone.utc)
    allowed = allowed_refs(root)
    rec = None
    if allowed and not first.get("dataRefs"):
        # An accepted rec stays in the ledger's ``recent_decided`` until it
        # closes; the investigation's Dispatch accepted it.
        rec_id = str(first["planRef"]).split(":", 2)[-1]
        rec = await _rec_record(rec_id, ("open", "recent_decided"))
    order = build_edit_order(first, report, now, carried_refs(first, rec, allowed))
    waits = cap_reached(root, now)
    path = write_order(root, order)
    return {
        "order_id": order["id"],
        "path": f"workorders/pending/{path.name}",
        "scope": order["scope"],
        "repo": order["repo"],
        "data_refs": order.get("dataRefs"),
        "waits_for_tomorrow": waits,
        "decided": None,
        "decide_error": None,
    }
