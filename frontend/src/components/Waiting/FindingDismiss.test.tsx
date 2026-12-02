import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WaitingListView, type RowActions } from './WaitingListView';
import { FINDINGS_NOTE, ReportsView, UNDONE_NOTE, type ReportFindings } from './ReportsDrawer';
import { CompliancePanel, DISMISS_FINDING_LABEL, FindingDismiss, type FindingDismissProps } from '../Commerce/CompliancePanel';
import {
  DISMISSED_PENDING,
  cleanReason,
  dismissFinding,
  fetchDismissedFindings,
  pendingDismissed,
  reportReason,
  type ComplianceFindings,
  type DismissedFinding,
} from '../../lib/commerce-api';
import { MARK_READ_TITLE, groupItems, undismissOrder, type WaitingItem, type WorkOrderReport } from '../../lib/waiting-api';

// The app store (via WaitingContext) reads localStorage when it loads; node has none.
vi.hoisted(() => {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> }).localStorage ??= {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  };
});

// Neutral fixtures only: this repo is public.
const NOW = Date.parse('2026-12-02T18:00:00Z');
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60000).toISOString();
const noop = () => {};
const F1 = 'a'.repeat(32);
const F2 = 'b'.repeat(32);
const F3 = 'c'.repeat(32);
const ADV = 'd'.repeat(32);
const WO = 'wo-20260101-sample-finding-order-a1b2c3';

const findings = {
  generated_at: iso(60),
  age_seconds: 3600,
  stale: false,
  run_at: iso(60),
  counts: { open: 3, open_by_property: { propa: 3 }, block: 2, fix: 1, advisory: 1 },
  store_properties: { 'store-a': 'propa' },
  by_rule: [
    { store: 'store-a', rule: 'Rule 2: Sample wording', rule_no: 2, open: 1, newest_at: iso(120), severity: 'fix' },
    { store: 'store-a', rule: 'Rule 9: Sample claims', rule_no: 9, open: 2, newest_at: iso(240), severity: 'block' },
  ],
  open_findings: [
    { id: F1, property: 'propa', rule: 'Rule 2: Sample wording', severity: 'fix', location: 'Sample page one' },
    { id: F2, property: 'propa', rule: 'Rule 9: Sample claims', severity: 'block', location: 'Sample page two', quote: 'a sample quote' },
    { id: F3, property: 'propa', rule: 'Rule 9: Sample claims', severity: 'block', location: 'Sample page two' },
  ],
  advisory_findings: [{ id: ADV, property: 'propa', rule: 'Rule 2: Sample wording', advisory_reason: 'spec_carried_over' }],
} as ComplianceFindings;

const entry = (id: string, reason = 'A sample reason'): DismissedFinding => ({ id, reason, dismissed_at: '2026-12-02' });
const dismiss = (over: Partial<FindingDismissProps> = {}): FindingDismissProps => ({ dismissed: [], status: {}, onDismiss: noop, ...over });

afterEach(() => vi.unstubAllGlobals());

const stubFetch = (status = 200, body: unknown = {}) => {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
};

describe('Dismiss on a compliance finding (hq 0034 A2): the panel', () => {
  it('offers Dismiss on each open finding, and on none without the callback', () => {
    const html = renderToStaticMarkup(<CompliancePanel findings={findings} findingDismiss={dismiss()} />);
    for (const id of [F1, F2, F3]) expect(html).toContain(`data-dismiss-finding="${id}"`);
    expect((html.match(/data-dismiss-finding=/g) ?? []).length).toBe(3);
    expect(html).toContain(`>${DISMISS_FINDING_LABEL}<`);
    // An advisory finding is not in open_findings: no Dismiss.
    expect(html).not.toContain(`data-dismiss-finding="${ADV}"`);
    expect(renderToStaticMarkup(<CompliancePanel findings={findings} />)).not.toContain('data-dismiss-finding');
  });

  it('marks a finding in the file and leaves it out of the block count', () => {
    const html = renderToStaticMarkup(<CompliancePanel findings={findings} findingDismiss={dismiss({ dismissed: [entry(F2), entry('e'.repeat(32))] })} />);
    expect(html).toContain(`data-finding-dismissed="${F2}"`);
    expect(html).toContain(DISMISSED_PENDING);
    expect(html).not.toContain(`data-dismiss-finding="${F2}"`);
    expect(html).toContain(`data-dismiss-finding="${F3}"`);
    expect(html).toContain('1 block');
    expect(html).not.toContain('2 block');
    expect(html).toContain('1 dismissed, clears at the next run');
    // A dismissed `fix` finding leaves the block count alone.
    const fix = renderToStaticMarkup(<CompliancePanel findings={findings} findingDismiss={dismiss({ dismissed: [entry(F1)] })} />);
    expect(fix).toContain('2 block');
    // An entry for a finding the feed no longer lists marks nothing.
    expect(pendingDismissed(findings, [entry('e'.repeat(32))])).toEqual([]);
  });

  it('the confirm needs a reason, and shows what the server refused', () => {
    const empty = renderToStaticMarkup(<FindingDismiss id={F1} onDismiss={noop} startArmed />);
    expect(empty).toContain(`data-finding-reason="${F1}"`);
    expect(empty).toContain('maxLength="200"');
    expect(empty).toMatch(/data-confirm-dismiss-finding="a{32}"><button disabled=""/);
    const filled = renderToStaticMarkup(<FindingDismiss id={F1} initialReason="A sample reason" onDismiss={noop} startArmed />);
    expect(filled).toContain('value="A sample reason"');
    expect(filled).not.toMatch(/data-confirm-dismiss-finding="a{32}"><button disabled=""/);
    const refused = renderToStaticMarkup(<FindingDismiss id={F1} onDismiss={noop} status={{ error: 'Already dismissed' }} />);
    expect(refused).toContain(`data-finding-error="${F1}"`);
    expect(refused).toContain('Already dismissed');
  });
});

describe('Dismiss on a compliance finding: the calls', () => {
  it('posts a one-line reason of at most 200 characters', async () => {
    const fn = stubFetch(200, entry(F1));
    await dismissFinding(F1, `  false\npositive ${'x'.repeat(300)}`);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(`/api/compliance/findings/${F1}/dismiss`);
    expect(init.method).toBe('POST');
    const reason = JSON.parse(String(init.body)).reason as string;
    expect(reason.startsWith('false positive x')).toBe(true);
    expect(reason.length).toBe(200);
    expect(cleanReason('  \n ')).toBe('');
  });

  it('a refusal carries the server’s words; no data folder is an empty list', async () => {
    stubFetch(409, { detail: 'Already dismissed' });
    await expect(dismissFinding(F1, 'x')).rejects.toThrow('Already dismissed');
    stubFetch(404, { detail: 'Workspace data folder not configured' });
    expect(await fetchDismissedFindings()).toEqual([]);
    stubFetch(200, { dismissed: [entry(F1)] });
    expect(await fetchDismissedFindings()).toEqual([entry(F1)]);
  });

  it('Undo is a DELETE on the mark', async () => {
    const fn = stubFetch();
    await undismissOrder(WO);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(`/api/workorders/${WO}/dismiss`);
    expect(init.method).toBe('DELETE');
    stubFetch(404, { detail: 'Not dismissed' });
    await expect(undismissOrder(WO)).rejects.toThrow('Not dismissed');
  });
});

describe('The report drawer: findings, Mark read and Undo', () => {
  const report = (over: Partial<WorkOrderReport>): WorkOrderReport => ({
    id: WO,
    status: 'done',
    repo: 'foundry',
    scope: 'read-only',
    branch: null,
    costUsd: 0.4,
    finishedAt: iso(60),
    reason: null,
    needsHuman: null,
    summary: 'A sample summary',
    findings: [F2, F3, 'e'.repeat(32)],
    ...over,
  });
  const reportFindings = (over: Partial<ReportFindings> = {}): ReportFindings => ({ ...dismiss(), open: findings.open_findings!, ...over });
  const drawer = (r: WorkOrderReport, f?: ReportFindings, onUndo?: (id: string) => void) =>
    renderToStaticMarkup(<ReportsView reports={[r]} open="*" now={NOW} onDismiss={noop} onUndo={onUndo} findings={f} />);

  it('lists the findings a finding order names, each with its own Dismiss', () => {
    const html = drawer(report({}), reportFindings({ dismissed: [entry(F3)] }));
    expect(html).toContain(`data-report-findings="${WO}"`);
    expect(html).toContain(`data-dismiss-finding="${F2}"`);
    expect(html).toContain('a sample quote');
    // In the file and still open: marked. Not in the feed: no button.
    expect(html).toContain(`data-finding-dismissed="${F3}"`);
    expect(html).toContain(DISMISSED_PENDING);
    expect(html).toContain('no longer open');
    expect((html.match(/data-dismiss-finding=/g) ?? []).length).toBe(1);
    expect(html).toContain(FINDINGS_NOTE);
  });

  it('prefills the reason with the report id', () => {
    expect(reportReason(WO)).toBe(`False positive per work order ${WO}`);
    expect(reportReason(`wo-${'x'.repeat(300)}`).length).toBe(200);
  });

  it('shows no findings for any other order, before the feed is read, or read-only', () => {
    expect(drawer(report({ findings: null }), reportFindings())).not.toContain('data-report-findings');
    expect(drawer(report({}))).not.toContain('data-report-findings');
    const waiting = drawer(report({}), reportFindings({ open: null }));
    expect(waiting).toContain('waiting for the findings feed');
    expect(waiting).not.toContain('data-dismiss-finding');
  });

  it('the work-order mark reads Mark read and says it dismisses no finding', () => {
    const html = drawer(report({}), reportFindings());
    expect(html).toContain(`data-dismiss="${WO}"`);
    expect(html).toContain('>Mark read<');
    expect(MARK_READ_TITLE).toContain('does not dismiss any compliance finding');
    const row = {
      kind: 'workorder',
      id: WO,
      source_feed: 'workorders',
      scope: 'foundry',
      title: `Work order ${WO}: blocked`,
      detail: null,
      created_at: iso(60),
      due: null,
      priority: null,
      link: null,
      opens: 'workorder',
      lane: 'act',
      delegate: null,
    } as WaitingItem;
    const actions: RowActions = { status: {}, onDispatch: noop, onSnooze: noop, onDismiss: noop };
    const list = renderToStaticMarkup(
      <WaitingListView groups={groupItems({ items: [row], counts: { total: 1 } }, 'act')} now={NOW} onOpen={noop} actions={actions} />,
    );
    expect(list).toContain('>Mark read<');
    expect(list).not.toContain('>Dismiss<');
  });

  it('offers Undo on a report marked read, with no confirm', () => {
    const marked = report({ findings: null, dismissedAt: '2026-12-02T12:00:00Z', dismissNote: 'by mistake' });
    const html = drawer(marked, undefined, noop);
    expect(html).toContain(`data-undo-dismiss="${WO}"`);
    expect(html).toContain('>Undo<');
    expect(html).toContain('marked read ');
    expect(html).not.toContain('Confirm');
    // Not marked: nothing to undo. No callback: no Undo.
    expect(drawer(report({ findings: null }), undefined, noop)).not.toContain('data-undo-dismiss');
    expect(drawer(marked)).not.toContain('data-undo-dismiss');
  });

  it('the Filed row opens only the reports marked read, each with Undo', () => {
    const marked = report({ id: 'wo-20260101-sample-read-order-d4e5f6', findings: null, dismissedAt: '2026-12-02T12:00:00Z' });
    const html = renderToStaticMarkup(<ReportsView reports={[report({ findings: null }), marked]} open="read" now={NOW} onDismiss={noop} onUndo={noop} />);
    expect((html.match(/data-report=/g) ?? []).length).toBe(1);
    expect(html).toContain(`data-undo-dismiss="${marked.id}"`);
    expect(html).not.toContain('>Mark read<');
    const none = renderToStaticMarkup(<ReportsView reports={[report({ findings: null })]} open="read" now={NOW} onDismiss={noop} onUndo={noop} />);
    expect(none).toContain('No reports marked read');
  });

  it('a report whose mark was just undone keeps its place, with a line where Undo was', () => {
    const first = report({ id: 'wo-20260101-sample-first-order-a1a1a1', findings: null });
    const second = report({ id: 'wo-20260101-sample-second-order-b2b2b2', findings: null, dismissedAt: '2026-12-02T12:00:00Z' });
    const html = renderToStaticMarkup(
      <ReportsView reports={[first, second]} open="read" now={NOW} onDismiss={noop} onUndo={noop} undone={[first.id]} />,
    );
    // Both are listed, in order; the undone one has no button to hit by mistake.
    expect(html.indexOf(`data-report="${first.id}"`)).toBeLessThan(html.indexOf(`data-report="${second.id}"`));
    expect(html).toContain(`data-undone="${first.id}"`);
    expect(html).toContain(UNDONE_NOTE);
    expect(html).not.toContain(`data-undo-dismiss="${first.id}"`);
    expect(html).not.toContain(`data-dismiss="${first.id}"`);
    expect(html).toContain(`data-undo-dismiss="${second.id}"`);
    // Outside the marked-read list the report reads as any other.
    const all = renderToStaticMarkup(<ReportsView reports={[first]} open="*" now={NOW} onDismiss={noop} onUndo={noop} undone={[first.id]} />);
    expect(all).not.toContain('data-undone');
    expect(all).toContain(`data-dismiss="${first.id}"`);
  });
});
