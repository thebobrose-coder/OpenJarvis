/**
 * "Waiting on you" (hq 0020 P1): one list of everything waiting on the
 * operator, for the bell and the Dashboard panel. /api/waiting merges Hermes's
 * `approvals` feed (contract v1.17 block 2) with the local kinds: x402 from
 * `trading_status`, G0 episodes, inbox decision boxes, work orders, the day's
 * outreach round per brand (hq 0031 D4) and the G1
 * mirror's open approvals (when configured). It is
 * an index: every row links to the page that already holds the action.
 * /api/decisions and its tick are the Decisions drawer (0020 A5). Pure
 * helpers live here so they test without a DOM.
 *
 * v1.22 (hq 0023): every row has a lane. "For you" (`act`) is what only the
 * operator can do and what the bell counts; "Dispatch" (`delegate`) can be
 * handed to Claude Code or the Commerce desk in one click; "Filed" (`fyi`)
 * is counted, never listed.
 */
import { apiFetch } from './api';
import { ApiError, detail } from './http';

export type WaitingKind =
  | 'proposal'
  | 'thesis_prompt'
  | 'patch'
  | 'patch_class'
  | 'follow_up'
  | 'rec'
  | 'g0'
  | 'decision'
  | 'x402'
  | 'workorder'
  | 'review'
  | 'g1'
  | 'notice'
  | 'spend_cap'
  | 'spark'
  | 'outreach';

export interface WaitingItem {
  kind: WaitingKind | (string & {});
  id: string | number;
  source_feed: string;
  scope: string | null;
  title: string;
  detail: string | null;
  created_at: string | null;
  due: string | null;
  priority: number | null;
  link: { page: string; focus: string | number | null } | null;
  /** Local rows that open a drawer here instead of a page. */
  opens?: 'decisions' | 'g1' | 'workorder' | 'sites';
  /** v1.27, `notice` only: serve_failed, privacy_changed or
   * last_modified_changed (null when the server couldn't tell). */
  notice_kind?: string | null;
  /** v1.22; absent on an older feed, which reads as `act`. */
  lane?: Lane;
  delegate?: Delegate | null;
  /** `rec` only: how often the briefing proposed it again. */
  times_seen?: number | null;
  last_seen?: string | null;
  /** v1.23 (hq 0024 D1), `rec` only: a product-copy rec the catalog fixer
   * writes on a Fix it click. Absent reads as false. */
  fix?: boolean;
  /** v1.23: the newest patch addressing the rec ("patch ready"). */
  fix_patch_id?: string | null;
  /** v1.29: Hermes's own page when the server pointed a spend_cap or spark
   * row at its block here instead (Hermes links both to /ops). */
  hermes_page?: string | null;
  /** v1.23, `patch_class` only: the evidence Dispatch writes into the order. */
  examples?: PatchExample[];
  /** `g1` only (mirror v0.2.1): a flagged card's severity; null or absent
   *  when not flagged or before Foundry's deploy. */
  severity?: 'block' | 'unrated' | 'fix' | null;
  /** v1.34 (hq 0034 D3): the work order behind a Hermes item, when one was
   * started for it (by Hermes or by Dispatch). */
  workorder?: WorkOrderRef | null;
  /** v1.34 (hq 0034 D2), `review` only: an edit order's commit waiting on
   * Merge or Discard. */
  review?: ReviewState | null;
  /** v1.37.11, `rec` only: the router's answer for this rec in one sentence.
   * Absent on an older row, null when the router gave none. */
  route_reason?: string | null;
}

/** What a kept rec says when its item carries no `route_reason`. */
export const KEPT_FALLBACK = 'kept with you by the router';

/** The router's reason on a rec row (v1.37.11). A rec with no delegate is
 * kept with the operator: no work order is offered and the reason, or the
 * fallback, stands where the buttons would be. A delegated rec shows its
 * reason, when it has one, as plain text beside the buttons. */
export function routeReason(item: Pick<WaitingItem, 'kind' | 'delegate' | 'route_reason'>): { text: string; kept: boolean } | null {
  if (item.kind !== 'rec') return null;
  const reason = typeof item.route_reason === 'string' ? item.route_reason.trim() : '';
  if (!item.delegate) return { text: reason || KEPT_FALLBACK, kept: true };
  return reason ? { text: reason, kept: false } : null;
}

export interface WorkOrderRef {
  id: string;
  scope?: string | null;
  issued_by?: string | null;
  state: 'pending' | 'running' | 'done' | 'blocked' | (string & {});
}

export interface ReviewState {
  /** git's closing stat line ("1 file changed, 2 insertions(+), …"). */
  stat: string | null;
  /** Why the dispatcher refused the last Merge; Merge is offered again. */
  refused: string | null;
  /** A click the dispatcher has not acted on yet. */
  requested: 'merge' | 'discard' | null;
}

/** What a row says about its work order: "investigating" until the report
 * is in, then "plan ready" (hq 0034 D3). Blocked has no chip: Hermes files
 * that row itself. */
export function workorderLabel(w: WorkOrderRef | null | undefined): 'investigating' | 'plan ready' | null {
  if (!w) return null;
  if (w.state === 'pending' || w.state === 'running') return 'investigating';
  return w.state === 'done' ? 'plan ready' : null;
}

export interface PatchExample {
  patch_id: string;
  check: string;
  field: string;
  before: string;
  after: string;
  quotes: string[];
}

/** A rec filed as needing the theme (0024 D3): listed under Filed, no action. */
export interface ThemeRec {
  id: string;
  store: string | null;
  title: string;
  note: string;
  fix_patch_id?: string | null;
}

export type Lane = 'act' | 'delegate' | 'fyi';

export type Delegate =
  | { target: 'workorder'; repo: string; scope: 'read-only' | 'edit' }
  | { target: 'desk'; desk: string };

export interface WaitingSource {
  generated_at: string | null;
  age_seconds: number | null;
  stale?: boolean;
  error?: string;
  /** approvals only: each Hermes source feed's generated_at (null = missing). */
  feeds?: Record<string, string | null>;
}

export interface Waiting {
  generated_at: string;
  counts: Record<string, number> & { total: number };
  items: WaitingItem[];
  sources: Record<string, WaitingSource>;
  /** False when the workspace data folder isn't configured (no local kinds). */
  local: boolean;
  /** v1.23: Filed rows listed with their note (Hermes counts the theme recs
   * in fyi). v1.34 (hq 0034), local: classes the standing rule turned on,
   * merged branches, and Hermes-started orders that came back blocked. */
  filed?: { theme?: ThemeRec[]; autoflip?: ThemeRec[]; merged?: ThemeRec[]; blocked?: ThemeRec[] };
  /** v1.34: whether "Fix on a branch" and "Build it" are offered
   * (`[dispatch] edit_scope`). Absent reads as off. */
  edit_scope?: boolean;
}

export interface DecisionBox {
  file: string;
  folder: string;
  title: string;
  modified_at: string;
  number: number;
  ticked: boolean;
  /** open, decided (ticked), declined (default kept, unticked) or deferred. */
  status?: DecisionStatus;
  /** The date a deferred box comes back, YYYY-MM-DD (kept once it is due). */
  deferred_until?: string | null;
  decision: string;
  default: string;
  alternative: string | null;
  text: string;
  decided_note: string | null;
  line: number;
  hash?: string;
  paragraph?: string;
  archived?: boolean;
}

export interface Decisions {
  open: DecisionBox[];
  waiting_briefs: { file: string; folder: string; title: string; modified_at: string }[];
  recently_decided: DecisionBox[];
  /** Boxes deferred to a later date, soonest first (absent from older servers). */
  deferred?: DecisionBox[];
}

export type DecisionStatus = 'open' | 'decided' | 'declined' | 'deferred';
/** What the drawer can write on a box: the A5 tick, the default kept, or a deferral. */
export type DecisionChoice = 'tick' | 'decline' | 'defer';
export const DEFER_DAYS = [1, 3, 7, 14, 30] as const;
export const DEFER_DEFAULT = 7;

/** The local calendar day `days` from now, YYYY-MM-DD, as the server reads it. */
export function deferUntil(days: number, now: number = Date.now()): string {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const POLL_MS = 60 * 1000;
export const NOTE_MAX = 500;
/** A source older than this reads as stale on the panel (Hermes runs every 5 min). */
export const SOURCE_STALE_S = 30 * 60;

/** The groups, in the order the bell and the panel show them. */
export const KIND_ORDER: WaitingKind[] = [
  'x402',
  'spend_cap',
  'g1',
  'review',
  'decision',
  'g0',
  'proposal',
  'thesis_prompt',
  'follow_up',
  'outreach',
  'patch',
  'patch_class',
  'rec',
  'spark',
  'notice',
  'workorder',
];

export const KIND_LABEL: Record<string, string> = {
  x402: 'Trading',
  g1: 'Posts to approve (G1)',
  decision: 'Decisions',
  g0: 'Episode scripts (G0)',
  proposal: 'Content proposals',
  thesis_prompt: 'Thesis prompts',
  follow_up: 'BD follow-ups',
  outreach: 'Outreach rounds',
  patch: 'Catalog fixes',
  patch_class: 'Invalid patches, by class',
  rec: 'Store recommendations',
  notice: 'Company sites',
  spend_cap: 'Spend caps',
  spark: 'Spark swap (Google Ads)',
  workorder: 'Work orders',
  review: 'Branches to review',
};

export const SOURCE_LABEL: Record<string, string> = {
  approvals: 'Hermes index',
  trading_status: 'Trading status',
  inbox: 'Inbox',
  studio: 'Studio',
  workorders: 'Work orders',
  social: 'Outreach list',
  g1_mirror: 'G1 mirror',
  content_proposals: 'Content',
  catalog_fixes: 'Catalog fixes',
  bd_pipeline: 'BD pipeline',
  ecom_recommendations: 'Recommendations',
  entity_watch: 'Company sites',
  spend_ledger: 'Spend ledger',
  youtube_performance: 'YouTube',
};

export class WaitingError extends ApiError {}

export async function fetchWaiting(): Promise<Waiting> {
  const res = await apiFetch('/api/waiting');
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
  return res.json();
}

export async function fetchDecisions(): Promise<Decisions> {
  const res = await apiFetch('/api/decisions');
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
  return res.json();
}

/**
 * Stamp one box (0020 A5 and its amendment): `tick` writes `- [x]` plus
 * DECIDED; `decline` keeps `- [ ]` and writes DECLINED (the default, on
 * purpose); `defer` keeps `- [ ]` and writes DEFERRED until `until`. A 409
 * means the brief changed or the box was already settled.
 */
export async function decideDecision(
  box: Pick<DecisionBox, 'file' | 'line' | 'hash'>,
  choice: DecisionChoice,
  note: string,
  until?: string,
): Promise<void> {
  const res = await apiFetch('/api/decisions/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file: box.file, line: box.line, hash: box.hash, note, choice, until: until ?? null }),
  });
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
}

/** Tick one box (0020 A5). */
export const tickDecision = (box: Pick<DecisionBox, 'file' | 'line' | 'hash'>, note: string) =>
  decideDecision(box, 'tick', note);

export interface WaitingGroup {
  kind: string;
  /** Unique per group; differs from `kind` only for the flagged-approvals group. */
  key: string;
  label: string;
  /** The uncapped count for the kind (Hermes caps its items at 200). */
  count: number;
  items: WaitingItem[];
}

export const laneOf = (item: Pick<WaitingItem, 'lane'>): Lane => item.lane ?? 'act';

/** A Foundry approval flagged `block`, then `unrated` (read as a possible
 * block), leads its lane ahead of every other row (hq 0024, 2026-11-30). */
const FLAGGED_RANK: Record<string, number> = { block: 0, unrated: 1 };
export const FLAGGED_LABEL = 'Flagged posts (G2): block first';

/** Rows grouped by kind in KIND_ORDER (unknown kinds last); empty groups
 * dropped. With a lane, only that lane's rows, counted as listed: a kind's
 * uncapped count spans lanes, so it only applies to the whole list. G1 rows
 * flagged block or unrated are pulled out into one group at the very top,
 * blocks first; the other G1 rows stay in their own group, in order. */
export function groupItems(w: Pick<Waiting, 'items' | 'counts'> | null, lane?: Lane): WaitingGroup[] {
  if (!w) return [];
  const byKind = new Map<string, WaitingItem[]>();
  const flagged: WaitingItem[] = [];
  for (const item of w.items) {
    if (lane && laneOf(item) !== lane) continue;
    if (item.kind === 'g1' && item.severity != null && Object.prototype.hasOwnProperty.call(FLAGGED_RANK, item.severity)) {
      flagged.push(item);
      continue;
    }
    const list = byKind.get(item.kind) ?? [];
    list.push(item);
    byKind.set(item.kind, list);
  }
  // Array sort is stable: each severity keeps the server's order.
  flagged.sort((a, b) => FLAGGED_RANK[a.severity!] - FLAGGED_RANK[b.severity!]);
  const kinds = [...KIND_ORDER, ...[...byKind.keys()].filter((k) => !KIND_ORDER.includes(k as WaitingKind))];
  const groups = kinds.map((kind) => {
    const items = byKind.get(kind) ?? [];
    // The flagged rows are counted in their own group, not twice.
    const uncapped = (w.counts[kind] ?? 0) - (kind === 'g1' ? flagged.length : 0);
    const count = lane ? items.length : Math.max(uncapped, items.length);
    return { kind, key: kind, label: KIND_LABEL[kind] ?? kind, count, items };
  });
  const top = flagged.length > 0 ? [{ kind: 'g1', key: 'g1-flagged', label: FLAGGED_LABEL, count: flagged.length, items: flagged }] : [];
  return [...top, ...groups].filter((g) => g.count > 0);
}

/** A studio episode id (a ULID), as `components/Content/episodes.ts` knows it. */
const EPISODE_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The route a row opens: `link.page` (which may carry a hash, as
 * `/commerce#fixes` does) with `?focus=<id>`; null when it has no page. */
export function linkFor(item: Pick<WaitingItem, 'link'>): string | null {
  if (!item.link?.page) return null;
  const [path, hash] = item.link.page.split('#');
  const focus = item.link.focus;
  // Widescreen plan 5.1: a spark pick lives on Commerce's Ads & flights tab now, and
  // 5.3: a spend line on the Ops page; the feed still names the page it used to
  // (a contract note for later).
  if (typeof focus === 'string' && focus.startsWith('spark-')) {
    return `/commerce?tab=ads&focus=${encodeURIComponent(focus)}`;
  }
  if (typeof focus === 'string' && focus.startsWith('spend-')) {
    return `/ops?focus=${encodeURIComponent(focus)}`;
  }
  // Widescreen plan 5.2: an episode (a ULID, the G0 rows) lives on /studio now.
  if (typeof focus === 'string' && EPISODE_ID.test(focus)) {
    return `/studio?focus=${encodeURIComponent(focus)}`;
  }
  const query = focus == null || focus === '' ? '' : `?focus=${encodeURIComponent(String(focus))}`;
  return `${path}${query}${hash ? `#${hash}` : ''}`;
}

export { ago, fmtAge } from './age';

/** "due today", "due in 2d", "3d overdue" on the Central-agnostic local date. */
export function dueLabel(due: string | null | undefined, now = Date.now()): string | null {
  if (!due) return null;
  const d = new Date(due.length <= 10 ? `${due}T12:00:00` : due);
  if (Number.isNaN(d.getTime())) return null;
  const day = (x: Date) => Math.floor(new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime() / 86400000);
  const diff = day(d) - day(new Date(now));
  if (diff === 0) return 'due today';
  return diff < 0 ? `${-diff}d overdue` : `due in ${diff}d`;
}

export interface StaleNote {
  name: string;
  label: string;
  /** Age in seconds, or null when the source is missing or failed. */
  age: number | null;
  error?: string;
}

/** Sources worth a warning: failed, missing, or (the 5-minute index and the
 * other live sources) older than 30 min. Hermes's own source feeds run on
 * their own cadence, some daily, so only a missing one warns; their ages are
 * in `sourceAges`. */
export function staleSources(w: Pick<Waiting, 'sources'> | null): StaleNote[] {
  if (!w) return [];
  const out: StaleNote[] = [];
  for (const [name, s] of Object.entries(w.sources)) {
    const label = SOURCE_LABEL[name] ?? name;
    if (s.error) out.push({ name, label, age: null, error: s.error });
    else if (s.stale || (s.age_seconds != null && s.age_seconds > SOURCE_STALE_S)) out.push({ name, label, age: s.age_seconds });
    for (const [feed, at] of Object.entries(s.feeds ?? {})) {
      if (!at) out.push({ name: feed, label: SOURCE_LABEL[feed] ?? feed, age: null });
    }
  }
  return out;
}

/** Every source with an age, for the panel's muted footer. */
export function sourceAges(w: Pick<Waiting, 'sources'> | null, now = Date.now()): StaleNote[] {
  if (!w) return [];
  const ageOf = (iso: string | null) => (iso ? Math.max(0, (now - new Date(iso).getTime()) / 1000) : null);
  const out: StaleNote[] = [];
  for (const [name, s] of Object.entries(w.sources)) {
    if (s.feeds) {
      for (const [feed, at] of Object.entries(s.feeds)) out.push({ name: feed, label: SOURCE_LABEL[feed] ?? feed, age: ageOf(at) });
    } else if (s.generated_at) out.push({ name, label: SOURCE_LABEL[name] ?? name, age: ageOf(s.generated_at) });
  }
  return out;
}


/** Scroll a deep-linked item into view once its page has rendered it, and
 * outline it briefly. Gives up after `timeoutMs` (the feed may still be loading). */
export function scrollToWhenReady(ids: string[], timeoutMs = 8000): () => void {
  if (typeof document === 'undefined') return () => {};
  const started = Date.now();
  let timer: number | undefined;
  const attempt = () => {
    const el = ids.map((id) => document.getElementById(id)).find(Boolean);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const prev = el.style.outline;
      el.style.outline = '2px solid var(--color-accent)';
      window.setTimeout(() => {
        el.style.outline = prev;
      }, 2500);
      return;
    }
    if (Date.now() - started < timeoutMs) timer = window.setTimeout(attempt, 250);
  };
  attempt();
  return () => window.clearTimeout(timer);
}

// -- lanes, Dispatch and Snooze (v1.22, hq 0023) ------------------------------

export const TABS: { lane: Lane; label: string }[] = [
  { lane: 'act', label: 'For you' },
  { lane: 'delegate', label: 'Dispatch' },
  { lane: 'fyi', label: 'Filed' },
];

/** A lane's count: the server's (uncapped) when present, else the listed rows. */
export function laneCount(w: Pick<Waiting, 'items' | 'counts'> | null, lane: Lane): number {
  if (!w) return 0;
  const n = w.counts[lane];
  return typeof n === 'number' ? n : w.items.filter((i) => laneOf(i) === lane).length;
}

/** The bell's number: what only the operator can do. */
export const bellCount = (w: Pick<Waiting, 'items' | 'counts'> | null) => laneCount(w, 'act');

export interface FiledRow {
  key: string;
  label: string;
  count: number;
  /** A page to open, or the work-order reports drawer (`workorder_read`:
   * only the reports marked read). */
  href?: string;
  opens?: 'workorder' | 'workorder_read';
  /** Listed under the row with their note, no action (the theme recs). */
  notes?: ThemeRec[];
}

/** The Filed tab: counts, each opening where it is filed. Hermes's fyi rows
 * are compliance recs with a fix already in hand (0023 lane rules) and, from
 * v1.23, recs that need the theme, which are listed with their note. */
export function filedRows(w: Pick<Waiting, 'counts' | 'filed'> | null): FiledRow[] {
  if (!w) return [];
  const done = w.counts.workorder_done ?? 0;
  const theme = w.filed?.theme ?? [];
  // v1.34 (hq 0034): local Filed rows, each listed with its line.
  const autoflip = w.filed?.autoflip ?? [];
  const merged = w.filed?.merged ?? [];
  const blocked = w.filed?.blocked ?? [];
  const hermes = Math.max(0, (w.counts.fyi ?? 0) - done - theme.length - autoflip.length - merged.length - blocked.length);
  const rows: FiledRow[] = [];
  if (autoflip.length) rows.push({ key: 'autoflip', label: 'Auto-apply turned on by your standing rule', count: autoflip.length, href: '/commerce#fixes', notes: autoflip });
  if (merged.length) rows.push({ key: 'merged', label: `Branch${merged.length === 1 ? '' : 'es'} merged`, count: merged.length, opens: 'workorder', notes: merged });
  if (blocked.length) rows.push({ key: 'blocked', label: 'Investigations Hermes started that came back blocked', count: blocked.length, opens: 'workorder', notes: blocked });
  if (hermes) rows.push({ key: 'recs', label: 'Compliance recommendations with a fix in hand', count: hermes, href: '/commerce' });
  if (theme.length) rows.push({ key: 'theme', label: 'Recommendations that need the theme', count: theme.length, href: '/commerce', notes: theme });
  if (done) rows.push({ key: 'workorders', label: `Work order${done === 1 ? '' : 's'} done`, count: done, opens: 'workorder' });
  // Reports marked read are in no lane; they still open from here, with Undo
  // (0024 J4, 0034 A2).
  const dismissed = w.counts.workorder_dismissed ?? 0;
  if (dismissed) rows.push({ key: 'dismissed', label: `Work order${dismissed === 1 ? '' : 's'} marked read`, count: dismissed, opens: 'workorder_read' });
  return rows;
}

/** Where "patch ready" goes: the patch's card on the Fixes tab. */
export const patchHref = (patchId: string) => linkFor({ link: { page: '/commerce#fixes', focus: patchId } })!;

export const FIX_NOTE = 'fix requested';
export const DISMISS_NOTE_MAX = 200;

/** The Dispatch button's words, by target and stage. */
export function dispatchLabel(d: Delegate | null | undefined): string | null {
  if (!d) return null;
  if (d.target === 'desk') return 'Ask the Commerce desk';
  return `Dispatch to Claude Code (${d.scope === 'edit' ? 'edit' : 'read-only'})`;
}

/** Which order a row gets (hq 0034 D2): read-only, or an edit on a branch. */
export type DispatchMode = 'investigate' | 'edit';

export interface DispatchChoice {
  /** Absent: the one button a row had before v1.34. */
  mode?: DispatchMode;
  label: string;
  title?: string;
}

export const INVESTIGATE_LABEL = 'Investigate';
export const FIX_BRANCH_LABEL = 'Fix on a branch';
export const BUILD_LABEL = 'Build it';

/** The Dispatch buttons for a delegate row. A Foundry work-order row offers
 * Investigate and, with the edit switch on, Fix on a branch; every other row
 * keeps its one button. A row whose order is still out offers none, and one
 * whose investigation is done only the edit. */
export function dispatchChoices(item: Pick<WaitingItem, 'delegate' | 'workorder'>, editScope: boolean): DispatchChoice[] {
  const d = item.delegate;
  const label = dispatchLabel(d);
  // No delegate, no order (v1.37.11): the router keeps the row with the operator.
  if (!d || !label) return [];
  const state = item.workorder?.state;
  if (state === 'pending' || state === 'running') return [];
  if (d.target !== 'workorder' || d.repo !== 'foundry') return state === 'done' ? [] : [{ label }];
  const edit: DispatchChoice = {
    mode: 'edit',
    label: FIX_BRANCH_LABEL,
    title: 'Claude Code makes the change on a review branch in Foundry; nothing is merged until you click Merge',
  };
  const read: DispatchChoice = { mode: 'investigate', label: INVESTIGATE_LABEL, title: 'Claude Code reads and reports; it changes nothing' };
  return [...(state === 'done' ? [] : [read]), ...(editScope ? [edit] : [])];
}

export const SNOOZE_DAYS = [1, 3, 7, 14, 30] as const;
export const SNOOZE_DEFAULT = 7;

/** The snooze note the bridge takes: "" for the 7-day default, else the days. */
export const snoozeNote = (days: number) => (days === SNOOZE_DEFAULT ? '' : String(days));

export const rowKey = (item: Pick<WaitingItem, 'kind' | 'id'>) => `${item.kind}:${item.id}`;

export interface DispatchResult {
  order_id: string;
  path: string;
  scope: string;
  repo: string;
  /** v1.36.3: the order's `dataRefs`; null when it carries none. */
  data_refs?: string[] | null;
  waits_for_tomorrow: boolean;
  decided: boolean | null;
  decide_error: string | null;
}

/** One click on a work-order row (0023 D2); the server re-reads the row. */
export async function dispatchRow(item: WaitingItem, mode?: DispatchMode): Promise<DispatchResult> {
  const res = await apiFetch('/api/dispatch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: item.kind,
      id: String(item.id),
      source_feed: item.source_feed,
      title: item.title,
      detail: item.detail,
      scope: item.scope,
      delegate: item.delegate,
      link: item.link,
      ...(mode ? { mode } : {}),
    }),
  });
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
  return res.json();
}

/** Build it (hq 0034 D2): an edit order from a rec's finished read-only
 * report; the server reads the report and carries its summary. */
export async function buildOrder(reportId: string): Promise<DispatchResult> {
  const res = await apiFetch('/api/dispatch/build', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ report_id: reportId }),
  });
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
  return res.json();
}

export type MergeAction = 'merge' | 'discard';

/** Merge or Discard an edit order's branch (hq 0034 D2). The click is a file
 * the dispatcher acts on within a minute; a repeat click asks again. */
export async function requestMerge(id: string, action: MergeAction): Promise<void> {
  const res = await apiFetch(`/api/workorders/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
}

/** Snooze one rec. A 400 from the bridge is shown, never retried. */
export async function snoozeRec(id: string | number, days: number): Promise<void> {
  const res = await apiFetch(`/api/commerce/recommendations/${encodeURIComponent(String(id))}/snoozed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: snoozeNote(days) }),
  });
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
}

/** Fix it (0024 J1): the existing `accepted` decision, noted "fix requested";
 * the catalog fixer's next run proposes the patch. */
export async function fixRec(id: string | number): Promise<void> {
  const res = await apiFetch(`/api/commerce/recommendations/${encodeURIComponent(String(id))}/accepted`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: FIX_NOTE }),
  });
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
}

/** The work-order mark (hq 0034 A2 wording): it hides a report the operator
 * has read and dismisses no compliance finding. */
export const MARK_READ_LABEL = 'Mark read';
/** The reports drawer's two lists: every report of the last 7 days, or only
 * the ones marked read (the Filed row; each has Undo). Any other value is one
 * report's id. */
export const ALL_REPORTS = '*';
export const READ_REPORTS = 'read';
export const isReportList = (open: string) => open === ALL_REPORTS || open === READ_REPORTS;
export const MARK_READ_TITLE = 'Hides this report from For you. It does not dismiss any compliance finding.';

/** Mark read (0024 J4, the route is still `dismiss`): the operator has read
 * the report. Not a decision. */
export async function dismissOrder(id: string, note: string): Promise<void> {
  const res = await apiFetch(`/api/workorders/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: note.replace(/\s+/g, ' ').trim().slice(0, DISMISS_NOTE_MAX) }),
  });
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
}

/** Undo a mark (hq 0034 A2): the report is back in Waiting on you. */
export async function undismissOrder(id: string): Promise<void> {
  const res = await apiFetch(`/api/workorders/${encodeURIComponent(id)}/dismiss`, { method: 'DELETE' });
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
}

/** What a row says after its action: the order id, or the error. */
export type RowStatus =
  | { kind: 'busy' }
  | { kind: 'dispatched'; orderId: string; waits: boolean; decided: boolean | null; decideError: string | null }
  | { kind: 'snoozed'; days: number }
  | { kind: 'fixed' }
  | { kind: 'dismissed' }
  | { kind: 'requested'; action: MergeAction }
  | { kind: 'error'; message: string };

export function rowStatusText(s: RowStatus): string {
  switch (s.kind) {
    case 'busy':
      return 'Working…';
    case 'dispatched': {
      const parts = [`Dispatched as ${s.orderId}`];
      if (s.waits) parts.push("today's dispatch cap is reached, so it runs tomorrow");
      if (s.decided === false) parts.push(`the rec wasn't marked accepted (${s.decideError ?? 'bridge error'})`);
      else if (s.decided) parts.push('it leaves this list within 2 minutes');
      return parts.join('; ');
    }
    case 'snoozed':
      return `Snoozed for ${s.days} day${s.days === 1 ? '' : 's'}; it leaves this list within 2 minutes`;
    case 'fixed':
      return 'Fix requested; the patch shows in Fixes after the fixer’s next run';
    case 'dismissed':
      return 'Marked read; the report still opens from Filed, where Undo brings it back';
    case 'requested':
      return s.action === 'merge'
        ? 'Merge requested; the dispatcher merges it into Foundry’s main within a minute, or says why not'
        : 'Discard requested; the dispatcher drops the branch within a minute';
    case 'error':
      return s.message;
  }
}

// -- work-order reports (O4) --------------------------------------------------

export interface WorkOrderReport {
  id: string;
  status: 'done' | 'failed' | 'blocked' | 'rejected' | (string & {});
  repo: string | null;
  scope: string | null;
  branch: string | null;
  costUsd: number | null;
  finishedAt: string;
  reason: string | null;
  needsHuman: string | null;
  summary: string | null;
  /** 0024 J4: set once the operator dismissed the row. */
  dismissedAt?: string | null;
  dismissNote?: string | null;
  /** v1.34 (hq 0034): who issued the order. */
  issuedBy?: string | null;
  /** An edit order with a commit: waiting on the operator, then settled. */
  review?: 'review' | 'merged' | 'discarded' | null;
  commit?: string | null;
  /** The order's goal, first line. */
  goal?: string | null;
  /** `patch` only on a report read by id. */
  diff?: { stat: string; patch?: string } | null;
  merge?: { result: 'merged' | 'refused' | 'discarded' | (string & {}); at?: string | null; reason?: string | null; commit?: string | null } | null;
  mergeRequested?: MergeAction | null;
  /** On a report read by id: Build it applies (a rec's finished read-only
   * Foundry investigation, the edit switch on, no edit order yet). */
  buildable?: boolean;
  /** v1.35 (hq 0034 A2): the compliance findings a finding order names
   * (`planRef` `approvals:finding:<id>`); null for any other order. */
  findings?: string[] | null;
}

export async function fetchReports(): Promise<WorkOrderReport[]> {
  const res = await apiFetch('/api/workorders/reports');
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
  return (await res.json()).reports ?? [];
}

/** One report by id at any age (hq 0027 D6 A1); none when it is gone (404). */
export async function fetchReport(id: string): Promise<WorkOrderReport[]> {
  const res = await apiFetch(`/api/workorders/reports/${encodeURIComponent(id)}`);
  if (res.status === 404) return [];
  if (!res.ok) throw new WaitingError(res.status, await detail(res, `Failed: ${res.status}`));
  return [await res.json()];
}
