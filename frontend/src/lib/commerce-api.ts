/**
 * Commerce page data: Hermes's ecom-seo feeds, proxied by /api/commerce
 * (hq/contracts/openjarvis-hermes.md v0.6 / v0.6.1 §2). Everything shown on
 * the page comes from these feeds at runtime; no store data lives in code.
 */
import type { SpeechBlock } from './voice-api';
import { apiFetch } from './api';
import { failure, fetchFeed } from './http';
import type { StaleInputs } from './stale-inputs';

/** Freshness metadata the proxy adds to every feed document. */
export interface FeedMeta {
  generated_at: string;
  age_seconds: number;
  /** True when the bridge is down and this is the last good copy. */
  stale: boolean;
}

export interface StoreRef {
  slug: string;
  display_name: string;
}

// -- ecom_daily ---------------------------------------------------------------

export interface SalesWindow {
  orders: number;
  revenue: number;
  units: number;
}

export interface Ga4Campaign {
  sessionGoogleAdsCampaignName?: string;
  advertiserAdCost?: number;
  advertiserAdClicks?: number;
  advertiserAdImpressions?: number;
  sessions?: number;
  ecommercePurchases?: number;
  purchaseRevenue?: number;
}

export interface Ga4 {
  connected: boolean;
  reason?: string;
  sessions_28?: number;
  purchases_28?: number;
  revenue_28?: number;
  ads?: {
    cost_28?: number;
    clicks_28?: number;
    impressions_28?: number;
    revenue_28?: number;
    roas_28?: number | null;
    campaigns?: Ga4Campaign[];
    top_queries?: Record<string, string | number>[];
  };
}

export interface DailyStore extends StoreRef {
  sales?: {
    currency: string | null;
    yesterday: SalesWindow;
    last_7: SalesWindow;
    prior_7: SalesWindow;
    last_28: SalesWindow;
  };
  catalog?: {
    active: number;
    in_stock: number;
    out_of_stock: number;
    no_custom_seo_meta: number;
    missing_barcode: number;
  };
  ga4?: Ga4;
  alerts?: { kind: string; title: string; admin_url?: string }[];
}

export interface EcomDaily extends FeedMeta {
  run_at: string;
  stores: DailyStore[];
  failed?: { slug: string; error: string }[];
}

// -- ecom_products ------------------------------------------------------------

export type ProductFlag =
  | 'ad_policy_excluded'
  | 'open_compliance_finding'
  | 'demand_but_out_of_stock'
  | 'no_visibility_yet'
  | 'no_custom_seo_meta'
  | 'not_on_online_store';

export interface Product {
  id: string;
  title: string;
  price: number;
  inventory: number;
  in_stock: boolean;
  url?: string;
  admin_url?: string;
  score: number;
  ad_policy: string | null;
  search?: { impressions?: number; clicks?: number; position?: number };
  traffic?: { sessions?: number; paid_sessions?: number; purchases?: number; revenue?: number };
  item?: { views?: number; add_to_cart?: number; purchased?: number; revenue?: number };
  flags: ProductFlag[];
}

export interface EcomProducts extends FeedMeta {
  run_at: string;
  stores: (StoreRef & { products: Product[] })[];
}

// -- ecom_seo_health ----------------------------------------------------------

export interface SeoIssue {
  severity: 'error' | 'warn' | 'info';
  code: string;
  detail?: string;
}

export interface SeoPage {
  url: string;
  kind: 'content' | 'product';
  status: number;
  issues: SeoIssue[];
  index?: { verdict?: string; coverage?: string };
}

export interface SeoStore extends StoreRef {
  site: {
    robots_txt: number;
    robots_has_sitemap: boolean;
    www_redirects_to_apex: boolean;
    missing_page_status: number;
  };
  pages_checked: number;
  issue_counts: Record<string, number>;
  index_summary: Record<string, number>;
  pages: SeoPage[];
  /** v1.28.2/v1.28.3: first written by the 2026-11-08 audit. */
  product_crawl?: SeoCrawl;
  /** v1.30: the store's Admin collections, beside `product_crawl`. */
  collections?: SeoCollections;
}

/** A host the audit gave up on for the run (v1.28.3). */
export interface SeoGaveUp {
  host: string;
  attempted?: number;
  refused?: number;
  rule?: 'share' | 'in_a_row' | string;
}

/** How much of a store the audit read (§4.3). */
export interface SeoCrawl {
  read: number;
  total: number;
  partial?: boolean;
  gave_up?: SeoGaveUp[];
}

/** v1.30: the collections block. `complete` is Hermes's own verdict when present. */
export interface SeoCollections extends SeoCrawl {
  complete?: boolean;
  issue_counts?: Record<string, number>;
  error?: string;
  items?: { id: string; handle: string; title: string; url: string; codes?: string[] }[];
}

/** The read floor of the complete-crawl rule (`seo_codes.crawl_complete`). */
export const CRAWL_FLOOR = 0.9;

/** The complete-crawl rule: at least 90 % read, and never while `partial`.
 * A block with its own `complete` keeps Hermes's verdict. */
export function crawlComplete(c: SeoCrawl & { complete?: boolean }): boolean {
  if (typeof c.complete === 'boolean') return c.complete;
  if (c.partial) return false;
  if (!c.total) return true;
  return c.read / c.total >= CRAWL_FLOOR;
}

export interface EcomSeoHealth extends FeedMeta {
  run_at: string;
  stores: SeoStore[];
}

// -- recommendations (briefing + ledger) --------------------------------------

export type RecCategory =
  | 'spend'
  | 'content'
  | 'seo_technical'
  | 'seo_page'
  | 'merchandising'
  | 'tracking'
  | 'compliance';

export type Decision = 'accepted' | 'rejected' | 'done';
export type RecStatus = 'open' | Decision | 'expired';

export interface Recommendation {
  id: string;
  store: string;
  category: RecCategory;
  priority: 1 | 2 | 3;
  title: string;
  target?: { type?: string; ref?: string; url?: string | null };
  action?: string;
  rationale?: string;
  expected_impact?: string;
  confidence?: string;
  effort?: string;
  owner?: string;
  spend?: { daily_budget_usd: number; change: string } | null;
  /** v1.23 (hq 0024 D3): set on a rec filed as needing the theme. */
  note?: string;
}

/** v1.28 (hq 0027): where Hermes's rec-router sent an accepted rec. */
export interface RecRoute {
  route: 'fixes' | 'findings' | 'workorder' | 'operator' | (string & {});
  /** A code-written sentence; "plan ready: <gist>" on a read-only report. */
  reason: string;
  /** A patch id or fixer class (fixes), an order id (workorder, plan ready), or null. */
  ref: string | null;
  closed_at: string | null;
}

export interface LedgerItem {
  id: string;
  created_at: string;
  store: string;
  category: RecCategory;
  priority: 1 | 2 | 3;
  title: string;
  detail: Recommendation;
  status: RecStatus;
  decided_at: string | null;
  note: string | null;
  /** v1.23: the newest patch addressing the rec ("patch ready"). */
  fix_patch_id?: string | null;
  /** v1.28: on accepted recs and on recs the router closed; absent until routed. */
  route?: RecRoute;
  /** v1.31.7: the rec targets the store's focus line; absent means false. */
  focus_line?: boolean;
  /** v1.32.5, open recs: the pages behind the audit counts the rec rests on,
   *  as Hermes wrote them; null when it rests on none. Dispatch appends it to
   *  the order's context server-side; the page doesn't render it. */
  audit_pages?: string | null;
}

export interface EcomRecommendations extends FeedMeta {
  run_at: string;
  counts: Record<RecStatus, number>;
  acceptance_rate: number | null;
  open: LedgerItem[];
  recent_decided: LedgerItem[];
}

export type BriefingFocus = 'products' | 'growth' | 'technical';

export interface BriefingSection {
  focus: BriefingFocus;
  run_at: string;
  model?: string;
  headline?: string;
  model_error?: string;
  stores?: {
    slug: string;
    summary: string;
    top_targets?: { product_id: string; title: string; why: string; suggested_action: string }[];
  }[];
  recommendations?: Recommendation[];
  data_gaps?: string[];
}

export interface EcomBriefing extends FeedMeta {
  /** Spoken script(s) for the voice worker (contract v1.1). */
  speech?: SpeechBlock[];

  run_at: string;
  doc_version?: number;
  headline?: string;
  sections?: Partial<Record<BriefingFocus, BriefingSection>>;
}

// -- compliance_findings ------------------------------------------------------

export interface ComplianceFindings extends FeedMeta {
  /** v1.37.9: set when a Foundry export the run read was over 26 h old. */
  stale_inputs?: StaleInputs | null;
  /** Spoken script(s) for the voice worker (contract v1.1). */
  speech?: SpeechBlock[];

  run_at: string;
  /** v1.4 (0011 A12): `advisory` never counts in `open`. */
  counts: {
    open: number;
    new?: number;
    open_by_property?: Record<string, number>;
    advisory?: number;
    /** v1.23 (hq 0024 D5): open findings by severity. */
    block?: number;
    fix?: number;
  };
  open_findings?: ComplianceFinding[];
  /** v1.4 (A12): spec-only findings on the writer's carried-over copy. */
  advisory_findings?: AdvisoryFinding[];
  /** v1.22: open findings per (store, rule), most first; sums to counts.open. */
  by_rule?: RuleGroup[];
  /** Store slug to the sentinel's property id. */
  store_properties?: Record<string, string>;
}

export interface RuleGroup {
  /** The store slug, or the property id for a property with no store. */
  store: string;
  /** The judge's rule text as written: one rule can show as two groups. */
  rule: string;
  open: number;
  newest_at: string | null;
  example_finding_id?: string | null;
  /** v1.22.2: the rule's number, the grouping key with the store. */
  rule_no?: number | null;
  /** v1.23: `block` if any finding in the group is. */
  severity?: Severity;
}

/** v1.23 (hq 0024 D5): `block` holds ads; `fix` feeds the catalog fixer. */
export type Severity = 'block' | 'fix';

export interface ComplianceFinding {
  id: string;
  property: string;
  kind?: string;
  location?: string;
  link?: string;
  field?: string;
  quote?: string;
  rule?: string;
  reason?: string;
  first_seen?: string;
  /** v1.4 (A12): a finding the judge opened on writer copy by majority. */
  readings?: { flagged: number; of: number };
  /** v1.23: absent on an older feed. */
  severity?: Severity;
}

export interface AdvisoryFinding extends ComplianceFinding {
  advisory_reason: string;
  patch_id?: string;
}

// -- merchant_status (v1.26.1, hq 0025 D6): read-only, never a write ----------

export interface MerchantVideoCoverage {
  /** The clip-side keys are null until Foundry v2.12 carries `merchantVideo`. */
  clips_in_feed: number | null;
  offers_with_video: number | null;
  products_with_video?: number | null;
  clips_under_review: number | null;
  products_clip_no_video: number | null;
}

export interface MerchantIssue {
  code: string;
  count: number;
  /** DISAPPROVED, DEMOTED or NOT_IMPACTED; the feed orders by it. */
  severity?: string;
}

/** One store's Merchant Center read. On a role other than READ_ONLY the
 * counts are null and `role_confirmed` is what Hermes saw. */
export interface MerchantStore {
  store: string;
  display_name?: string;
  property_id?: string;
  offers_total: number | null;
  approved: number | null;
  pending: number | null;
  disapproved: number | null;
  /** Approved somewhere, disapproved in some context: information, not red. */
  limited?: number | null;
  disapproved_by_context?: Record<string, number> | null;
  with_video: number | null;
  video_coverage?: MerchantVideoCoverage | null;
  top_issues?: MerchantIssue[] | null;
  last_checked: string | null;
  role_confirmed: string | null;
  error?: string | null;
}

export interface MerchantStatus extends FeedMeta {
  /** v1.37.9: set when a Foundry export the run read was over 26 h old. */
  stale_inputs?: StaleInputs | null;
  run_at: string;
  stores: MerchantStore[];
}

// -- content_health.ads_hold (v1.21, v1.23, v1.26 merchant part) --------------

export interface MerchantHoldItem {
  handle: string;
  codes: string[];
  contexts: string[];
  offers: number;
  offers_total: number;
  /** `block` holds the flight (no offer approved for Shopping); `fix` never holds. */
  severity: Severity | string;
}

export interface AdsHoldFlight {
  verdict: 'clear' | 'blocked' | string;
  open: number;
  items?: { finding_id?: string; location?: string; handle?: string; link?: string; rule?: string; severity?: string }[];
  /** Whether the Merchant part is a live read or "the operator's check". */
  scope: string;
  targets?: { kind: string; target: string; product_id?: string; checked_at?: string | null }[];
  unresolved?: string[];
  pending_targets?: string[];
  /** v1.26: only on a flight whose store has the Merchant module. */
  merchant?: { last_checked: string | null; role_confirmed: string | null; items: MerchantHoldItem[] };
}

export interface AdsHold {
  /** content_health's own `stale_inputs` (v1.37.9), carried here by the page
   * that reads the verdict; the feed has it at its top, not in `ads_hold`. */
  stale_inputs?: StaleInputs | null;
  run_at: string;
  findings_run_at?: string | null;
  flights: Record<string, AdsHoldFlight>;
}

// -- spend_ledger (v1.29, hq 0028 Part 6 and A1): read-only, never a write ----

/** `ok` neutral, `warn` amber, `at_cap` red; `untracked` and `not_read` muted, word shown. */
export type SpendStatus = 'ok' | 'warn' | 'at_cap' | 'untracked' | 'not_read';

export interface SpendLine {
  id: string;
  scope?: string;
  cap: number | null;
  unit: string;
  /** flight, month, day, episode, … */
  period: string;
  actual: number | null;
  pct: number | null;
  enforced?: string;
  status: SpendStatus | string;
  /** Why Hermes can't read the line (on `not_read`). */
  not_read?: string | null;
  /** `campaign_cap`: the ads lines' alerts come from campaign_daily, not spend_cap. */
  alerts?: string | null;
  /** v1.29.1 (0028 A2): the episode lines may name their top episode. */
  top_episode?: string | null;
  /** v1.36.9: on a line read from Google billing. The last moment the
   * figure covers, the first day it covers, and whether the month's earlier
   * days may be missing (`data_from` later than the 1st). */
  data_through?: string | null;
  data_from?: string | null;
  partial?: boolean | null;
  [key: string]: unknown;
}

export interface SpendAlert {
  kind: 'spend_cap' | string;
  line: string;
  level: 80 | 100 | number | null;
  pct: number | null;
  severity?: string;
  lane: 'act' | 'fyi' | string;
  period: string;
  action?: 'studio_paused' | 'budget_filter' | string;
  paused?: string[];
  message: string;
  raised_at: string;
}

export interface CostReader {
  configured: boolean;
  read_at?: string | null;
  month?: string | null;
  total?: number | null;
  bedrock?: number | null;
  forecast_total?: number | null;
  forecast_bedrock?: number | null;
  bedrock_services?: string[];
  calls_today?: number | null;
  calls_month?: number | null;
  error?: string | null;
}

export interface SpendLedger extends FeedMeta {
  run_at: string;
  ledger_mtime?: string | null;
  status: 'ok' | 'no_ledger' | string;
  lines: SpendLine[];
  parse_errors: string[];
  alerts: SpendAlert[];
  new_alerts?: number;
  cost_reader?: CostReader | null;
}

// -- calls --------------------------------------------------------------------

export interface CommerceFeeds {
  ecom_daily: EcomDaily;
  ecom_products: EcomProducts;
  ecom_seo_health: EcomSeoHealth;
  ecom_briefing: EcomBriefing;
  ecom_recommendations: EcomRecommendations;
  compliance_findings: ComplianceFindings;
  merchant_status: MerchantStatus;
  spend_ledger: SpendLedger;
}

export type FeedName = keyof CommerceFeeds;

export const FEED_NAMES: FeedName[] = [
  'ecom_daily',
  'ecom_products',
  'ecom_seo_health',
  'ecom_briefing',
  'ecom_recommendations',
  'compliance_findings',
  'merchant_status',
  'spend_ledger',
];

export type RefreshTarget =
  | 'ecom_daily'
  | 'ecom_seo_health'
  | 'ecom_briefing'
  | `ecom_briefing_${BriefingFocus}`;

/** A feed's document, or null when Hermes hasn't produced it yet (404). */
export async function fetchCommerceFeed<F extends FeedName>(
  feed: F,
): Promise<CommerceFeeds[F] | null> {
  return fetchFeed<CommerceFeeds[F]>('commerce', feed);
}

export async function requestCommerceRefresh(target: RefreshTarget): Promise<void> {
  const res = await apiFetch(`/api/commerce/${target}/refresh`, { method: 'POST' });
  if (!res.ok) throw new Error(`Refresh failed: ${res.status}`);
}

export async function decideRecommendation(
  id: string,
  decision: Decision,
  note?: string,
): Promise<void> {
  const trimmed = note?.trim();
  const res = await apiFetch(`/api/commerce/recommendations/${id}/${decision}`, {
    method: 'POST',
    ...(trimmed
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: trimmed.slice(0, 500) }) }
      : {}),
  });
  if (!res.ok) {
    const detail = await res.json().then((b) => b?.detail).catch(() => null);
    throw new Error(detail ? String(detail) : `Decision failed: ${res.status}`);
  }
}

// -- Dismiss a compliance finding (v1.35, hq 0034 A2) -------------------------

/** One line of `<workspace data>/compliance/dismissed.json`. */
export interface DismissedFinding {
  id: string;
  reason: string;
  /** The Central date, YYYY-MM-DD. */
  dismissed_at: string | null;
}

export const FINDING_REASON_MAX = 200;
export const DISMISSED_PENDING = 'dismissed, clears at the next run';

/** The reason a report drawer starts with. */
export const reportReason = (reportId: string) => `False positive per work order ${reportId}`.slice(0, FINDING_REASON_MAX);

/** One line, trimmed, at most 200 characters: what the route takes. */
export const cleanReason = (reason: string) => reason.replace(/\s+/g, ' ').trim().slice(0, FINDING_REASON_MAX);

/** The dismissed-findings file; empty when the data folder isn't configured (404). */
export async function fetchDismissedFindings(): Promise<DismissedFinding[]> {
  const res = await apiFetch('/api/compliance/dismissed');
  if (res.status === 404) return [];
  if (!res.ok) throw await failure(res, 'Reading the dismissed findings');
  return (await res.json()).dismissed ?? [];
}

/** Dismiss one open finding with a reason. Appends to the file the sentinel
 * reads; the finding moves to `dismissed` at its next run. Never retried. */
export async function dismissFinding(id: string, reason: string): Promise<DismissedFinding> {
  const res = await apiFetch(`/api/compliance/findings/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: cleanReason(reason) }),
  });
  if (!res.ok) throw await failure(res, 'Dismiss');
  return res.json();
}

/** The open findings that are in the file: dismissed, waiting on the sentinel. */
export function pendingDismissed(findings: Pick<ComplianceFindings, 'open_findings'> | null, dismissed: DismissedFinding[] | undefined): ComplianceFinding[] {
  if (!findings || !dismissed?.length) return [];
  const ids = new Set(dismissed.map((d) => d.id));
  return (findings.open_findings ?? []).filter((f) => ids.has(f.id));
}
