import { useState, type ReactNode } from 'react';
import { Send, X } from 'lucide-react';
import type { EpisodeClass, Proposal } from '../../lib/content-api';
import type { EpisodeSummary, StudioStatus } from '../../lib/studio-api';
import { Drawer } from '../shared/Drawer';
import { shortDateTime } from '../shared/format';
import { Chip, ExtLink, Quiet, SmallButton } from '../shared/ui';
import { PROPOSAL_STATUS, humanize, isSeedRefusal, laneLabel, reasonsLine } from './format';
import {
  DecidedItem,
  EpisodeChips,
  OriginChip,
  ResendLinks,
  isEpisodeProposal,
  isWaiting,
  resultNote,
  type SeedState,
} from './ProposalsQueue';

/** The Queued group shows this many before "Show all". */
export const QUEUED_VISIBLE = 5;

/** Refused by Foundry's intake, or a seed Hermes refused: the two a resend is offered on. */
export const isRefused = (p: Pick<Proposal, 'status' | 'note'>) =>
  p.status === 'intake_rejected' || (p.status === 'rejected' && isSeedRefusal(p.note));

const when = (p: Proposal) => p.decided_at ?? p.created_at ?? '';

export interface SentGroups {
  refused: Proposal[];
  waiting: Proposal[];
  queued: Proposal[];
  /** The operator's own rejections, expiries and anything unknown. */
  closed: Proposal[];
}

/** Everything decided in the feed's 30 days, by where it is; newest first in each group. */
export function sentGroups(recent: Proposal[]): SentGroups {
  const out: SentGroups = { refused: [], waiting: [], queued: [], closed: [] };
  for (const p of recent) {
    if (isRefused(p)) out.refused.push(p);
    else if (isWaiting(p)) out.waiting.push(p);
    else if (p.status === 'queued') out.queued.push(p);
    else out.closed.push(p);
  }
  for (const list of Object.values(out)) list.sort((a: Proposal, b: Proposal) => when(b).localeCompare(when(a)));
  return out;
}

/** The tab's label: the two groups that want a look are named, so a refusal shows with the tab closed. */
export function sentLabel(groups: SentGroups): string {
  const parts = [
    groups.refused.length ? `${groups.refused.length} refused` : '',
    groups.waiting.length ? `${groups.waiting.length} waiting` : '',
  ].filter(Boolean);
  return ['Sent', ...parts].join(' · ');
}

/** A proposal id's key in the states map, beside the signal ids. */
export const proposalKey = (id: string) => `proposal:${id}`;

const ENDED = new Set(['rejected', 'stopped']);

/** An episode's state as a queued row shows it. */
function episodeState(episodeId: string, stage: string): SeedState {
  if (stage === 'published') return { label: 'episode published', tone: 'success', title: 'The studio published this seed’s episode', episodeId };
  if (ENDED.has(stage)) return { label: `episode ${humanize(stage)}`, tone: 'muted', title: 'The studio’s episode for this seed ended', episodeId };
  return { label: `in the studio · ${humanize(stage)}`, tone: 'accent', title: 'The studio is producing this seed’s episode', episodeId };
}

/**
 * Where each queued seed sits, by Foundry signal id: the long lane's position
 * (the seedbank's thesis lane), the episode lane's position and a seed the
 * studio still holds (the studio status), and the episode it became (the
 * episode summaries' `signalId` / `proposalId`, and `inFlight[].signalId` once
 * the studio writes it). The more exact source wins: an episode, then in
 * flight, then the lane queue (a requeued seed is back in its lane), then
 * held. Short and desk lanes publish none of these.
 */
export function seedStates(
  lanePositions: Record<string, number>,
  studio?: StudioStatus | null,
  episodes: EpisodeSummary[] = [],
): Record<string, SeedState> {
  const out: Record<string, SeedState> = {};
  for (const [id, n] of Object.entries(lanePositions)) out[id] = { label: `lane position ${n}`, tone: 'accent' };
  // A seed requeued after a stop has more than one episode: the newest stands.
  const stamp = (e: EpisodeSummary) => e.updatedAt ?? e.since ?? '';
  for (const e of [...episodes].sort((a, b) => stamp(a).localeCompare(stamp(b)))) {
    if (!e.stage) continue;
    const state = episodeState(e.episodeId, e.stage);
    if (e.signalId) out[e.signalId] = state;
    if (e.proposalId) out[proposalKey(e.proposalId)] = state;
  }
  for (const f of studio?.inFlight ?? []) {
    if (f.signalId && f.stage) out[f.signalId] = episodeState(f.episodeId, f.stage);
  }
  for (const lane of studio?.lanes ?? []) {
    (lane.queue ?? []).forEach((q, i) => {
      if (!q.signalId) return;
      out[q.signalId] = q.waitingForPost
        ? { label: 'episode lane · waits for its post', tone: 'muted', title: 'A companion episode: the studio takes it once its post is published' }
        : { label: `episode lane position ${i + 1}`, tone: 'accent', title: 'Its place in the studio’s episode lane' };
    });
    for (const h of lane.heldSeeds ?? []) {
      if (!h.signalId) continue;
      out[h.signalId] = {
        label: `held in the studio · ${humanize(h.stage)}`,
        tone: 'warning',
        title: 'The studio’s episode ended or stopped and still holds this seed; Requeue is on the Studio page',
        episodeId: h.episodeId,
      };
    }
  }
  return out;
}

export function seedStateOf(p: Proposal, states: Record<string, SeedState>): SeedState | null {
  if (p.status !== 'queued') return null;
  const id = p.result?.signalId;
  return (typeof id === 'string' ? states[id] : undefined) ?? states[proposalKey(p.id)] ?? null;
}

function Group({ title, count, hint, children }: { title: string; count: number; hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-ui-11 uppercase tracking-wide" title={hint} style={{ color: 'var(--color-text-tertiary)' }}>
        {title} ({count})
      </span>
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-2">
      <dt className="text-ui-11 uppercase tracking-wide" style={{ color: 'var(--color-text-tertiary)' }}>
        {label}
      </dt>
      <dd className="min-w-0 break-words" style={{ color: 'var(--color-text)' }}>
        {children}
      </dd>
    </div>
  );
}

function Links({ urls, numbered = false }: { urls: string[]; numbered?: boolean }) {
  const List = numbered ? 'ol' : 'ul';
  return (
    <List className={`flex flex-col gap-0.5 ${numbered ? 'list-decimal pl-5' : ''}`}>
      {urls.map((u, i) => (
        <li key={`${i}:${u}`} className="break-all">
          <ExtLink url={u}>{u}</ExtLink>
        </li>
      ))}
    </List>
  );
}

/**
 * One sent proposal, read-only: every field Hermes holds for it and the
 * intake's result. It is Hermes's record, not the outbox file (a file changed
 * by hand after the approval is not reflected here).
 */
export function SentDrawer({
  proposal: p,
  seedState,
  classes = [],
  onClose,
  onResend,
  onOpenId,
}: {
  proposal: Proposal;
  seedState?: SeedState | null;
  classes?: EpisodeClass[];
  onClose: () => void;
  onResend?: () => void;
  /** Opens the other end of a resend, when it is still in the feed. */
  onOpenId?: (id: string) => void;
}) {
  const status = PROPOSAL_STATUS[p.status] ?? { label: p.status, tone: 'neutral' as const };
  const seedRefused = p.status === 'rejected' && isSeedRefusal(p.note);
  const result = p.result ?? null;
  const str = (k: string) => (typeof result?.[k] === 'string' ? (result[k] as string) : null);
  const reasons = result?.reasons ?? [];
  const note = resultNote(p);
  const links = p.source_links ?? [];
  const sources = p.sources ?? [];
  const video = p.motion != null || !!p.motion_brief || !!p.video_key;
  // v2.15: a source the intake read at another URL than the one cited.
  const redirects = (Array.isArray(result?.sourceRedirects) ? (result.sourceRedirects as unknown[]) : []).filter(
    (r): r is { url: string; finalUrl: string } =>
      !!r && typeof (r as { url?: unknown }).url === 'string' && typeof (r as { finalUrl?: unknown }).finalUrl === 'string',
  );
  return (
    <Drawer open onClose={onClose} label="Sent proposal" width="wide">
      <header className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip tone={status.tone}>{seedRefused ? 'seed refused' : status.label}</Chip>
          {seedState && (
            <Chip tone={seedState.tone} title={seedState.title}>
              {seedState.label}
            </Chip>
          )}
          <Chip tone="accent">{p.property_id}</Chip>
          <OriginChip proposal={p} />
          <Chip>{laneLabel(p.lane)}</Chip>
          {p.content_type && <Chip tone="muted">{p.content_type}</Chip>}
          {p.approval?.edited && <Chip tone="muted">edited</Chip>}
          <EpisodeChips proposal={p} classes={classes} />
        </div>
        <button onClick={onClose} aria-label="Close" className="cursor-pointer" style={{ background: 'transparent', border: 'none', color: 'inherit' }}>
          <X size={16} />
        </button>
      </header>

      <p role="note" data-record-note className="text-ui-11-5" style={{ color: 'var(--color-text-tertiary)' }}>
        This is Hermes’s record of what was sent, not the outbox file Foundry read.
      </p>

      <ResendLinks proposal={p} onOpenId={onOpenId} />

      {isWaiting(p) && (
        <p className="text-ui-12" style={{ color: 'var(--color-text-secondary)' }}>
          Waiting for the intake: Foundry reads it at :20 past the hour. It can’t be changed or withdrawn from here.
        </p>
      )}

      {(reasons.length > 0 || note || seedRefused) && (
        <section className="flex flex-col gap-1 rounded-lg p-3" style={{ border: '1px solid var(--color-error)' }} aria-label="Why it was refused">
          {reasons.length > 0 && <span style={{ color: 'var(--color-error)' }}>{reasonsLine(reasons)}</span>}
          {note && (
            <span data-intake-note className="whitespace-pre-wrap break-words" style={{ color: 'var(--color-text)' }}>
              {note}
            </span>
          )}
          {seedRefused && <span style={{ color: 'var(--color-text)' }}>{p.note}</span>}
        </section>
      )}

      <section className="flex flex-col gap-1.5" aria-label="Text">
        <span className="text-ui-11 uppercase tracking-wide" style={{ color: 'var(--color-text-tertiary)' }}>
          Text
        </span>
        <p className="whitespace-pre-wrap break-words text-ui-13" style={{ color: 'var(--color-text)' }}>
          {p.topic}
        </p>
      </section>

      <dl className="flex flex-col gap-2">
        {p.rationale && <Field label="Why">{p.rationale}</Field>}
        {p.pillar_hint && <Field label="Pillar">{p.pillar_hint}</Field>}
        {p.product_handle && <Field label="Product">{p.product_handle}</Field>}
        {links.length > 0 && (
          <Field label={links.length > 1 ? `Links (${links.length})` : 'Link'}>
            <Links urls={links} />
          </Field>
        )}
        {sources.length > 0 && (
          <Field label={`Sources (${sources.length})`}>
            <Links urls={sources} numbered />
          </Field>
        )}
        {isEpisodeProposal(p) && p.target_minutes != null && <Field label="Target minutes">{p.target_minutes}</Field>}
        {p.target_queries && p.target_queries.length > 0 && <Field label="Target queries">{p.target_queries.join(', ')}</Field>}
        <Field label="Priority">{p.priority ?? '2 (default)'}</Field>
        {video && (
          <Field label="Video">
            {[p.motion ? `motion ${p.motion}` : '', p.motion_brief ? `beat: ${p.motion_brief}` : '', p.video_key ? `clip ${p.video_key}` : '']
              .filter(Boolean)
              .join(' · ')}
          </Field>
        )}
        {p.format && <Field label="Format">{humanize(p.format)}</Field>}
        {p.note && !seedRefused && <Field label="Your note">{p.note}</Field>}
        {p.approval && (
          <Field label="Approved">
            {[p.approval.at ? shortDateTime(p.approval.at) : '', p.approval.by ? `by ${p.approval.by}` : '', p.approval.via ? `via ${p.approval.via}` : '', p.approval.edited ? 'edited' : 'as proposed']
              .filter(Boolean)
              .join(' · ')}
          </Field>
        )}
        {result && (
          <Field label="Intake result">
            {[str('status') ?? '', str('decidedAt') ? shortDateTime(str('decidedAt')) : '', str('signalId') ? `signal ${str('signalId')}` : '']
              .filter(Boolean)
              .join(' · ') || 'no detail'}
          </Field>
        )}
        {redirects.length > 0 && (
          <Field label="Read elsewhere">
            <ul className="flex flex-col gap-0.5" data-redirects>
              {redirects.map((r) => (
                <li key={r.url} className="break-all">
                  {r.url} → {r.finalUrl}
                </li>
              ))}
            </ul>
          </Field>
        )}
        {seedState?.episodeId && <Field label="Studio">Episode {seedState.episodeId}, on the Studio page</Field>}
        <Field label="Created">{shortDateTime(p.created_at)}</Field>
        <Field label="Proposal id">
          <code>{p.id}</code>
        </Field>
      </dl>

      {onResend && (
        <div className="flex flex-col gap-1.5">
          <div>
            <SmallButton tone="accent" onClick={onResend} title="Open the seed composer filled from this one">
              <Send size={11} /> Send again with changes
            </SmallButton>
          </div>
          <span className="text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
            It goes as a new seed with a new id. This record stays as it is.
          </span>
        </div>
      )}
    </Drawer>
  );
}

/**
 * The Proposals panel's second tab: every approved proposal and operator seed
 * of the feed's 30 days, grouped by where it is. Refused and waiting come
 * first; a row opens the read-only record; "Send again" is on refused rows only
 * (a waiting seed can't be withdrawn, and a queued one is Foundry's to change),
 * and once: Hermes refuses a second resend of the same proposal (v1.37).
 */
export function SentList({
  recent,
  showProperty,
  states = {},
  classesByProperty = {},
  canResend,
  onResend,
  initialOpen = null,
}: {
  recent: Proposal[];
  showProperty: boolean;
  /** `seedStates`: queued seeds' places by signal id. */
  states?: Record<string, SeedState>;
  classesByProperty?: Record<string, EpisodeClass[]>;
  canResend?: (p: Proposal) => boolean;
  onResend?: (p: Proposal) => void;
  /** For tests: the drawer open on this proposal. */
  initialOpen?: string | null;
}) {
  const [openId, setOpenId] = useState<string | null>(initialOpen);
  const [allQueued, setAllQueued] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const groups = sentGroups(recent);
  const open = openId ? recent.find((p) => p.id === openId) ?? null : null;
  const resend = (p: Proposal) => (onResend && canResend?.(p) ? () => onResend(p) : undefined);
  // The other end of a resend opens only while the feed still carries it.
  const openOther = (p: Proposal) =>
    [p.resent_as, p.resent_from].some((id) => id && recent.some((r) => r.id === id))
      ? (id: string) => recent.some((r) => r.id === id) && setOpenId(id)
      : undefined;
  const rows = (list: Proposal[], name: string) => (
    <ul className="flex flex-col gap-2" data-group={name}>
      {list.map((p) => (
        <DecidedItem
          key={p.id}
          proposal={p}
          showProperty={showProperty}
          seedState={seedStateOf(p, states)}
          onOpen={() => setOpenId(p.id)}
          onResend={resend(p)}
          onOpenId={openOther(p)}
        />
      ))}
    </ul>
  );

  if (recent.length === 0) return <Quiet>Nothing sent or decided in the last 30 days.</Quiet>;
  const queued = allQueued ? groups.queued : groups.queued.slice(0, QUEUED_VISIBLE);
  return (
    <div className="flex flex-col gap-3">
      <Group title="Refused" count={groups.refused.length} hint="Refused by Foundry’s intake, or a seed Hermes refused">
        {groups.refused.length === 0 ? <Quiet>Nothing was refused.</Quiet> : rows(groups.refused, 'refused')}
      </Group>
      <Group title="Waiting for the intake" count={groups.waiting.length} hint="Approved; Foundry’s intake reads the outbox at :20 past the hour">
        {groups.waiting.length === 0 ? <Quiet>Nothing is waiting for the intake.</Quiet> : rows(groups.waiting, 'waiting')}
      </Group>
      {groups.queued.length > 0 && (
        <Group title="Queued" count={groups.queued.length} hint="Queued in Foundry by the intake">
          {rows(queued, 'queued')}
          {groups.queued.length > QUEUED_VISIBLE && (
            <div>
              <SmallButton onClick={() => setAllQueued((a) => !a)} data-more>
                {allQueued ? 'Show fewer' : `Show all ${groups.queued.length}`}
              </SmallButton>
            </div>
          )}
        </Group>
      )}
      {groups.closed.length > 0 && (
        <div className="flex flex-col gap-2">
          <button
            onClick={() => setShowClosed((o) => !o)}
            className="flex items-center gap-1.5 text-ui-11 uppercase tracking-wide cursor-pointer"
            style={{ background: 'transparent', border: 'none', padding: 0, color: 'var(--color-text-tertiary)' }}
            aria-expanded={showClosed}
          >
            Rejected and expired ({groups.closed.length}) {showClosed ? '▾' : '▸'}
          </button>
          {showClosed && rows(groups.closed, 'closed')}
        </div>
      )}
      {open && (
        <SentDrawer
          proposal={open}
          seedState={seedStateOf(open, states)}
          classes={classesByProperty[open.property_id] ?? []}
          onClose={() => setOpenId(null)}
          onOpenId={openOther(open)}
          onResend={
            resend(open)
              ? () => {
                  setOpenId(null);
                  resend(open)?.();
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
