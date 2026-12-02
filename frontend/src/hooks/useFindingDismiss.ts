import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FindingDismissProps, FindingStatus } from '../components/Commerce/CompliancePanel';
import { dismissFinding, fetchDismissedFindings, type DismissedFinding } from '../lib/commerce-api';

/** Told to every mounted copy of the hook, so the Compliance panel marks a
 * finding that was dismissed from a report drawer (and the reverse). */
const CHANGED = 'openjarvis:finding-dismissed';

/**
 * Dismiss on a compliance finding (hq 0034 A2): the dismissed-findings file,
 * each call's state, and the call. One click is one POST, never retried; a
 * refusal (already dismissed, no longer open, a bad reason) shows on the
 * finding. `enabled` false reads nothing (a drawer with no finding order).
 */
export function useFindingDismiss(enabled = true): FindingDismissProps {
  const [dismissed, setDismissed] = useState<DismissedFinding[]>([]);
  const [status, setStatus] = useState<Record<string, FindingStatus>>({});

  const reload = useCallback(() => {
    void fetchDismissedFindings().then(setDismissed, () => {}); // a failed read keeps the last copy
  }, []);

  useEffect(() => {
    if (!enabled) return;
    reload();
    window.addEventListener(CHANGED, reload);
    return () => window.removeEventListener(CHANGED, reload);
  }, [enabled, reload]);

  const onDismiss = useCallback(
    (id: string, reason: string) => {
      setStatus((m) => ({ ...m, [id]: { busy: true } }));
      dismissFinding(id, reason).then(
        (entry) => {
          setStatus(({ [id]: _done, ...rest }) => rest);
          setDismissed((d) => (d.some((x) => x.id === id) ? d : [...d, entry]));
          window.dispatchEvent(new Event(CHANGED));
        },
        (e: unknown) => {
          setStatus((m) => ({ ...m, [id]: { error: e instanceof Error ? e.message : String(e) } }));
          reload(); // "Already dismissed" then shows as dismissed
        },
      );
    },
    [reload],
  );

  return useMemo(() => ({ dismissed, status, onDismiss }), [dismissed, status, onDismiss]);
}
