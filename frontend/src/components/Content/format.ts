import type { Tone } from '../shared/ui';

/** The property switcher's "every property" value. */
export const ALL_PROPERTIES = '__all__';

export const matchesProperty = (selected: string, id?: string | null) => selected === ALL_PROPERTIES || id === selected;

/** "short" -> "Short", "feed:<id>" -> "Feed · <id>". */
export function laneLabel(lane: string): string {
  if (lane.startsWith('feed:')) return `Feed · ${lane.slice(5)}`;
  return lane.charAt(0).toUpperCase() + lane.slice(1);
}

export const humanize = (s?: string | null) => (s ? s.replace(/[_-]+/g, ' ') : '');

/** The intake's reason codes that have plain words (foundry-seed-proposal.md v2.15); any other code reads from its id. */
export const INTAKE_REASONS: Record<string, string> = {
  'sources-unreachable': 'a source could not be reached',
  'sources-unreadable': 'a source cannot be read by the studio (not a web page, or too little text)',
};

export const reasonLabel = (code?: string | null) => (code && INTAKE_REASONS[code]) || humanize(code);

/** "Intake reasons: …", the codes in plain words. */
export const reasonsLine = (codes: string[]) => `Intake reasons: ${codes.map(reasonLabel).join('; ')}`;

/** A refused edit leaves the proposal pending with a note saying why (v1.10). */
export const isRefusal = (note?: string | null) => !!note && note.trim().toLowerCase().startsWith('edit refused');

/** A seed Hermes refused is `rejected` with a note saying why (v1.16). */
export const isSeedRefusal = (note?: string | null) => !!note && note.trim().toLowerCase().startsWith('seed refused');

/** Hermes's test (v1.37): the path ends in `.pdf`, any case, a query, fragment or trailing slash aside. */
export function isPdfUrl(url: string): boolean {
  const path = url.trim().split(/[?#]/)[0].replace(/\/+$/, '');
  return path.toLowerCase().endsWith('.pdf');
}

/** Hermes's refusal, word for word, so the page and the note read the same. */
export const pdfProblem = (field: 'sources' | 'source_links', url: string) => `${field}: ${url} is a PDF; the studio reads web pages only`;

export const pct =(n?: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);

export const PROPOSAL_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: 'pending', tone: 'neutral' },
  approved: { label: 'approved', tone: 'accent' },
  submitted: { label: 'submitted', tone: 'accent' },
  queued: { label: 'queued in Foundry', tone: 'success' },
  intake_rejected: { label: 'intake rejected', tone: 'error' },
  rejected: { label: 'rejected', tone: 'muted' },
  expired: { label: 'expired', tone: 'muted' },
};
