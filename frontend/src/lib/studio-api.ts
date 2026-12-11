/**
 * The studio's Episodes surface (hq 0019 Part B; hq/contracts/foundry-studio.md):
 * Foundry's local studio writes `status.json` and one folder per episode, and
 * the server's /api/studio routes read them. The page writes only the
 * operator's files: the G0 edit and decision, publish.json and the pause flag.
 */
import { apiFetch } from './api';
import { failure } from './http';

export type EpisodeStage =
  | 'queued'
  | 'scripting'
  | 'scripted'
  | 'awaiting-g0'
  | 'rewrite-requested'
  | 'narrating'
  | 'visualizing'
  | 'assembling'
  | 'scanning'
  | 'at-g1'
  | 'publishing'
  | 'submitted'
  | 'upload-failed'
  | 'published'
  | 'stopped'
  | 'rejected';

/** An unclaimed seed in a lane, in lane order (v0.4.5). */
export interface QueuedSeed {
  signalId: string;
  title: string | null;
  episodeClass: string | null;
  createdAt: string | null;
  /** Where the seed came from, e.g. the operator, the intake or a companion post. */
  source: string | null;
  /** A companion seed whose post hasn't been published yet: the studio doesn't claim it. */
  waitingForPost?: boolean;
}

/** An ended or stopped episode whose seed is still claimed (v0.4.5). */
export interface HeldSeed {
  episodeId: string;
  signalId: string;
  stage: EpisodeStage | string;
  title: string | null;
}

export interface StudioLane {
  propertyId: string;
  queued: number;
  inProduction: number;
  published30d: number;
  runwayDays: number;
  queue?: QueuedSeed[];
  heldSeeds?: HeldSeed[];
}

export interface StudioSpend {
  usd: number;
  capUsd: number;
  gpuMinutes: number;
}

/** The bundle's studio block for one channel, as the server passes it. */
export interface StudioChannel {
  channelName: string | null;
  lanePerWeek: number | null;
  cloudCapUsdPerEpisode: number | null;
  cloudCapUsdPerMonth: number | null;
  gpuMinutesCap: number | null;
  firstUnlisted: number | null;
  episodeClasses: { id: string; name: string; operatorOnly: boolean }[];
}

export interface StudioStatus {
  generatedAt: string;
  paused: Record<string, boolean>;
  lanes: StudioLane[];
  /** `signalId` from foundry-studio v0.6.2; absent before it. */
  inFlight: { episodeId: string; propertyId: string; stage: EpisodeStage | string; since: string; stoppedReason?: string; signalId?: string | null }[];
  spend: { month: string } & Record<string, StudioSpend | string>;
  lastRun: { at: string; ok: boolean; advanced: number; note?: string };
  /** v0.5: a paused channel's flag, first line (Hermes's 80 % pause: "date, ledger line, percent"). */
  pauseReasons?: Record<string, string>;
  published: Record<string, number>;
  channels: Record<string, StudioChannel>;
  age_seconds: number | null;
  stale: boolean;
}

export interface EpisodeSummary {
  episodeId: string;
  propertyId: string;
  stage: EpisodeStage | string;
  since: string | null;
  updatedAt: string | null;
  title: string | null;
  topic: string | null;
  episodeClass: string | null;
  targetMinutes: number | null;
  gpuMinutes: number | null;
  spentUsd: number | null;
  durationSeconds: number | null;
  youtubeVisibility: 'unlisted' | 'public' | null;
  postId: string | null;
  stoppedReason: string | null;
  /** The studio's latest note in the current stage: a wait, a refusal or a stop. */
  stageNote: string | null;
  /** v1.37.1: the seed and the proposal the episode came from (the manifest's own keys). */
  signalId?: string | null;
  proposalId?: string | null;
  rewrites: number;
  /** A g0.json is written and waits for the studio's next run. */
  g0Pending: boolean;
  /** v0.4.5: an action.json written and not yet consumed by the studio. */
  actionPending: ActionFile | null;
  /** v0.4.5: the episode ended or stopped but still holds its seed (Requeue seed applies). */
  seedHeld: boolean;
  /** v0.5: the full episode's YouTube URL, once linked. */
  episodeUrl?: string | null;
  /** v0.5: the state of each per-beat Short, in `manifest.shorts[]` order. */
  shortStates?: (ShortState | string)[];
}

/**
 * v0.5 adds `link`: the published episode's URL, which its Shorts wait for.
 * v0.7 adds `rerender`: some beats' stills made again while the cut is assembling.
 */
export type EpisodeAction = 'retry' | 'reject' | 'requeue' | 'link' | 'rerender';

/**
 * v0.7: one beat's main scene and its three sub-scenes, as the operator wants
 * them. The plan edit at G0 and a `rerender` both carry this; `opener` is a
 * rerender's ask for a new opening shot on a motion beat.
 */
export interface SceneEdit {
  beat: number;
  scene: string;
  shots: string[];
  opener?: 'new';
}

/** `action.json` (v0.4.5): consumed once per run, renamed `action.<at>.json`. */
export interface ActionFile {
  action: EpisodeAction;
  note?: string;
  /** `link` only. */
  url?: string;
  /** `rerender` only (v0.7). */
  beats?: SceneEdit[];
  at: string;
}

export interface Claim {
  id: string;
  beat: number;
  text: string;
  /** An https link, "unsourced" (the studio's audit), "" (lore) or `canon:<repo path>[#heading]` (v0.5). */
  source: string;
  kind: 'fact' | 'lore' | 'canon';
}

export type ShortState = 'pending' | 'submitted' | 'at-g1' | 'published' | 'rejected' | 'failed';

/** One per-beat Short of a published episode (v0.5 `manifest.shorts[]`). */
export interface ShortEntry {
  beat: number;
  heading: string;
  state: ShortState | string;
  attempt: number;
  at: string;
  executionArn?: string;
  postId?: string;
  durationSeconds?: number;
  note?: string;
  /** v0.5.1: Postiz's state at the studio's last read, the worse of the two halves. */
  postiz?: PostizCheck;
  /** v0.5.1: both halves published on Postiz's word. */
  confirmedAt?: string;
}

/** v0.5.1: Postiz's state of a post at the studio's last read (`studio/postiz.ts`). */
export interface PostizCheck {
  checkedAt: string;
  kind: 'published' | 'error' | 'waiting' | 'missing' | string;
  /** Postiz's error text, verbatim; a Short's names the provider ("youtube: …"). */
  error?: string;
  /** The post's publishDate at the read; moves when the operator reschedules. */
  publishDate?: string;
}

/** An overlay panel over a scene beat (v0.4): a chart or a timeline. */
export interface BeatOverlay {
  kind: 'chart' | 'timeline' | string;
  chart?: unknown;
  timeline?: { events: { label: string; text: string }[] };
}

export interface BeatVisual {
  /** v0.4: "scene" or "motion"; older plans keep "still", "kinetic", "chart", "timeline", "reference". */
  kind: string;
  prompt?: string;
  lines?: string[];
  timeline?: { events: { label: string; text: string }[] };
  chart?: unknown;
  /** The beat's main scene, one sentence for the image model, and its sub-scenes: framings of it (three from v0.7, two or three before). */
  scene?: string;
  shots?: string[];
  /** v0.4: the beat opens on a motion shot. */
  motion?: boolean;
  overlay?: BeatOverlay;
}

export interface PlanBeat {
  beat: number;
  heading: string;
  words?: number;
  visual?: BeatVisual;
  sound?: string;
  claimIds?: string[];
}

export interface Plan {
  title?: string;
  shortBeat?: number;
  beats: PlanBeat[];
  /** v0.4: the episode's one on-screen sentence, a lower-third on its beat. */
  pullQuote?: { beat: number; text: string };
}

export interface StageEntry {
  stage: string;
  at: string;
  ok: boolean;
  note?: string;
}

export interface Manifest {
  episodeId: string;
  propertyId: string;
  stage: EpisodeStage | string;
  stages: StageEntry[];
  episodeClass?: string;
  targetMinutes?: number;
  sources?: string[];
  topic?: string;
  title?: string;
  operatorEdited?: boolean;
  prescreen?: { passes: number; verdict: 'pass' | 'fail'; reasons: string[] };
  cloud?: { capEpisodeUsd: number; spentUsd: number; omniAllowed: boolean; items: { kind: string; usd: number; at: string; note?: string }[] };
  gpuMinutes?: number;
  durationSeconds?: number;
  rewrites?: number;
  youtubeVisibility?: 'unlisted' | 'public';
  postId?: string;
  stoppedReason?: string;
  /** v0.6: sources the studio could not read and went on without (at least three still read). */
  droppedSources?: { url: string; reason?: string; at?: string }[];
  /** v0.1.4: the source-copy check on the current script; absent on a draft written before it. */
  sourceCopy?: SourceCopyHit[];
  /** v0.4.5: set when a requeue freed the seed back to its lane. */
  seedReleasedAt?: string;
  /** v0.5: repo paths the studio read as canon (never fetched). */
  canonSources?: string[];
  /** v0.5: the beats cut as Shorts once the episode is linked. */
  shortBeats?: number[];
  /** v0.5: set by the `link` action. */
  episodeUrl?: string;
  /** v0.5: one entry per Short beat, once the episode is published. */
  shorts?: ShortEntry[];
  /** v0.5.1: the episode post's state at the studio's last Postiz read. */
  postiz?: PostizCheck;
  /** v0.5.1: when the upload was confirmed, by Postiz or by the operator's link. */
  uploadConfirmed?: { at: string; by: 'postiz' | 'link' };
}

/** A stretch of narration in a source's wording (v0.1.4): a note for G0, never a block. */
export interface SourceCopyHit {
  beat: number;
  sentence: string;
  /** 1-based, as in `sources/index.json`. */
  sourceN: number;
  /** The shared words, at most 30. */
  run: string;
  kind: 'run' | 'density';
}

export interface PublishFile {
  title: string;
  description: string;
  tags: string[];
  thumbnail: string;
}

export interface G0File {
  decision: 'approve' | 'rewrite' | 'reject';
  at: string;
  note?: string;
  /** Before v0.4; the studio reads only `true`. No longer written. */
  omni?: boolean;
  /** v0.4: "off" turns the episode's motion shots off; absent is the channel default (on). */
  motion?: 'on' | 'off';
  claimsChecked: string[];
  edited: boolean;
}

export interface EpisodeDetail {
  summary: EpisodeSummary;
  manifest: Manifest;
  script: string | null;
  claims: Claim[] | null;
  plan: Plan | null;
  chapters: string[] | null;
  publish: PublishFile | null;
  narration: { ok: boolean; seconds?: number; gpuMinutes?: number; error?: string } | null;
  g0Pending: G0File | null;
  g0History: G0File[];
  /** v0.4.5: the actions the studio consumed, oldest first. */
  actionHistory: ActionFile[];
  /** `shorts` (v0.5): `beat-<n>.mp4` and `beat-<n>-card.png` by name, with sizes. */
  media: { cut: number | null; short: number | null; thumbs: string[]; shorts?: Record<string, number | null> };
  /** Hash of script.md + claims.json + plan.json (v0.7), sent back with an edit. */
  version: string;
  edited: boolean;
  /** v0.7: the visual plan itself was edited at this G0; a rewrite replaces it. */
  planEdited?: boolean;
  channel: StudioChannel | null;
  visibility: { visibility: 'unlisted' | 'public'; number: number | null; first: number } | null;
  paused: boolean;
  /** The studio's source snapshot, to name a copy hit's source; null before it exists. */
  sourceIndex: { n: number; url: string }[] | null;
}

export const RUN_COOLDOWN_MS = 2 * 60 * 1000;
/** The studio's task runs every 10 minutes. */
export const RUN_EVERY_MS = 10 * 60 * 1000;
export const G0_NOTE_MAX = 1000;
export const ACTION_NOTE_MAX = 1000;
export const MAX_REWRITES = 2;
export const PUBLISH_LIMITS = { titleMin: 2, titleMax: 100, description: 5000, tags: 500 } as const;
/** v0.7: a main scene, a sub-scene, and how many sub-scenes a beat has. */
export const PLAN_LIMITS = { scene: 300, shot: 120, shots: 3 } as const;
/** v0.7: what a re-render costs, as the contract gives it: three stills a beat, and about this for a new opening shot. */
export const RERENDER_USD = { beat: 0.12, opener: 0.8 } as const;

const json = (method: string, body: object): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Null when the studio hasn't run yet or the data folder isn't configured (404). */
export async function fetchStudioStatus(): Promise<StudioStatus | null> {
  const res = await apiFetch('/api/studio/status');
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, 'Studio status');
  return res.json();
}

export async function fetchEpisodes(): Promise<EpisodeSummary[]> {
  const res = await apiFetch('/api/studio/episodes');
  if (res.status === 404) return [];
  if (!res.ok) throw await failure(res, 'Episodes');
  return (await res.json()).episodes ?? [];
}

export async function fetchEpisode(id: string): Promise<EpisodeDetail> {
  const res = await apiFetch(`/api/studio/episodes/${encodeURIComponent(id)}`);
  if (!res.ok) throw await failure(res, 'Episode');
  return res.json();
}

/** Save the operator's G0 edit; resolves to the new version hash. */
export async function saveScript(
  id: string,
  version: string,
  edit: { script?: string; claims?: Claim[] },
): Promise<string> {
  const res = await apiFetch(`/api/studio/episodes/${encodeURIComponent(id)}/script`, json('PUT', { version, ...edit }));
  if (!res.ok) throw await failure(res, 'Save');
  return (await res.json()).version;
}

/**
 * Save the operator's edit of the visual plan at G0 (v0.7): only the changed
 * beats. Resolves to the new version hash, the same one `saveScript` takes.
 */
export async function savePlan(id: string, version: string, beats: SceneEdit[]): Promise<string> {
  const res = await apiFetch(`/api/studio/episodes/${encodeURIComponent(id)}/plan`, json('PUT', { version, beats }));
  if (!res.ok) throw await failure(res, 'Save');
  return (await res.json()).version;
}

export interface G0Body {
  decision: 'approve' | 'rewrite' | 'reject';
  note?: string;
  /** v0.4: sent as "off" only when the operator unticks motion shots on an approve. */
  motion?: 'on' | 'off';
  claimsChecked: string[];
  edited: boolean;
}

export async function sendG0(id: string, body: G0Body): Promise<G0File> {
  const res = await apiFetch(`/api/studio/episodes/${encodeURIComponent(id)}/g0`, json('POST', body));
  if (!res.ok) throw await failure(res, 'G0');
  return res.json();
}

/**
 * Write action.json (v0.4.5). The server applies the contract's stage rules
 * (400) and refuses a second action while one waits (409); the studio
 * consumes the file on its next run and leaves the outcome as a stage note.
 */
export async function sendAction(id: string, body: { action: EpisodeAction; note?: string; url?: string; beats?: SceneEdit[] }): Promise<ActionFile> {
  const res = await apiFetch(`/api/studio/episodes/${encodeURIComponent(id)}/action`, json('POST', body));
  if (!res.ok) throw await failure(res, 'Action');
  return res.json();
}

export async function savePublish(id: string, body: PublishFile): Promise<PublishFile> {
  const res = await apiFetch(`/api/studio/episodes/${encodeURIComponent(id)}/publish`, json('PUT', body));
  if (!res.ok) throw await failure(res, 'Save');
  return res.json();
}

export async function setPaused(propertyId: string, paused: boolean): Promise<void> {
  const res = await apiFetch(`/api/studio/pause/${encodeURIComponent(propertyId)}`, { method: paused ? 'POST' : 'DELETE' });
  if (!res.ok) throw await failure(res, paused ? 'Pause' : 'Resume');
}

/** Start the studio now. `started` is false when it ran under 2 minutes ago (429). */
export async function runStudio(): Promise<{ started: boolean; availableAt: number }> {
  const res = await apiFetch('/api/studio/run', { method: 'POST' });
  if (res.status === 429) {
    const body = await res.json().catch(() => null);
    const wait = Number(body?.retry_after) || RUN_COOLDOWN_MS / 1000;
    return { started: false, availableAt: Date.now() + wait * 1000 };
  }
  if (!res.ok) throw await failure(res, 'Studio run');
  return { started: true, availableAt: Date.now() + RUN_COOLDOWN_MS };
}

/**
 * One media file as an object URL. The desktop app's page and the server are
 * different origins (and the server may want a bearer token), so media is
 * fetched with apiFetch and played from a blob, which the CSP allows.
 * The caller revokes it.
 */
export async function mediaUrl(id: string, name: string): Promise<string> {
  const path = name.split('/').map(encodeURIComponent).join('/');
  const res = await apiFetch(`/api/studio/episodes/${encodeURIComponent(id)}/media/${path}`);
  if (!res.ok) throw await failure(res, 'Media');
  return URL.createObjectURL(await res.blob());
}
