"""FastAPI routes for dismissing a compliance finding (hq 0034 A2, contract
v1.35 §10.6).

The sentinel reads ``<workspace data>/compliance/dismissed.json`` at each run
and moves every finding listed there to ``dismissed``. Until now the only way
to add one was a hand edit. ``POST /api/compliance/findings/<id>/dismiss``
appends ``{id, reason, dismissed_at}`` on the operator's click:

- append-only: the file's existing text is kept as it is and the new entry is
  added before the closing bracket, by temp file and rename. Nothing here
  removes or rewrites an entry (un-dismissing stays a hand edit);
- 409 for an id already listed, 400 for an id that is not in the latest
  ``compliance_findings`` ``open_findings`` or a reason that is not one line of
  1 to 200 characters.

``GET /api/compliance/dismissed`` lists the file, so the panel can mark a
finding "dismissed, clears at the next run" until the sentinel runs again.
Both routes answer only requests from this machine.
"""

from __future__ import annotations

import json
import os
import re
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from openjarvis.server import waiting_routes
from openjarvis.server.outreach_routes import central_day
from openjarvis.server.stack_routes import _local_only

compliance_router = APIRouter(prefix="/api/compliance", tags=["compliance"])

FINDING_ID = re.compile(r"^[0-9a-f]{8,64}$")
REASON_MAX = 200
_BOM = "﻿"
_LOCK = threading.Lock()


def _file(data: Path) -> Path:
    return data / "compliance" / "dismissed.json"


def _read(path: Path) -> tuple[str, list[Any]]:
    """The file's text and its entries. A missing or empty file is an empty
    list; anything that is not a JSON list is refused, never rewritten."""
    try:
        raw = path.read_bytes().decode("utf-8")
    except FileNotFoundError:
        return "", []
    except (OSError, UnicodeDecodeError):
        raise HTTPException(
            status_code=500, detail="The dismissed-findings file can't be read"
        ) from None
    body = raw.removeprefix(_BOM)
    if not body.strip():
        return raw, []
    try:
        entries = json.loads(body)
    except ValueError:
        entries = None
    if not isinstance(entries, list):
        raise HTTPException(
            status_code=500,
            detail="The dismissed-findings file is not a JSON list; fix it by hand",
        )
    return raw, entries


def _appended(raw: str, entry: dict[str, str]) -> str:
    """``raw`` with ``entry`` added before the closing bracket. Every existing
    character up to that bracket stays as it was."""
    line = json.dumps(entry, ensure_ascii=False)
    nl = "\r\n" if "\r\n" in raw else "\n"
    bom = _BOM if raw.startswith(_BOM) else ""
    body = raw.removeprefix(_BOM).rstrip()
    head = body[:-1].rstrip() if body else "["
    if head.strip() == "[":
        return f"{bom}[{nl}  {line}{nl}]{nl}"
    return f"{bom}{head},{nl}  {line}{nl}]{nl}"


def listed(data: Path) -> list[dict[str, Any]]:
    """The file's entries that name a finding, in file order."""
    _raw, entries = _read(_file(data))
    return [
        {
            "id": e["id"],
            "reason": str(e.get("reason") or ""),
            "dismissed_at": e.get("dismissed_at") or None,
        }
        for e in entries
        if isinstance(e, dict) and isinstance(e.get("id"), str)
    ]


def dismiss_finding(
    data: Path, finding_id: str, reason: str, now: datetime
) -> dict[str, str]:
    """Append one entry. 409 when the id is already listed."""
    path = _file(data)
    if not path.parent.is_dir():
        raise HTTPException(
            status_code=404, detail="No compliance folder in the workspace data"
        )
    entry = {"id": finding_id, "reason": reason, "dismissed_at": central_day(now)}
    with _LOCK:
        raw, entries = _read(path)
        if any(isinstance(e, dict) and e.get("id") == finding_id for e in entries):
            raise HTTPException(status_code=409, detail="Already dismissed")
        text = _appended(raw, entry)
        # The new text must be the old list plus this one entry, or nothing
        # is written.
        if json.loads(text.removeprefix(_BOM)) != [*entries, entry]:
            raise HTTPException(
                status_code=500,
                detail="The dismissed-findings file has a form this can't append to",
            )
        tmp = path.with_name(".dismissed.json.tmp")
        tmp.write_bytes(text.encode("utf-8"))
        try:
            os.replace(tmp, path)
        finally:
            if tmp.exists():
                tmp.unlink()
    return entry


async def _open_ids() -> set[str]:
    """The ids in the latest ``compliance_findings`` ``open_findings`` (the
    Commerce page's copy of the feed; 503 when there is none to read)."""
    from openjarvis.server import commerce_routes

    try:
        doc = await commerce_routes._feeds.get_feed("compliance_findings")
    except HTTPException as exc:
        raise HTTPException(
            status_code=503,
            detail="The compliance findings feed can't be read, so the finding "
            "can't be checked",
        ) from exc
    rows = doc.get("open_findings")
    return {
        str(f.get("id"))
        for f in (rows if isinstance(rows, list) else [])
        if isinstance(f, dict)
    }


def _data() -> Path:
    data = waiting_routes._data_dir()
    if data is None:
        raise HTTPException(
            status_code=404, detail="Workspace data folder not configured"
        )
    return data


class FindingDismissBody(BaseModel):
    reason: str = ""


@compliance_router.get("/dismissed")
def get_dismissed(request: Request):
    """The dismissed-findings file as the panel reads it, read-only."""
    _local_only(request)
    return {"dismissed": listed(_data())}


@compliance_router.post("/findings/{finding_id}/dismiss")
async def post_dismiss(
    finding_id: str, request: Request, body: FindingDismissBody | None = None
):
    """The operator dismisses one open finding, with a reason (hq 0034 A2)."""
    _local_only(request)
    if not FINDING_ID.fullmatch(finding_id):
        raise HTTPException(status_code=400, detail="Invalid finding id")
    reason = (body.reason if body else "").strip()
    if not reason or "\n" in reason or "\r" in reason or len(reason) > REASON_MAX:
        raise HTTPException(
            status_code=400,
            detail="A reason is required: one line of at most 200 characters",
        )
    data = _data()
    if any(e["id"] == finding_id for e in listed(data)):
        raise HTTPException(status_code=409, detail="Already dismissed")
    if finding_id not in await _open_ids():
        raise HTTPException(
            status_code=400, detail="That finding is not in the latest open findings"
        )
    return dismiss_finding(data, finding_id, reason, datetime.now(timezone.utc))
