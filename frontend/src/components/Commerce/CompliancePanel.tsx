import { useState } from 'react';
import { MessagesSquare, ShieldCheck } from 'lucide-react';
import {
  DISMISSED_PENDING,
  FINDING_REASON_MAX,
  cleanReason,
  pendingDismissed,
  type ComplianceFinding,
  type ComplianceFindings,
  type DismissedFinding,
  type RuleGroup,
  type Severity,
} from '../../lib/commerce-api';
import { DashboardPanel } from '../Dashboard/DashboardPanel';
import { SpeakButton } from '../shared/SpeakButton';
import { firstBlock } from '../../lib/voice-api';
import { num } from './format';
import { Chip, ExtLink, Quiet, SmallButton } from '../shared/ui';
import { ago } from '../../lib/waiting-api';
import { PrecheckWidget, type PrecheckProps } from './PrecheckWidget';

/** The advisory reasons (v1.4, 0011 A12) in words; an unknown one shows as is. */
const ADVISORY_WORDS: Record<string, string> = {
  spec_carried_over: 'spec carried over',
};

/** v1.23 (hq 0024 D5): a `block` finding holds ads; a `fix` one goes to the fixer. */
const SEVERITY_TITLE: Record<Severity, string> = {
  block: 'Blocking: holds ads until it is resolved',
  fix: 'Fix: the catalog fixer handles it; it holds nothing',
};

export function SeverityChip({ severity }: { severity?: Severity }) {
  if (severity !== 'block' && severity !== 'fix') return null;
  return (
    <span data-severity={severity}>
      <Chip tone={severity === 'block' ? 'error' : 'muted'} title={SEVERITY_TITLE[severity]}>
        {severity}
      </Chip>
    </span>
  );
}

/** `block` groups first, otherwise as served (most first). */
export function orderGroups(groups: RuleGroup[]): RuleGroup[] {
  return [...groups].sort((a, b) => Number(b.severity === 'block') - Number(a.severity === 'block'));
}

/** "2 of 3 readings": a finding opened on writer copy by majority (A12). */
export const readingsLabel = (r: NonNullable<ComplianceFinding['readings']>) => `${r.flagged} of ${r.of} readings`;

/** One finding's Dismiss call: in flight, or what the server refused. */
export interface FindingStatus {
  busy?: boolean;
  error?: string;
}

/** Dismiss on a finding (hq 0034 A2): the file's entries, each call's state,
 * and the call. */
export interface FindingDismissProps {
  dismissed: DismissedFinding[];
  status: Record<string, FindingStatus>;
  onDismiss: (id: string, reason: string) => void;
}

export const DISMISS_FINDING_LABEL = 'Dismiss finding';
export const DISMISS_FINDING_TITLE =
  'Record this finding as a false positive, with a reason. It clears at the next sentinel run. This is not Mark read on a report.';

/** Dismiss one finding: a two-step confirm with a required one-line reason.
 * Shared by the Compliance panel and the work-order report drawer. */
export function FindingDismiss({
  id,
  initialReason = '',
  status,
  onDismiss,
  startArmed = false,
}: {
  id: string;
  /** The reason the input starts with (a report drawer names its report). */
  initialReason?: string;
  status?: FindingStatus;
  onDismiss: (id: string, reason: string) => void;
  /** Open with the confirm showing (tests). */
  startArmed?: boolean;
}) {
  const [armed, setArmed] = useState(startArmed);
  const [reason, setReason] = useState(initialReason);
  const busy = status?.busy === true;
  const error = status?.error && (
    <span role="alert" className="text-ui-11" data-finding-error={id} style={{ color: 'var(--color-error)' }}>
      {status.error}
    </span>
  );
  if (!armed) {
    return (
      <>
        <span data-dismiss-finding={id}>
          <SmallButton disabled={busy} onClick={() => setArmed(true)} title={DISMISS_FINDING_TITLE}>
            {busy ? 'Dismissing…' : DISMISS_FINDING_LABEL}
          </SmallButton>
        </span>
        {error}
      </>
    );
  }
  const clean = cleanReason(reason);
  return (
    <span className="flex flex-wrap items-center gap-1.5 w-full">
      <input
        aria-label="Reason (required)"
        data-finding-reason={id}
        value={reason}
        maxLength={FINDING_REASON_MAX}
        placeholder="Reason (required, one line)"
        onChange={(e) => setReason(e.target.value.replace(/[\r\n]+/g, ' '))}
        className="text-ui-11 rounded px-1.5 py-0.5 min-w-0 flex-1"
        style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
      />
      <span data-confirm-dismiss-finding={id}>
        <SmallButton
          tone="accent"
          disabled={busy || !clean}
          title={clean ? undefined : 'A reason is required'}
          onClick={() => {
            setArmed(false);
            onDismiss(id, clean);
          }}
        >
          Confirm: {DISMISS_FINDING_LABEL}
        </SmallButton>
      </span>
      <SmallButton onClick={() => setArmed(false)}>Cancel</SmallButton>
      {error}
    </span>
  );
}

/** A finding the file lists: "clears at the next run" while the feed still
 * has it open. */
export function DismissedChip({ entry, pending = true }: { entry: DismissedFinding; pending?: boolean }) {
  return (
    <span data-finding-dismissed={entry.id}>
      <Chip tone="muted" title={entry.reason || undefined}>
        {pending ? DISMISSED_PENDING : 'dismissed'}
      </Chip>
    </span>
  );
}

function FindingLine({
  f,
  onAskDesk,
  dismiss,
}: {
  f: ComplianceFinding;
  onAskDesk?: (f: ComplianceFinding) => void;
  /** Open findings only: an advisory one is not in `open_findings`. */
  dismiss?: FindingDismissProps;
}) {
  const gone = dismiss?.dismissed.find((d) => d.id === f.id);
  return (
    <>
      <SeverityChip severity={f.severity} />
      <span style={{ color: 'var(--color-text-tertiary)' }}>{f.property}</span>
      <ExtLink url={f.link} title="Open">
        {f.location ?? f.id.slice(0, 8)}
      </ExtLink>
      {f.field && <span style={{ color: 'var(--color-text-tertiary)' }}>{f.field}</span>}
      {f.quote && <span className="italic">“{f.quote}”</span>}
      {f.readings && (
        <Chip tone="muted" title="The judge took 3 readings on writer copy">
          {readingsLabel(f.readings)}
        </Chip>
      )}
      {onAskDesk && (
        <button
          onClick={() => onAskDesk(f)}
          data-ask-finding={f.id}
          title="Open a Compliance desk thread with this finding as context"
          className="cursor-pointer underline"
          style={{ background: 'transparent', border: 'none', padding: 0, color: 'var(--color-accent)' }}
        >
          ask the desk
        </button>
      )}
      {gone ? <DismissedChip entry={gone} /> : dismiss && <FindingDismiss id={f.id} status={dismiss.status[f.id]} onDismiss={dismiss.onDismiss} />}
    </>
  );
}

/** A rule's number as the judge writes it: "Rule 9:", "Rule #9", "R9", "9.". */
export function ruleNo(text: string | undefined): number | null {
  const m = /^\s*(?:rule\s*#?\s*|r)?(\d+)(?!\d)/i.exec(text ?? '');
  return m ? Number(m[1]) : null;
}

/** The open findings in one (store, rule) group: the finding's property is
 * the store's (or the group names the property), and its rule is the group's,
 * by number when the group has one (v1.22.2), else by text. */
export function groupFindings(g: RuleGroup, f: ComplianceFindings): ComplianceFinding[] {
  const property = f.store_properties?.[g.store] ?? g.store;
  const sameRule = (x: ComplianceFinding) => x.rule === g.rule || (g.rule_no != null && ruleNo(x.rule) === g.rule_no);
  return (f.open_findings ?? []).filter((x) => sameRule(x) && (x.property === property || x.property === g.store));
}

/** v1.22 roll-up: one collapsed line per (store, rule), as served (no merging). */
function RuleGroups({
  findings,
  onAskDesk,
  focusFinding,
  dismiss,
}: {
  findings: ComplianceFindings;
  onAskDesk?: (f: ComplianceFinding) => void;
  focusFinding?: string | null;
  dismiss?: FindingDismissProps;
}) {
  const groups = orderGroups(findings.by_rule ?? []);
  if (groups.length === 0) return null;
  const now = Date.now();
  return (
    <div className="flex flex-col gap-1 text-ui-11-5" data-by-rule style={{ color: 'var(--color-text-secondary)' }}>
      <span className="text-ui-10-5 uppercase tracking-wide" style={{ color: 'var(--color-text-tertiary)' }}>
        By rule
      </span>
      {groups.map((g) => {
        const rows = groupFindings(g, findings);
        return (
          <details key={`${g.store}|${g.rule_no ?? g.rule}`} data-rule-group={g.store} open={focusFinding != null && rows.some((f) => f.id === focusFinding) ? true : undefined}>
            <summary className="cursor-pointer flex-wrap gap-1.5" style={{ color: 'var(--color-text)' }}>
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <SeverityChip severity={g.severity} />
                <Chip tone="muted">{g.store}</Chip>
                <span>{g.rule}</span>
                <Chip tone="warning">{num(g.open)}</Chip>
                {g.newest_at && <span style={{ color: 'var(--color-text-tertiary)' }}>newest {ago(g.newest_at, now)}</span>}
              </span>
            </summary>
            <ul className="flex flex-col gap-1 mt-1 ml-3">
              {rows.length === 0 ? (
                <li style={{ color: 'var(--color-text-tertiary)' }}>The findings aren't in this copy of the feed.</li>
              ) : (
                rows.map((f) => (
                  <li key={f.id} id={`finding-${f.id}`} className="flex flex-wrap items-center gap-1.5" data-finding={f.id}>
                    <FindingLine f={f} onAskDesk={onAskDesk} dismiss={dismiss} />
                  </li>
                ))
              )}
            </ul>
          </details>
        );
      })}
    </div>
  );
}

/**
 * Open compliance findings per property. The compliance sentinel names its
 * properties independently of the store slugs, so this panel always shows
 * every property rather than following the store switcher. Advisory
 * findings (v1.4) are listed collapsed and never count as open.
 */
export function CompliancePanel({
  findings,
  loading,
  error,
  onOpenFix,
  onAskDesk,
  precheck,
  focusFinding,
  findingDismiss,
}: {
  findings: ComplianceFindings | null;
  loading?: boolean;
  error?: string | null;
  /** Show a patch's card on the Fixes tab. */
  onOpenFix?: (patchId: string) => void;
  /** "Ask the desk" (0020 P3): a Compliance desk thread, on a finding or the panel. */
  onAskDesk?: (f?: ComplianceFinding) => void;
  /** The paste-and-check widget (0020 P3); absent, the panel is as before. */
  precheck?: PrecheckProps;
  /** A finding to show open: its rule group expands (a patch card's chip). */
  focusFinding?: string | null;
  /** Dismiss on each open finding (hq 0034 A2); absent, the panel is read-only. */
  findingDismiss?: FindingDismissProps;
}) {
  // Dismissed in the file, still open in the feed until the sentinel runs.
  const pending = pendingDismissed(findings, findingDismiss?.dismissed);
  const pendingBlock = pending.filter((f) => f.severity === 'block').length;
  const blockCount = Math.max(0, (findings?.counts.block ?? 0) - pendingBlock);
  const byProperty = Object.entries(findings?.counts.open_by_property ?? {}).sort((a, b) => b[1] - a[1]);
  const advisory = findings?.advisory_findings ?? [];
  const majority = (findings?.open_findings ?? []).filter((f) => f.readings);
  return (
    <DashboardPanel
      icon={ShieldCheck}
      title="Compliance"
      tag="Daily"
      size="full"
      loading={loading}
      error={error}
      staleInputs={findings?.stale_inputs}
      actions={
        <span className="flex items-center gap-1">
          {onAskDesk && (
            <SmallButton onClick={() => onAskDesk()} title="Open a Compliance desk thread">
              <MessagesSquare size={11} /> Ask the desk
            </SmallButton>
          )}
          <SpeakButton feed="compliance_findings" block={firstBlock(findings?.speech)} />
        </span>
      }
    >
      {precheck && <PrecheckWidget {...precheck} />}
      {!findings ? (
        <Quiet>No compliance run yet.</Quiet>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ui-12-5" data-open-count style={{ color: 'var(--color-text)' }}>
              {num(findings.counts.open)} open finding{findings.counts.open === 1 ? '' : 's'}
              {findings.counts.new ? ` · ${num(findings.counts.new)} new` : ''}
            </span>
            {(findings.counts.block != null || findings.counts.fix != null) && (
              <span className="text-ui-11-5" data-severity-counts style={{ color: 'var(--color-text-secondary)' }}>
                <span style={{ color: blockCount ? 'var(--color-error)' : undefined }}>{num(blockCount)} block</span>
                {' · '}
                {num(findings.counts.fix ?? 0)} fix
              </span>
            )}
            {pending.length > 0 && (
              <span className="text-ui-11-5" data-dismissed-pending style={{ color: 'var(--color-text-tertiary)' }}>
                {num(pending.length)} dismissed, clear{pending.length === 1 ? 's' : ''} at the next run
              </span>
            )}
            {byProperty.map(([property, n]) => (
              <Chip key={property} tone={n ? 'warning' : 'success'}>
                {property} · {num(n)}
              </Chip>
            ))}
          </div>
          <RuleGroups findings={findings} onAskDesk={onAskDesk} focusFinding={focusFinding} dismiss={findingDismiss} />
          {majority.length > 0 && (
            <details className="text-ui-11-5" data-majority style={{ color: 'var(--color-text-secondary)' }}>
              <summary className="cursor-pointer" style={{ color: 'var(--color-text-tertiary)' }}>
                Opened on writer copy by majority ({majority.length})
              </summary>
              <ul className="flex flex-col gap-1 mt-1">
                {majority.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-1.5">
                    <FindingLine f={f} onAskDesk={onAskDesk} dismiss={findingDismiss} />
                  </li>
                ))}
              </ul>
            </details>
          )}
          {advisory.length > 0 && (
            <details className="text-ui-11-5" data-advisory style={{ color: 'var(--color-text-secondary)' }}>
              <summary className="cursor-pointer" style={{ color: 'var(--color-text-tertiary)' }}>
                Advisory ({advisory.length})
              </summary>
              <p className="mt-1" style={{ color: 'var(--color-text-tertiary)' }}>
                A spec quoted on the writer’s copy, unchanged from before the fix. Not counted as open; the fixer
                never sees these.
              </p>
              <ul className="flex flex-col gap-1 mt-1">
                {advisory.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-1.5" data-advisory-id={f.id}>
                    <Chip tone="muted">advisory: {ADVISORY_WORDS[f.advisory_reason] ?? f.advisory_reason}</Chip>
                    <FindingLine f={f} onAskDesk={onAskDesk} />
                    {f.patch_id && onOpenFix && (
                      <button
                        onClick={() => onOpenFix(f.patch_id!)}
                        data-open-fix={f.patch_id}
                        className="cursor-pointer underline"
                        style={{ background: 'transparent', border: 'none', padding: 0, color: 'var(--color-accent)' }}
                      >
                        fix {f.patch_id.slice(0, 6)}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </DashboardPanel>
  );
}
