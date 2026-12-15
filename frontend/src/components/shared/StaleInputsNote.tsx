import { staleInputFiles, type StaleInputs } from '../../lib/stale-inputs';

/** A feed's `stale_inputs` note in the warning tone, the files on hover.
 * Null shows nothing; the figures beside it still render. */
export function StaleInputsNote({ inputs, className = '' }: { inputs: StaleInputs | null | undefined; className?: string }) {
  if (!inputs?.note) return null;
  return (
    <p
      className={`text-ui-11-5 ${className}`.trim()}
      role="status"
      data-stale-inputs
      title={staleInputFiles(inputs) || undefined}
      style={{ color: 'var(--color-warning)' }}
    >
      Built on older inputs: {inputs.note}
    </p>
  );
}
