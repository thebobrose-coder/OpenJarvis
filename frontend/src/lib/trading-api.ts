/**
 * Trading view data: the x402 paper trader's own status export and nightly
 * report, published by Hermes as `trading_status` and `trading_day` and
 * proxied read-only by /api/trading (hq/decisions/0014, contract v1.6
 * "Trading"). The view shows and never acts: there is no write here, and
 * none may be added. Money is strings, as everywhere in the trader.
 */
import type { FeedMeta } from './commerce-api';
import type { SpeechBlock } from './voice-api';
import { apiFetch } from './api';
import { fetchFeed } from './http';

export type HaltState = 'NORMAL' | 'DEGRADED' | 'KILL' | (string & {});

export interface Position {
  product: string;
  /** "LONG" or "SHORT" (v1.23.4); a short's stop sits above its mark. */
  side: string;
  size: string | number;
  entry: string;
  /** Contract v1.7.2: the last print the trader holds (null when it has none),
   * and that print's own time; older files carry neither key. */
  mark?: string | null;
  mark_at?: string | null;
  stop?: string | null;
  held_days?: number | null;
}

/** As `status.json` lists them (`schemas/Status.json`: id, product, side,
 * type, size, limit, status, submitted_at). The nightly report's
 * `open_orders_now` names (client_order_id, product_id, base_size,
 * limit_price) are accepted as fallbacks. */
export interface OpenOrder {
  id?: string;
  client_order_id?: string;
  product?: string;
  product_id?: string;
  side: string;
  type?: string;
  size?: string | number;
  base_size?: string;
  limit?: string | null;
  limit_price?: string | null;
  status?: string;
  submitted_at?: string | null;
}

export const orderId = (o: OpenOrder) => o.id ?? o.client_order_id ?? null;
export const orderProduct = (o: OpenOrder) => o.product ?? o.product_id ?? '—';
export const orderSize = (o: OpenOrder) => (o.size != null ? String(o.size) : o.base_size ?? '—');
export const orderLimit = (o: OpenOrder) => o.limit ?? o.limit_price ?? null;

export interface TickToday {
  time: string;
  kind: string;
  done: boolean;
  at?: string | null;
}

export interface SleeveTicks {
  /** Equities: the fixed times of the day, done or due. */
  today?: TickToday[];
  next_due?: string | null;
  /** Crypto: the polling interval and the entry window. */
  interval_s?: number;
  entry_window?: string;
  entry_done?: string | null;
}

export interface TradeEvent {
  ts: string;
  type: string;
  summary?: string;
}

export interface Alert {
  ts: string;
  source?: string;
  message: string;
}

/** One underlying's leg of a futures roll (v1.23.4): the contract left and
 * the one entered (`to` null when there is no next one). */
export interface RollLeg {
  from: string;
  to: string | null;
  state: 'exiting' | 'entering' | 'done' | 'refused' | 'skipped' | (string & {});
  /** The trader's own text for a refused or skipped leg. */
  reason?: string | null;
}

/** The latest futures roll, manual or automatic, as the box ran it. */
export interface Roll {
  id?: string;
  source: 'manual' | 'auto' | (string & {});
  requested_at: string;
  state: 'pending' | 'exiting' | 'entering' | 'done' | 'refused' | (string & {});
  legs?: RollLeg[];
}

export interface Sleeve {
  halt_state: HaltState;
  day?: { date?: string; start_equity?: string; entries_halted?: boolean; paused?: string[] };
  equity: string;
  cash: string;
  realized_equity: string;
  hwm: string;
  realized_hwm?: string;
  drawdown_pct: string;
  positions?: Position[];
  open_orders?: OpenOrder[];
  ticks?: SleeveTicks;
  last_tick?: { at?: string | null; kind?: string; submitted?: number; duration_s?: number } | null;
  /** The last 20 non-TICK events. */
  recent_events?: TradeEvent[];
  /** Futures only: the latest roll, or null when there has been none. */
  roll?: Roll | null;
}

export interface TradingStatus extends FeedMeta {
  /** The spoken trading summary, when Hermes includes one (contract v1.1
   * speech blocks; the Listen lineup and the panel's speaker use it). */
  speech?: SpeechBlock[];
  schema?: number;
  /** The trader's own clock: when it wrote the export. */
  written_at?: string;
  mode?: string;
  app?: { installed_commit?: string | null; run_from?: string | null };
  kill?: {
    local_file: boolean | null;
    aws_flag: boolean | null | 'unknown';
    aws_checked_at?: string | null;
    last_cause?: string | null;
    cleared_at?: string | null;
  };
  heartbeat?: { last_sent_at?: string | null; last_ok?: boolean | null; alarm?: string | null };
  x402?: {
    day?: string;
    payments: number;
    total_usdc: string;
    daily_cap_usdc: string;
    entry_pool_usdc?: string;
    exit_reserve_usdc?: string;
    under_cap?: boolean;
    /** v1.37.8 (x402 spec v1.43): the data wallet, read once per ET date, so
     * a figure a day old is normal. All four are null before the first good
     * read; an older trader has none of the keys. */
    balance_usdc?: string | null;
    balance_checked_at?: string | null;
    /** Null when the last seven days spent nothing. */
    days_left?: string | null;
    low_balance?: boolean | null;
    /** Set while the last read failed: the figures above are the last good ones. */
    balance_read_failed_at?: string | null;
  };
  /** Absent when Hermes could not read the export (then `stale` is true). */
  sleeves?: Record<string, Sleeve>;
  alerts_24h?: Alert[];
  nightly?: { last_report?: string | null; next_run?: string | null; last_backup_copy?: string | null };
  /** Set by Hermes when `written_at` was over 15 minutes old at publish time. */
  stale_reason?: string;
}

/** One day of the equity curve, as `trading_day.curve` lists it. */
export interface DayPoint {
  date: string;
  sleeves: Record<string, { equity?: string | null; realized_equity?: string | null }>;
}

/** The nightly report (`src/report.js`): the G2 block first, then per sleeve. */
export interface TradingDay extends FeedMeta {
  date: string;
  mode?: string;
  g2?: { reconcile_diffs?: number; alerts?: number; x402_under_cap?: boolean; x402_total_usdc?: string; ok?: boolean };
  sleeves?: Record<
    string,
    {
      paper?: { starting_cash?: string; cash?: string; realized_equity?: string; realized_pnl_total?: string };
      equity?: string | null;
      realized_pnl_day?: string;
    }
  >;
  /** The last 90 days, one point per day per sleeve, when Hermes includes
   * them (the bridge serves only the latest row, so history travels inside
   * the document). Without it the curve has the latest day only. */
  curve?: DayPoint[];
}

export interface TradingConfig {
  page_url_set: boolean;
  page_url: string | null;
}

export type TradingFeedName = 'trading_status' | 'trading_day';

export const STALE_AFTER_S = 15 * 60;
export const DRAWDOWN_LIMIT_PCT = 8;
export const SLEEVE_ORDER = ['equities', 'crypto', 'futures'];
export const CURVE_DAYS = 90;

export const SLEEVE_LABEL: Record<string, string> = { equities: 'Equities', crypto: 'Crypto', futures: 'Futures' };
/** "Equities"; an unknown sleeve by its own name, capitalised. */
export const sleeveLabel = (name: string) => SLEEVE_LABEL[name] ?? name.charAt(0).toUpperCase() + name.slice(1);

/** The sleeve cards' width: one fills the row, three share it, two or four
 * (and more) go two by two, so no row is ever left with one orphan card. */
export function sleeveSize(count: number): 'full' | 'half' | 'trio' {
  return count <= 1 ? 'full' : count === 3 ? 'trio' : 'half';
}

/** Sleeves in the fixed order, then any others by name. */
export function sleeveNames(status: Pick<TradingStatus, 'sleeves'> | null | undefined): string[] {
  const names = Object.keys(status?.sleeves ?? {});
  return [...SLEEVE_ORDER.filter((n) => names.includes(n)), ...names.filter((n) => !SLEEVE_ORDER.includes(n)).sort()];
}

/** A money string as a number, or null when it isn't one. */
export function money(s: string | number | null | undefined): number | null {
  if (s == null || s === '') return null;
  const n = typeof s === 'number' ? s : Number(s);
  return Number.isFinite(n) ? n : null;
}

export const OVER_CAP = 'Over the daily cap: the trader stops paying for data until tomorrow.';

/** The spend meter's tone, shared by the Trading page and the Dashboard
 * summary: error over the cap, warning from 80 % of it, accent otherwise. */
export function spendTone(x: TradingStatus['x402']): 'accent' | 'warning' | 'error' {
  if (x?.under_cap === false) return 'error';
  // Integer micro-USDC (the trader's six places), so exactly 80 % is 80 %.
  const total = money(x?.total_usdc);
  const cap = money(x?.daily_cap_usdc);
  if (total == null || cap == null || cap <= 0) return 'accent';
  return Math.round(total * 1e6) * 5 >= Math.round(cap * 1e6) * 4 ? 'warning' : 'accent';
}

export const LOW_BALANCE = 'Low balance: add USDC to the data wallet.';

/** The data wallet as the card shows it, or null when there is nothing to
 * show: before the first good read, or a trader that doesn't export it. */
export interface WalletRead {
  /** The last good balance; null when a read failed before any succeeded. */
  balance: number | null;
  daysLeft: number | null;
  checkedAt: string | null;
  low: boolean;
  /** The last read failed: the figures are the last good ones. */
  failedAt: string | null;
}

export function walletRead(x: TradingStatus['x402']): WalletRead | null {
  if (!x) return null;
  const balance = money(x.balance_usdc);
  const failedAt = x.balance_read_failed_at || null;
  if (balance == null && !failedAt) return null;
  return {
    balance,
    daysLeft: balance == null ? null : money(x.days_left),
    checkedAt: x.balance_checked_at || null,
    low: balance != null && x.low_balance === true,
    failedAt,
  };
}

/** "about 29 days left"; one decimal under ten days; null when unknown. */
export function daysLeftWords(days: number | null): string | null {
  if (days == null) return null;
  const n = days >= 10 ? String(Math.floor(days)) : String(Math.floor(days * 10) / 10);
  return `about ${n} day${n === '1' ? '' : 's'} left`;
}

/** "10,000.00"; "—" when missing. */
export function fmtMoney(s: string | number | null | undefined, digits = 2): string {
  const n = money(s);
  if (n == null) return '—';
  return n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** USDC to six places as the trader writes it, trimmed to what matters. */
export function fmtUsdc(s: string | number | null | undefined): string {
  const n = money(s);
  if (n == null) return '—';
  if (n === 0) return '0';
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}

const secondsSince = (iso: string | null | undefined, nowMs: number): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : Math.max(0, Math.round((nowMs - t) / 1000));
};

/** Whether the status is stale and why: Hermes's own flag (the trader's
 * `written_at` was over 15 minutes old when published), the route's age
 * past 15 minutes (the bridge unreachable), or the trader's clock itself
 * past 15 minutes as seen from here. */
export function staleness(status: TradingStatus | null | undefined, nowMs = Date.now()): { stale: boolean; reason: string | null } {
  if (!status) return { stale: false, reason: null };
  if (status.stale && status.stale_reason) return { stale: true, reason: status.stale_reason };
  const written = secondsSince(status.written_at, nowMs);
  if (written != null && written > STALE_AFTER_S) {
    return { stale: true, reason: `the trader last wrote its status ${Math.floor(written / 60)} minutes ago` };
  }
  if (status.age_seconds > STALE_AFTER_S) {
    return { stale: true, reason: `no fresh status for ${Math.floor(status.age_seconds / 60)} minutes` };
  }
  if (status.stale) return { stale: true, reason: 'Hermes marked the status stale' };
  return { stale: false, reason: null };
}

export type Tone = 'neutral' | 'accent' | 'warning' | 'error' | 'success' | 'muted';

export function haltTone(state: HaltState | null | undefined): Tone {
  switch (state) {
    case 'NORMAL':
      return 'success';
    case 'DEGRADED':
      return 'warning';
    case 'KILL':
      return 'error';
    default:
      return 'neutral';
  }
}

const STAMP = /\((\d{4}-\d{2}-\d{2}T[\d:.]+Z)\)\s*$/;

/** When a sleeve went to KILL: its latest KILL event, else the time the
 * trader wrote into `kill.last_cause` ("max_drawdown … (2026-…Z)"). */
export function killWhen(status: TradingStatus, sleeve: string): string | null {
  const ev = [...(status.sleeves?.[sleeve]?.recent_events ?? [])].reverse().find((e) => e.type === 'KILL');
  if (ev?.ts) return ev.ts;
  const m = STAMP.exec(status.kill?.last_cause ?? '');
  return m ? m[1] : null;
}

/** The cause without its trailing timestamp. */
export function killCause(status: TradingStatus): string | null {
  const cause = status.kill?.last_cause?.replace(STAMP, '').trim();
  return cause || null;
}

/** The drawdown as a number of percent (the trader writes "3.2" for 3.2%). */
export function drawdownPct(sleeve: Pick<Sleeve, 'drawdown_pct'>): number | null {
  return money(sleeve.drawdown_pct);
}

export interface CurveRow {
  date: string;
  /** `<sleeve>` is the mark-to-market equity, `<sleeve>_realized` the realized one. */
  [series: string]: number | string | null;
}

/** The equity curve's rows, oldest first, at most 90 days. `curve` when
 * Hermes includes it; else the one day the latest report describes. */
export function curveRows(day: TradingDay | null | undefined): CurveRow[] {
  if (!day) return [];
  const points: DayPoint[] = Array.isArray(day.curve) && day.curve.length
    ? day.curve
    : [
        {
          date: day.date,
          sleeves: Object.fromEntries(
            Object.entries(day.sleeves ?? {}).map(([name, s]) => [name, { equity: s.equity ?? null, realized_equity: s.paper?.realized_equity ?? null }]),
          ),
        },
      ];
  return [...points]
    .filter((p) => p && typeof p.date === 'string')
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-CURVE_DAYS)
    .map((p) => {
      const row: CurveRow = { date: p.date };
      for (const [name, s] of Object.entries(p.sleeves ?? {})) {
        row[name] = money(s.equity);
        row[`${name}_realized`] = money(s.realized_equity);
      }
      return row;
    });
}

/** Sleeves that appear in the curve, in the fixed order. */
export function curveSleeves(rows: CurveRow[]): string[] {
  const names = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) if (k !== 'date' && !k.endsWith('_realized')) names.add(k);
  return sleeveNames({ sleeves: Object.fromEntries([...names].map((n) => [n, {} as Sleeve])) });
}

/** The latest alert and the last 20 non-TICK events across sleeves, newest first. */
export function recentEvents(status: TradingStatus): (TradeEvent & { sleeve: string })[] {
  const out: (TradeEvent & { sleeve: string })[] = [];
  for (const name of sleeveNames(status)) {
    for (const e of status.sleeves?.[name]?.recent_events ?? []) if (e.type !== 'TICK') out.push({ ...e, sleeve: name });
  }
  return out.sort((a, b) => (b.ts ?? '').localeCompare(a.ts ?? '')).slice(0, 20);
}

export async function fetchTradingFeed<T extends TradingStatus | TradingDay>(feed: TradingFeedName): Promise<T | null> {
  return fetchFeed<T>('trading', feed);
}

export async function fetchTradingConfig(): Promise<TradingConfig> {
  const res = await apiFetch('/api/trading/config');
  if (!res.ok) return { page_url_set: false, page_url: null };
  const body = (await res.json()) as Partial<TradingConfig>;
  const url = typeof body.page_url === 'string' && /^https:\/\//i.test(body.page_url) ? body.page_url : null;
  return { page_url_set: url != null, page_url: url };
}

// ---------------------------------------------------------------------------
// Reading aids (2026-10-22): sleeve colours, today's P&L, distance to stop,
// the curve as % from start, tidy events, and one time zone (local).
// Pure, display-only: none of them acts.
// ---------------------------------------------------------------------------

/** Each sleeve's colour across the page (card, header, curve, events): the
 * dataviz series slots, assigned by name, never by position in a list. */
export const SLEEVE_COLOR: Record<string, string> = {
  equities: 'var(--viz-series-1)',
  crypto: 'var(--viz-series-2)',
  futures: 'var(--viz-series-3)',
};
export const sleeveColor = (name: string) => SLEEVE_COLOR[name] ?? 'var(--color-text-tertiary)';

/** Today's change: equity against the day's start equity. */
export function dayChange(sleeve: Pick<Sleeve, 'equity' | 'day'>): { abs: number; pct: number } | null {
  const now = money(sleeve.equity);
  const start = money(sleeve.day?.start_equity);
  if (now == null || start == null || start === 0) return null;
  return { abs: now - start, pct: ((now - start) / start) * 100 };
}

/** "+16.70", "−16.70" (a true minus), "0.00". */
export function signedMoney(n: number, digits = 2): string {
  const s = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return Math.round(Math.abs(n) * 10 ** digits) === 0 ? s : `${n > 0 ? '+' : '−'}${s}`;
}

/** "+1.25%", "−0.17%". */
export function signedPct(n: number, digits = 2): string {
  return `${signedMoney(n, digits)}%`;
}

export const STOP_NEAR_PCT = 2;

/** How far the mark is from the stop, in % of the mark: room left before the
 * stop for a long (mark above stop) or a short (mark below). Negative means
 * the mark is through the stop. Null without a mark or a stop. */
export function stopDistancePct(p: Pick<Position, 'side' | 'mark' | 'stop'>): number | null {
  const mark = money(p.mark);
  const stop = money(p.stop);
  if (mark == null || stop == null || mark === 0) return null;
  const short = /^(short|sell)$/i.test(String(p.side));
  return ((short ? stop - mark : mark - stop) / mark) * 100;
}

/** A position's open gain or loss in % of its entry, from the last mark: up
 * when a long's mark is above its entry or a short's below. Null without a
 * mark or an entry. */
export function positionPnlPct(p: Pick<Position, 'side' | 'entry' | 'mark'>): number | null {
  const entry = money(p.entry);
  const mark = money(p.mark);
  if (entry == null || mark == null || entry === 0) return null;
  const short = /^(short|sell)$/i.test(String(p.side));
  return ((short ? entry - mark : mark - entry) / entry) * 100;
}

/** A roll's or a leg's state as a tone: in flight is info, refused a
 * warning (a refused second leg leaves the underlying flat), done and
 * skipped muted. */
export function rollTone(state: string): Tone {
  switch (state) {
    case 'pending':
    case 'exiting':
    case 'entering':
      return 'accent';
    case 'refused':
      return 'warning';
    default:
      return 'muted';
  }
}

/** A done roll older than this (by `requested_at`) folds to one muted line. */
export const ROLL_FOLD_DAYS = 7;

export function rollFolded(roll: Roll, nowMs: number): boolean {
  const t = Date.parse(roll.requested_at);
  return roll.state === 'done' && !Number.isNaN(t) && nowMs - t > ROLL_FOLD_DAYS * 86_400_000;
}

export function stopTone(pct: number | null): 'error' | 'warning' | null {
  if (pct == null) return null;
  return pct <= 0 ? 'error' : pct < STOP_NEAR_PCT ? 'warning' : null;
}

/** The curve as % from each series' own first point (a sleeve that started
 * later starts at 0 % on its first night). */
export function pctRows(rows: CurveRow[]): CurveRow[] {
  const base: Record<string, number> = {};
  return rows.map((r) => {
    const out: CurveRow = { date: r.date };
    for (const [k, v] of Object.entries(r)) {
      if (k === 'date') continue;
      if (typeof v !== 'number') {
        out[k] = null;
        continue;
      }
      if (base[k] == null && v !== 0) base[k] = v;
      out[k] = base[k] == null ? null : (v / base[k] - 1) * 100;
    }
    return out;
  });
}

export type TidyEvent = TradeEvent & { sleeve: string; reason?: string; /** Back-to-back repeats folded in, and the earliest one's time. */ repeat?: number; first_ts?: string };

const SIGNAL_PAIR_MS = 5 * 60 * 1000;

/**
 * The Events list without its repeats, newest first, at most 20:
 * - a SIGNAL is folded into the PROPOSAL it led to (same sleeve, within five
 *   minutes) as its `reason`; a SIGNAL without one stays;
 * - an ALERT that is also in the last 24 hours' alerts (same second, same
 *   text) is left to the Alerts panel;
 * - the same event back to back (a scheduler failing every five minutes) is
 *   one row with its count and the first time;
 * - `sleeve` keeps one sleeve's events.
 */
export function tidyEvents(status: TradingStatus, sleeve?: string | null): TidyEvent[] {
  const alerts = new Set(
    (status.alerts_24h ?? []).map((a) => `${(a.ts ?? '').slice(0, 19)}|${[a.source, a.message].filter(Boolean).join(': ')}`.toLowerCase()),
  );
  const out: TidyEvent[] = [];
  for (const name of sleeveNames(status)) {
    if (sleeve && name !== sleeve) continue;
    const evs = (status.sleeves?.[name]?.recent_events ?? []).filter((e) => e.type !== 'TICK');
    const signals = evs.filter((e) => e.type === 'SIGNAL');
    const used = new Set<TradeEvent>();
    for (const e of evs) {
      if (e.type === 'SIGNAL') continue;
      if (e.type === 'ALERT' && alerts.has(`${(e.ts ?? '').slice(0, 19)}|${(e.summary ?? '').trim()}`.toLowerCase())) continue;
      const item: TidyEvent = { ...e, sleeve: name };
      if (e.type === 'PROPOSAL') {
        const t = Date.parse(e.ts);
        const sig = signals.find((s) => !used.has(s) && Math.abs(Date.parse(s.ts) - t) <= SIGNAL_PAIR_MS);
        if (sig) {
          used.add(sig);
          if (sig.summary) item.reason = sig.summary;
        }
      }
      out.push(item);
    }
    for (const s of signals) if (!used.has(s)) out.push({ ...s, sleeve: name });
  }
  out.sort((a, b) => (b.ts ?? '').localeCompare(a.ts ?? ''));
  const folded: TidyEvent[] = [];
  for (const e of out) {
    const prev = folded[folded.length - 1];
    if (prev && !prev.reason && !e.reason && prev.sleeve === e.sleeve && prev.type === e.type && (prev.summary ?? '') === (e.summary ?? '')) {
      prev.repeat = (prev.repeat ?? 1) + 1;
      prev.first_ts = e.ts;
    } else {
      folded.push({ ...e });
    }
  }
  return folded.slice(0, 20);
}

// -- one time zone: the desktop's local time -----------------------------------

/** "2:45 PM", local. */
export function localTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** "in 2 h 10 min", "in 5 min", "now", "12 min overdue". */
export function untilLabel(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const min = Math.round((t - nowMs) / 60000);
  if (min === 0) return 'now';
  const span = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);
  return min > 0 ? `in ${span(min)}` : `${span(-min)} overdue`;
}

/** A UTC window the trader writes ("00:01-00:16Z") in local time on the
 * given day ("7:01 PM–7:16 PM"); null when it isn't one. */
export function utcWindowLocal(window: string | null | undefined, nowMs: number): string | null {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})Z$/.exec(window ?? '');
  if (!m) return null;
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const at = (h: string, mm: string) => localTime(`${day}T${h}:${mm}:00Z`);
  return `${at(m[1], m[2])}–${at(m[3], m[4])}`;
}

const ISO_STAMP = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z\b/g;

/** ISO UTC stamps inside the trader's own text, as local date and time.
 * The feed can carry a null text (an alert with no message): it reads as ''. */
export function localizeStamps(text: string | null | undefined): string {
  return (text ?? '').replace(ISO_STAMP, (s) => {
    const d = new Date(s);
    return Number.isNaN(d.getTime())
      ? s
      : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  });
}

/** The top row (kill switch, x402 spend, nightly) folds to one line only when
 * all of it is fine: both kill indicators clear, spend under 80 % of the cap,
 * the data wallet neither low nor unread, a nightly report and an off-VHD
 * copy on record. */
export function topRowGreen(status: TradingStatus | null | undefined): boolean {
  if (!status) return false;
  const k = status.kill;
  if (!k || k.local_file !== false || k.aws_flag !== false) return false;
  if (!status.x402 || status.x402.under_cap === false || spendTone(status.x402) !== 'accent') return false;
  const w = walletRead(status.x402);
  if (w && (w.low || w.failedAt)) return false;
  const n = status.nightly;
  return !!(n?.last_report && n.last_backup_copy);
}
