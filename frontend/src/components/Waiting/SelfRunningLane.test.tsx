import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Actions, WaitingListView, type RowActions } from './WaitingListView';
import { BUILD_CONFIRM, MERGE_CONFIRM, ReportView } from './ReportsDrawer';
import { G1View } from './G1Drawer';
import { StandingRule, flippedByStanding } from '../Commerce/fixes/FixesTab';
import { AutoFixNotes } from '../Commerce/fixes/AutoFixes';
import { standingLine, type G1Item } from '../../lib/g1-api';
import { standingOn, standingRequest, type AutofixPolicy, type ClassStats } from '../../lib/fixes-api';
import {
  dispatchChoices,
  filedRows,
  groupItems,
  rowStatusText,
  workorderLabel,
  type Waiting,
  type WaitingItem,
  type WorkOrderReport,
} from '../../lib/waiting-api';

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
const NOW = Date.parse('2026-01-02T12:00:00Z');
const noop = () => {};
const actions = (over: Partial<RowActions> = {}): RowActions => ({ status: {}, onDispatch: noop, onSnooze: noop, ...over });

const item = (over: Partial<WaitingItem>): WaitingItem => ({
  kind: 'rec',
  id: 'r-1',
  source_feed: 'ecom_recommendations',
  scope: 'store-a',
  title: 'A sample rec',
  detail: 'Why it matters',
  created_at: '2026-01-02T02:00:00Z',
  due: null,
  priority: 1,
  link: { page: '/commerce', focus: 'r-1' },
  lane: 'delegate',
  delegate: { target: 'workorder', repo: 'foundry', scope: 'read-only' },
  ...over,
});

const FOUNDRY = item({});
const HERMES = item({ id: 'r-2', delegate: { target: 'workorder', repo: 'hermes', scope: 'read-only' } });
const WO = 'wo-20260101-sample-edit-order-0a1b2c';

const waiting = (items: WaitingItem[], over: Partial<Waiting> = {}): Waiting => ({
  generated_at: '2026-01-02T12:00:00Z',
  counts: { total: items.length },
  items,
  sources: {},
  local: true,
  ...over,
});

const list = (items: WaitingItem[], a: RowActions, lane: 'act' | 'delegate' = 'delegate') =>
  renderToStaticMarkup(<WaitingListView groups={groupItems(waiting(items), lane)} now={NOW} onOpen={noop} actions={a} />);

describe('Dispatch on a Foundry row (hq 0034 D2)', () => {
  it('offers Investigate alone while edit orders are off', () => {
    expect(dispatchChoices(FOUNDRY, false).map((c) => c.label)).toEqual(['Investigate']);
    const html = list([FOUNDRY], actions());
    expect(html).toContain('>Investigate<');
    expect(html).not.toContain('Fix on a branch');
  });

  it('offers Investigate and Fix on a branch with the switch on', () => {
    expect(dispatchChoices(FOUNDRY, true).map((c) => c.mode)).toEqual(['investigate', 'edit']);
    const html = list([FOUNDRY], actions({ editScope: true }));
    expect(html).toContain('data-mode="investigate"');
    expect(html).toContain('data-mode="edit"');
    expect(html).toContain('>Fix on a branch<');
  });

  it('keeps the one read-only button on a row for another repo', () => {
    expect(dispatchChoices(HERMES, true)).toEqual([{ label: 'Dispatch to Claude Code (read-only)' }]);
  });

  it('confirms the button that was picked, in two steps', () => {
    const html = renderToStaticMarkup(<Actions item={FOUNDRY} actions={actions({ editScope: true })} armed setArmed={noop} startPick={1} />);
    expect(html).toContain('Confirm: Fix on a branch');
    expect(html).toContain('data-confirm-dispatch="rec:r-1" data-mode="edit"');
    expect(html).not.toContain('>Investigate<');
  });
});

describe('work-order state on a row (hq 0034 D3)', () => {
  it('reads investigating while the order is out, then plan ready', () => {
    expect(workorderLabel({ id: WO, state: 'pending' })).toBe('investigating');
    expect(workorderLabel({ id: WO, state: 'running' })).toBe('investigating');
    expect(workorderLabel({ id: WO, state: 'done' })).toBe('plan ready');
    expect(workorderLabel({ id: WO, state: 'blocked' })).toBeNull();
    expect(workorderLabel(null)).toBeNull();
  });

  it('shows the chip and no Dispatch button while the order is out', () => {
    const row = item({ workorder: { id: WO, scope: 'read-only', issued_by: 'hermes', state: 'running' } });
    const html = list([row], actions({ editScope: true }));
    expect(html).toContain('data-workorder="running"');
    expect(html).toContain('investigating');
    expect(html).not.toContain('data-dispatch=');
  });

  it('links plan ready to the report and offers only the edit', () => {
    const row = item({ workorder: { id: WO, state: 'done' } });
    const html = list([row], actions({ editScope: true }));
    expect(html).toContain(`data-plan-ready="${WO}"`);
    expect(html).toContain('>Fix on a branch<');
    expect(html).not.toContain('>Investigate<');
  });
});

const REVIEW = item({
  kind: 'review',
  id: WO,
  source_feed: 'workorders',
  scope: 'foundry',
  title: 'Review: Rewrite the sample intro',
  detail: 'Rewrote the sample intro in two files.',
  link: null,
  opens: 'workorder',
  lane: 'act',
  delegate: null,
  review: { stat: '2 files changed, 4 insertions(+), 4 deletions(-)', refused: null, requested: null },
});

const report = (over: Partial<WorkOrderReport> = {}): WorkOrderReport => ({
  id: WO,
  status: 'done',
  repo: 'foundry',
  scope: 'edit',
  branch: `wo/${WO}`,
  costUsd: 0.31,
  finishedAt: '2026-01-02T11:00:00Z',
  reason: null,
  needsHuman: null,
  summary: 'Rewrote the sample intro in two files.',
  review: 'review',
  commit: '0123abcd4567ffff',
  goal: 'Rewrite the sample intro',
  diff: { stat: ' a/sample.json | 4 ++--\n 1 file changed', patch: 'diff --git a/sample.json b/sample.json\n-old\n+new' },
  merge: null,
  mergeRequested: null,
  ...over,
});

describe('the review row (hq 0034 D2)', () => {
  it('lists under Branches to review with its summary and stat', () => {
    const html = list([REVIEW], actions(), 'act');
    expect(html).toContain('Branches to review');
    expect(html).toContain('Review: Rewrite the sample intro');
    expect(html).toContain('Rewrote the sample intro in two files.');
    expect(html).toContain('data-review-stat');
    expect(html).toContain('2 files changed, 4 insertions(+), 4 deletions(-)');
    expect(html).toContain('title="Open the report"');
  });

  it('shows a refused Merge with its reason, and a click still out', () => {
    const refused = { ...REVIEW, review: { stat: null, refused: 'foundry has uncommitted changes', requested: null } };
    expect(list([refused], actions(), 'act')).toContain('Merge refused: foundry has uncommitted changes.');
    const out = { ...REVIEW, review: { stat: null, refused: null, requested: 'merge' as const } };
    expect(list([out], actions(), 'act')).toContain('data-review-requested="merge"');
  });

  it('opens to the diff with Merge and Discard', () => {
    const html = renderToStaticMarkup(<ReportView report={report()} now={NOW} review={{ onMerge: noop }} />);
    expect(html).toContain('data-diff-patch');
    expect(html).toContain('diff --git a/sample.json b/sample.json');
    expect(html).toContain('font-mono');
    expect(html).toContain('overflow-auto');
    expect(html).toContain(`data-merge="${WO}"`);
    expect(html).toContain(`data-discard="${WO}"`);
    expect(html).toContain('0123abcd4567');
    expect(html).not.toContain('Confirm:');
  });

  it('confirms Merge and Discard in two steps', () => {
    const merge = renderToStaticMarkup(<ReportView report={report()} now={NOW} review={{ onMerge: noop }} startArmed="merge" />);
    expect(merge).toContain(MERGE_CONFIRM);
    expect(merge).toContain('Confirm: Merge');
    const discard = renderToStaticMarkup(<ReportView report={report()} now={NOW} review={{ onMerge: noop }} startArmed="discard" />);
    expect(discard).toContain('Confirm: Discard');
  });

  it('offers Merge again after a refusal and says why', () => {
    const html = renderToStaticMarkup(
      <ReportView report={report({ merge: { result: 'refused', reason: 'foundry has uncommitted changes' } })} now={NOW} review={{ onMerge: noop }} />,
    );
    expect(html).toContain('Merge refused: foundry has uncommitted changes.');
    expect(html).toContain('>Merge again<');
  });

  it('says a click is with the dispatcher', () => {
    const html = renderToStaticMarkup(<ReportView report={report({ mergeRequested: 'merge' })} now={NOW} review={{ onMerge: noop }} />);
    expect(html).toContain('data-merge-requested="merge"');
    expect(html).toContain(rowStatusText({ kind: 'requested', action: 'merge' }));
  });

  it('shows a merged branch with its short commit and no buttons', () => {
    const html = renderToStaticMarkup(
      <ReportView report={report({ review: 'merged', merge: { result: 'merged', commit: 'fedcba9876543210' } })} now={NOW} review={{ onMerge: noop }} />,
    );
    expect(html).toContain('Merged fedcba9 into Foundry');
    expect(html).not.toContain('data-merge=');
  });

  it('a read-only report has no review block', () => {
    const html = renderToStaticMarkup(<ReportView report={report({ scope: 'read-only', review: null, diff: null })} now={NOW} review={{ onMerge: noop }} />);
    expect(html).not.toContain('data-review');
    expect(html).not.toContain('data-diff-patch');
  });
});

describe('Build it (hq 0034 D2)', () => {
  const investigation = report({ scope: 'read-only', review: null, diff: null, buildable: true });

  it('is offered on a buildable report only', () => {
    const html = renderToStaticMarkup(<ReportView report={investigation} now={NOW} build={{ onBuild: noop }} />);
    expect(html).toContain(`data-build="${WO}"`);
    expect(html).toContain('>Build it<');
    const off = renderToStaticMarkup(<ReportView report={{ ...investigation, buildable: false }} now={NOW} build={{ onBuild: noop }} />);
    expect(off).not.toContain('data-build=');
  });

  it('confirms in two steps and then names the order', () => {
    const armed = renderToStaticMarkup(<ReportView report={investigation} now={NOW} build={{ onBuild: noop }} startArmed="build" />);
    expect(armed).toContain(BUILD_CONFIRM);
    expect(armed).toContain('Confirm: Build it');
    const sent = renderToStaticMarkup(
      <ReportView
        report={investigation}
        now={NOW}
        build={{ onBuild: noop, status: { kind: 'dispatched', orderId: 'wo-20260102-sample-aaaaaa', waits: false, decided: null, decideError: null } }}
      />,
    );
    expect(sent).toContain('Dispatched as wo-20260102-sample-aaaaaa');
    expect(sent).not.toContain('>Build it<');
  });
});

describe('Filed (hq 0034)', () => {
  it('lists self-flips, merged branches and blocked Hermes orders, each with its line', () => {
    const note = (id: string, title: string) => ({ id, store: 'store-a', title, note: 'n' });
    const rows = filedRows({
      counts: { total: 9, fyi: 6, workorder_done: 1 },
      filed: {
        theme: [note('t', 'A theme rec')],
        autoflip: [note('a', 'Auto-apply on: store-a 4 (code, 6 verified)')],
        merged: [note('m', 'Merged fedcba9')],
        blocked: [note('b', 'Work order wo-x: blocked')],
      },
    });
    expect(rows.map((r) => [r.key, r.count])).toEqual([
      ['autoflip', 1],
      ['merged', 1],
      ['blocked', 1],
      ['recs', 1],
      ['theme', 1],
      ['workorders', 1],
    ]);
    expect(rows[0].href).toBe('/commerce#fixes');
    expect(rows[0].notes?.[0].title).toBe('Auto-apply on: store-a 4 (code, 6 verified)');
    expect(rows[1].opens).toBe('workorder');
  });
});

describe('the standing G1 line (mirror v0.3, hq 0034 D4)', () => {
  const g1: G1Item = {
    approvalId: 'a-1',
    gate: 'G1',
    propertyId: 'alpha',
    contentType: 'short',
    executionName: 'alpha-short-1',
    createdAt: '2026-01-02T06:00:00Z',
    expiresAt: '2026-01-03T06:00:00Z',
    headline: 'A sample headline',
    caption: '',
    disclosures: [],
    escalation: null,
    targets: null,
    motion: null,
    decidable: true,
    hasStill: false,
    hasClip: false,
  };
  const at = new Date(NOW + (3 * 60 + 12) * 60000);
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const standing = { publishAt: at.toISOString(), lane: 'alpha:short', streak: 20 };
  const view = (i: G1Item) => renderToStaticMarkup(<G1View item={i} now={NOW} outcome={null} busy={false} onDecide={noop} load={() => Promise.reject(new Error('none'))} />);

  it('names the local publish time and counts down', () => {
    expect(standingLine(standing, NOW)).toBe(`Publishes ${hhmm} under your standing approval (in 3 h 12 min)`);
    expect(standingLine({ publishAt: new Date(NOW + 5 * 60000).toISOString() }, NOW)).toContain('(in 5 min)');
    expect(standingLine({ publishAt: new Date(NOW - 60000).toISOString() }, NOW)).toContain('(due now)');
    expect(standingLine(null, NOW)).toBeNull();
    expect(standingLine({ publishAt: 'soon' }, NOW)).toBeNull();
  });

  it('shows on a standing item and keeps Approve and Reject', () => {
    const html = view({ ...g1, standing });
    expect(html).toContain('data-g1-standing');
    expect(html).toContain(`Publishes ${hhmm} under your standing approval`);
    expect(html).toContain('Approve');
    expect(html).toContain('Reject');
  });

  it('shows nothing for null, an absent field or a G2 row', () => {
    expect(view({ ...g1, standing: null })).not.toContain('data-g1-standing');
    expect(view(g1)).not.toContain('data-g1-standing');
    expect(view({ ...g1, gate: 'G2', decidable: false, standing })).not.toContain('data-g1-standing');
  });
});

describe('the digest auto-apply lines (v1.34.1)', () => {
  it('are plain lines with no Revert', () => {
    const html = renderToStaticMarkup(
      <AutoFixNotes
        notes={[
          { kind: 'on', line: 'Auto-apply on: Store A 4 (code, 6 verified)', at: '2026-01-02T05:00:00Z' },
          { kind: 'off', line: 'Auto-apply off: Store A 5 (failed verify)', at: '2026-01-02T05:01:00Z' },
        ]}
      />,
    );
    expect(html.match(/data-auto-fix-note=/g)).toHaveLength(2);
    expect(html).toContain('Auto-apply on: Store A 4 (code, 6 verified)');
    expect(html).toContain('data-auto-fix-note="off"');
    expect(html).not.toContain('Revert');
    expect(html).not.toContain('<button');
  });

  it('render nothing without notes', () => {
    expect(renderToStaticMarkup(<AutoFixNotes notes={[]} />)).toBe('');
    expect(renderToStaticMarkup(<AutoFixNotes notes={undefined} />)).toBe('');
  });
});

describe('the standing rule in Fixes (hq 0034 D1)', () => {
  const policy: AutofixPolicy = {
    exists: true,
    updated_at: '2026-01-02T00:00:00Z',
    classes: [{ store: 'store-a', rule: '4', field: 'descriptionHtml', tier: 1, since: '2026-01-02T00:00:00Z', rules_sha256: 'b'.repeat(64), flipped_by: 'standing' }],
    standing: { autoFlip: ['code', 'foundry-copy'], set_by: 'operator', set_at: '2026-11-30', decision: '0034 D1' },
  };

  it('is three toggles, one per family, as the file has them', () => {
    const html = renderToStaticMarkup(<StandingRule policy={policy} pending={null} onSet={async () => true} />);
    expect(html.match(/data-standing-family=/g)).toHaveLength(3);
    expect(html).toMatch(/data-standing-family="code"[^>]*checked/);
    expect(html).toMatch(/data-standing-family="foundry-copy"[^>]*checked/);
    expect(html).not.toMatch(/data-standing-family="model-copy"[^>]*checked/);
    expect(html).toContain('Set 2026-11-30');
  });

  it('reads no block as every family off, and posts one family at a time', () => {
    expect(standingOn({ ...policy, standing: null }, 'code')).toBe(false);
    expect(standingOn(null, 'code')).toBe(false);
    expect(standingRequest('model-copy', true)).toEqual({ path: '/api/commerce/fixes/standing', body: { family: 'model-copy', on: true } });
  });

  it('marks a class the standing rule turned on', () => {
    const cls = { store: 'store-a', rule: '4', field: 'descriptionHtml' } as ClassStats;
    expect(flippedByStanding(cls, policy)).toBe(true);
    expect(flippedByStanding({ ...cls, rule: '5' } as ClassStats, policy)).toBe(false);
    expect(flippedByStanding(cls, null)).toBe(false);
  });
});
