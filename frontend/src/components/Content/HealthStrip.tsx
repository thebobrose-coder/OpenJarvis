import { AlertTriangle, Info } from 'lucide-react';
import type { HealthAlert } from '../../lib/content-api';
import type { StaleInputs } from '../../lib/stale-inputs';
import { StaleInputsNote } from '../shared/StaleInputsNote';
import { Chip } from '../shared/ui';
import { humanize } from './format';

const RANK: Record<string, number> = { warn: 0, info: 1 };

/** Warnings first, then info; stable within a severity. */
export function sortAlerts(alerts: HealthAlert[]): HealthAlert[] {
  return alerts
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (RANK[x.a.severity] ?? 2) - (RANK[y.a.severity] ?? 2) || x.i - y.i)
    .map(({ a }) => a);
}

// Page statuses that fail the tag check; `no-permalink`, `not-checked` and
// `pixel-unverifiable` are notes, not failures.
const FAILED_TAG = new Set(['missing-id', 'multiple-ids', 'fetch-failed']);

/** A tag-mismatch alert's failing pages (v1.9). */
export const badPages = (a: HealthAlert): [string, string][] =>
  Object.entries(a.pages ?? {}).filter(([, status]) => FAILED_TAG.has(status));

/** Hermes's report on the pipeline (it never acts on it): a strip under the header. */
export function HealthStrip({
  alerts,
  showProperty,
  state,
  staleInputs,
}: {
  alerts: HealthAlert[];
  showProperty: boolean;
  /** The content_health fetch: a failed read is said, not mistaken for "no alerts". */
  state?: { loading?: boolean; error?: string | null };
  /** content_health's `stale_inputs` (v1.37.9): shown with or without alerts. */
  staleInputs?: StaleInputs | null;
}) {
  if (alerts.length === 0) {
    if (staleInputs?.note) return <StaleInputsNote inputs={staleInputs} className="mb-4" />;
    if (state?.error && !state.loading) {
      return (
        <p className="text-ui-11-5 mb-4" role="status" data-health-error style={{ color: 'var(--color-warning)' }}>
          Content health is unavailable: {state.error}
        </p>
      );
    }
    return null;
  }
  return (
    <section
      aria-label="Content health"
      className="flex flex-col gap-1.5 rounded-xl px-4 py-3 mb-4"
      style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)' }}
    >
      <StaleInputsNote inputs={staleInputs} />
      {sortAlerts(alerts).map((a, i) => {
        const warn = a.severity === 'warn';
        const Icon = warn ? AlertTriangle : Info;
        return (
          <div key={i} className="flex items-start gap-2 text-ui-12" data-severity={a.severity}>
            <Icon
              size={13}
              style={{ color: warn ? 'var(--color-warning)' : 'var(--color-text-tertiary)', flexShrink: 0, marginTop: 2 }}
            />
            <span className="flex flex-wrap items-center gap-1.5" style={{ color: 'var(--color-text-secondary)' }}>
              {showProperty && a.property && <Chip tone="accent">{a.property}</Chip>}
              <Chip tone={warn ? 'warning' : 'muted'}>{humanize(a.kind)}</Chip>
              <span style={{ color: 'var(--color-text)' }}>{a.message}</span>
              {badPages(a).map(([page, status]) => (
                <Chip key={page} tone="warning" title="Measurement tag check">
                  {page}: {humanize(status)}
                </Chip>
              ))}
            </span>
          </div>
        );
      })}
    </section>
  );
}
