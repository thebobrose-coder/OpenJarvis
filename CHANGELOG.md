# Changelog

All notable changes to OpenJarvis are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased]

### Added

**Apple Foundation Models (AFM 3)** — a new in-process `afm` engine drives
Apple's `apple-fm-sdk` directly, with no HTTP hop and no second process whose
CPU draw would land inside the same energy measurement window. Install with
`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer uv sync --extra afm`
(the SDK compiles Swift bindings, so a full Xcode is required), then
`jarvis ask --engine afm --model afm-3-core "..."`. Requires an Apple Silicon
Mac on macOS 26+ with Apple Intelligence enabled.

Token counts are real, via `SystemLanguageModel.token_count` (added in SDK
0.2.1, hence the floor). Because `token_count` rejects a value and
instructions together, both ends are measured against the session transcript:
`prompt_tokens = <transcript before> + <prompt alone>` and
`completion_tokens = <transcript after> - prompt_tokens`.

Two caveats worth reading before comparing AFM numbers to other backends:
`stream_response` yields cumulative snapshots batching roughly 8-10 tokens, so
`ttft` is time-to-first-*chunk* (~450 ms on an M1 Pro) and derived
inter-token latencies are inter-chunk; and the SDK exposes no variant
selector, so `afm-3` / `afm-3-core` / `afm-3-core-advanced` are run labels
only — the framework's dynamic profile chooses what actually executes.
Bench results record `metadata["engine_info"]` (SDK version, context size,
host chip) so a run can be attributed after the fact.

**Eval results record which rail did the work.** Result rows and summaries
previously carried only `energy_joules` and `power_watts`, so nothing in an
eval artifact distinguished a Neural Engine run from an idle GPU, or a
hardware measurement from a modelled estimate. Rows now include the per-rail
breakdown (`cpu`/`gpu`/`dram`/`ane`/`soc`), `energy_basis`, and
`energy_method`; summaries add `energy_joules_by_rail` alongside both. On a
ToolCall-15 run against AFM the ANE rail is the largest single component —
91.7 J of 223.7 J, against 3.0 J on the GPU — which is now visible in the
file rather than only through live instrumentation.

**ANE and whole-SoC energy** — `EnergySample.ane_energy_joules` existed but
died at the monitor boundary. Apple Neural Engine and a whole-SoC total now
flow through `TelemetryRecord`, the SQLite schema (with an `ADD COLUMN`
migration), the aggregator, `TelemetrySession`, eval `TurnTrace`/`QueryTrace`,
and bench metadata, alongside an `energy_basis` marker (`"soc"` on Apple
Silicon, `"gpu"` elsewhere) so downstream repeats the monitor's choice instead
of guessing. This matters because AFM runs predominantly on the ANE: measured
on an M1 Pro, one generation drew 0.98 J on the ANE against 0.014 J on the
GPU rail — 70x — where an MLX matmul on the same machine drew 8.99 J on the
GPU and nothing on the ANE.

**Vision input for `jarvis ask`** — attach images to a query with
`-i`/`--image` (repeatable) or capture the current screen with
`-S`/`--screen`, for vision-capable models such as `gemma3:4b`. Images flow
through `Message.images` into Ollama's `/api/chat` `images` field; text-only
requests are unaffected. A privacy guard warns before any image is sent to a
non-local engine, and the security guardrail now preserves images when it
sanitizes a flagged prompt. Screen capture uses the built-in Windows .NET
stack with `mss`/`Pillow` fallbacks on other platforms. Adds the
`JARVIS_NUM_CTX` environment variable to tune the Ollama context window
(default `16384`).

**Dedicated Briefing page for the morning digest.** The digest previously
surfaced only by piggybacking on whatever chat message happened to be
current -- `InputArea.tsx` polled `/api/digest` after every response and
attached audio to it when available. A new sidebar entry and `/briefing`
route give it its own page: narrative text, the existing `AudioPlayer`,
a Regenerate button, and digest history, all against the existing
`/api/digest` REST endpoints (no backend changes required). The
chat-hijack in `InputArea.tsx` stays in place for now, pending removal
once the new page is proven out.

**Dashboard panel hub.** The Dashboard is now a 12-column grid of briefing
panels on one shared shell (`components/Dashboard/DashboardPanel.tsx`:
icon, title, tag, regenerate button, loading and error states), so every
panel reads as one system:
- Day Ahead: live, uncached next-24 h calendar events and open tasks.
- Weather: a live graphical read (`GET /api/weather`) beside a short
  narrated digest.
- Daily Brief and Culture & Sports: they share one Layout-level `<audio>`
  element per digest (`lib/sharedDigestAudio.tsx`), because two elements
  on one file broke decoding in WebView2.
- Store Performance, and a Latest News item in the sidebar.
The existing energy, cost and trace panels sit below a "System telemetry"
divider.

**Hermes as a backend: local-first chat router and read-through panel
feeds.** OpenJarvis can act as the front end for a locally running
[Hermes Agent](https://github.com/NousResearch/hermes-agent). Configure it
with `HERMES_API_KEY` (Settings → Hermes), `engine.hermes.host`, and the
panel bridge (`HERMES_BRIDGE_URL`, default `http://127.0.0.1:8643`).
- **Chat.** A new default model, "Auto (local first)", classifies each
  turn with the local model. Turns about the operator's own business go
  to Hermes as a strict pass-through: no OpenJarvis agent, tools, system
  prompt or memory are involved. Everything else stays local.
  - A `Hermes,` or `local,` prefix forces the route.
  - Auto-routed Hermes turns are capped per day
    (`engine.hermes.daily_turn_cap`, default 100).
  - The `hermes` engine is pass-through only: it is never discovered,
    never the default, and never a fallback.
- **Panels.** Store Performance, the sidebar's breaking-news item, and
  the Daily Brief and Culture & Sports digests read Hermes panel feeds.
  They are unwrapped in the shape the panels already used, tagged with
  `generated_at` / `age_seconds`, and serve the last good copy flagged
  `stale` when the bridge is unreachable.
  - Digest Generate queues a Hermes refresh and polls for the new
    document.
  - OpenJarvis still speaks digests and alerts with its own TTS, once per
    new document.
  - `jarvis serve` pre-synthesizes digest audio at startup and shortly
    after the morning runs, so the first panel load doesn't wait on TTS.
- **Morning greeting.** In Auto chat and `jarvis ask`, a message that is
  only a morning greeting or briefing request ("good morning", "morning
  briefing", "what's my briefing") returns today's Hermes digest with no
  model call, and the desktop app plays its cached audio. The matcher is
  anchored, so "I had a good morning run" is a normal turn.
- **Feed freshness.** Hermes-backed panels show "Updated N ago", in amber
  when a feed is older than its schedule or served stale
  (`components/Dashboard/FeedFreshness.tsx`).

**Commerce page** (`/commerce`). One view of the Hermes e-commerce feeds
(`GET /api/commerce/{feed}`):
- a store switcher and each feed's age;
- per-store or summed KPIs (sales windows with week-over-week change,
  stock, alerts, and GA4 sessions, ad cost and ROAS when connected);
- a daily briefing in three tabs, each refreshable on its own;
- a recommendations queue with Accept / Reject / Done and an optional
  note, applied optimistically and reconciled with the decision ledger,
  beside ledger stats and recently decided items;
- a sortable, filterable products table; Google Ads campaigns; per-store
  SEO health; and compliance counts.
The proxy forwards only allowlisted refresh flags and decisions on
12-hex recommendation ids.

**Commerce: the Fixes tab** (Overview | Fixes (N)). The operator's review
seat for Hermes's catalog fixes, i.e. proposed corrections to product copy
(the `catalog_fixes` feed, contract v1.3–v1.3.3). Once a Hermes writer is
live, it applies the fixes the operator approves.
- **Cards:** grouped by fix class, with filters for status and class. Each
  card shows the validator checks, the judge's verdict, the rationale, and
  a per-field word diff of the visible text, with an HTML-source toggle.
  The store's HTML is never rendered: it's turned into text with string
  operations. Dropped figures are boxed, and the structured `drops` field
  (falling back to the specs check's text) says why each figure was let go,
  whether a linked finding or a judge flag.
- **Decisions:** Approve (sends the hash of the patch as displayed), Edit
  then approve, Reject (final, inline confirm), and "Approve these N" per
  class (inline confirm; it leaves review-only fixes out and doesn't count
  toward auto-apply). "Approve over judge" is offered only on fixes whose
  sole failed check is the judge, and shows the flag beside the button.
- **After the writer goes live:** P1 approvals wait in a `confirm` status.
  The operator re-confirms each one (Confirm, key `c`), or uses "Confirm
  these N", which stays disabled until the class's spot-check passes.
  Revert asks before restoring the old copy. History shows the writer's
  refusals and failures, and an invalid card that no failed check explains
  shows why.
- **Header:** the writer's state ("Writer live since … · n/cap today"), a
  pause switch (reverts still run while paused), and the feed's age.
- **Class panel:** read-only. It shows streak, bulk approvals, edits,
  rejects, the writer's applied / verified / failed / reverted counts, the
  spot-check, and the four conditions for suggesting auto-apply. There is
  no tier control.
- **Keys:** `j`/`k` move, `a` approve, `e` edit, `r` reject, `c` confirm.

Decisions go through `/api/commerce/fixes/*`. The backend adds the
operator token from a file named by `HERMES_FIX_TOKEN_FILE` in
`credentials.toml`. The token never reaches the frontend, and it is never
logged or returned.

**Commerce Fixes tab: contract v1.3.4 and the v1.4 tiers.**
- **Writer header:** a store whose writer credentials fail shows its reason
  in amber; so does a pause the writer hasn't caught up with, and a writer
  status more than 10 minutes old.
- **History:** the writer's machine `reason` code is read before the note
  and shown in words (`checks_failed:specs,html` reads "checks failed:
  specs, HTML"); an unknown code shows as is. "Why invalid" uses it.
- **Spot-check blockers:** the class confirm names the P1 approvals still to
  confirm singly ("Confirm these singly first: …", each a link to its card),
  and those cards sort first. The panel's own figure-dropper guess is kept
  only for feeds without `spot_check.blockers`.
- **Reject on `confirm` cards** withdraws a P1 approval ("Withdraw this
  approval? It won't be applied."); `r` opens it.
- **Compliance:** advisory findings (a spec carried over unchanged onto the
  writer's copy) in a collapsed "Advisory (N)" list with a link to the fix;
  they never count as open. Findings opened by majority show "2 of 3
  readings".
- **Tier control:** the class panel gains Tier, Policy tier, Auto applied, a
  "Demoted: …" note, "streak since …", and the A14 eligibility sentence.
  "Allow auto-apply" (enabled only while the class is eligible, behind an
  inline confirm naming the caps) and "Turn off auto-apply" (always) write
  the operator-only auto-fix policy file through `GET|POST
  /api/commerce/fixes/policy`. That route is OpenJarvis's own: it never
  calls a Hermes write route, answers only over loopback, writes the file
  atomically (temp + rename), refuses a raise unless the latest
  `catalog_fixes` shows the class eligible with the same rules hash, and
  refuses rather than overwrites an unreadable file. The file's path is
  `HERMES_AUTOFIX_POLICY_FILE` in `credentials.toml`.
- **Auto-applied fixes:** the Daily Brief lists the general digest's
  `auto_fixes` with Revert (the existing revert route, inline confirm) while
  the fix is applied, verified, or failed-verify. Cards carry "auto" and
  "auto candidate" chips, and "read-back differs" when the writer's
  read-back didn't match.

**Commerce Fixes tab: contract v1.5, the SEO meta patches** (0011 A16).
Hermes's fixer now proposes `seo.title` / `seo.description` patches, most
of them Foundry copy, which the tab used to show as HTML copy patches.
- **Cards:** a `seo.*` change is shown as plain text, never HTML: Before and
  After each with a character count against the seo profile's range (title
  30 to 65, description 70 to 160; amber when outside it), an empty Before
  reading "empty (Shopify shows the default)", and an inline word diff only
  when Before has text. The editor counts characters live for these fields.
- **Chips:** `source` (sentinel | rec | seo; inferred for older patches from
  the linked findings), `checks: seo`, "Foundry copy <date>, <commit>" from
  `copy_source`, and the audit codes the patch addresses, in words.
- **Verification:** applied, verified and failed-verify seo patches show the
  SEO audit's reading (`seo_verify`): verified; failed; "still applied, not
  verified" when the page shows the copy but the audit still reports
  `title_length` because the theme adds a suffix to the page title; or the
  page not caught up yet.
- **Reject on a Foundry-copy patch** says the product is then left skipped
  by the fixer and offers "Edit instead" first; the final reject stays.
- **Tier sentence:** the class panel reads each class's `suggest_at` (5 for
  `seo:foundry`, 20 otherwise) instead of a literal 20, names a lower
  threshold by rule when classes differ, and gains a "Toward auto-apply"
  column ("1 of 5 in a row · 1 of 5 verified"). The tier control itself is
  unchanged.
- **Run line:** the header gains the fixer's last run, with the SEO pass
  (items per store and class, in and out of stock, items held behind a
  compliance finding, the copy files with their date and commit, and each
  store's title suffix) in an expandable detail.
- **Filters:** a Source filter beside Status and Class, so the seo queue can
  be reviewed on its own.

No backend change: the routes pass the feed through.

**Business Development: Send through Forward Email** (hq decision 0018,
contract v0.10 BD, Part A). With an API key configured, the prospect drawer
and the follow-ups strip get a **Send** button. The server sends the mail
through Forward Email's API and records the touch with the bridge's `sent`
flag, so "Mark as sent" goes away. Without the key, the page behaves exactly
as before: the mail link, the copy buttons and "Mark as sent".
- **UI:** Send is the primary button, with a From name (prefilled from config)
  and the To choice; the mail link and copy buttons move under **More**.
  A sent touch shows its delivery status (`queued`, `sent`, `deferred`,
  `rejected`), and `rejected` enables Send again. The drawer lists the sent
  touches.
- **Route:** `POST /api/bizdev/prospects/<id>/send` (loopback-only, 16 KB)
  checks the request against the live `bd_pipeline` card. The address must be
  one of the card's contacts, the touch must be the card's next one, and a
  touch already sent is refused unless it was rejected. Once checked, the
  route:
  - screens for an empty body or an unresolved `{{field}}`;
  - checks Forward Email's daily limit (429 at the cap);
  - renders the mail with the line's published footer exactly once, its
    `[Your name]` and `[postal address]` placeholders filled from config
    (Hermes drafts already end with the unfilled footer; it is taken off and
    re-added filled; a line with no published footer gets a fallback footer
    whose reply-"unsubscribe" line is the opt-out), `Reply-To`, its own
    `Message-ID`, and `In-Reply-To` /
    `References` on follow-ups. `List-Unsubscribe` is added only with
    `BD_LIST_UNSUBSCRIBE` on: Forward Email defers mail carrying it as a
    newsletter (421) until the account is approved for newsletters;
  - sends it, then posts the v0.10 flag body.

  A refused send (a 4xx, a 5xx, or a connection that never opened) answers
  502 and records nothing. A send whose outcome is unknown (no answer in
  time, or an accepted reply with no id or an unreadable body) is held as
  unconfirmed and settled by its Message-ID (see Fixed). When the bridge is
  down, nothing is sent.
- **Status poll:** a background task (only under `jarvis serve`) polls each
  send's delivery status every 5 minutes for up to 7 days. It relays changes
  with the `status` flag (with `fe_error`, the first line of Forward Email's
  rejection message, when a mail is deferred or rejected) and retries any flag the bridge did not take. A
  small send log under the config dir (`bizdev/sends.json`) keeps the ids;
  a prospect's text is kept there only until the bridge has accepted it.
- **Config:** a `[bizdev]` section in `credentials.toml`, all machine-local
  and empty by default: `FORWARDEMAIL_API_KEY_FILE`, `BD_SENDER_NAME`,
  `BD_SENDER_ADDRESS`, `BD_SENDER_ORG`, `BD_REPLY_TO`, `BD_POSTAL_ADDRESS`,
  `BD_TRACK_BASE_URL` (Part B) and `BD_LIST_UNSUBSCRIBE` (off). The key is
  read per call by the server only and is never logged or returned;
  `GET /api/bizdev/send-config` reports only whether Send is on and the
  sender to show. A deferred or rejected touch shows Forward Email's reason
  (`fe_error`) on its status chip.

**Business Development: engagement and templates** (hq decision 0018,
contract v0.10.2, Parts B and C).
- **Open pixel (Part B):** with `BD_TRACK_BASE_URL` set (an https origin;
  anything else turns Send off and is named in `missing`), each mail's `html`
  ends with the engagement stack's 1×1 pixel, and the `sent` flag carries its
  32-hex token. The `text` part never has it, and links stay as written.
- **Engagement on the card:** the drawer's Engagement timeline shows each
  touch's delivery status, then opens (proxy prefetches marked), auto-replies,
  replies (a reply from another address is "referred"), bounces and
  unsubscribes, in time order. Board cards and the drawer get Opened (only
  for a non-proxy open), Replied, Referred, Auto-reply, Bounced and
  Unsubscribed chips. Insights adds `bd_stats.engagement`: sends, delivery,
  non-proxy opens, median time to reply, reply rate by touch and by draft
  source (by template name), the week's bounce rate, and the send-slot table
  once Hermes publishes it.
- **Templates (Part C):**
  - The drawer and the follow-ups strip share one composer. Its **Template**
    choice lists "Hermes draft" first, then the line's current templates for
    that touch and for any touch. A template fills in with its merge fields
    resolved from the card, as Hermes resolves them; a field the card can't
    fill stays as `{{field}}` and blocks Send with its name.
  - The line's footer is out of the editable text and shown read-only, as
    it will be sent.
  - To starts at the contact Hermes wrote the draft for.
  - **Save as template…** saves the current text without its footer.
  - A **Templates** tab lists the line's templates with uses and replies;
    each can be edited or archived, and new ones made there.
  - `POST /api/bizdev/templates` and `/templates/<id>/archive` (local only)
    check Hermes's save rules before the bridge: touch, default-for-touch,
    caps, known merge fields only.
- **Send's server-side checks (Part C):**
  - The line's published `screen.patterns` run on the final subject and body
    minus the footer, and a match refuses with its reason. A pattern that
    doesn't compile refuses the send.
  - A `template:<id>` source must be a current template.
  - The page's `draft_edited` count travels in the flag's `meta`.
- **New setting:** `BD_SENDER_TITLE` fills `{{sender_title}}`.

**Business Development: Add recipient and several recipients per card**
(hq decision 0018 A3 + A2, contract v0.10.7).
- **Add recipient:** the drawer's form (name, title, email) saves an
  address as a contact on any card that isn't suppressed. It is open on a
  card with no contacts, behind a link otherwise, and off at 3 contacts.
  `POST /api/bizdev/prospects/<id>/contact` (local only) checks one valid
  address of at most 254 characters and that the card is on the board, then
  forwards it to the bridge. Hermes decides the rest (free-mail, duplicates,
  the cap) and publishes the contact within about 2 minutes. The drawer says
  so when an address hasn't appeared after two refreshes. Contacts show
  "added by you" and "bounced" tags.
- **One address per send, up to three per card:** Send's To lists the
  card's contacts, with a hard-bounced one listed but disabled. A touch is
  now a (number, address) pair: the touch number, the reply thread and the
  merge fields follow the chosen recipient, and sending to one address
  leaves Send open for the others. The server refuses a 4th address, a
  hard-bounced one, and a touch already sent to that address unless it was
  rejected. Its send log stores a hash of each address, never the address.
  A follow-up goes to the recipient Hermes proposed it for.
- **Engagement by recipient:** with more than one recipient, the timeline
  groups each address's touches and bounce, and every touch shows when it
  went out (Central), the time from draft to send and the characters
  edited. The card's Bounced chip follows the stage, since one address can
  hard-bounce while the card stays Sent. Replied names who replied, and a
  card sent to several addresses shows "N recipients".
- **Meeting on the calendar?** A replied card that Hermes matches to an
  upcoming calendar event shows the chip with the event's day and domain.
  The drawer's Confirm posts the existing move to Meeting.
- **Insights:** cards with more than one recipient, reply rate for edited
  vs unedited drafts ("n/a" until 30 sends), and median draft-to-send.
- A one-contact card from an older feed renders exactly as before.

**Breaking list: cloud notices move to Stack health** (hq decision 0017
A3.1). Quiet `aws` / `google` rows (below severity 9) no longer show in the
sidebar's breaking list; they are dropped before the three-row cap, and the
list now asks `/recent` for 10 rows so notices don't use up the slots. Their
home is the Stack health drawer, whose cloud rows now carry an `aws` /
`google` chip (Google types are `GOOGLE_*`). A 9+ cloud row (an outage)
still lists and rings, and quiet rows of other kinds keep the "quiet"
marker. `/recent` itself is unchanged.

**Breaking alerts: severity gate** (hq decision 0017 A3). Only rows with
severity 9 or above become the latest alert (`/api/breaking-news`) and get
TTS audio (`BREAKING_VOICE_MIN_SEVERITY = 9` in `breaking_news_routes.py`).
A missing or non-numeric severity counts as 9, so no older row goes quiet.
- **Quieter rows** (an AWS maintenance notice at 6, an official release at
  7) stay in `/recent` and in the sidebar list, marked "quiet", but never
  displace the latest alert and are never spoken.
- **Newest row below the bar:** the latest is the newest passing row in the
  last 72 h of `/recent`, else the last passing alert the server saw.
- **Player:** when a quiet row leads the list, the play button stays on the
  spoken alert's own row, which stays visible on short windows.
- **Kinds:** `AlertKind` adds `aws` and `google`.

**Stack-health dock in the sidebar** (hq decision 0017 A2). The operator's
stack-health check writes a local result file every 6 h, and the cloud
Health relay exports open AWS and Google events. A dock on top of Latest
News reads both. When everything is fine it is one muted line:
"All systems operating nominally." plus the run time and its age. When
something is wrong it becomes a tinted two-line strip:
`N FAIL · M WARN — area/check` / `Stack health is <age> old`.
- **Colours:** the strip is red for a FAIL or an open cloud `issue`, and
  amber for a WARN or a run older than 7 h. Cloud notices alone keep the
  green line and add an amber "N cloud notice(s)".
- **Drawer:** clicking the strip opens the drawer. It shows the counts, every
  FAIL then WARN row with its full evidence and a copy button, and the open
  cloud events (newest first, capped at 10). Its footer shows the last run,
  its duration and the next scheduled run, with **Run now** and **Speak**.
- **Chime:** a run that turns red chimes once (a Web Audio tone, stored per
  `ran_at`) and pulses for 10 s.
- **No data:** with no file the dock reads "No stack-health run yet". Any
  other error reads "Stack health unavailable"; neither blocks the sidebar.

Backend: `server/stack_routes.py`, loopback-only. `GET /api/stack/health`
reads the files per request, with no cache. A missing file answers 404; an
unreadable one answers 503 naming the file, never its content. The response
carries a `speech` block that `/api/voice/prepare` serves as the local
`stack_health` feed, never asking the bridge. `POST /api/stack/health/run`
runs `schtasks /Run` for the configured task: 202, 503 on failure, 501 off
Windows. The server never runs the check itself.

Config: a new `[stack]` section in `~/.openjarvis/credentials.toml`. No path
or task name ships with the repo; all three values are machine-local:
- `STACK_HEALTH_FILE`: the check's result JSON (required for the dock).
- `HEALTH_EVENTS_FILE`: the cloud relay's export (optional).
- `STACK_HEALTH_TASK`: the scheduled task's full name, for Run now
  (optional).

**Commerce Fixes tab: image alt patches** (0011 A17, class `seo:image_alt`).
An `image.alt` patch's one change holds the product's whole alt map as JSON;
the card renders the patch's `images [{media_id, url, before, after}]` instead.
- **Cards:** one row per image: a small lazy-loaded thumbnail (`width=160`,
  https URLs only), then the alt before ("— none —" when empty) and after, as
  plain text, never HTML. The class reads "Image alt", and the `checks: alt`
  chip explains the alt profile.
- **Edit:** one field per image with a live count against 125 (amber past it,
  and a note that an emptied image drops out of the fix). Saving sends only
  the changed images: `changes: [{field: "image.alt", images: [{media_id,
  after}]}]`. The backend edit route accepts that shape for `image.alt` only
  and refuses a mismatched one locally; copy fields keep `{field, after}`.
- **Tier and outcomes:** `suggest_at` falls back to 10 for `seo:image_alt`
  when the feed lacks it; `media_not_on_product` reads in words.
- **CSP:** the server's and the desktop app's `img-src` add
  `https://cdn.shopify.com`, and only that host, so the thumbnails load.
  Before this, `default-src 'self'` (server) and `'self' data: blob:`
  (desktop) blocked them.

Copy patches and unknown fields render as before.

**Commerce: a read-only Merchant Center card** (contract v1.26.1, hq 0025
D6). The Overview gains a full-width "Merchant Center" panel from Hermes's
`merchant_status` feed, one card per store. It follows the store switcher.
- **Counts:** offers, approved, pending and disapproved. Approved carries "N
  limited" (approved somewhere, disapproved in some context) as plain
  information, with the contexts in words.
- **Video coverage:** offers with a video link and products with video. The
  clip-side keys read "waiting on Foundry" while the feed has them `null`,
  never 0.
- **Also on the card:** the top issues with their severity, when the store was
  last checked, and a failed read as an amber line.
- **Role:** a green `READ_ONLY` chip. Any other `role_confirmed` gives a red
  chip, a red border, greyed data and "Fix the principal in Merchant Center".
- **No principal yet:** a store with no `merchant_status` row says so; its card
  appears when Hermes adds the row.
- **Ads hold by flight:** the panel also shows `content_health.ads_hold`, with
  each flight's verdict, its `scope`, and the Merchant part when Hermes supplies
  it. The Merchant part shows a block/fix chip, the product, codes, contexts,
  "N of M offers" and the Merchant blockers. A held product links to its
  catalog-fix card when one exists, preferring one waiting on the operator.
- **Read only:** `merchant_status` is a GET feed on `/api/commerce`. Its refresh
  is refused, there is no other route, and the panel has no control that
  writes. The header lists its freshness (26 h).
- **Desk:** the Commerce desk's `panel_feed` reads `merchant_status`, filterable
  by store. Its shown Hermes allowlist adds the three `merchant_*` read tools.

**Waiting on you: company-site notices and a Company sites card** (contract
v1.27, hq 0026 D5). Hermes's daily `entity_watch` read of the company sites
now reaches the app, read-only.
- **Waiting row:** the `approvals` kind `notice` is counted with the Hermes
  kinds and listed under "Company sites", just before work orders, in For you.
  Each row reads the site, the notice in words and the path: "is not serving
  /path (503)", "privacy page changed" (with a line saying Google's OAuth
  verification reads that page) or "/path Last-Modified changed". It has no
  Dispatch, Fix it, Snooze or Dismiss; clicking it opens the card.
- **Company sites card:** in the Stack health drawer, one card per site: each
  serve check as a status chip with its Last-Modified, the privacy hash's first
  12 characters, Search Console (clicks, impressions, position, inspection
  verdict) and GA4 sessions over 28 days, or the reason string as-is, and when
  it was checked, amber past 36 h. The drawer now opens with no stack-health
  file too.
- **Read only:** `entity_watch` is a GET feed on `/api/commerce`; its refresh is
  refused. The "what's waiting on me?" answer names a notice as "company site
  notices"; there is no proactive speech and no chime for one.

**Commerce: the ledger splits accepted recs into Needs you and In flight**
(contract v1.28, hq 0027 D6). Hermes's rec-router puts a `route` on every
accepted rec, and the Decision ledger panel reads it.
- **Needs you:** recs routed `operator`, or not routed yet. "plan ready" rows
  come first and open their work-order report. Every row keeps Done.
- **In flight:** `fixes`, `findings` and `workorder` recs show Hermes's reason
  and a link: the patch on Fixes (or the fixer's class), the Compliance panel,
  or the order in the Reports drawer. They have no Done, because Hermes closes
  them on evidence. A "waits on … run" reason gets a "waiting on a re-check" chip.
- **History:** a rec Hermes closed shows its `auto:` note, duplicates included.
- **Count:** the panel tag reads "N need you · M in flight". The Accepted tile,
  the bell and the Waiting list are unchanged.
- **Reports by id:** `GET /api/workorders/reports/{id}` reads one report at any
  age, so a plan stays one click away after the 7-day list drops it. The
  Commerce desk's ledger read names both counts.

**Desks: the Content desk and the BD desk** (hq 0020 P2). A desk is one role
you can talk to: a Chat thread with a desk id, a soul the operator owns, read-only
tools, a default route and the pages it is bound to. It reads, explains, drafts
and proposes; the page's own controls still do every act.
- **Router:** `/v1/chat/completions` takes `desk` and `desk_session`
  (`hermes_router.route_desk`). The Content desk answers locally by default,
  the BD desk on Hermes; "Hermes," and "local," override. **Local** turns run
  qwen under the GPU lease with the soul and rulings as the system prompt and
  only the desk's loopback tools (`server/desk_tools.py`: `brand_context`,
  `episode`, `studio_status`, `panel_feed`), never the agent harness's shell,
  file or memory tools. **Hermes** turns go to `/p/desk-<id>/` with one
  `X-Hermes-Session-Id` per thread and no system message, and count under
  the daily Hermes cap. An unserved desk says "Desk not served yet: run
  sync-config.sh".
- **Chat:** the conversation list groups desk threads by desk. "Ask the desk"
  on a proposal (`/content`) and on the prospect drawer (`/bizdev`) opens a
  thread with the item as a `context` block (≤ 8 KB, no secret-looking keys).
- **Cards:** a reply's `card` blocks are validated against the desk's kinds
  and targets and shown as buttons; invalid ones are dropped visibly. `open`
  navigates and prefills (the BD drawer's message; the drawer shows the due
  follow-up's touch), `tick` opens the Decisions drawer for its two-click
  confirm, `proposal_decision` opens the approve or reject editor filled in,
  and `ruling` records a ruling. The thread shows each outcome as a line.
- **Rulings:** operator rulings only, in OpenJarvis's sqlite memory
  (`server/desks.py`), exported to the desk's `rulings.md` on every change
  (atomic, newest first, ≤ 8,000 characters, oldest dropped).
- **Desks page** at `/agents` (the sidebar's "Desks"): the roster, and per desk
  its soul (edited in place, ≤ 8,000 characters, hash-checked, atomic), route,
  tools, rulings, threads and a tool-call trace. The upstream Agents page stays
  in the tree, unrouted.
- **Local desk turns always answer:** a repeated identical tool call isn't
  rerun (tools are withdrawn so the model answers), an empty final reply gets
  one nudge and then a plain notice, and the desk's card kinds are offered as
  tools whose call only adds the card block to the reply. Before this, qwen
  could loop on one tool and the thread showed "No response was generated".

**Desks P3: the Commerce, Ops and Compliance desks, and paste-and-check**
(hq 0020 P3, contract v1.19). Three more desks on the P2 framework, and one
new widget. No Trading desk (P3 D1).
- **Commerce desk:** Hermes by default (`desk-commerce`), bound to
  `/commerce` and `/commerce#fixes`; "local," reads the page's five feeds.
  "Ask the desk" on each recommendation card and on the Store KPIs panel.
- **Ops desk (local only):** `stack_health`, `health_events`, `briefs` and
  `runbook`, all read-only, from local config paths. "Ask the desk" in the
  Stack drawer; its `open` card goes to the Stack drawer (`/stack`) or
  `/logs`. Run now stays the drawer's own button.
- **Compliance desk (local only):** `precheck`, `brand_context` and the
  `compliance_findings` feed. "Ask the desk" on the compliance panel and on
  each listed finding. It never dismisses a finding.
- **Paste and check** in the compliance panel: a property, a text box,
  "Check" (deterministic) and "Check with judge". It runs Foundry's pre-check
  CLI as an argv list with the text on stdin, never a shell (30 s, or 180 s
  with the judge). Hits show by kind, the rule verbatim and the match marked.
  A timeout or a non-zero exit is "pre-check unavailable", never a pass. The
  widget and the desk's tool share one route (`/api/desks/compliance/precheck`).
- A forced "Hermes," turn on Ops or Compliance answers "local only". A Hermes
  reply in several messages keeps every message's text, each break a new
  paragraph. The BD roster note is now about $0.02 for "who is due" and $0.13
  for a draft.
- **Paste and check always shows an answer:** an input error or a CLI error
  carries an empty `hits` list (the widget threw on one without), a request
  that fails or an answer without hits shows as unavailable, and a non-zero
  exit with a CLI error says why. A clean plain check now says that claims and
  promises are judged only by "Check with judge".

**Spend ledger and YouTube performance** (contract v1.29 §4.8, §4.9, §10.1; hq
0028). Two read-only Hermes feeds, GET only through the bridge (no refresh, no
write route).
- **Spend ledger** (Commerce page): one tile per line of the operator's ledger,
  grouped by period, with actual / cap, the percentage and the status (`ok`
  neutral, `warn` amber, `at_cap` red, `untracked` and `not_read` muted with
  the word and the `not_read` reason). Parse errors show on one line at the
  top. The cost reader's month to date and forecast sit under the AWS lines,
  with its error in amber or "cost reader not configured". The current alerts
  are listed; a studio pause is red and names the paused properties and the
  flag folder. The tile says the ledger is the operator's file in hq.
- **YouTube** (Content page, under Episodes): per channel, the last 28 days'
  uploads with long-form and Shorts apart (views, average viewed, average
  duration), the `kind_rule` in small print and a channel error in amber, with
  the authorize hint on a token error. A Short shows its studio episode and
  beat when the feed carries them, else links to its full episode's row. The
  spark block ranks the candidates and marks the pick, or shows the reason.
  The quota line and what YouTube doesn't expose are in small print. No desk
  turn reads this feed.
- **Waiting on you:** the `spend_cap` and `spark` kinds get labels. Hermes links
  both to `/ops`, which has no view here, so `/api/waiting` points them at the
  ledger line (`/commerce?focus=spend-<line>`) and the spark block
  (`/content?focus=spark-<flight>`) and keeps Hermes's page in `hermes_page`.

**Episodes: canon claims, the Link action and per-beat Shorts** (foundry-studio
v0.5, hq 0022 A1 F3–F4).
- **Canon claims:** a `claims.json` item of `kind: "canon"` cites
  `canon:<repo path>[#heading]`. The G0 drawer gives it a "canon" chip and
  shows the path as text (no link, never "unsourced"); an edit changes its text
  only. The script route accepts the kind and keeps it, provided the source is
  one of the episode's own canon sources. Before this, any claim edit on a lore
  episode was refused. The header lists the manifest's `canonSources` muted,
  and a canon entry in the source-copy list is named as text.
- **Link full episode:** `POST /api/studio/episodes/{id}/action` takes
  `{action: "link", url}` on a published episode whose `manifest.shorts[]` is
  non-empty and not yet linked. The URL must match the studio's own rule (a
  youtube.com watch or youtu.be link); a `/shorts/` URL is refused on the page
  and on the server. It sits behind the same confirm as the other actions.
- **Retry on a published episode** is offered when any Short is `failed`; the
  studio resends the held Shorts.
- **Shorts in the episode detail:** one row per `manifest.shorts[]` entry with
  the beat, heading, state as written, length, attempt and run name
  (`<property>-episode-<id>-short-<beat>`); a failed one reads "failed, use
  Retry on the episode". The linked `episodeUrl` shows as a link. The media
  allowlist adds `shorts/*`, so each Short and its end card preview inline.
- **Pause reasons:** `GET /api/studio/status` adds `pauseReasons`, the flag
  file's first line, which the lane card shows beside "paused".

**Decisions drawer: Keep default and Defer** (hq 0020 A5, amended). The
drawer had one action, the tick, so "no" meant leaving the box listed as open
with nothing to show that the operator had looked. Each open box now carries
three choices, each behind the same confirm step and optional one-line note:
- **Tick Dn** writes the A5 form as before (`- [x] … **DECIDED date (app)**`).
- **Keep default** leaves the box unticked and appends
  `**DECLINED date (app)** <note>`: the default, chosen on purpose. The box
  moves to Recently decided as "default kept" and leaves the bell's count. A
  session that has not learned the stamp still reads the file correctly,
  since an unticked box means the default under A5.
- **Defer…** leaves the box unticked and appends
  `**DEFERRED until YYYY-MM-DD (app)** <note>` (1, 3, 7, 14 or 30 days; the
  server takes any later date within 90). The box sits in a new Deferred
  section until that day, then comes back among the open ones with a "due"
  chip; a second stamp settles it and the first stays on the line as history.
- **Server:** `POST /api/decisions/decide` takes `choice` (`tick` | `decline`
  | `defer`) and `until`; `/api/decisions/tick` remains the tick alone. The
  parser reads the last stamp on a line; an already settled box answers 409
  with its state. `GET /api/decisions` gains `status`, `deferred_until` and
  the `deferred` list. The desk `tick` card is unchanged.

**The G1 mirror in "Waiting on you"** (hq 0020 D4; Foundry's approval
mirror). Open content approvals now show in the bell and the Dashboard panel
as "Posts to approve (G1)", right after Trading, and open a G1 drawer.
- **G1 drawer:** the still, or the clip with sound (an episode's 60 s cut),
  then the headline, caption, disclosures, targets (an episode's tags) and
  the motion beat, as on the Telegram card, with the time left in the 24 h
  window. Approve or Reject takes an optional note (≤ 500) and a confirm
  step; it runs the same decision code as Telegram's buttons. A 409 reads
  "Already decided (Telegram or app)" and refreshes the list. **G2** rows
  show everything with no buttons: "Decide in Telegram".
- **Server:** `server/g1_routes.py` signs `GET /approvals` and
  `POST /approvals/<id>` with SigV4 for service `lambda`
  (`server/sigv4.py`, standard library, checked against the AWS SDK's
  signer) from a named AWS profile. The mirror URL and the profile name are
  local config (credentials.toml `[g1]` `G1_MIRROR_URL`, `G1_AWS_PROFILE`).
  With no config the G1 kind is absent and nothing errors. The presigned
  links never reach the page and are never cached or logged: the drawer asks
  `/api/g1/approvals/<id>/media/<still|clip>`, and the server lists again
  and streams the file, so the CSP is unchanged. All routes are loopback only.

**Content page: the desk on a proposal, and the seedbank's Hermes seeds**
(contract v1.24, the operator's per-channel lane rules of 2026-11-03).
- The approve editor shows a thesis proposal's desk ("Sim desk, Monday" or
  "Real desk, Wednesday") as a two-way control and sends `lane` only when the
  operator changed it. The desks come from the property's seedbank: its feed
  lanes marked `proposable`, so an older seedbank shows no control. A desk
  proposal offers no video and no target queries, and one on none of the
  desks can't be approved from the editor. A 400 `invalid-feed-lane` shows
  the route's note as is; a 503 says to try again.
- The proxy checks `lane` ("feed:sim" or "feed:real") with the bridge's
  wording and forwards it; a reject never carries it. The 12 KB approve body
  still holds.
- Seedbank: a `proposable` lane row reads "N Hermes seeds waiting" and
  "Fresh news N" (its `queued` counts the feed's items still postable, not
  seeds). It shows no runway (v1.25): a news desk posts the freshest item of
  the last 72 hours, so it has no queue to run out of. The composer
  still never offers a feed lane as a seed lane, now pinned by a test with
  the two proposable desks.

**Content page: the Episodes panel gets controls** (foundry-studio.md
v0.4.5). Until now the panel could only watch; the three actions Foundry's
studio takes from `action.json` are now on the page.
- **Episode actions:** **Retry** (a stopped episode resumes at the stage that
  failed), **Reject** (ends it; offered at any stage before the pipeline and
  on a stopped one; while the pipeline has it the hint says "reject it at
  G1"; at G0 the review's own Reject stands) and **Requeue seed** (a rejected
  or stopped episode whose seed is still held sends the topic back to its
  lane, to be built again from the plan stage; a stopped one is rejected
  first). Each is a one-line confirm with an optional note, in the episode
  drawer; the row's buttons and the lane card's Requeue links open the
  drawer on that confirm. The drawer then reads "waiting for the studio:
  <action>" with the next-run time and a **Run now** button (the panel's
  2-minute cooldown), and after the run shows the studio's outcome from the
  last stage note, a refusal in the warning style. Stopped episodes show
  their reason inline on the card.
- **Lane card:** the lane's **queue** (title, class, source chip, age,
  "waiting for its post" on a companion seed; folded past four) and **Seeds
  held by ended episodes: N** with a Requeue link per seed.
- **Server:** `POST /api/studio/episodes/{id}/action` writes `action.json`
  (`{ action, note?, at }`, atomically) after the contract's stage rules
  (400) and refuses a second one while the first is unconsumed (409). Every
  summary carries `actionPending` and `seedHeld` (from `status.json`'s
  `heldSeeds`); the detail carries `actionHistory` (the consumed files).

**Content page: motion shots, the 4–6 minute episode, and the episode tag**
(foundry-studio.md v0.4 and v0.4.3; foundry-seed-proposal.md v2.7.1 and v2.8;
openjarvis-hermes.md v1.17.3).
- **G0 drawer:** the Omni switch is now **Motion shots: on (channel
  default)**. Motion shots are on per channel; unticking it sends
  `motion: "off"` in `g0.json`, and a ticked switch sends no `motion` key.
  `omni: false` is never written (the studio ignores it). The visual plan
  renders a v0.4 `scene` or `motion` beat as its scene sentence, its shots, a
  motion mark and the overlay's kind, with the pull quote once on its beat;
  older kinds render as before. The detail's cloud line reads "motion shots
  on" from `cloud.omniAllowed`.
- **Approve editor, episode lane** (the 2026-10-25 brief, built here): the
  class (never the operator-only class on a Hermes proposal), the sources
  (1–10 https, each clickable) and the target minutes, now **4–6**, blank for
  the intake's default (5). Only changed fields are sent; a value outside the
  range is refused locally with the intake's wording. The approve route's
  body cap is 12 KB.
- **The episode tag** (v2.8): a thesis or Expedition Debrief proposal may
  carry a companion episode. The card shows "companion episode: <class>"; the
  editor offers the class (from the property's `episode_classes`) and its
  minutes, or None to remove it, sending `episode: {class, target_minutes?}`
  or `null` only when changed. A decided item shows "companion episode
  queued" when the intake's result carries `companionSignalId`.
- **Composer:** the episode lane's minutes are 4–6, default 5.

**Content page: the studio's Episodes and G0** (hq 0019 Part B; the local
studio's files, plus contract v1.17's episode lane). The long-form YouTube
studio writes its status and one folder per episode on this disk; the page
reads them and writes only the operator's files.
- **Episodes panel:** one card per studio channel (the channel name comes
  from the content bundle at runtime) with queued, in production, published
  and runway, this month's spend and GPU minutes against the caps, the
  channel's pause, and each episode with a stage chip. **Run studio now**
  starts the studio's task, at most once every 2 minutes. There is no publish
  button: publishing is G1's approval.
- **G0 drawer** (`awaiting-g0`): the script with inline edit, the claims
  table with a check box per claim (`unsourced` claims flagged as needing a
  ruling; Approve stays disabled until every claim is checked and the script
  keeps one heading per planned beat), the studio's notes for G0, the visual
  plan per beat, the motion-shots switch, and Approve, Request rewrite (with a
  note, at most two) or Reject, each with a confirm step. The decision is
  `g0.json`, applied on the studio's next run. "Waiting on you" G0 rows open
  the drawer through `?focus=`.
- **Episode detail:** the 60 s cut and the full cut, loaded on demand, the
  checks and spend, the stage history, and the publish fields (title,
  description, tags, thumbnail pick) written to `publish.json` until the
  episode goes to G1, with the visibility it will get (the channel's first
  episodes unlisted) and the AI-label reminder. Media loads as blobs through
  the API, so no CSP change was needed.
- **Composer:** the `episode` lane takes the class (with the operator-only
  badge), 1–10 sources and the target minutes (4–6, default 5), and never
  target queries, a URL or the Video control. A thesis prompt whose property
  has an operator-only episode class offers "Seed as a …" beside Seed this.
- **Server:** `server/studio_routes.py`, all loopback only and never outside
  the studio folder (`<WORKSPACE_DATA_DIR>/studio`): status, the episode
  list and detail, media by name, `PUT …/script` and `POST …/g0` only at
  `awaiting-g0` (with a version hash, so a newer draft answers 409),
  `PUT …/publish` only before G1, `POST /run`, and pause or resume. Every
  write is atomic. `POST /api/content/seeds` takes the three episode fields,
  required on that lane and refused on any other.

**Content page: the operator's own seeds** (contract v1.16, hq 0008 A1).
A seed for any active property and any seedable or operator-only lane goes
through the same outbox and intake as an approved Hermes proposal, with no
seed editor, saved file or command line.
- **New seed** in the header opens the composer empty; **Seed this** on a
  thesis prompt opens it pre-filled (the prompt's property and thesis lane,
  signal plus why it matters, the first link). The prompt is marked used
  once the seed reaches the outbox.
- **Fields:** property; lane (never a feed lane, with an operator-only
  badge); text up to 6000 characters with a counter, and for long-form the
  title from line 1 shown back; pillar from the seedbank's list; product
  handle with **Verify** (found, not found, which blocks Queue, or "couldn't
  check", which doesn't); url; target queries (long-form only, never an
  operator-only thesis); priority; and a read-only preview of the JSON sent.
- **Queue** sends only the bridge's keys and shows the proposal id, then
  follows the item: approved, submitted, queued with its thesis-lane
  position, intake rejected with reasons, or "seed refused" with Hermes's
  note. Proposals show an `operator` origin chip.
- **Run intake now** starts the content pipeline's intake task instead of
  waiting for :20, at most once every 2 minutes.
- **Server:** `POST /api/content/seeds` (16 KB, the bridge's field caps) and
  `GET /api/content/verify-product` proxy the bridge;
  `POST /api/content/intake/run` runs the scheduled task (`429` inside the
  cooldown). All three answer only this machine.

**Business Development cards** show the date a card entered its stage beside
its day counter, on the board and in the List view, and a short meeting chip.

**Trading view: a third sleeve and easier reading.** Still read-only.
- **Any number of sleeves:** one card fills the row, three share it, and two
  or four go two by two, so no card sits alone on a row. Cards lay out by
  their own width. The futures sleeve has its label, icon and place after
  crypto.
- **Equity curve in % from start** by default, each sleeve from its own
  first night so sleeves of different sizes compare on one axis, with a
  zero line. "$" shows the amounts, and the hover gives both.
- **Today's change** on each sleeve's Equity tile (equity against the day's
  start equity, colored by sign), and each position's **distance from mark
  to stop** under the stop price (amber under 2%, "past" once through it).
- **The kill switch, x402 spend and nightly fold to one line** while all is
  fine (both kill indicators clear, spend under 80% of the cap, a report
  and an off-VHD copy), keeping the approval link and a Details toggle.
  Anything off shows the full cards.
- **One color per sleeve** across the header, the card icons, the curve and
  the events.
- **Events without repeats:** a SIGNAL shows as the reason under the
  PROPOSAL it led to, an ALERT already in the Alerts panel isn't listed
  twice, and back-to-back repeats are one row with a count. Columns align,
  and a filter shows one sleeve.
- **Local time throughout:** ticks, the UTC entry window, the nightly run
  and the timestamps inside the trader's own text show in local time, with
  the original on hover. "Next due" is relative ("in 2 h 10 min").

**Trading view** (`/trading`, hq decision 0014, contract v1.6). A read-only
view of the x402 paper trader from two Hermes feeds, `trading_status` (the
trader's own status export, every 5 minutes) and `trading_day` (the nightly
report). **It shows and never acts:** there are no action buttons and no
POST routes under `/api/trading`; the only outbound control is a link that
opens the AWS approval page in the system browser.
- **Header strip:** mode, per-sleeve halt-state pills (NORMAL, DEGRADED,
  KILL with the cause and when; icon plus word, never color alone), the
  heartbeat and its alarm, when the trader wrote its status, the feed age,
  and the installed commit. A stale banner appears when Hermes flags the
  status stale, when the feed is over 15 minutes old, or when the trader's
  own `written_at` is.
- **Kill switch:** the AWS flag and the local file as two indicators, each
  with its clearing rule in one sentence (the flag on the approval page with
  MFA; the file by the operator in WSL), the last cause, and "Open approval
  page", disabled with a hint when no URL is configured.
- **Sleeve cards:** equity, cash, realized equity and high-water mark;
  drawdown against the 8% limit as a thin meter; positions; open orders;
  today's ticks (equities: the fixed times, done or due; crypto: the
  interval and the entry window); the last tick.
- **x402 spend** against the daily cap, entry pool and exit reserve;
  **Nightly:** last report, next run, last off-VHD copy.
- **Equity curve:** one line per sleeve from the nightly reports, shown from
  day one, realized equity as a dashed lighter line, with a legend and a
  table view. History travels inside each `trading_day` document (`curve`);
  without it the curve has the latest day only.
- **Events** (the last 20 non-TICK, with type chips) and **alerts** of the
  last 24 hours.

Backend: `server/trading_routes.py`, `GET /api/trading/{trading_status |
trading_day}` as the Business Development proxy (last-good cache, the
stale flag merged with Hermes's own), and `GET /api/trading/config`
reporting whether `[trading] page_url` is set in the machine-local
`config.toml` and the URL for the link (https only). Nothing else.

**Business Development page** (`/bizdev`), generic by business line. A
pipeline board for a Hermes prospect-research role
(`GET /api/bizdev/{bd_pipeline|bd_stats|bd_prospects}`):
- a line switcher, research coverage, and month cost by engine;
- follow-ups due;
- seven stage columns with drag-and-drop and filters; columns with cards
  get a real card width and empty stages collapse to narrow rails that stay
  drop targets (wider while a card is dragged), with horizontal scroll past
  the screen width;
- cards with the name clamped to two lines (full name on hover), the rank
  chip on the name row, and one chip row;
- a Board | List toggle: a compact table of the filtered prospects by rank
  that opens the same drawer;
- a rank chip on every card (Hermes sends each stage sorted by rank; the
  tooltip spells out base fit × division factor × platform factor), an
  affiliation chip, and Rank ≥ / Affiliation filters; columns keep
  Hermes's order, with any unranked cards last;
- a prospect drawer with fit, rank, signals, official-directory contacts, and a
  draft that is editable locally only (never saved or forwarded);
- `mailto:` hand-off to the operator's own mail client, falling back to
  copy past 2,000 characters, then a "Mark as sent?" prompt;
- outcomes, where the three suppression outcomes require an explicit
  "permanent" confirmation; re-check with its daily cap; stage history,
  and a note when a re-check came back worse and the earlier research
  was kept;
- a conversion funnel and the week's research log.
Actions are validated like the bridge (integer ids, the stage list, 2 KB
bodies). Neither OpenJarvis nor Hermes sends email.

**Content page** (`/content`), generic by property. The operator's seat in
a content loop where Hermes proposes seed topics and measures what was
posted, and only approved proposals reach the content pipeline's intake
(`GET /api/content/{content_seedbank|content_proposals|content_performance|content_health}`):
- a property switcher, snapshot and bundle ages, month cost by engine, and
  "Research more" (one extra ideation run a day; the button locks for
  24 hours after use);
- health alerts, warnings first;
- the seedbank: one card per lane with cadence, queued, in flight,
  pending, runway days and a status (including operator-only lanes,
  automatic feed lanes, and "unknown" before the pipeline's snapshot);
- a proposals queue, newest first, with evidence: Approve, Edit & approve
  (topic, pillar, product and a note; only changed fields are sent), and
  Reject behind a "final" confirmation; decisions are optimistic and
  reconciled with the next feed; a Recently decided tab shows intake
  outcomes and their reasons;
- thesis prompts, only when there are any, marked Used or Dismissed
  (Hermes offers prompts; it never writes theses);
- performance: approval rate per property, rollups by pillar, origin and
  content type, and recent posts with engagement, clicks and sessions.
The proxy forwards only uuid-addressed approve/reject and used/dismissed
actions and the ideation refresh, with the bridge's 2 KB body cap and
per-field limits.

**Voice: a local voice worker speaks Hermes's `speech` blocks.** Feeds that
may be heard carry `data.speech` (a spoken script with a mood, priority and
lane), and a `voice_queue` feed collects them. The worker
(`openjarvis.voice_worker`) is a separate local process in its own
environment (`src/openjarvis/voice_worker/requirements.txt`; torch and the
TTS engines are not core dependencies):
- **expressive lane:** Chatterbox conditioned on a Kokoro `bm_george`
  reference clip that it renders at first start (nothing voice-related is
  committed), on the GPU, pre-rendered from the queue; the block's mood sets
  the exaggeration;
- **fast lane:** Kokoro `bm_george` on the CPU, for `lane: fast` blocks,
  ad-hoc read-outs and the fallback;
- a GPU lease file shared with the agent that owns the local model: the
  worker takes it only when Ollama has no model loaded and at least 6 GB is
  free, writes it atomically, renews it per chunk and deletes it when done
  or on error, and never stops Ollama; a block that can't get the GPU within
  20 minutes is spoken on the fast lane and upgraded later;
- audio cached by block id for 14 days; a localhost API on `:8650`; and
  `install_task.ps1` to run it as a per-user scheduled task at logon (it
  writes the machine-local `config.json`: the lease path and the voice's
  display name).
The backend adds `/api/voice/queue`, `/api/voice/audio/<id>`,
`/api/voice/prepare` and `/api/voice/speak`. The dashboard gains a Listen
panel (the queue in order with the expressive voice's name or "fast" as a
badge, per-item play,
Play all, played state, nothing auto-plays), and the Commerce briefing,
Compliance, Business Development and Content panels gain a speaker button
when their feed has a block.


**Voice input: talk to the assistant (phase 1).** A global hotkey (Win32
`RegisterHotKey`; default Ctrl+Alt+Space, mute Ctrl+Alt+M, both configurable)
starts a voice conversation from the voice worker, so it works with the app
closed. The conversation keeps listening turn after turn until a dismissal
("that's all", "thanks, <name>" with the name from the worker's local config,
"stop listening", "goodbye"), the hotkey, mute, or 60 s of silence; soft
synthesized chimes mark start and end (a low tone if the mic can't open), and
the mic is open only while a conversation is active.
- Pipeline: Silero VAD endpointing → faster-whisper on the CPU (`small.en` by
  default, `stt_model` configurable) → a local command grammar (stop, go on,
  repeat, the morning briefing from the voice queue, next, end) or the agent's
  voice endpoint, streamed with one session id per conversation → sentences
  spoken on the fast lane as they arrive (the first sentence clause by clause).
- Barge-in on a headset: talking over a reply (400 ms), or a short spoken
  command, stops playback and cancels the stream; "go on" resumes what had
  arrived. Other output devices fall back to half duplex.
- Robust on Windows audio: devices by name (WASAPI, else MME) re-resolved per
  conversation, native-rate capture and playback with resampling, and a
  callback player with a large buffer.
- Turns stay in memory; the per-turn latency log has no transcript text. The
  backend proxies `/api/voice/{state,events,start,stop,mute,unmute}`; the
  header gains a voice indicator and a conversation drawer with "That's all"
  and "Open in chat" (text only, on click).

**Outreach page** (`/outreach`, hq decision 0031 Part C, contract v1.31). The
target accounts for the operator's hand outreach on Instagram, per brand. The
app never posts, likes, follows, messages or logs in to Instagram and holds no
Instagram credential: Open hands a profile link to the browser, Copy puts an
angle on the clipboard.
- The target list (tier, niche, why, status, collab state, notes, last
  engaged) with a drawer to edit an account; paste handles or profile links,
  one or many, with duplicates refused; a Candidates tab over Hermes's
  `ig_target_candidates` with Accept and Dismiss.
- Today's round: five accounts per brand picked by code (active, least
  recently engaged first, one from each tier that has any), each with Open,
  three comment angles from the local model (200 characters or fewer, screened
  by code against the brand's compliance phrases in Foundry's bundle), and
  Done, Skip and Undo, which write the log.
- A daily checklist with the days kept, and Hermes's `ig_reach` as a results
  strip ("not yet" until the feed exists, "not read" for a missing figure).
- "Waiting on you" gains one `outreach` row per brand per Central day, in the
  For you lane, until the round is done.
- The store is `social/targets.json` and `social/outreach-log.jsonl` under the
  workspace data folder, written only by this app. Brands come from local
  config (`[desks] OUTREACH_BRANDS`). Every `/api/outreach/*` route answers
  loopback only.

**The self-running correction lane** (hq 0034 D1, D2, D4; contract v1.34,
Foundry mirror v0.3). Four pieces, each inert until its other side ships:

- **Fix classes turn auto-apply on by themselves.** The auto-fix policy file
  gains the operator's `standing` block: the families (`code`, `foundry-copy`,
  `model-copy`) whose eligible classes may flip without a click. The server
  writes the block once, on the first start after this build, and Fixes →
  Fix classes shows it as three checkboxes. A job in the server (no model)
  checks the fixes feed every 15 minutes and, once per new document, raises
  each eligible class of a ticked family that was demoted fewer than twice in
  30 days, through the same Raise as the button, marked
  `flipped_by: "standing"`. It never lowers a class, changes the block or
  creates the file. Each self-flip is a line under Filed and a "standing rule"
  chip on the class. Nothing flips until Hermes's feed carries `family`.
- **Edit orders, reviewed before they land.** A Foundry row on the Dispatch tab
  offers **Investigate** (read-only, as before) and **Fix on a branch**; a
  rec's finished investigation offers **Build it** in its report, which writes
  an edit order carrying the report's summary. A finished edit order is a
  **Review** row in For you: its report shows the summary, what changed and
  the diff, with **Merge** and **Discard** behind a two-step confirm. The
  click writes `merge-<id>.ok` or `discard-<id>.ok` for the dispatcher, which
  merges into Foundry's `main` locally (nothing is pushed or deployed) or says
  why not; a refused merge shows its reason and offers Merge again, and a
  merged branch moves to Filed as "Merged <commit>". Fix on a branch and
  Build it are behind `[dispatch] edit_scope`, which ships **off**.
- **Work-order state on rows.** An item Hermes has started an order for reads
  "investigating", then "plan ready" with a link to the report. A blocked
  order that Hermes started is listed under Filed, not For you, unless its
  "needs you" line names an operator action (decide, approve, choose, confirm,
  authorize, sign-off, permission, credentials, grant: Hermes's own word list).
- **The Daily Brief lists classes that turned auto-apply on or off**, as plain
  lines under the brief (`auto_fix_notes`): no Revert, and not in the "fixes
  applied overnight" count.
- **The standing G1 approval.** A post that will publish under the operator's
  standing approval says "Publishes HH:MM under your standing approval" with
  the time left, above the card. Approve and Reject work as before.

**Dismiss on a compliance finding, and Undo on a report marked read** (hq 0034
A2, contract v1.35 §10.6). Dismissing a finding used to be a hand edit of the
sentinel's `compliance/dismissed.json`, and the only Dismiss in the app hid a
work-order report without touching any finding.

- **Dismiss finding.** Each open finding in the Compliance panel, and each
  finding a finding order names in its report drawer, has **Dismiss finding**:
  a two-step confirm with a required one-line reason (200 characters at most;
  from a report it starts as "False positive per work order <id>").
  `POST /api/compliance/findings/<id>/dismiss` appends `{id, reason,
  dismissed_at}` (the Central date) to the file by temp file and rename. The
  existing text is kept as it is; nothing is ever removed or rewritten. A
  repeat is 409; an id that is not in the latest open findings, or a missing,
  multi-line or too-long reason, is 400. Until the next sentinel run the
  finding reads "dismissed, clears at the next run" and is left out of the
  panel's block count. `GET /api/compliance/dismissed` lists the file.
- **Mark read.** The work-order Dismiss is now labelled **Mark read**; its
  tooltip says it hides the report from For you and dismisses no compliance
  finding. The Filed row reads "Work orders marked read". The route and the
  file (`workorders/dismissed/<id>.json`) are unchanged.
- **Undo.** A report marked read shows **Undo** in the reports drawer (from
  Filed or a Commerce ledger row), with no confirm. Filed's "Work orders
  marked read" row opens only those reports; one whose mark was just undone
  keeps its place there, reading "Back in Waiting on you", so a second click
  cannot land on the next report's Undo.
  `DELETE /api/workorders/<id>/dismiss` removes that one mark and nothing
  else (404 when there is none); the report is back in Waiting on you.
- Every route answers loopback only.

**Dispatch and Build it name the data a run needs** (hq 0034 D-A, contract
v1.36.3 §10.8). A dispatched run is confined to its repo and reads workspace
data only through an order's `dataRefs`, which the dispatcher copies into the
run. Hermes named them on its own orders; the app never did, so an order from
the Dispatch button ran with no data and came back blocked.

- **The names.** A rec's order takes them from its category, its target's type
  and the row's store, in this order, each once: `compliance` gives
  `foundry-bundle`; `content`, or a `page` or `site` target, gives
  `foundry-snapshot`; a category starting `seo`, or `merchandising`, or a
  `product` target, gives `seo-copy-<store>`. This is Hermes's rule
  (`data_refs_for` in its investigations step); the two are kept the same. A
  Foundry read-only order for held catalog-fix patches takes `seo-copy-<store>`.
- **The allowlist.** A name is written only when it is a key of `dataRefs` in
  the dispatcher's config, read at each request and never copied into the app.
  With no config, no `dataRefs` in it, or no name that applies, the order has
  no `dataRefs` field (never an empty list) and is what it was before.
- **Build it.** The edit order carries its investigation's names, less any the
  config no longer lists. For an investigation written before this change the
  names are worked out from the rec while the ledger still serves it.
- `POST /api/dispatch` and `/api/dispatch/build` answer with `data_refs` (the
  list, or null). The schema fixture is refreshed from hq's copy.

**The Sent list on the Content page: find an approved proposal, read it, send a
refused one again** (contract v1.37 §6.6.1). The Proposals panel's second tab
was one flat list of everything decided in 30 days: a row had no way to open,
showed no sources, and a waiting seed looked like a queued one.

- **Sent.** The tab is now **Sent**, in groups: **Refused** (by Foundry's
  intake, or a seed Hermes refused), **Waiting for the intake** (approved, not
  read yet; it says the intake reads it at :20 past the hour and that it can't
  be changed from here), **Queued** (folded past five), and **Rejected and
  expired** (folded). The tab's label names the refused and waiting counts.
- **Where a queued seed sits.** A queued row shows its long-lane position, its
  episode-lane position, or "held in the studio" with the episode's stage,
  joined by the intake's signal id from the seedbank and the studio status.
  Short and desk lanes publish no position, so those rows say queued only.
- **Open.** Each row opens a read-only drawer with everything Hermes holds for
  it: the full text, pillar, product, every link, the numbered sources, class
  and minutes, target queries, priority, video fields, the approval and the
  intake's result. One line says it is Hermes's record, not the outbox file.
- **Send again.** A refused row (and its drawer) has **Send again**: the seed
  composer opens filled from the proposal, and Queue sends it as the operator's
  own new seed with a new id. The old row stays as it is. The composer says in
  one line what a seed can't carry: the companion-episode tag, links past the
  first, and Hermes's rationale and evidence. No button on a desk-lane row or
  on a lane a seed can't target; none on waiting, queued or rejected rows.
- **The intake's note.** A refused row prints the result's own note (it names
  each source and its reason). Before, only the operator's approve note showed.
- Frontend only: no new route, and nothing sent to Hermes that wasn't before.

**A resend is linked and loses nothing** (contract v1.37 §6.6.1, after Hermes
widened its seeds action). The first cut of Send again sent a plain operator
seed: the two rows were unlinked, and the companion-episode tag, links past the
first and a desk lane were dropped.

- **The link.** Send again sends `resent_from` (the refused proposal's id).
  Hermes links the two records and keeps the old one's rationale, evidence and
  origin. The old row reads "Sent again as …" and the new one "Sent again from
  …"; each opens the other's record while the feed still carries it. A proposal
  already sent again has no Send again (Hermes refuses a second one).
- **Links.** The composer's URL field is now **Links**, one per line, up to
  five, on every seed. One link goes as `url`, several as `source_links`.
- **Companion episode.** A long-form seed can carry the companion-episode tag
  (a class and optional minutes), on a resend or a new seed. It needs at least
  one link, since the links become the episode's sources.
- **Desk lane.** A refused desk proposal now has Send again: the composer opens
  on the lane of its content type with a **Desk** control, and sends the desk as
  `lane`. The desks come from the seedbank; a new seed is never offered one.
- **PDF sources.** The composer and the approve editor refuse a source whose
  path ends in `.pdf` (any case, a query or fragment aside), in Hermes's words:
  an episode's `sources`, and the links when a companion tag is set. A PDF
  link on a piece with no episode is still allowed.
- `POST /api/content/seeds` accepts `source_links`, `episode`, `lane` and
  `resent_from`, shape-checked as the bridge checks them (`url` with
  `source_links` is 400).
- Still not carried, and the composer says so: links past five. Hermes copies
  a short's `format` from the refused record itself, so the line never lists it.
- **The episode a queued seed became** (contract v1.37.1). A queued row whose
  seed the studio has taken shows "in the studio · <stage>", "episode
  published" or "episode stopped", joined from the episode summaries'
  `signalId` and `proposalId` (two keys the summary now passes from the
  manifest) and from the studio status `inFlight[].signalId` (written by the
  studio since `foundry-studio.md` v0.6.2). A seed back in its lane, or held, still reads from the status.

**Unreadable sources in plain words, and dropped sources at G0**
(`foundry-seed-proposal.md` v2.15, `foundry-studio.md` v0.6). Foundry's intake
now reads each source the way the studio does and names two refusals apart;
the studio goes on without a source it cannot read while three still read.

- **The label.** Wherever a refused proposal shows its intake reasons (the Sent
  list, its drawer, the composer's sent view), `sources-unreachable` reads "a
  source could not be reached" and `sources-unreadable` reads "a source cannot
  be read by the studio (not a web page, or too little text)". Any other code
  still reads from its id. The intake's note, which names each URL and its
  reason, prints under them.
- **Read elsewhere.** The Sent drawer lists a source the intake read at
  another URL than the one cited (`result.sourceRedirects`).
- **Dropped sources.** The episode drawer, at G0 and after, names each source
  in the manifest's `droppedSources` with its reason, says how many of the
  sources were not read, and marks that source "not read" in the source links.
  The G0 review only ever printed the part of the studio's note after "for
  G0:", so the studio's own "dropped k of n sources" line shows in the stage
  history, not in the review; this block is what puts it in front of the
  operator. Approve is not gated on it.

**The operator edits the visual plan at G0, and renders a beat again**
(`foundry-studio.md` v0.7). Each `scene` or `motion` beat has a main scene and
three sub-scenes, each a framing of it; the first sub-scene is the beat's
opening picture.

- **The edit at G0.** The G0 review's Visual plan has **Edit scenes** on each
  such beat: one field for the main scene (300 characters) and three for the
  sub-scenes (120 each), one line each. A beat the studio left with fewer
  shows empty fields; saving that beat needs all three. Only the changed
  beats are sent (`PUT /api/studio/episodes/{id}/plan`), merged into
  `plan.json` by beat number with every other key written back as read. A
  beat of an older kind stays read-only, and so does the table at every stage
  after G0. Approve, Rewrite and Reject wait while a scene edit is unsaved.
- **One version.** The version hash and `edited` now cover `plan.json` beside
  `script.md` and `claims.json`. Each save answers the new version and the
  page carries it to the next save, from either editor. The detail adds
  `planEdited`.
- **Rewrite.** The rewrite confirm says a rewrite plans the episode again and
  replaces the edited visual plan, when the plan was edited.
- **Render again.** While an episode is `assembling`, the Visual plan has
  **Render again** on each such beat, with the same fields prefilled.
  Unchanged text asks for the same scene again. Every opened beat goes in one
  `rerender` action (`POST …/action` with `beats`; `assembling` only, the
  same limits, 409 while another action waits). A motion beat has a "new
  opening shot" tick when the episode's motion is on.
- **The cost first.** The confirm shows $0.12 a beat, about $0.80 for each new
  opening shot, the total and what is left under the episode's cap. It says
  when an old opening shot is dropped, that the cut and the thumbnails are
  made again, and that the window closes once the publish form is saved.
- **The answer.** The studio screens the text and checks the spend; its stage
  note (`rerender: …`, a wait on a new opener, a refusal or a failure) reads
  back in the action bar, as for the other actions.
- The G0 notes now split the studio's "beats 3, 6 have fewer than three
  sub-scenes" and "beat 4 has no main scene" lines into their own bullets.

**The data wallet on the trading card, a spend row's freshness, and a feed's
stale inputs** (`openjarvis-hermes.md` v1.37.8 §8.1, §4.8, v1.37.9 §2.1).
Display only: no route, no write.

- **Data wallet.** The Dashboard's Trading Summary and the x402 spend card on
  `/trading` show the wallet's USDC balance, the days it lasts ("about 29 days
  left") and the figure's age, beside the day's spend. The trader reads it
  once a day, so a day-old figure is normal. `low_balance` adds a warning
  line, "Low balance: add USDC to the data wallet." A failed read keeps the
  last good figure and says "Not read since …". With no figure yet, or a
  trader that does not export one, nothing shows. The folded status line on
  `/trading` names the balance, and unfolds on a low or unread wallet.
- **Billed through.** A spend ledger line that carries `data_through` says
  "billed through <local date and time>" in its small print. A `partial` one
  adds "earlier days of the month may be missing (from <date>)" in the
  warning tone. A line without the fields reads as before.
- **Stale inputs.** A feed's non-null `stale_inputs` shows its note ("Built
  on older inputs: …") in the warning tone, the files on hover, and the
  figures still render: under the panel title on Performance, Winners /
  laggards, Merchant Center and Compliance, on the Content health strip, the
  Outreach results strip, the Flights row (from `content_health`) and the
  Fixes last-run line. `DashboardPanel` takes it as `staleInputs`.

**No work order on a rec the router keeps** (`openjarvis-hermes.md` v1.37.11
§10.8, the operator's R1).

- **The row says why.** A recommendation row in Waiting on you shows the
  item's `route_reason`, Hermes's one-sentence answer from its router. A rec
  with no `delegate` offers no Investigate and no Fix on a branch, and the
  reason stands where the buttons would be; a row without the key, or with
  null, says "kept with you by the router". A delegated rec keeps its buttons
  with the reason as plain text beside them. Snooze, Fix it on a product-copy
  rec, Build it, the review row, findings and patch classes are unchanged.
- **The server refuses too.** `POST /api/dispatch` for a rec whose current
  item has no `delegate` answers 409 with the reason (it answered 400 with no
  reason before), so an old page or a second window writes nothing. While the
  approvals feed can't be reached and only the last-known copy is in hand, a
  rec is refused with 503 and nothing is written; a patch class dispatches
  from that copy as before.

**The store panel names the date it compares with** (`openjarvis-hermes.md`
v1.38.2 §3.3, hq 0017). Display only: no route, no write.

- **After a gap.** When a store's `shopify.compared_against` is older than
  yesterday (Central time), Store Performance says "Changes since <date>" once
  above the lists, "New today" reads "New", and the empty line reads "No
  changes since <date>." A `null` reads "First day: nothing to compare with
  yet." Yesterday, or a feed without the key, reads as before.

### Changed

**Upstream sync, 2026-11-30** (hq 0013; upstream `ac4feda0`, 198 commits since
the 2026-10-04 sync). Brings upstream's security fixes (filesystem allowlists in
tools, URL origin and cookie nonce fixes, patched Python, Rust and desktop
dependencies), Windows and UTF-8 fixes, authenticated digest audio playback, and
stream fixes for OpenAI-compatible engines. The fork keeps its own choices where
they differ:
- **Desktop:** the background server still starts with the `simple` agent
  (upstream moved to `orchestrator`); the boot-time `uv sync` keeps the `voice`
  extra and now runs `--inexact`.
- **Models:** `/v1/models` still lists Auto and Hermes first; upstream's ordering
  (the configured model first) applies to the engine models after them.
- **Digest:** `jarvis digest --fresh` still reads the Hermes digest.
- **Frontend:** no PWA service worker; the bell still opens the Inbox.
- **CI:** the Semgrep job still installs with pip. Upstream's new Docker
  validation workflow is disabled on the fork.

Upstream also adds a one-time analytics-sharing prompt at first launch;
declining is fine.

**Content: ranked Reels show their Instagram reading** (contract v1.31.3, hq
0031 D6). A Reel in the winners panel's Top and Bottom lists is drawn with its
reach, shares and the checkpoint day of the reading (a day-1 reading is
marked, since it is not comparable with later ones) instead of as a long-form
row. With none ranked, the line says no Reel has an Instagram reading yet and
gives the unmeasured count. A pending short shows its format as a chip.

**Dashboard: the Trading Summary lists each sleeve's open positions.** The
panel said how many positions a sleeve held but not which. Each open position
is now one line under its sleeve: the product, side and size, the gain or loss
since entry, and the room left before the stop (amber under 2 %, red once the
mark is through it, as on the Trading page). Entry, mark, stop and days held
are on hover; the full table and order activity stay on the Trading page. A
position without a mark shows its product, side and size alone.

**Waiting: a post flagged "block" is at the top of the list.** A Foundry post
or episode that compliance flagged as a block now sits in a group of its own at
the very top of "Waiting on you", ahead of everything else, with "not rated"
flags (read as a possible block) right after it. Its line says the severity
("BLOCK", "not rated", "fix only"). Other posts and every other row keep their
order, and the bell's count is unchanged. Nothing changes until Foundry sends
the severity.

**Waiting: the post-approval drawer says how serious a compliance flag is.**
When Foundry marks a flagged post or episode with a severity (mirror contract
v0.2), the drawer shows it as a chip beside the gate: "block" in red, "not
rated" in amber (hover: read as a possible block), "fix" in a neutral tone. The
flag's reasons become a numbered list, each line with its severity and the rule
it cites, in place of the single compliance paragraph. A post without these
fields reads as before, and deciding is unchanged: a G2 post is still decided
in Telegram.

**Dispatch: a store recommendation's order lists the pages behind its counts.**
Hermes now attaches to an open recommendation the pages behind the audit counts
it rests on (`audit_pages`, contract v1.32.5). When Dispatch writes a work order
for such a recommendation, that list goes at the end of the order's context,
under "Pages behind the counts (from the latest audit)", exactly as Hermes wrote
it. If it would push the order past its 8,000-character limit, whole lines are
dropped from the end of the list and a closing line says how many. The
recommendation's own text is never cut. A recommendation without the field is
dispatched as before.

**Commerce: recommendations on a store's focus line list first.** Hermes marks
a recommendation whose target is on the store's current focus line
(`focus_line`, contract v1.31.7). The open list now sorts by priority, then the
focus line, then newest first, and a focus row carries a "focus line" chip.
Nothing is hidden and no priority changes; a feed without the field sorts as
before.

**Sidebar: the admin pages share one row of icons.** Settings, Data Sources,
Logs and Get Started moved from four rows to one row of icons (named on hover)
under the page list, and the page rows are a little tighter, so the list, the
stack-health strip and Latest News fit a 1440 px window without scrolling.

**Desktop: this fork no longer polls for upstream updates.** The updater's
endpoint is the upstream release, and installing it would replace a fork build
with upstream's. The automatic 30-minute poll is off unless a build sets
`VITE_OPENJARVIS_NO_UPDATER=0`; "Check now" in Settings still reports whether
upstream has a newer version.

**One feed proxy, one clock, one send state** (the 2026-11-04 stack pass; no
route shapes change, contract v1.28.1).
- **Feeds:** the Commerce, Content, Business Development and Trading routes read
  Hermes through one `FeedProxy` in `hermes_panel.py`. `entity_watch` is served
  from its last copy for 10 minutes, so the Waiting poll no longer asks the
  bridge for it every minute. The poll now reads it only for a notice whose
  title it doesn't know.
- **Times:** one `parse_time` (ISO 8601 and RFC 1123) serves Stack health,
  Waiting, Studio and Send. An RFC 1123 time on the Waiting list now ages
  instead of reading as no time.
- **Send:** a follow-up held unconfirmed stays read-only from the send log
  alone. Each contact's address is hashed once rather than on every poll.
- **Ages:** one style everywhere ("45 min ago", "3 h old", "2 d ago"), so the
  Company sites card matches its drawer. The Commerce page re-reads the
  ads-hold verdict with its ledger poll.

**Day Ahead and Weather read Hermes's feeds (wave 4).** `/api/day-ahead` and
`/api/weather` proxy the agent's `day_ahead` and `weather` panel feeds in the
panels' original shape plus `generated_at`, `age_seconds` and `stale` (the
last good copy when the bridge is down), with `POST /refresh` on both. The
panels queue a refresh when opened and show the feed's age; Weather labels
units from the feed (°F/mph or °C/m/s) and its Regenerate became Refresh. No
live calendar, task or weather calls remain in these routes.

**Digest audio comes from the voice worker.** `/api/digest/audio` keeps its
shape but serves the worker's render of the digest's `speech[0]` (the
expressive voice once rendered, the fast lane until then, rendered on demand
if missing); without a block it falls back to a local render. The digest
response adds `audio_version`, and `voice_used` reports the voice actually
used. The digest voice default is `bm_george`.

**The general and culture digests are generated by Hermes when it is
configured.** `/api/digest` and `/api/digest/culture` proxy Hermes's
feeds.
- `/api/digest/schedule` reports Hermes's schedule read-only, and `POST`
  returns 409.
- `jarvis digest --fresh` and the "good morning" intent route answer with
  today's Hermes digest instead of generating locally.
- Weather is now the only locally generated digest category.

**Chat no longer attaches the digest's audio to every reply.** The
Briefing-page entry above noted that `InputArea.tsx` still polled
`/api/digest` after each response. That hack is removed: only a
morning-briefing turn plays the digest, through the shared Daily Brief
player, which also fixes a player that couldn't load in the desktop
webview.

**`openExternal` and the dashboard UI primitives are shared.**
`lib/open-external.ts` and `components/shared/` (chips, tiles, selects,
segmented controls, number and date formatting) are used by the Commerce
Business Development and Content pages, including the cost-by-engine
label (`engineLabel`).

### Removed

**The local digest pipeline in the dashboard and API.** With weather on the
agent's feed, no digest category is generated locally: `/api/digest/weather`
and the spoken weather narration are gone, `create_digest_router` only builds
the proxied general and culture routers, and the fork's edits that served the
local pipeline (`morning_digest`'s categories and presets, the SDK's and
scheduler's `digest_category`, the weather connector's `stored_location`, the
weather tool's icon field) are reverted to upstream. The upstream modules
themselves stay; upstream code still uses them.

**Local pipelines now served by Hermes.** Removed from this fork:
- the Shopify and Search Console connectors, the multi-store registry and
  "Add Store" flow, Shopify OAuth routes and the snapshot store;
- the `fmp_news` connector, `market_data/`, digest ticker scoring and the
  `watchlist_check` tool;
- the local breaking-news monitor (alert store and record tool);
- the culture digest engine;
- the soccer, motorsport and entertainment digest routes and presets, and
  their RSS connector subclasses.
`digest_collect.py` and `news_rss.py` are back to upstream.

### Fixed

**Desktop: a banner above the app no longer pushes the page off the window.**
The update banner sat above a layout that still took the full window height,
so the sidebar's Latest News ran off the bottom by the banner's height. The
banner now takes its own row and the pages fill the rest.

**Decisions drawer: boxes written `**Dn.** Text` no longer show blank.** A
brief whose bold holds only the number (`- [ ] **D1.** Split the contract…`)
gave an empty decision and default, so the drawer and the Waiting list showed
"D1." and nothing else. The decision is now the first sentence after the bold,
and the default is what the box says after "Default if unticked" (or "unticked
means …"). A box that names no default shows no Default line rather than a
guess.

**A Forward Email timeout can no longer send a Business Development touch
twice.** The client retried a timed-out `POST /v1/emails`, and a failed send
recorded nothing, so a mail Forward Email had queued anyway could go out again
on the retry or on the next click. Now:
- a send is never retried. Reads (the daily-limit check, delivery status, the
  listing) get 20 s and one retry; the send gets 45 s and none.
- a send with no answer in time, or accepted with no id or an unreadable reply,
  answers 202 and is logged `unconfirmed`. Its `sent` flag is kept and not
  posted, and the same touch to the same address is refused while it is
  checked.
- the status poll, or **Check now** on the card
  (`POST /api/bizdev/prospects/<id>/check`, local only), looks the mail's
  Message-ID up in `GET /v1/emails`: newest first, at most 3 pages, down to
  5 minutes before the send. Found, it becomes an ordinary send and the flag
  goes out with its id. Missing 15 minutes on, on two lookups, it is
  `not_sent` and the touch can be sent again. A failed lookup, or one that
  runs out of pages first, changes nothing.
- a limit-check timeout says nothing was sent.
- the card keeps an unconfirmed send's draft on screen, read-only, with Check
  now. `GET /api/bizdev/send-status` gives the page these local states after
  a reload.

**Business Development delivery status reaches the card.** A send logged
Forward Email's first answer (`queued`) while Hermes recorded the touch as
`pending`, so that answer was never relayed; the log now starts at `pending`.
A mail the recipient's server refused comes back as `bounced`, which the poll
kept raw and never relayed; it now relays as `rejected`.

**A sleeve with one night on the equity curve was invisible.** Dots were
drawn only when the whole curve had a single day, so a new sleeve's first
point drew nothing. A lone point is now dotted.

**Unknown `/api/...` paths return 404.** The SPA catch-all answered any
unmatched GET, API paths included, with `index.html` and a 200; retired or
mistyped API routes now 404, while app routes still fall back to the SPA.

**Backend console window killed the server when closed** (Windows
desktop). Every `uv.exe`/`git.exe` child spawned from the GUI-subsystem
desktop app got its own console window -- `CreateProcess`'s default when
no console-suppression flag is set. Closing that window sent
`CTRL_CLOSE_EVENT` to the console host, killing `jarvis serve` along
with it, so a production build appeared to require a terminal window
left open to stay running. Fixed by setting `CREATE_NO_WINDOW` on every
backend subprocess spawn: the Ollama sidecar, git clone, `uv sync`, the
Rust-extension verification, and `jarvis serve` itself on both the boot
path and the manual `run_jarvis_command` path.

**`tauri build` hard-failed on drifted plugin versions.**
`tauri-plugin-notification`/`tauri-plugin-updater`'s npm packages and
Rust crates had drifted to different minor versions over time (both
manifests pin loosely, `"2"` / `"^2"`). `tauri dev` tolerates the
mismatch; `tauri build` does not -- it exits immediately with "Found
version mismatched Tauri packages" before compiling anything. Realigned
both sides to matching versions (notification 2.4.0, updater 2.12.0).

**Desktop pinned a stale model from first-run onboarding.** The desktop
app resolves its Ollama model from `~/.openjarvis/inference.json`
(written once during setup), not from `config.toml`, and passes it as an
explicit `--model` flag to `jarvis serve` -- which wins over
`config.toml`'s `default_model`. A model changed later via `config.toml`
or the CLI silently had no effect on desktop-app launches.

**`jarvis start` crashed on its own PID registration** (Windows).
`Popen.pid` for a `DETACHED_PROCESS` child can disagree with that same
process's own `os.getpid()`, so the daemon's pending-placeholder check
(PID equality) treated a server as conflicting with itself. Fixed with a
shared launch token, handed to the child via an env var, to prove
placeholder ownership instead.

**Desktop health probe misread a slow-starting server as an empty
port.** A single 2s `/health` timeout tripping on a slow-but-healthy
first response fell through to spawning a duplicate server, which then
collided with the real one on the raw TCP bind. Now retries up to 3
times before concluding the port is genuinely empty -- a truly empty
port still fails near-instantly on every attempt.

**Boot-time `uv sync` silently pruned the `voice` extra.** Every backend
boot re-runs `uv sync` reconciled to a hardcoded extras list; anything
installed outside that list (e.g. `voice`, for Kokoro TTS) was
uninstalled on the very next app restart. Added `voice` to the boot
sync list.

**`OperatorManager.activate()` duplicated scheduler tasks.**
`create_task()` always persists a task under a fresh random uuid4-hex
id; `activate()` renamed it to a deterministic `operator:<id>` by
resaving a mutated copy under that id, but never removed the original
row -- leaving it active, so it fired its own tick alongside the renamed
one every cycle. Now deletes the original row once the deterministic-id
row is saved.

**Morning digest wrote only to its own store, invisible to every other
agent.** `MorningDigestAgent` wrote exclusively to `DigestStore`;
operators and managed agents had no way to draw on the daily digest via
`memory_retrieve`. Now also writes a best-effort copy to the shared
`memory_store` pool, tagged `source="daily_briefing"`. The agent is also
now instructed to skip email administrivia (subscription confirmations,
"welcome to X" messages) rather than report it as briefing content. Its
strict word limit was widened from 200 to 275 words for more narrative
room without added TTS risk.

**`jarvis digest --fresh --text-only` played audio anyway.** The
cached-digest display path gated playback on `not text_only`; the
`--fresh` generation path didn't, so `--text-only` never actually
suppressed audio playback for a freshly generated digest.

**Apple Silicon energy was never measured, only modelled.**
`telemetry/energy_apple.py` imported `AppleSiliconMonitor` from
`zeus.device.soc.apple`; no such class has ever existed there. The import
raised on every machine, so the CPU-time fallback -- `wall_clock x TDP x 0.60`
split by four hardcoded ratios -- was the only path that ever ran. It read no
counters and no utilization, so a ten-second sleep and a ten-second generation
produced identical joules, and every Apple Silicon figure in the telemetry DB,
eval traces and `jarvis bench` came from it. Renaming the import would not
have helped: `zeus.device.soc` landed on zeus master after the last zeus
release, so no published `zeus-ml` contains it, and `zeus-ml` has no `apple`
extra either. `energy-apple` now installs `zeus-apple-silicon`, the IOReport
extension zeus itself wraps, which needs no root. Measured on an M1 Pro:
8.24 W under load against 3.72 W idle, where the previous code could not tell
the two windows apart.

`AppleEnergyMonitor.available()` now reports `False` when nothing is
measurable, instead of `True` on any Apple Silicon host, so the factory falls
through rather than letting a model masquerade as a measurement. The estimate
remains reachable through the new `telemetry.allow_energy_estimates` setting
and still reports `energy_method = "tdp_estimate"`.

`snapshot()` is implemented for the first time, so `TelemetrySession`'s
background sampler -- the path agentic evals use -- records real readings
rather than the ABC's empty default. Relatedly, `TelemetrySample` hardcoded
`cpu_power_w = 0.0`, which zeroed CPU power in every eval trace on every
platform.

**`apple_fm` shim reported zero token counts.** It hardcoded zeros with a note
that the SDK did not expose counts; SDK 0.2.1 added `token_count`. Zeroed
`completion_tokens` zeroes throughput, `energy_per_output_token_joules` and
`tokens_per_joule` for everything served through the shim. Streaming responses
now also carry `usage` on the final chunk. The install hint no longer tells
users to clone from GitHub -- `apple-fm-sdk` is on PyPI. System messages become
the session's `instructions` rather than being prefixed onto the prompt as
`[System] ...`, which discarded a distinction the SDK draws and inflated the
prompt-token count.

**`scripts/setup-energy-monitor.sh` did not exist**, though
`jarvis bench --setup-energy` built a path to it and offered to run it -- so
the offer silently did nothing.

**Digest audio failed silently in the desktop app.** Four separate
causes, fixed in turn:
- `/api/digest/audio` served Kokoro's WAV labelled `audio/mpeg`, so
  browsers never decoded it. It now uses the file's real type.
- The Tauri CSP had no `media-src`.
- WebView2 blocks both `http:` and `blob:` media in packaged apps with a
  "URL safety check" error. The desktop build now loads the file through
  Tauri's asset protocol (`convertFileSrc`).
- Every regeneration overwrote the same file under the same URL, so the
  shared `<audio>` element never reloaded. The src is now versioned
  (`?v=<generated_at>`), and playback errors are shown instead of
  swallowed.

**Stale PWA service worker served 503s after rebuilds.** Workbox's
precache pinned hashed filenames that `emptyOutDir` deleted on the next
build, so a leftover worker broke live API calls (including digest
audio) in both the desktop and browser builds. The service worker is
removed; the app only ever serves localhost.

**`DigestStore.get_today()` used the wrong clock.** It defaulted to UTC
while digests are stored in naive local time, so every digest generated
in the local evening vanished ("No digest for today") once UTC had rolled
over. It now defaults to the local clock.

**Day Ahead froze the server.** Calendar and task sync ran synchronously
inside the async route, blocking the single-worker server for 30+
seconds per load. It now runs in a worker thread.

**Desktop app orphaned its backend and could loop on exit** (Windows).
Quitting now kills the whole backend process tree (`taskkill /T`), and a
re-entrancy guard stops `RunEvent::ExitRequested` from looping forever.

**Category digest personas were overridden by the base prompt.** The
shared system prompt always injected the honorific opening, overriding
each category persona's own rule. It now applies only to the general
digest.

### Security

**WebSocket API keys no longer appear in request URLs.** Browser clients now
send a marked, base64url-encoded credential through
`Sec-WebSocket-Protocol`; programmatic clients can continue to use an
`Authorization: Bearer <key>` handshake header. The encoding only makes the
credential safe for WebSocket protocol syntax and does not encrypt it, so use
`wss://` for remote connections.

The former `?token=<key>` WebSocket authentication path is no longer accepted.
Custom browser clients must migrate to the `openjarvis.auth.v1` subprotocol
format documented in the API server guide.

## [1.0.2] - 2026-05-24

A patch release that fixes a packaging bug which broke the v1.0.1
wheel on PyPI, silences a noisy startup warning, restores a working
install path while `openjarvis.ai` is down, improves desktop
first-boot diagnostics on Windows, and ships the RAM-detection fix
for Windows that missed the v1.0.1 cutoff.

### Fixed

**`openjarvis/traces/` missing from the v1.0.1 PyPI wheel** (#372).
The `.gitignore` carried an unanchored `traces/` pattern, which
hatchling honored at wheel-build time and matched the runtime module
`src/openjarvis/traces/` — silently dropping the whole package. Every
fresh `pip install openjarvis==1.0.1` then failed at import with
`ModuleNotFoundError: No module named 'openjarvis.traces'` on the
first `jarvis ask`, learning, or server call. Anchored the pattern to
`/traces/`. Verified: a clean `uv build` now produces a wheel
containing all four `traces/` files.

**`pynvml` deprecation `FutureWarning` on every command** (#389).
Switched the dependency from the legacy `pynvml` package to NVIDIA's
official `nvidia-ml-py` (same `pynvml` module name, no warning shim),
and added defensive `warnings.filterwarnings` at every `import pynvml`
site to suppress the warning even when `pynvml` is pulled in
transitively.

**Windows RAM detection returning `0.0 GB`** (#373). The Windows
branch of `_total_ram_gb()` (via `GlobalMemoryStatusEx`) landed after
the v1.0.1 cutoff, so v1.0.1 users still saw `0.0 GB` from `jarvis
init`. Now shipping in the wheel. A new `windows-latest` CI job runs
the real `GlobalMemoryStatusEx` path on every PR as a regression
guard.

**Desktop first-boot hung on "did not become healthy in time"**
(#331). The Tauri boot path ran `uv sync` with stderr discarded and
the exit code ignored, so a failed dependency install surfaced only
as a generic 600-second health-check timeout. Now captures stderr,
checks the exit status, and surfaces the actual `uv sync` error
(with the diagnostic tail) before the long wait. The error-formatting
logic is covered by unit tests.

### Changed

**Install URL moved to GitHub Pages** (#337, #352). The documented
`openjarvis.ai/install.sh` URL was failing with `sslv3 alert
handshake failure` (the domain is community-operated and had a broken
TLS config). The canonical installer is now served from the
project-controlled GitHub Pages site at
`https://open-jarvis.github.io/OpenJarvis/install.sh`, generated from
the same `scripts/install/install.sh` at docs-build time. The README
also documents the WSL2 path for Windows and the `uv` prerequisite
for the desktop binary, and the installer bails early with a clear
message when run under Git Bash / MSYS2 / Cygwin.

## [1.0.1] - 2026-05-17

A patch release that closes the auto-update gap so the analytics
module added in #351 actually reaches users on the desktop, adds
runtime opt-out for that analytics, fixes the misleading upgrade
hint the CLI was printing, and lands the ACE optimizer alongside
DSPy and GEPA.

### Added

**ACE agent optimizer** (`learning/agents/ace_optimizer.py`). Adds
[ACE](https://github.com/ace-agent/ace) as a third agent-learning
policy alongside DSPy and GEPA. Where DSPy bootstraps few-shot
examples and GEPA evolves prompt populations, ACE evolves a textual
*playbook* of strategies the agent reads at inference time, updated
by a Generator / Reflector / Curator triad. Pick via
`[learning.agent] policy = "ace"`. Setup is manual (ACE isn't on
PyPI and isn't a properly-packaged Python project as of v1.0.1) —
see `docs/learning/ace.md` for the install path and trace-adapter
behavior.

**`jarvis self-update`** subcommand. Detects how OpenJarvis was
installed (pip, uv tool, editable git checkout) by inspecting
`openjarvis.__file__`, then runs the right upgrade command. Supports
`--check` (print the command without running) and `-y` (skip the
confirmation prompt). The post-command "new version available" hint
now points users at this command instead of guessing at the right
flow.

**Desktop auto-update endpoint wired to the rolling
`desktop-latest` GitHub release.** The Tauri updater plugin was
configured on the build side (`createUpdaterArtifacts: true`,
`includeUpdaterJson: true`, signing key in `TAURI_SIGNING_PRIVATE_KEY`)
but inert on the runtime side (`active: false`, `endpoints: []`). The
installed desktop app would never check. Both are now fixed; the app
polls `releases/download/desktop-latest/latest.json` every 30 minutes
and signature-verifies downloads against the minisign pubkey baked
into the app. Full flow, key-rotation runbook, and dev escape hatch
(`OPENJARVIS_NO_UPDATER=1`) documented in `docs/desktop-auto-update.md`.

**Analytics env-var opt-out** (`DO_NOT_TRACK`, `OPENJARVIS_NO_ANALYTICS`).
Tanvir's analytics module (#351) only respected the
`[analytics] enabled` config-file setting. Both env vars are now
honored in `is_analytics_enabled()` and in the install.sh beacon
script. Any truthy value (`1`, `true`, `yes`, `on`) disables for
that process; env opt-out takes precedence over the config file.
Documented under a new "Opting out" section in `docs/telemetry.md`.

### Changed

**Version-check trigger widened.** The "new version available" hint
in `_version_check.py` used to fire only on `{ask, chat, serve}` and
hardcoded the wrong upgrade command (`git pull && uv sync` — only
correct for editable installs). Now fires on every interactive
command (`doctor`, `init`, `quickstart`, `model`, `agents`, `skill`,
`memory`, `bench`, `telemetry`, `config`, `eval`, `optimize`, plus
the original three) and uses install-detection to print the right
upgrade command. Honors `JARVIS_NO_UPDATE_CHECK=1` and `CI=true` to
stay silent in automation.

**Desktop app version bumped 0.1.0 → 1.0.1** across
`tauri.conf.json`, `frontend/package.json`, and
`frontend/src-tauri/Cargo.toml` so the Python and desktop release
streams are aligned and the auto-updater has a real version to
compare against.

### Migration from 1.0.0

- **Importing `is_analytics_enabled`?** Same signature; behavior now
  short-circuits on env opt-out before checking the config. Callers
  that want the raw "is the config flag set" semantic should read
  `cfg.enabled` directly.
- **Editable-git users running `jarvis self-update`** get the
  detected `git pull && uv sync` command pointed at their actual
  checkout, not `~/OpenJarvis`. If you'd come to rely on the
  hardcoded path, update your muscle memory.

## [1.0.0] - 2026-05-15

The five-primitive architecture (Intelligence, Engine, Agents,
Tools & Memory, Learning) is now stable, with efficiency and
on-device learning as first-class capabilities alongside accuracy.
Companion blog post:
[From Minions to OpenJarvis: A Retrospective on Two Years in Local AI](https://hazyresearch.stanford.edu/blog/2026-05-19-minions-to-openjarvis-retrospective).

### Highlights

**Five composable primitives.** Intelligence, Engine, Agents, Tools & Memory,
and Learning each sit behind a single typed interface — any slot is
substitutable without touching the rest. The composition layer is
`JarvisSystem` in `src/openjarvis/system.py`, driven by a TOML config.

**Built-in agents across three execution modes.** Eight agents spanning a
single-turn chat baseline, a deep-research agent with inline citations,
a CodeAct-style coder, and a continuous monitor with memory compression
for long-horizon workflows. Execution modes cover on-demand, scheduled,
and continuous.

**Starter presets.** Eight preset configs installable via
`jarvis init --preset <name>` bundle an agent with a hardware-appropriate
engine, connectors, and tools. Variants cover Apple Silicon, Linux GPU
servers, and CPU-only laptops, plus a quickstart for LLM-guided spec search.

**Inference engines.** Four first-class local engines (Ollama, vLLM, SGLang,
llama.cpp) and five cloud providers (OpenAI, Anthropic, Google Gemini,
OpenRouter, MiniMax) sit behind a single `Engine` interface. Discovery
in `engine/_discovery.py` picks a sensible default per host.

### Added — hybrid local-cloud capabilities

**Per-query routing via a query-complexity analyzer**
(`src/openjarvis/learning/routing/complexity.py`). Produces a 0.0–1.0
complexity score with code/math/reasoning signals and a suggested token
budget, populating `RoutingContext` so easy queries stay local and only
queries that need frontier capability escalate.

**LLM-guided spec search** (`src/openjarvis/learning/spec_search/`).
`SpecSearchOrchestrator` wires diagnose → plan → execute → gate into a
single learning session: a frontier model reads traces, proposes
coordinated edits across all five primitives, and a held-out benchmark
gate (`gate/benchmark_gate.py`, `gate/regression.py`, `gate/cold_start.py`)
accepts only non-regressing edits. Ships with the `spec-search-quickstart`
preset and a runnable tutorial at `examples/openjarvis/spec_search_quickstart.py`.

**Six hybrid coordination paradigms** in `src/openjarvis/agents/hybrid/`.
Each paradigm pairs a local student with a frontier cloud teacher under
a different orchestration shape, as `LocalCloudAgent` subclasses:

- `minions` — reactive single-local + single-cloud loop
- `conductor` — static DAG planner
- `advisors` — executor ↔ advisor loop
- `archon` — generate → rank → fuse
- `skillorchestra` — per-query router across local skills
- `toolorchestra` — RL'd local model with a tool pool

A runner CLI (`python -m openjarvis.agents.hybrid.runner --cell <name>`)
and a 35-cell experiment registry (one TOML per method × benchmark ×
model triple) let researchers run, score, and compare these on equal
footing. Includes a Modal-backed SWE-bench-Verified harness scorer
(`evals/scorers/swebench_harness.py`).

### Added — efficiency as a first-class constraint

**Hardware-agnostic energy telemetry at 50ms resolution** across NVIDIA
(`telemetry/energy_nvidia.py`), AMD (`telemetry/energy_amd.py`), Apple
Silicon (`telemetry/energy_apple.py`), and Intel RAPL
(`telemetry/energy_rapl.py`). Energy, dollar cost, FLOPs, and latency
are treated as evaluation targets alongside accuracy.

**Instrumentation for FLOPs, batch, steady-state, ITL, phase energy, and
vLLM-specific metrics.** Joined per-query by the aggregator
(`telemetry/aggregator.py`) so traces carry accuracy + efficiency together.

### Added — local learning loop

**Closed-loop optimization across the stack** — model weights via SFT
(`learning/intelligence/sft_trainer.py`) and GRPO
(`learning/intelligence/grpo_trainer.py` plus an orchestrator-specific
variant under `learning/intelligence/orchestrator/`), prompts via DSPy
(`learning/agents/dspy_optimizer.py`), agent logic via GEPA
(`learning/agents/gepa_optimizer.py`), and engine + stack configuration
via LLM-guided spec search. `LearningOrchestrator` coordinates triggers
and applies optimizer overlays at discovery time so improvements compound
across primitives.

### Added — cross-framework evaluation

**External agentic-framework evaluation via subprocess.** The
`evals/backends/external/` subpackage wraps Hermes Agent and OpenClaw as
one-shot subprocess backends behind the existing `InferenceBackend` ABC.
The `evals/comparison/` toolkit provides path + commit-pin enforcement
(`third_party.py`), config templating (`make_configs.py`), and LaTeX
table generation (`table_gen.py`).

Ships with a new optional extra `framework-comparison` (depends on
`polars`), a `live_external` pytest marker for integration tests
requiring real foreign-framework installations, and a `ToolOrchestra`
evaluation dataset (`evals/datasets/toolorchestra.py`) alongside the
existing 30+ benchmark suite.

### Added — Skills System (Plans 1, 2A, 2B)

- **Skills core** — every skill is a tool. Skills appear in a system prompt catalog, agents invoke them on demand, content (pipeline results, markdown instructions, or both) gets injected into context.
  - `SkillManifest` + `SkillStep` types with tags, depends, invocation flags, markdown content
  - `SkillManager` — discovery, precedence resolution, catalog XML generation, tool wrapping
  - `SkillTool(BaseTool)` — auto-extracts parameters from step argument templates
  - `SkillExecutor` — sequential pipeline execution with sub-skill delegation
  - Dependency graph with cycle detection, max depth enforcement, capability unions
  - Security: four trust tiers (bundled/indexed/unreviewed/workspace), capability-gated enforcement
  - Skill index module for git-backed registry search

- **agentskills.io spec adoption** — canonical `SKILL.md` format with YAML frontmatter following the [agentskills.io](https://agentskills.io/specification) open standard.
  - `SkillParser` with strict spec validation + tolerant field mapping via `FIELD_MAPPING` table
  - `ToolTranslator` for external tool name translation (Bash -> shell_exec, Read -> file_read, etc.)
  - Source resolvers: `HermesResolver`, `OpenClawResolver`, `GitHubResolver`
  - `SkillImporter` with provenance tracking (`.source` metadata files), optional script import
  - Sourced subdirectory layout (`~/.openjarvis/skills/<source>/<name>/`)

- **Skills learning loop** — trace tagging, pattern discovery, DSPy/GEPA optimization.
  - Trace metadata tagging: `skill`, `skill_source`, `skill_kind` flow through ToolExecutor -> TraceCollector -> TraceStep
  - `SkillDiscovery` wired into `SkillManager.discover_from_traces()` with kebab name normalization
  - `SkillOptimizer` — per-skill DSPy/GEPA wrapper that buckets traces and writes sidecar overlays
  - `SkillOverlay` — sidecar storage at `~/.openjarvis/learning/skills/<name>/optimized.toml`
  - `SkillManager._load_overlays()` applies optimized descriptions + few-shot examples at discovery time
  - `LearningOrchestrator._maybe_optimize_skills()` — opt-in auto-trigger

- **Skills benchmark harness** — 4-condition PinchBench evaluation.
  - I3 fix: `skill_few_shot_examples` wired through SystemBuilder -> `_run_agent` -> `ToolUsingAgent` -> `native_react.REACT_SYSTEM_PROMPT`
  - `SkillBenchmarkRunner` — 4-condition x N-seed x M-task sweep with markdown report
  - `JarvisAgentBackend` accepts `skills_enabled` and `overlay_dir` kwargs
  - Conditions: `no_skills`, `skills_on`, `skills_optimized_dspy`, `skills_optimized_gepa`

- **CLI commands:**
  - `jarvis skill list` / `info` / `run` / `install` / `sync` / `sources` / `update` / `remove` / `search`
  - `jarvis skill discover` — mine traces for recurring tool patterns
  - `jarvis skill show-overlay` — inspect optimization output
  - `jarvis optimize skills` — run DSPy/GEPA per-skill optimization
  - `jarvis bench skills` — run the PinchBench skills benchmark

- **Agent prompt improvement:**
  - `native_react.REACT_SYSTEM_PROMPT` now includes "Using Skills" guidance that teaches agents to distinguish executable vs. instructional skill responses
  - `{skill_examples}` placeholder for optimized few-shot example injection

- **Configuration:**
  - `[skills]` section: `enabled`, `skills_dir`, `active`, `auto_discover`, `auto_sync`, `max_depth`, `sandbox_dangerous`
  - `[[skills.sources]]` section: `source`, `url`, `filter`, `auto_update`
  - `[learning.skills]` section: `auto_optimize`, `optimizer`, `min_traces_per_skill`, `optimization_interval_seconds`, `overlay_dir`
  - `SkillSourceConfig` and `SkillsLearningConfig` dataclasses

- **Documentation:**
  - `docs/user-guide/skills.md` — comprehensive user guide
  - `docs/architecture/skills.md` — technical deep-dive
  - `docs/tutorials/skills-workflow.md` — end-to-end tutorial
  - `docs/getting-started/configuration.md` — expanded with skills config sections
  - `CLAUDE.md` — updated architecture section

### Examples & Tutorials

- `examples/openjarvis/spec_search_quickstart.py` — runnable end-to-end
  LLM-guided spec search session.
- `docs/user-guide/llm-guided-spec-search.md` — paper-aligned user guide.
- `docs/architecture/learning.md` — Learning primitive deep-dive covering
  routing, spec search, optimizers, and the orchestrator.
- `docs/tutorials/` — code-companion, deep-research, messaging-hub,
  scheduled-ops, and skills-workflow walkthroughs.
- `src/openjarvis/agents/hybrid/registry/*.toml` — 35-cell registry of
  paradigm × benchmark × model experiments.

### Migration from 0.x

- **`learning/distillation/` is now `learning/spec_search/`.** The
  subsystem was renamed to match the LLM-guided spec search semantics
  documented in the companion paper. Update any imports
  (`from openjarvis.learning.distillation.*` →
  `from openjarvis.learning.spec_search.*`). The `jarvis distillation`
  CLI command is removed; use `spec_search`-prefixed config keys instead.
- **`_third_party.toml` no longer ships default paths.** Set
  `HERMES_AGENT_PATH` and `OPENCLAW_PATH` env vars to point at your
  local checkouts before running the framework-comparison harness;
  missing or empty paths now raise `ThirdPartyNotFoundError` with an
  actionable hint.
- **Engine `generate_full` return shape extended.**
  `JarvisAgentBackend.generate_full` and `JarvisDirectBackend.generate_full`
  now return the spec §6.2 extended fields (`energy_joules`,
  `peak_power_w`, `tool_calls`, `turn_count`, `framework`,
  `framework_commit`, `error`). Existing callers that didn't read these
  fields are unaffected; new callers can rely on cross-framework parity.

### Fixed

- **Trace metadata flow** — `ToolResult.metadata` now propagates through `TOOL_CALL_END` event to `TraceStep.metadata` (was silently dropped at the event-bus boundary).
- **TaintSet JSON serialization** — `ToolExecutor._json_safe_metadata()` filters non-JSON-serializable values (like `TaintSet`) from event payloads before they reach `TraceStore`.
- **Non-dict YAML frontmatter** — source resolvers handle `yaml.safe_load()` returning a string instead of a dict (discovered on real OpenClaw imports).
- **OpenClaw category/name queries** — `jarvis skill install openclaw:owner/slug` now correctly splits into category + name match.
- **SkillDiscovery trace compatibility** — `_extract_tool_sequence` reads from `step.input["tool"]` (the actual `TraceStep` format), not the nonexistent `step.tool_name` attribute.
- **LearningOrchestrator skill trigger** — `_maybe_optimize_skills` runs BEFORE the SFT-data short-circuit (skills are tagged via trace metadata, not mined as SFT pairs).
- **PinchBenchScorer constructor** — `SkillBenchmarkRunner` constructs `PinchBenchScorer(judge_backend, model)` instead of no-args.
- **EvalRunner results access** — reads per-task data from `eval_runner.results` property, not nonexistent `summary.results`.
