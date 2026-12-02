import { useEffect, useState, type ReactNode } from 'react';
import { Drawer } from '../shared/Drawer';
import { X } from 'lucide-react';
import { Chip, ExtLink, Quiet, SmallButton } from '../shared/ui';
import { useWaiting } from '../../lib/WaitingContext';
import { useFindingDismiss } from '../../hooks/useFindingDismiss';
import { fetchCommerceFeed, reportReason, type ComplianceFinding } from '../../lib/commerce-api';
import { DismissedChip, FindingDismiss, SeverityChip, type FindingDismissProps } from '../Commerce/CompliancePanel';
import { ALL_REPORTS, BUILD_LABEL, READ_REPORTS, ago, isReportList, fetchReport, fetchReports, rowStatusText, type MergeAction, type RowStatus, type WorkOrderReport } from '../../lib/waiting-api';
import { DismissControl } from './WaitingListView';

const STATUS_TONE: Record<string, 'success' | 'error' | 'warning'> = {
  done: 'success',
  failed: 'error',
  blocked: 'warning',
  rejected: 'warning',
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-ui-10-5 uppercase tracking-wide" style={{ color: 'var(--color-text-tertiary)' }}>
        {label}
      </span>
      {children}
    </div>
  );
}

/** Mark read in the drawer (0024 J4), and its Undo (hq 0034 A2): the row's
 * state and the calls. */
export interface ReportDismiss {
  status?: RowStatus;
  onDismiss: (id: string, note: string) => void;
  onUndo?: (id: string) => void;
  /** Its mark was just undone in the marked-read list: the report stays where
   * it was, with a line in the Undo button's place, so a second click cannot
   * land on the next report's Undo. */
  undone?: boolean;
}

export const UNDONE_NOTE = 'Back in Waiting on you';

/** Dismiss on the findings a finding order names (hq 0034 A2). `open` is the
 * latest `open_findings`, null until it is read. */
export interface ReportFindings extends FindingDismissProps {
  open: ComplianceFinding[] | null;
}

export const FINDINGS_NOTE = 'Dismiss finding records a false positive in the sentinel’s file. Mark read only hides this report.';

/** The findings a finding order's report is about, each with its own Dismiss,
 * the reason prefilled with the report's id. */
function FindingsBlock({ report, findings }: { report: WorkOrderReport; findings: ReportFindings }) {
  return (
    <Field label="Findings this report names">
      <ul className="flex flex-col gap-1.5 m-0 p-0 list-none" data-report-findings={report.id}>
        {(report.findings ?? []).map((id) => {
          const f = findings.open?.find((x) => x.id === id);
          const gone = findings.dismissed.find((d) => d.id === id);
          return (
            <li key={id} className="flex flex-wrap items-center gap-1.5" data-report-finding={id}>
              {f ? (
                <>
                  <SeverityChip severity={f.severity} />
                  <ExtLink url={f.link} title="Open">
                    {f.location ?? id.slice(0, 8)}
                  </ExtLink>
                  {f.rule && <span style={{ color: 'var(--color-text-tertiary)' }}>{f.rule}</span>}
                  {f.quote && <span className="italic">“{f.quote}”</span>}
                </>
              ) : (
                <span className="font-mono">{id.slice(0, 8)}</span>
              )}
              {gone ? (
                <DismissedChip entry={gone} pending={!!f} />
              ) : findings.open == null ? (
                <span style={{ color: 'var(--color-text-tertiary)' }}>waiting for the findings feed</span>
              ) : !f ? (
                <Chip tone="muted" title="Not in the latest open findings: resolved, or already cleared">
                  no longer open
                </Chip>
              ) : (
                <FindingDismiss id={id} initialReason={reportReason(report.id)} status={findings.status[id]} onDismiss={findings.onDismiss} />
              )}
            </li>
          );
        })}
      </ul>
      <span className="text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
        {FINDINGS_NOTE}
      </span>
    </Field>
  );
}

const shortDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/** Merge and Discard on a reviewed branch (hq 0034 D2). */
export interface ReportReview {
  status?: RowStatus;
  onMerge: (id: string, action: MergeAction) => void;
}

/** Build it on a rec's finished investigation (hq 0034 D2). */
export interface ReportBuild {
  status?: RowStatus;
  onBuild: (id: string) => void;
}

function StatusLine({ status }: { status?: RowStatus }) {
  if (!status || status.kind === 'busy') return null;
  return (
    <span className="text-ui-11" data-row-status={status.kind} style={{ color: status.kind === 'error' ? 'var(--color-error)' : 'var(--color-text-secondary)' }}>
      {rowStatusText(status)}
    </span>
  );
}

export const MERGE_CONFIRM = 'Merge this branch into Foundry’s main? Nothing is pushed or deployed.';
export const DISCARD_CONFIRM = 'Discard this branch? Its changes are dropped.';
export const BUILD_CONFIRM = 'Have Claude Code build this on a review branch in Foundry? Nothing is merged until you click Merge.';

/** Build it: an edit order from this investigation, behind a two-step confirm. */
function BuildControl({ id, status, onBuild, startArmed = false }: { id: string; status?: RowStatus; onBuild: (id: string) => void; startArmed?: boolean }) {
  const [armed, setArmed] = useState(startArmed);
  const busy = status?.kind === 'busy';
  const sent = status?.kind === 'dispatched';
  return (
    <div className="flex flex-col gap-1" data-build={id}>
      {!sent &&
        (armed ? (
          <span className="flex flex-wrap items-center gap-1.5">
            <span role="note">{BUILD_CONFIRM}</span>
            <span data-confirm-build={id}>
              <SmallButton
                tone="accent"
                disabled={busy}
                onClick={() => {
                  setArmed(false);
                  onBuild(id);
                }}
              >
                Confirm: {BUILD_LABEL}
              </SmallButton>
            </span>
            <SmallButton onClick={() => setArmed(false)}>Cancel</SmallButton>
          </span>
        ) : (
          <span>
            <SmallButton disabled={busy} onClick={() => setArmed(true)} title="Write an edit order that carries this report’s summary">
              {BUILD_LABEL}
            </SmallButton>
          </span>
        ))}
      <StatusLine status={status} />
    </div>
  );
}

/** An edit order's commit (hq 0034 D2): what changed, the diff, and Merge or
 * Discard behind a two-step confirm. A refused Merge shows why and is offered
 * again; a settled branch shows how it ended. */
function ReviewBlock({ report, review, startArmed }: { report: WorkOrderReport; review?: ReportReview; startArmed?: MergeAction }) {
  const [arm, setArm] = useState<MergeAction | null>(startArmed ?? null);
  const merge = report.merge;
  const waiting = report.review === 'review';
  const busy = review?.status?.kind === 'busy';
  const requested = review?.status?.kind === 'requested' ? review.status.action : report.mergeRequested ?? null;
  return (
    <div className="flex flex-col gap-2" data-review={report.review ?? undefined}>
      {report.commit && (
        <Field label="Commit">
          <span className="font-mono">{report.commit.slice(0, 12)}</span>
        </Field>
      )}
      {report.review === 'merged' && (
        <span data-merged style={{ color: 'var(--color-success)' }}>
          Merged {(merge?.commit ?? report.commit ?? '').slice(0, 7)} into Foundry’s main. Nothing was pushed or deployed.
        </span>
      )}
      {report.review === 'discarded' && <span data-discarded>Discarded: the branch is gone.</span>}
      {waiting && merge?.result === 'refused' && (
        <span role="alert" data-refused style={{ color: 'var(--color-error)' }}>
          Merge refused: {merge.reason ?? 'no reason given'}.
        </span>
      )}
      {report.diff?.stat && (
        <Field label="Changed">
          <pre className="font-mono text-ui-11 whitespace-pre overflow-x-auto m-0" data-diff-stat>
            {report.diff.stat}
          </pre>
        </Field>
      )}
      {report.diff?.patch != null && (
        <Field label="Diff">
          <pre
            className="font-mono text-ui-11 whitespace-pre overflow-auto rounded-md p-2 m-0 max-h-[50vh]"
            data-diff-patch
            style={{ background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)' }}
          >
            {report.diff.patch || 'The report has no patch text.'}
          </pre>
        </Field>
      )}
      {waiting &&
        review &&
        (arm ? (
          <span className="flex flex-wrap items-center gap-1.5">
            <span role="note">{arm === 'merge' ? MERGE_CONFIRM : DISCARD_CONFIRM}</span>
            <span data-confirm-merge={arm}>
              <SmallButton
                tone={arm === 'merge' ? 'success' : 'error'}
                disabled={busy}
                onClick={() => {
                  setArm(null);
                  review.onMerge(report.id, arm);
                }}
              >
                Confirm: {arm === 'merge' ? 'Merge' : 'Discard'}
              </SmallButton>
            </span>
            <SmallButton onClick={() => setArm(null)}>Cancel</SmallButton>
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-1.5">
            <span data-merge={report.id}>
              <SmallButton tone="success" disabled={busy} onClick={() => setArm('merge')}>
                {merge?.result === 'refused' ? 'Merge again' : 'Merge'}
              </SmallButton>
            </span>
            <span data-discard={report.id}>
              <SmallButton tone="error" disabled={busy} onClick={() => setArm('discard')}>
                Discard
              </SmallButton>
            </span>
          </span>
        ))}
      {waiting && requested && review?.status?.kind !== 'error' && (
        <span className="text-ui-11" data-merge-requested={requested} style={{ color: 'var(--color-text-secondary)' }}>
          {rowStatusText({ kind: 'requested', action: requested })}
        </span>
      )}
      {review?.status?.kind === 'error' && <StatusLine status={review.status} />}
    </div>
  );
}

/** One report: read-only but for Mark read and its Undo (0023 O4, 0024 J4,
 * 0034 A2), Dismiss on the findings a finding order names (0034 A2) and,
 * v1.34, Build it on a finished investigation and Merge or Discard on a
 * reviewed branch. */
export function ReportView({
  report,
  now,
  dismiss,
  review,
  build,
  findings,
  startArmed,
}: {
  report: WorkOrderReport;
  now: number;
  dismiss?: ReportDismiss;
  findings?: ReportFindings;
  review?: ReportReview;
  build?: ReportBuild;
  /** Open with this confirm showing (tests). */
  startArmed?: MergeAction | 'build';
}) {
  return (
    <article className="flex flex-col gap-2" data-report={report.id}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-ui-11-5" style={{ color: 'var(--color-text)' }}>
          {report.id}
        </span>
        <Chip tone={STATUS_TONE[report.status] ?? 'muted'}>{report.status}</Chip>
        <span className="text-ui-10-5" style={{ color: 'var(--color-text-tertiary)' }}>
          {ago(report.finishedAt, now)}
        </span>
        {report.dismissedAt && (
          <span data-dismissed={report.id}>
            <Chip tone="muted" title={report.dismissNote ?? undefined}>
              marked read {shortDate(report.dismissedAt)}
            </Chip>
          </span>
        )}
        {report.dismissedAt && dismiss?.onUndo && (
          <span data-undo-dismiss={report.id}>
            <SmallButton disabled={dismiss.status?.kind === 'busy'} onClick={() => dismiss.onUndo!(report.id)} title="Bring this report back to Waiting on you">
              Undo
            </SmallButton>
          </span>
        )}
        {!report.dismissedAt && dismiss?.undone && (
          <span className="text-ui-11" data-undone={report.id} style={{ color: 'var(--color-text-secondary)' }}>
            {UNDONE_NOTE}
          </span>
        )}
      </div>
      {report.dismissNote && (
        <span className="italic text-ui-11-5">“{report.dismissNote}”</span>
      )}
      {dismiss && !report.dismissedAt && !dismiss.undone && dismiss.status?.kind !== 'dismissed' && (
        <DismissControl id={report.id} busy={dismiss.status?.kind === 'busy'} onDismiss={(note) => dismiss.onDismiss(report.id, note)} />
      )}
      {dismiss?.status && dismiss.status.kind !== 'busy' && (
        <span
          className="text-ui-11"
          data-row-status={dismiss.status.kind}
          style={{ color: dismiss.status.kind === 'error' ? 'var(--color-error)' : 'var(--color-text-secondary)' }}
        >
          {rowStatusText(dismiss.status)}
        </span>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Repo">{report.repo ?? '—'}</Field>
        <Field label="Scope">{report.scope ?? '—'}</Field>
        <Field label="Branch">{report.branch ?? '—'}</Field>
        <Field label="Cost">{report.costUsd == null ? '—' : `$${report.costUsd.toFixed(2)}`}</Field>
      </div>
      {report.needsHuman && (
        <Field label="Needs you">
          <span style={{ color: 'var(--color-warning)' }}>{report.needsHuman}</span>
        </Field>
      )}
      {report.reason && <Field label="Reason">{report.reason}</Field>}
      {report.goal && <Field label="Goal">{report.goal}</Field>}
      <Field label="Summary">
        <span className="whitespace-pre-wrap">{report.summary ?? 'No summary in the report.'}</span>
      </Field>
      {findings && (report.findings?.length ?? 0) > 0 && <FindingsBlock report={report} findings={findings} />}
      {report.buildable && build && <BuildControl id={report.id} status={build.status} onBuild={build.onBuild} startArmed={startArmed === 'build'} />}
      {report.review && <ReviewBlock report={report} review={review} startArmed={startArmed === 'merge' || startArmed === 'discard' ? startArmed : undefined} />}
    </article>
  );
}

/** Pure: one report by id, every report ('*') or the ones marked read
 * ('read', each with Undo), newest first. */
export function ReportsView({
  reports,
  open,
  now,
  status = {},
  onDismiss,
  onUndo,
  onMerge,
  onBuild,
  findings,
  undone = [],
}: {
  reports: WorkOrderReport[];
  open: string;
  now: number;
  /** Row states by `workorder:<id>`, `review:<id>` and `build:<id>`. */
  status?: Record<string, RowStatus>;
  onDismiss?: (id: string, note: string) => void;
  onUndo?: (id: string) => void;
  onMerge?: (id: string, action: MergeAction) => void;
  onBuild?: (id: string) => void;
  findings?: ReportFindings;
  /** Reports whose mark was undone while the marked-read list is open: kept
   * in the list, in place, until the drawer closes. */
  undone?: string[];
}) {
  const shown = open === ALL_REPORTS ? reports : open === READ_REPORTS ? reports.filter((r) => r.dismissedAt || undone.includes(r.id)) : reports.filter((r) => r.id === open);
  if (shown.length === 0) {
    return (
      <Quiet>
        {open === ALL_REPORTS ? 'No work-order reports in the last 7 days.' : open === READ_REPORTS ? 'No reports marked read in the last 7 days.' : 'That report is gone.'}
      </Quiet>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {shown.map((r) => (
        <ReportView
          key={r.id}
          report={r}
          now={now}
          dismiss={onDismiss ? { status: status[`workorder:${r.id}`], onDismiss, onUndo, undone: open === READ_REPORTS && undone.includes(r.id) } : undefined}
          findings={findings}
          review={onMerge ? { status: status[`review:${r.id}`], onMerge } : undefined}
          build={onBuild ? { status: status[`build:${r.id}`], onBuild } : undefined}
        />
      ))}
    </div>
  );
}

/** The drawer shell: reads the 7-day list ('*'), or one report by id at any age. */
export function ReportsDrawer() {
  const { reportOpen, setReportOpen, rowStatus, dismiss, undismiss, merge, build } = useWaiting();
  const [reports, setReports] = useState<WorkOrderReport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!reportOpen) return;
    setError(null);
    (isReportList(reportOpen) ? fetchReports() : fetchReport(reportOpen)).then(setReports, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [reportOpen, reload]);

  // Marks undone since the drawer opened: those reports keep their place in
  // the marked-read list.
  const [undone, setUndone] = useState<string[]>([]);
  useEffect(() => {
    if (reportOpen) setReports(null);
    setUndone([]);
  }, [reportOpen]);

  const onDismiss = (id: string, note: string) => {
    void dismiss({ kind: 'workorder', id }, note).then((ok) => ok && setReload((n) => n + 1));
  };
  const onUndo = (id: string) => {
    void undismiss(id).then((ok) => {
      if (!ok) return;
      setUndone((ids) => (ids.includes(id) ? ids : [...ids, id]));
      setReload((n) => n + 1);
    });
  };

  // A finding order's report (hq 0034 A2): the dismissed file and the latest
  // open findings are read only when a shown report names findings.
  const namesFindings = (reports ?? []).some((r) => (r.findings?.length ?? 0) > 0);
  const findingDismiss = useFindingDismiss(namesFindings);
  const [openFindings, setOpenFindings] = useState<ComplianceFinding[] | null>(null);
  useEffect(() => {
    if (!namesFindings) return;
    fetchCommerceFeed('compliance_findings').then(
      (doc) => setOpenFindings(doc?.open_findings ?? []),
      () => {}, // a failed read keeps the last copy
    );
  }, [namesFindings, reload]);

  // The dispatcher answers a Merge or Discard within a minute: look again then.
  const onMerge = (id: string, action: MergeAction) => {
    void merge(id, action).then((ok) => {
      if (!ok) return;
      setReload((n) => n + 1);
      window.setTimeout(() => setReload((n) => n + 1), 75 * 1000);
    });
  };
  const onBuild = (id: string) => {
    void build(id).then((ok) => ok && setReload((n) => n + 1));
  };

  if (!reportOpen) return null;
  return (
    <Drawer open onClose={() => setReportOpen(null)} label="Work-order reports" width="narrow">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-ui-15 font-semibold" style={{ color: 'var(--color-text)' }}>
          {reportOpen === ALL_REPORTS ? 'Work-order reports (7 days)' : reportOpen === READ_REPORTS ? 'Reports marked read (7 days)' : 'Work-order report'}
        </h2>
        <button onClick={() => setReportOpen(null)} aria-label="Close" className="cursor-pointer" style={{ background: 'transparent', border: 'none', color: 'inherit' }}>
          <X size={16} />
        </button>
      </header>
      {reports ? <ReportsView reports={reports} open={reportOpen} now={Date.now()} status={rowStatus} onDismiss={onDismiss} onUndo={onUndo} undone={undone} onMerge={onMerge} onBuild={onBuild} findings={{ ...findingDismiss, open: openFindings }} /> : <Quiet>{error ?? 'Loading…'}</Quiet>}
    </Drawer>
  );
}
