/**
 * `stale_inputs` (contract v1.37.9, §2.1): at the top of a feed built from a
 * Foundry export. Null on a normal day; set when an export the feed read was
 * over 26 hours old. It is a note, not a failure: the feed is still built and
 * its figures still stand.
 */
export interface StaleInputFile {
  file: string;
  written_at?: string | null;
  age_hours?: number | null;
}

export interface StaleInputs {
  /** Hermes's own words: "inputs from 2026-12-11 05:00 CT". */
  note: string;
  files?: StaleInputFile[] | null;
}

/** The files behind the note, one per line, for the hover. */
export function staleInputFiles(s: StaleInputs | null | undefined): string {
  return (s?.files ?? [])
    .map((f) => {
      const age = f.age_hours == null ? null : `${Math.round(f.age_hours)} h old`;
      const written = f.written_at ? `written ${f.written_at}` : null;
      return [f.file, [age, written].filter(Boolean).join(', ')].filter(Boolean).join(': ');
    })
    .join('\n');
}
