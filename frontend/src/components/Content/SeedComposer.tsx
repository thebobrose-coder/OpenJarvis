import { useState } from 'react';
import { PackageCheck, Send, Sprout, X } from 'lucide-react';
import {
  EPISODE_LIMITS,
  HANDLE_RE,
  SEED_LIMITS,
  type EpisodeClass,
  type ContentSeedbank,
  type Lane,
  type Proposal,
  type SeedBody,
  type SeedbankProperty,
  type ThesisPrompt,
  type VerifyResult,
} from '../../lib/content-api';
import { DashboardPanel } from '../Dashboard/DashboardPanel';
import { Chip, Segmented, SmallButton } from '../shared/ui';
import { PROPOSAL_STATUS, humanize, isPdfUrl, isSeedRefusal, laneLabel, pdfProblem } from './format';
import { QueryChips, cleanQueries, deskLabel, deskLanes, tagAllowed } from './ProposalsQueue';
import { VideoFields, assetKeyProblem, beatEnabled, choiceOf, videoAllowed, type MotionChoice } from './Video';

const PRIORITIES = ['1', '2', '3'] as const;
const DEFAULT_PRIORITY = 2;

const field = {
  background: 'var(--color-surface)',
  color: 'var(--color-text)',
  border: '1px solid var(--color-border)',
} as const;

/** What the composer opens with: empty ("New seed"), from a thesis prompt, or from a refused proposal ("Send again"). */
export interface SeedDraft {
  property_id: string;
  lane: string;
  text: string;
  url: string;
  source_prompt_id?: string;
  /** v1.17, the episode lane: the class and the sources to start from. */
  episode_class?: string;
  sources?: string[];
  // "Send again" (v1.37): the rest of the old proposal's fields, and what the seed can't carry.
  pillar?: string;
  product?: string;
  queries?: string[];
  priority?: number;
  minutes?: number;
  video?: { choice: MotionChoice; beat: string; assetKey: string };
  /** Every link (up to five); `url` is the first. */
  links?: string[];
  /** The companion-episode tag (long-form only). */
  tag?: { cls: string; minutes: number | null };
  /** A desk proposal's desk: `lane` is then the property's lane of the same content type. */
  desk?: string;
  /** The refused proposal this draft was filled from; sent as `resent_from`. */
  resend_of?: string;
  /** One plain line: what a resend is, and anything it does not carry. */
  notice?: string;
}

/** A property's lanes a seed may target: seedable or operator-only, never a feed lane. */
export const seedableLanes = (p: SeedbankProperty): Lane[] =>
  p.lanes.filter((l) => (l.seedable || l.operator_only) && !l.feed_lane && !l.lane.startsWith('feed:'));

export const seedProperties = (seedbank: ContentSeedbank | null): SeedbankProperty[] =>
  (seedbank?.properties ?? []).filter((p) => p.active !== false && seedableLanes(p).length > 0);

export const isShortForm = (lane: Lane) => lane.lane === 'short' || lane.content_type === 'short';

/** The studio's long-form YouTube lane (v1.17). */
export const isEpisode = (lane: Lane) => lane.lane === 'episode' || lane.content_type === 'episode';

/** Target queries: long-form only, never on an operator-only thesis (v1.10, 0008 A1 D6), never on episodes (v1.17). */
export const queriesAllowed = (lane: Lane) => !isShortForm(lane) && !lane.operator_only && !isEpisode(lane);

/** The Video control (v1.14): a lane the property's bundle `motion` lists, never long-form, the thesis or an episode. */
export const seedVideoAllowed = (prop: SeedbankProperty | undefined, lane: Lane | undefined) =>
  !!prop && !!lane && !isEpisode(lane) && videoAllowed(prop.motion, lane.lane, lane.content_type);

/** Sources as typed: one per line, trimmed, empties dropped. */
export const parseSources = (text: string) =>
  text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

/** The operator-only class a thesis prompt may seed as an episode ("Seed as a <class>"). */
export function promptEpisodeClass(prompt: ThesisPrompt, seedbank: ContentSeedbank | null): EpisodeClass | null {
  const prop = seedProperties(seedbank).find((p) => p.id === prompt.property_id);
  if (!prop || !seedableLanes(prop).some(isEpisode)) return null;
  return (prop.episode_classes ?? []).find((c) => c.operator_only) ?? null;
}

/** The title Foundry's intake takes for a long-form seed: line 1, at most 120 characters. */
export function seedTitle(text: string): string {
  const first = text.trim().split(/\r?\n/)[0] ?? '';
  return first.trim().slice(0, SEED_LIMITS.title);
}

export function emptyDraft(seedbank: ContentSeedbank | null, propertyId?: string): SeedDraft {
  const props = seedProperties(seedbank);
  const prop = props.find((p) => p.id === propertyId) ?? props[0];
  return { property_id: prop?.id ?? '', lane: prop ? seedableLanes(prop)[0]?.lane ?? '' : '', text: '', url: '' };
}

/** "Seed this": the prompt's property and its thesis lane, signal + why it matters, the first link. */
export function draftFromPrompt(prompt: ThesisPrompt, seedbank: ContentSeedbank | null): SeedDraft {
  const prop = seedProperties(seedbank).find((p) => p.id === prompt.property_id);
  const lanes = prop ? seedableLanes(prop) : [];
  const lane =
    lanes.find((l) => l.content_type === 'thesis' && l.operator_only) ??
    lanes.find((l) => l.content_type === 'thesis') ??
    lanes.find((l) => !isShortForm(l)) ??
    lanes[0];
  const text = [prompt.signal.trim(), (prompt.why_it_matters ?? '').trim()].filter(Boolean).join('\n\n');
  return {
    property_id: prompt.property_id,
    lane: lane?.lane ?? '',
    text: text.slice(0, SEED_LIMITS.text),
    url: (prompt.links ?? []).find((u) => u.startsWith('https://')) ?? '',
    source_prompt_id: prompt.id,
  };
}

/** "Seed as a <class>": the prompt on the episode lane, its links as the sources. */
export function episodeDraftFromPrompt(prompt: ThesisPrompt, seedbank: ContentSeedbank | null): SeedDraft | null {
  const cls = promptEpisodeClass(prompt, seedbank);
  const prop = seedProperties(seedbank).find((p) => p.id === prompt.property_id);
  const lane = prop ? seedableLanes(prop).find(isEpisode) : undefined;
  if (!cls || !lane) return null;
  const text = [prompt.signal.trim(), (prompt.why_it_matters ?? '').trim()].filter(Boolean).join('\n\n');
  return {
    property_id: prompt.property_id,
    lane: lane.lane,
    text: text.slice(0, SEED_LIMITS.text),
    url: '',
    source_prompt_id: prompt.id,
    episode_class: cls.id,
    sources: (prompt.links ?? []).filter((u) => u.startsWith('https://')).slice(0, EPISODE_LIMITS.sources),
  };
}

const httpsLinks = (p: Pick<Proposal, 'source_links'>) => (p.source_links ?? []).filter((u) => u.startsWith('https://'));

/** The lane's shape as the tag rule reads it. */
const tagLane = (lane: Lane, classes: EpisodeClass[]) => tagAllowed({ lane: lane.lane, content_type: lane.content_type }, classes);

/**
 * What a resend is, as one line (v1.37): Hermes links the two records and keeps
 * the rationale, evidence and origin. The line names what still isn't carried.
 */
export function resendNotice(p: Proposal, lane: Lane): string {
  const dropped: string[] = [];
  const links = httpsLinks(p);
  if (!isEpisode(lane) && links.length > SEED_LIMITS.links) dropped.push(`${links.length - SEED_LIMITS.links} of ${links.length} links (a seed takes ${SEED_LIMITS.links})`);
  if (p.format) dropped.push(`its format (${humanize(p.format)})`);
  const base = 'This goes as a new seed with a new id, linked to the refused one; Hermes keeps its rationale, evidence and origin.';
  return dropped.length ? `${base} Not carried: ${dropped.join('; ')}.` : base;
}

/**
 * "Send again": the composer filled from a refused proposal, on the same lane.
 * A desk proposal goes back to its desk (the seedbank's proposable feed lanes;
 * the composer's lane is then the property's lane of the same content type).
 * Null when a seed can't target that lane (any other feed lane, an unknown
 * lane, a property with no seedable lane): no button there.
 */
export function draftFromProposal(p: Proposal, seedbank: ContentSeedbank | null): SeedDraft | null {
  const prop = seedProperties(seedbank).find((x) => x.id === p.property_id);
  if (!prop) return null;
  const desk = p.lane.startsWith('feed:');
  if (desk && !deskLanes(prop).includes(p.lane)) return null;
  const lanes = seedableLanes(prop);
  const lane = desk ? lanes.find((l) => !!p.content_type && l.content_type === p.content_type) : lanes.find((l) => l.lane === p.lane);
  if (!lane) return null;
  const episode = isEpisode(lane);
  const links = episode ? [] : httpsLinks(p).slice(0, SEED_LIMITS.links);
  const draft: SeedDraft = {
    property_id: p.property_id,
    lane: lane.lane,
    text: (p.topic ?? '').slice(0, SEED_LIMITS.text),
    url: links[0] ?? '',
    resend_of: p.id,
    notice: resendNotice(p, lane),
  };
  if (links.length) draft.links = links;
  if (desk) draft.desk = p.lane;
  if (p.pillar_hint && (prop.pillars ?? []).some((x) => x.id === p.pillar_hint)) draft.pillar = p.pillar_hint;
  if (p.product_handle) draft.product = p.product_handle;
  if ((desk || queriesAllowed(lane)) && p.target_queries?.length) draft.queries = [...p.target_queries];
  if (p.priority != null) draft.priority = p.priority;
  if (episode) {
    draft.episode_class = p.episode_class ?? '';
    draft.sources = (p.sources ?? []).slice(0, EPISODE_LIMITS.sources);
    if (p.target_minutes != null) draft.minutes = p.target_minutes;
  }
  if (p.episode?.class && tagLane(lane, prop.episode_classes ?? [])) {
    draft.tag = { cls: p.episode.class, minutes: p.episode.target_minutes ?? null };
  }
  if (seedVideoAllowed(prop, lane) && (p.motion != null || p.motion_brief || p.video_key)) {
    draft.video = { choice: choiceOf(p.motion), beat: p.motion_brief ?? '', assetKey: p.video_key ?? '' };
  }
  return draft;
}

export interface SeedForm {
  property_id: string;
  text: string;
  pillar: string;
  product: string;
  url: string;
  queries: string[];
  priority: number;
  source_prompt_id?: string;
  /** v1.14, only where the Video control shows. */
  video?: { choice: MotionChoice; beat: string; assetKey: string };
  /** v1.17, only on the episode lane. */
  episode?: { cls: string; sources: string[]; minutes: number };
  // v1.37 (§6.6.1).
  /** Every link, up to five; when given it stands in for `url`. */
  links?: string[];
  /** The companion-episode tag: an empty class is none; null minutes is the default. */
  tag?: { cls: string; minutes: number | null };
  /** A desk lane, on a resend of a desk proposal. */
  desk?: string;
  resent_from?: string;
}

/** The form's links: the list when the composer gives one, else the single `url`. */
export const formLinks = (form: Pick<SeedForm, 'links' | 'url'>): string[] =>
  (form.links ?? [form.url]).map((u) => u.trim()).filter(Boolean);

const minutesOk = (m: number | null) => m == null || (Number.isInteger(m) && m >= EPISODE_LIMITS.minMinutes && m <= EPISODE_LIMITS.maxMinutes);

/** The body Queue sends: only the bridge's keys, empty fields left out. */
export function seedBody(form: SeedForm, lane: Lane): SeedBody {
  const body: SeedBody = { property_id: form.property_id, content_type: lane.content_type, text: form.text.trim() };
  if (form.pillar) body.pillar_hint = form.pillar;
  if (form.product.trim()) body.product_handle = form.product.trim();
  // One link goes as `url`, several as `source_links`: Hermes refuses both together.
  const links = isEpisode(lane) ? [] : formLinks(form);
  if (links.length === 1) body.url = links[0];
  else if (links.length > 1) body.source_links = links;
  if (form.tag?.cls && !isEpisode(lane) && !isShortForm(lane)) {
    body.episode = { class: form.tag.cls, ...(form.tag.minutes != null ? { target_minutes: form.tag.minutes } : {}) };
  }
  if (form.desk) body.lane = form.desk;
  if (form.resent_from) body.resent_from = form.resent_from;
  if (form.episode && isEpisode(lane)) {
    body.episode_class = form.episode.cls;
    body.sources = form.episode.sources.map((s) => s.trim()).filter(Boolean);
    body.target_minutes = form.episode.minutes;
  }
  // A desk seed may carry target queries; an untagged thesis takes none.
  const queries = form.desk || queriesAllowed(lane) ? cleanQueries(form.queries) : [];
  if (queries.length) body.target_queries = queries;
  body.priority = form.priority;
  if (form.source_prompt_id) body.source_prompt_id = form.source_prompt_id;
  if (form.video) {
    // The lane default, an empty beat and an empty key are left out.
    if (form.video.choice !== 'default') body.motion = form.video.choice;
    const beat = form.video.beat.trim();
    if (beat && beatEnabled(form.video.choice)) body.motion_brief = beat;
    if (form.video.assetKey.trim()) body.video_asset_key = form.video.assetKey.trim();
  }
  return body;
}

/** What stops Queue, checked as the bridge checks it. */
export function seedProblems(form: SeedForm, lane: Lane | undefined, verify: VerifyResult | null): string[] {
  const out: string[] = [];
  if (!form.property_id || !lane) out.push('Pick a property and a lane.');
  const text = form.text.trim();
  if (!text) out.push('Write the seed text.');
  if (text.length > SEED_LIMITS.text) out.push(`Text is over ${SEED_LIMITS.text} characters.`);
  const product = form.product.trim();
  if (product && !HANDLE_RE.test(product)) out.push('Product handle: lowercase letters, digits and hyphens only.');
  if (product && verify?.state === 'not_found') out.push('That product handle is not in the store.');
  const links = lane && isEpisode(lane) ? [] : formLinks(form);
  if (links.some((u) => !u.startsWith('https://') || u.length > SEED_LIMITS.url)) {
    out.push(`${form.links ? 'Each link' : 'URL'} must start https:// and be at most ${SEED_LIMITS.url} characters.`);
  }
  if (links.length > SEED_LIMITS.links) out.push(`Give at most ${SEED_LIMITS.links} links.`);
  if (form.tag?.cls) {
    if (links.length === 0) out.push('A companion episode needs at least one link: the links become its sources.');
    if (!minutesOk(form.tag.minutes)) out.push(`Companion episode minutes: a whole number ${EPISODE_LIMITS.minMinutes}–${EPISODE_LIMITS.maxMinutes}, or blank for the default.`);
    for (const u of links.filter(isPdfUrl)) out.push(pdfProblem('source_links', u));
  }
  const keyProblem = form.video ? assetKeyProblem(form.video.assetKey, form.property_id) : null;
  if (keyProblem) out.push(keyProblem);
  if (lane && isEpisode(lane)) {
    const ep = form.episode;
    if (!ep?.cls) out.push('Pick the episode class.');
    const sources = (ep?.sources ?? []).map((s) => s.trim()).filter(Boolean);
    if (sources.length < 1 || sources.length > EPISODE_LIMITS.sources) out.push(`Give 1–${EPISODE_LIMITS.sources} sources.`);
    if (sources.some((s) => !s.startsWith('https://') || s.length > SEED_LIMITS.url)) {
      out.push(`Each source starts https:// and is at most ${SEED_LIMITS.url} characters.`);
    }
    const m = ep?.minutes;
    if (m == null || !Number.isInteger(m) || m < EPISODE_LIMITS.minMinutes || m > EPISODE_LIMITS.maxMinutes) {
      out.push(`Target minutes: a whole number ${EPISODE_LIMITS.minMinutes}–${EPISODE_LIMITS.maxMinutes}.`);
    }
    for (const u of sources.filter(isPdfUrl)) out.push(pdfProblem('sources', u));
  }
  return out;
}

function Label({ children }: { children: string }) {
  return (
    <span className="text-ui-10-5 uppercase tracking-wide" style={{ color: 'var(--color-text-tertiary)' }}>
      {children}
    </span>
  );
}

export function VerifyLine({ verify }: { verify: VerifyResult | 'checking' | null }) {
  if (verify == null) return null;
  const [color, text] =
    verify === 'checking'
      ? ['var(--color-text-tertiary)', 'Checking…']
      : verify.state === 'found'
        ? ['var(--color-success)', `Found${verify.title ? `: ${verify.title}` : ''}${verify.source ? ` (${verify.source})` : ''}`]
        : verify.state === 'not_found'
          ? ['var(--color-error)', 'Not found in the store']
          : ['var(--color-warning)', `Couldn’t check (${verify.reason}); you can still queue, the intake checks again`];
  return (
    <span role="status" className="text-ui-11" style={{ color }}>
      {text}
    </span>
  );
}

/** After Queue: the proposal id, then the item's progress as Hermes reports it. */
export function SeedSent({
  proposalId,
  proposal,
  lanePositions,
}: {
  proposalId: string;
  /** The item in `content_proposals`, once Hermes has picked the seed up. */
  proposal?: Proposal | null;
  lanePositions?: Record<string, number>;
}) {
  const status = proposal ? PROPOSAL_STATUS[proposal.status] ?? { label: proposal.status, tone: 'neutral' as const } : null;
  const signalId = typeof proposal?.result?.signalId === 'string' ? (proposal.result.signalId as string) : null;
  const position = signalId ? lanePositions?.[signalId] : undefined;
  const reasons = proposal?.status === 'intake_rejected' ? proposal.result?.reasons ?? [] : [];
  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-lg p-3" style={{ border: '1px solid var(--color-accent-subtle)', background: 'var(--color-bg)' }}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Chip tone="success">sent</Chip>
        <span className="text-ui-11-5" style={{ color: 'var(--color-text-secondary)' }}>
          Proposal <code>{proposalId}</code>
        </span>
        {status && <Chip tone={status.tone}>{status.label}</Chip>}
        {position != null && <Chip tone="accent">lane position {position}</Chip>}
      </div>
      {!proposal && (
        <span className="text-ui-11-5" style={{ color: 'var(--color-text-tertiary)' }}>
          Hermes checks it within about 2 minutes; Foundry’s intake queues it at :20, or now with Run intake now.
        </span>
      )}
      {proposal && isSeedRefusal(proposal.note) && (
        <span className="text-ui-11-5" style={{ color: 'var(--color-error)' }}>
          {proposal.note}
        </span>
      )}
      {reasons.length > 0 && (
        <span className="text-ui-11-5" style={{ color: 'var(--color-error)' }}>
          Intake reasons: {reasons.map(humanize).join(', ')}
        </span>
      )}
    </div>
  );
}

/**
 * The operator's own seed for any active property and any seedable or
 * operator-only lane (contract v1.16). Hermes carries it to Foundry's outbox;
 * it is born approved, so the only checks left are Hermes's and the intake's.
 * Opened empty from the header or pre-filled by a thesis prompt's "Seed this".
 */
export function SeedComposer({
  seedbank,
  draft,
  proposals = [],
  lanePositions,
  onQueue,
  onVerify,
  onClose,
  initialSent = null,
  initialVerify = null,
}: {
  seedbank: ContentSeedbank | null;
  draft: SeedDraft;
  /** Pending and recently decided proposals, to follow a sent seed. */
  proposals?: Proposal[];
  lanePositions?: Record<string, number>;
  /** Resolves to the proposal id Hermes minted. */
  onQueue: (body: SeedBody) => Promise<string>;
  onVerify: (property: string, handle: string) => Promise<VerifyResult>;
  onClose: () => void;
  /** For tests. */
  initialSent?: string | null;
  initialVerify?: VerifyResult | null;
}) {
  const props = seedProperties(seedbank);
  const [propertyId, setPropertyId] = useState(draft.property_id);
  const [laneKey, setLaneKey] = useState(draft.lane);
  const [text, setText] = useState(draft.text);
  const [pillar, setPillar] = useState(draft.pillar ?? '');
  const [product, setProduct] = useState(draft.product ?? '');
  const [verify, setVerify] = useState<VerifyResult | 'checking' | null>(initialVerify);
  const [linksText, setLinksText] = useState((draft.links ?? [draft.url]).filter(Boolean).join('\n'));
  const [tagCls, setTagCls] = useState(draft.tag?.cls ?? '');
  const [tagMinutesText, setTagMinutesText] = useState(draft.tag?.minutes != null ? String(draft.tag.minutes) : '');
  const [desk, setDesk] = useState(draft.desk ?? '');
  const [queries, setQueries] = useState<string[]>(draft.queries ?? []);
  const [priority, setPriority] = useState(draft.priority ?? DEFAULT_PRIORITY);
  const [choice, setChoice] = useState<MotionChoice>(draft.video?.choice ?? 'default');
  const [beat, setBeat] = useState(draft.video?.beat ?? '');
  const [assetKey, setAssetKey] = useState(draft.video?.assetKey ?? '');
  const [episodeClass, setEpisodeClass] = useState(draft.episode_class ?? '');
  const [sourcesText, setSourcesText] = useState((draft.sources ?? []).join('\n'));
  const [minutes, setMinutes] = useState<number>(draft.minutes ?? EPISODE_LIMITS.defaultMinutes);
  const [phase, setPhase] = useState<'editing' | 'sending' | 'sent'>(initialSent ? 'sent' : 'editing');
  const [sentId, setSentId] = useState<string | null>(initialSent);
  const [error, setError] = useState<string | null>(null);

  const prop = props.find((p) => p.id === propertyId);
  const lanes = prop ? seedableLanes(prop) : [];
  const lane = lanes.find((l) => l.lane === laneKey);
  const pillars = prop?.pillars ?? [];
  const showVideo = seedVideoAllowed(prop, lane);
  const episode = !!lane && isEpisode(lane);
  const classes = prop?.episode_classes ?? [];
  const chosenClass = classes.find((c) => c.id === episodeClass);
  const fromPrompt = !!draft.source_prompt_id && propertyId === draft.property_id;
  // The draft's own property and lane: the resend link and the desk hold only there.
  const asDrafted = propertyId === draft.property_id && laneKey === draft.lane;
  const desks = prop && draft.desk && asDrafted ? deskLanes(prop) : [];
  const onDesk = desks.includes(desk) ? desk : '';
  const showTag = !!lane && !onDesk && tagLane(lane, classes);
  const tagMinutes = tagMinutesText.trim() === '' ? null : Number(tagMinutesText.trim());
  const form: SeedForm = {
    property_id: propertyId,
    text,
    pillar,
    product,
    url: '',
    links: parseSources(linksText),
    tag: showTag ? { cls: tagCls, minutes: tagMinutes } : undefined,
    desk: onDesk || undefined,
    resent_from: draft.resend_of && propertyId === draft.property_id ? draft.resend_of : undefined,
    queries,
    priority,
    source_prompt_id: fromPrompt ? draft.source_prompt_id : undefined,
    video: showVideo ? { choice, beat, assetKey } : undefined,
    episode: episode ? { cls: episodeClass, sources: parseSources(sourcesText), minutes } : undefined,
  };
  const checked = verify === 'checking' ? null : verify;
  const problems = seedProblems(form, lane, checked);
  const body = lane ? seedBody(form, lane) : null;
  const longForm = lane ? !isShortForm(lane) && !isEpisode(lane) : false;
  const handleOk = HANDLE_RE.test(product.trim());

  const pickProperty = (id: string) => {
    setPropertyId(id);
    const next = props.find((p) => p.id === id);
    setLaneKey(next ? seedableLanes(next)[0]?.lane ?? '' : '');
    setPillar('');
    setVerify(null);
    setEpisodeClass('');
  };

  const check = async () => {
    setVerify('checking');
    setVerify(await onVerify(propertyId, product.trim()));
  };

  const queue = async () => {
    if (!body || problems.length) return;
    setPhase('sending');
    setError(null);
    try {
      setSentId(await onQueue(body));
      setPhase('sent');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Not queued; try again.');
      setPhase('editing');
    }
  };

  const sentProposal = sentId ? proposals.find((p) => p.id === sentId) ?? null : null;

  return (
    <DashboardPanel
      icon={Sprout}
      title={draft.resend_of ? 'Send again' : fromPrompt ? 'Seed this prompt' : 'New seed'}
      tag={prop ? prop.id : undefined}
      size="full"
      actions={
        <SmallButton onClick={onClose} title="Close the composer">
          <X size={11} /> Close
        </SmallButton>
      }
    >
      {phase === 'sent' && sentId ? (
        <SeedSent proposalId={sentId} proposal={sentProposal} lanePositions={lanePositions} />
      ) : props.length === 0 ? (
        <p className="text-ui-12" style={{ color: 'var(--color-text-tertiary)' }}>
          No seedable property in the seedbank yet.
        </p>
      ) : (
        <div role="group" aria-label="Compose a seed" className="flex flex-col gap-2.5">
          {draft.notice && (
            <p role="note" data-resend-note className="rounded-md px-2 py-1.5 text-ui-11-5" style={{ border: '1px solid var(--color-warning)', color: 'var(--color-text-secondary)' }}>
              {draft.notice}
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <Label>Property</Label>
              <select value={propertyId} onChange={(e) => pickProperty(e.target.value)} className="rounded-md px-1.5 py-1 text-ui-12 cursor-pointer" style={field}>
                {props.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-col gap-1">
              <Label>Lane</Label>
              <div className="flex flex-wrap items-center gap-1.5">
                <Segmented
                  ariaLabel="Lane"
                  value={laneKey}
                  onChange={setLaneKey}
                  options={lanes.map((l) => ({ value: l.lane, label: `${laneLabel(l.lane)} · ${l.content_type}` }))}
                />
                {lane?.operator_only && (
                  <Chip tone="warning" title="Only you seed this lane; Hermes never proposes it">
                    operator-only
                  </Chip>
                )}
              </div>
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span className="flex items-center justify-between gap-2">
              <Label>Text</Label>
              <span className="text-ui-10-5" style={{ color: text.trim().length > SEED_LIMITS.text ? 'var(--color-error)' : 'var(--color-text-tertiary)' }}>
                {text.trim().length} / {SEED_LIMITS.text}
              </span>
            </span>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, SEED_LIMITS.text + 200))}
              rows={longForm ? 10 : 4}
              placeholder={longForm ? 'Title on the first line, then the seed' : episode ? 'The episode topic' : 'The seed topic'}
              className="w-full rounded-md px-2 py-1.5 text-ui-12-5 resize-y"
              style={field}
            />
            {longForm && seedTitle(text) && (
              <span className="text-ui-11-5" style={{ color: 'var(--color-text-secondary)' }}>
                Title: <strong style={{ color: 'var(--color-text)' }}>{seedTitle(text)}</strong>
              </span>
            )}
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <Label>Pillar</Label>
              <select value={pillar} onChange={(e) => setPillar(e.target.value)} className="rounded-md px-1.5 py-1 text-ui-12 cursor-pointer" style={field}>
                <option value="">None</option>
                {pillars.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-col gap-1">
              <Label>Product</Label>
              <span className="flex items-center gap-1.5">
                <input
                  value={product}
                  onChange={(e) => {
                    setProduct(e.target.value.slice(0, 120));
                    setVerify(null);
                  }}
                  placeholder="Product handle (optional)"
                  aria-label="Product handle"
                  className="flex-1 min-w-0 rounded-md px-2 py-1 text-ui-12"
                  style={field}
                />
                <SmallButton onClick={() => void check()} disabled={!handleOk || verify === 'checking'} title="Is this handle in the property's store?">
                  <PackageCheck size={11} /> Verify
                </SmallButton>
              </span>
              <VerifyLine verify={verify} />
            </div>
          </div>

          {episode && (
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2" role="group" aria-label="Episode">
              <label className="flex flex-col gap-1">
                <Label>Episode class</Label>
                <span className="flex items-center gap-1.5">
                  <select value={episodeClass} onChange={(e) => setEpisodeClass(e.target.value)} className="flex-1 rounded-md px-1.5 py-1 text-ui-12 cursor-pointer" style={field} aria-label="Episode class">
                    <option value="">Pick a class</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.operator_only ? ' (yours only)' : ''}
                      </option>
                    ))}
                  </select>
                  {chosenClass?.operator_only && (
                    <Chip tone="warning" title="Only you seed this class; Hermes never proposes it">
                      operator-only
                    </Chip>
                  )}
                </span>
              </label>
              <label className="flex flex-col gap-1">
                <Label>Target minutes</Label>
                <input
                  type="number"
                  min={EPISODE_LIMITS.minMinutes}
                  max={EPISODE_LIMITS.maxMinutes}
                  step={1}
                  value={minutes}
                  onChange={(e) => setMinutes(Number(e.target.value))}
                  className="w-20 rounded-md px-2 py-1 text-ui-12"
                  style={field}
                />
              </label>
              <label className="flex flex-col gap-1 sm:col-span-2">
                <span className="flex items-center justify-between gap-2">
                  <Label>Sources, one https link per line</Label>
                  <span className="text-ui-10-5" style={{ color: 'var(--color-text-tertiary)' }}>
                    {parseSources(sourcesText).length} / {EPISODE_LIMITS.sources}
                  </span>
                </span>
                <textarea
                  value={sourcesText}
                  onChange={(e) => setSourcesText(e.target.value)}
                  rows={3}
                  placeholder="https://… (public primary sources: the studio scripts from these)"
                  className="w-full rounded-md px-2 py-1.5 text-ui-12 resize-y"
                  style={field}
                />
              </label>
            </div>
          )}

          {onDesk && (
            <div className="flex flex-col gap-1">
              <Label>Desk</Label>
              <Segmented ariaLabel="Desk" value={onDesk} onChange={setDesk} options={desks.map((d) => ({ value: d, label: deskLabel(d) }))} />
            </div>
          )}

          {!episode && (
            <label className="flex flex-col gap-1">
              <span className="flex items-center justify-between gap-2">
                <Label>Links, one https link per line (optional)</Label>
                <span className="text-ui-10-5" style={{ color: parseSources(linksText).length > SEED_LIMITS.links ? 'var(--color-error)' : 'var(--color-text-tertiary)' }}>
                  {parseSources(linksText).length} / {SEED_LIMITS.links}
                </span>
              </span>
              <textarea
                value={linksText}
                onChange={(e) => setLinksText(e.target.value)}
                rows={Math.min(SEED_LIMITS.links, Math.max(1, parseSources(linksText).length))}
                placeholder="https:// source link"
                aria-label="Links"
                className="w-full rounded-md px-2 py-1 text-ui-12 resize-y"
                style={field}
              />
            </label>
          )}

          {showTag && (
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2" role="group" aria-label="Companion episode">
              <label className="flex flex-col gap-1">
                <Label>Companion episode</Label>
                <select value={tagCls} onChange={(e) => setTagCls(e.target.value)} className="rounded-md px-1.5 py-1 text-ui-12 cursor-pointer" style={field} aria-label="Companion episode class">
                  <option value="">None</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.operator_only ? ' (yours only)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {tagCls && (
                <label className="flex flex-col gap-1">
                  <Label>Its minutes</Label>
                  <input
                    value={tagMinutesText}
                    onChange={(e) => setTagMinutesText(e.target.value.slice(0, 2))}
                    placeholder={String(EPISODE_LIMITS.defaultMinutes)}
                    aria-label="Companion episode minutes"
                    className="w-20 rounded-md px-2 py-1 text-ui-12"
                    style={field}
                  />
                </label>
              )}
              {tagCls && (
                <span className="text-ui-11 sm:col-span-2" style={{ color: 'var(--color-text-tertiary)' }}>
                  The links above become the episode’s sources: web pages only, no PDFs.
                </span>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2">
            {lane && (onDesk || queriesAllowed(lane)) ? (
              <div className="flex flex-col gap-1">
                <Label>Target queries</Label>
                <QueryChips queries={queries} onChange={setQueries} />
              </div>
            ) : (
              <span />
            )}
            <div className="flex flex-col gap-1">
              <Label>Priority</Label>
              <Segmented
                ariaLabel="Priority"
                value={String(priority) as (typeof PRIORITIES)[number]}
                onChange={(v) => setPriority(Number(v))}
                options={PRIORITIES.map((v) => ({ value: v, label: v === '1' ? '1 low' : v === '3' ? '3 high' : v }))}
              />
            </div>
          </div>

          {showVideo && prop && (
            <VideoFields
              propertyId={prop.id}
              release={prop.motion?.release}
              choice={choice}
              onChoice={setChoice}
              beat={beat}
              onBeat={setBeat}
              assetKey={assetKey}
              onAssetKey={setAssetKey}
            />
          )}

          <details>
            <summary className="cursor-pointer text-ui-11-5" style={{ color: 'var(--color-text-tertiary)' }}>
              What Queue sends
            </summary>
            <pre
              aria-label="Seed JSON"
              className="mt-1.5 rounded-md p-2 text-ui-11 whitespace-pre-wrap break-words max-h-64 overflow-y-auto"
              style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text-secondary)' }}
            >
              {JSON.stringify(body, null, 2)}
            </pre>
          </details>

          {problems.length > 0 && text.trim() && (
            <ul className="text-ui-11-5 pl-4 list-disc" style={{ color: 'var(--color-warning)' }}>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {error && (
            <p role="alert" className="text-ui-11-5" style={{ color: 'var(--color-error)' }}>
              {error}
            </p>
          )}
          <p className="text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
            Your seed, born approved. Hermes checks the lane, pillar and wording; Foundry’s intake, compliance scan and G1 still apply.
            {episode ? ' An episode also waits for your G0 script review in the studio.' : ''}
            {fromPrompt ? ' The prompt is marked used once the seed reaches the outbox.' : ''}
          </p>
          <div className="flex gap-1.5">
            <SmallButton tone="accent" onClick={() => void queue()} disabled={problems.length > 0 || phase === 'sending'}>
              <Send size={11} /> {phase === 'sending' ? 'Queueing…' : 'Queue'}
            </SmallButton>
            <SmallButton onClick={onClose}>Cancel</SmallButton>
          </div>
        </div>
      )}
    </DashboardPanel>
  );
}
