/** Pure helpers for the Episodes panel and drawer (foundry-studio.md). */
import type { Tone } from '../shared/ui';
import {
  PLAN_LIMITS,
  PUBLISH_LIMITS,
  RERENDER_USD,
  RUN_EVERY_MS,
  type Claim,
  type EpisodeAction,
  type G0Body,
  type Manifest,
  type PlanBeat,
  type PublishFile,
  type SceneEdit,
  type StudioStatus,
} from '../../lib/studio-api';

export const STAGE: Record<string, { label: string; tone: Tone }> = {
  queued: { label: 'queued', tone: 'neutral' },
  scripting: { label: 'scripting', tone: 'accent' },
  scripted: { label: 'scripted', tone: 'accent' },
  'awaiting-g0': { label: 'at G0', tone: 'warning' },
  'rewrite-requested': { label: 'rewrite asked', tone: 'accent' },
  narrating: { label: 'narrating', tone: 'accent' },
  visualizing: { label: 'visuals', tone: 'accent' },
  assembling: { label: 'assembling', tone: 'accent' },
  scanning: { label: 'scanning', tone: 'accent' },
  'at-g1': { label: 'at G1', tone: 'warning' },
  publishing: { label: 'publishing', tone: 'accent' },
  // v0.5.1: past G1, published only when Postiz confirms the upload.
  submitted: { label: 'waiting on Postiz', tone: 'accent' },
  'upload-failed': { label: 'upload failed', tone: 'error' },
  published: { label: 'published', tone: 'success' },
  stopped: { label: 'stopped', tone: 'error' },
  rejected: { label: 'rejected', tone: 'muted' },
};

export const stageInfo = (stage: string) => STAGE[stage] ?? { label: stage, tone: 'neutral' as Tone };

/** Stages after which publish.json no longer matters: the episode is with the pipeline. */
const SUBMITTED = new Set(['scanning', 'at-g1', 'publishing', 'submitted', 'upload-failed', 'published', 'rejected']);
export const publishEditable = (m: Pick<Manifest, 'stage'> & { executionArn?: string }) =>
  !SUBMITTED.has(m.stage) && !m.executionArn;

/** Stages before the pipeline: the operator may still reject here (v0.4.5). */
const PRE_PIPELINE = new Set(['queued', 'scripting', 'scripted', 'awaiting-g0', 'rewrite-requested', 'narrating', 'visualizing', 'assembling']);
const WITH_PIPELINE = new Set(['scanning', 'at-g1', 'publishing']);
/** v0.5.1: past G1 and waiting on Postiz's upload; the studio's `AFTER_PIPELINE`. */
export const AFTER_PIPELINE = new Set(['submitted', 'upload-failed']);

/** v0.5.1: why Reject is shown but disabled on a `submitted` episode (the studio's refusal). */
export const SUBMITTED_REJECT =
  'Postiz has the post queued. Delete it in Postiz first; once Postiz reports the upload failed, the episode can be rejected.';

/**
 * Which of the episode actions (foundry-studio.md v0.4.5, v0.5, v0.5.1) apply
 * now, by the contract's stage rules: Retry on a stopped episode; Reject at
 * any stage before the pipeline, on a stopped one and on `upload-failed`;
 * Requeue seed on a rejected or stopped episode whose seed is still held;
 * Link on `submitted` and `upload-failed` (the hand-upload fallback). `hint`
 * says why Reject is missing while the pipeline has the episode; `disabled`
 * names an action shown but not sendable, with the studio's reason.
 */
export function actionsFor(ep: {
  stage: string;
  seedHeld: boolean;
  shortStates?: string[] | null;
  episodeUrl?: string | null;
}): { actions: EpisodeAction[]; hint: string | null; disabled: Partial<Record<EpisodeAction, string>> } {
  const actions: EpisodeAction[] = [];
  const shorts = ep.shortStates ?? [];
  const published = ep.stage === 'published';
  const afterPipeline = AFTER_PIPELINE.has(ep.stage);
  // v0.5: Retry on a published episode resends its failed Shorts. v0.5.1:
  // never on submitted or upload-failed (a retry would make a second post).
  if (ep.stage === 'stopped' || (published && shorts.includes('failed'))) actions.push('retry');
  if (PRE_PIPELINE.has(ep.stage) || ep.stage === 'stopped' || ep.stage === 'upload-failed') actions.push('reject');
  if ((ep.stage === 'rejected' || ep.stage === 'stopped') && ep.seedHeld) actions.push('requeue');
  // v0.5: a published episode with Short beats waits for its own URL.
  // v0.5.1: the link also confirms a hand upload, Shorts or not.
  if ((published && shorts.length > 0 && !ep.episodeUrl) || afterPipeline) actions.push('link');
  const disabled: Partial<Record<EpisodeAction, string>> = ep.stage === 'submitted' ? { reject: SUBMITTED_REJECT } : {};
  return { actions, hint: WITH_PIPELINE.has(ep.stage) ? 'The pipeline has this episode: reject it at G1.' : null, disabled };
}

export const ACTION_LABEL: Record<EpisodeAction, string> = { retry: 'Retry', reject: 'Reject', requeue: 'Requeue seed', link: 'Link full episode', rerender: 'Render again' };

/**
 * The full episode's URL as the studio accepts it (v0.5 `EPISODE_URL_RE`): a
 * youtube.com watch link or a youtu.be link. A Shorts URL is refused.
 */
const EPISODE_URL = /^https:\/\/(?:(?:www\.)?youtube\.com\/watch\?v=|youtu\.be\/)[A-Za-z0-9_-]{6,}(?:[&?#].*)?$/;

/** Why the Link field can't be sent yet, or null when it can. */
export function linkProblem(url: string): string | null {
  const u = url.trim();
  if (!u) return 'Paste the full episode’s YouTube URL.';
  if (u.includes('/shorts/')) return 'That is a Shorts URL: link the full episode’s watch or youtu.be URL.';
  if (!EPISODE_URL.test(u) || u.length > 500) return 'Only a youtube.com/watch?v=… or youtu.be/… URL.';
  return null;
}

/** A canon source (v0.5): a repo path the studio read, shown as text, never fetched. */
export const isCanonSource = (source: string | null | undefined) => !!source && source.startsWith('canon:');
export const canonPath = (source: string) => source.replace(/^canon:/, '');

/** A per-beat Short's state chip (v0.5 `manifest.shorts[].state`), shown as written. */
export const SHORT_TONE: Record<string, Tone> = {
  pending: 'muted',
  submitted: 'accent',
  'at-g1': 'warning',
  published: 'success',
  rejected: 'muted',
  failed: 'error',
};

/** The Short's pipeline run name: `<property>-episode-<id>-short-<beat>`. */
export const shortRunName = (propertyId: string, episodeId: string, beat: number) => `${propertyId}-episode-${episodeId}-short-${beat}`;

/** The one-line confirm for an action, naming what the studio will do on its next run. */
export function actionConfirm(action: EpisodeAction, ep: { stage: string; stoppedReason?: string | null }): string {
  const stopped = ep.stoppedReason ? ` (${ep.stoppedReason})` : '';
  if (action === 'link' && AFTER_PIPELINE.has(ep.stage)) {
    return 'Record this as the full episode’s URL? It is your word that the video is up: the studio marks the episode published on its next run, and cuts any Shorts after.';
  }
  if (action === 'link') return 'Record this as the full episode’s URL? The studio starts cutting its Shorts on its next run, one at a time, each to G1.';
  if (action === 'retry' && ep.stage === 'published') return 'Send the failed Shorts again? The studio puts them back to pending on its next run.';
  if (action === 'retry') return `Retry from the stage that failed${stopped}? The studio resumes it on its next run.`;
  if (action === 'reject') return `Reject this episode${ep.stage === 'stopped' ? stopped : ''}? It ends here; the seed stays claimed until you requeue it.`;
  return `${ep.stage === 'stopped' ? 'Reject this episode first, then send' : 'Send'} the topic back to its lane? The studio builds it again from the plan stage.`;
}

/** The studio's outcome of the last action, when the manifest's last stage note is one (v0.4.5). */
export function actionOutcome(m: Pick<Manifest, 'stages'>): { note: string; refused: boolean } | null {
  const stages = m.stages ?? [];
  const note = stages[stages.length - 1]?.note ?? '';
  if (!/^(retried\b|operator reject at |seed requeued\b|action \w+ (?:refused|failed)\b|episode link recorded\b|retry: \d+ failed Short|rerender: )/i.test(note)) return null;
  return { note, refused: /^action \w+ (?:refused|failed)/i.test(note) };
}

/** When the studio's task next runs: 10 minutes after its last run, or null without one. */
export function nextRunAt(status: Pick<StudioStatus, 'lastRun'> | null): number | null {
  const at = status?.lastRun?.at ? new Date(status.lastRun.at).getTime() : NaN;
  return Number.isNaN(at) ? null : at + RUN_EVERY_MS;
}

/** "in 4 min", "any moment now" or "" for the next-run line. */
export function untilRun(at: number | null, now: number): string {
  if (at == null) return '';
  const m = Math.ceil((at - now) / 60000);
  return m <= 0 ? 'any moment now' : `in ${m} min`;
}

/** Episode ids are ULIDs; the "Waiting on you" G0 row links `?focus=<id>`. */
export const isEpisodeId = (id: string | null | undefined) => !!id && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(id);

/**
 * The studio's quality notes for G0: they ride on the latest `scripted` stage
 * entry as "1 pass; for G0: beat 1: …; beat 6: …" (foundry-studio.md v0.1.3).
 */
export function g0Notes(m: Pick<Manifest, 'stages'>): string[] {
  const entry = [...(m.stages ?? [])].reverse().find((s) => s.stage === 'scripted');
  const note = entry?.note ?? '';
  const at = note.indexOf('for G0:');
  if (at < 0) return [];
  return note
    .slice(at + 'for G0:'.length)
    .split(/;\s*(?=beats?\s+\d+(?:,\s*\d+)*(?::|\s+ha(?:s|ve)\b))/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** v0.6: the sources the studio went on without, as the manifest lists them. */
export function droppedSources(m: Pick<Manifest, 'droppedSources'>): { url: string; reason: string }[] {
  return (Array.isArray(m.droppedSources) ? m.droppedSources : [])
    .filter((d) => !!d && typeof d.url === 'string' && d.url !== '')
    .map((d) => ({ url: d.url, reason: typeof d.reason === 'string' ? d.reason : '' }));
}

/** The studio's refusals and waits since the current stage began (e.g. "G0 approve refused: …"). */
export function stageNotes(m: Pick<Manifest, 'stages' | 'stage'>): string[] {
  const stages = m.stages ?? [];
  let start = stages.length;
  for (let i = stages.length - 1; i >= 0; i--) {
    if (stages[i].stage !== m.stage) break;
    start = i;
  }
  return stages
    .slice(start)
    .map((s) => s.note ?? '')
    .filter(Boolean);
}

/** `script.md` beats are `## …` headings, one per planned beat. */
export const scriptSections = (script: string) => script.split(/\r?\n/).filter((l) => /^##\s/.test(l)).length;

export const needsRuling = (c: Pick<Claim, 'source'>) => c.source === 'unsourced';

export const fmtMinutes = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n * 10) / 10} min`);
export const fmtUsd = (n: number | null | undefined) => (n == null ? '—' : `$${n.toFixed(2)}`);

export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return '';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null) return '—';
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Tags as typed: comma-separated, trimmed, empties dropped. */
export const parseTags = (text: string) =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

/** What stops Save on publish.json, checked as Foundry's submit checks it. */
export function publishProblems(p: PublishFile, thumbs: string[]): string[] {
  const out: string[] = [];
  const title = p.title.trim().replace(/\s+/g, ' ');
  if (title.length < PUBLISH_LIMITS.titleMin || title.length > PUBLISH_LIMITS.titleMax) {
    out.push(`The title is ${PUBLISH_LIMITS.titleMin}–${PUBLISH_LIMITS.titleMax} characters.`);
  }
  if (/[<>]/.test(p.title + p.description + p.tags.join(''))) out.push('YouTube refuses < and >.');
  if (p.description.trim().length > PUBLISH_LIMITS.description) {
    out.push(`The description is at most ${PUBLISH_LIMITS.description} characters.`);
  }
  if (p.tags.join(',').length > PUBLISH_LIMITS.tags) out.push(`Tags are at most ${PUBLISH_LIMITS.tags} characters together.`);
  if (!thumbs.includes(p.thumbnail)) out.push('Pick a thumbnail.');
  return out;
}

/**
 * The G0 decision as the drawer sends it (foundry-studio.md v0.4). Motion
 * shots are on by default per channel: an approve with the switch unticked
 * sends `motion: "off"`; ticked sends no `motion` key, so the channel default
 * applies. `omni` is never written (the studio ignores `omni: false`).
 */
export function g0Body(
  decision: G0Body['decision'],
  form: { note: string; motion: boolean; checked: Iterable<string>; edited: boolean },
): G0Body {
  const note = form.note.trim();
  return {
    decision,
    ...(note ? { note } : {}),
    ...(decision === 'approve' && !form.motion ? { motion: 'off' as const } : {}),
    claimsChecked: [...form.checked],
    edited: form.edited,
  };
}

/** One line for what a beat shows: a v0.4 scene (its sentence) or an older kind. */
export function beatVisual(b: Pick<PlanBeat, 'visual'>): string {
  const v = b.visual;
  if (!v) return '—';
  if (v.scene) return v.scene;
  if (v.prompt) return v.prompt;
  if (v.lines?.length) return v.lines.join(' / ');
  if (v.timeline?.events?.length) return v.timeline.events.map((e) => `${e.label}: ${e.text}`).join(' · ');
  return '';
}

/** The marks beside a v0.4 beat: its shots, the motion opener, the overlay's kind. */
export function beatMarks(b: Pick<PlanBeat, 'visual'>): string[] {
  const v = b.visual;
  if (!v) return [];
  return [
    ...(v.shots?.length ? [`${v.shots.length} shot${v.shots.length > 1 ? 's' : ''}`] : []),
    ...(v.motion ? ['motion'] : []),
    ...(v.overlay?.kind ? [`${v.overlay.kind} overlay`] : []),
  ];
}

/** The G0 rewrite confirm; v0.7 says so when a rewrite would replace the operator's edited visual plan. */
export const rewriteConfirm = (planEdited: boolean) =>
  `Ask the studio for a rewrite?${planEdited ? ' A rewrite plans the episode again and replaces your edited visual plan.' : ''}`;

/** v0.7: a beat whose main scene and sub-scenes the operator may edit; the older kinds stay read-only. */
export const sceneEditable = (b: Pick<PlanBeat, 'visual'>) => b.visual?.kind === 'scene' || b.visual?.kind === 'motion';

/** v0.7: a beat that opens on a motion shot, as the studio reads it. */
export const isMotionBeat = (b: Pick<PlanBeat, 'visual'>) => b.visual?.kind === 'motion' || b.visual?.motion === true;

/** The beat's scene text as the editor's fields: the main scene and three sub-scenes, empty where the studio planned fewer. */
export interface SceneDraft {
  scene: string;
  shots: string[];
  /** A rerender's "new opening shot" tick. */
  opener?: boolean;
}

export function sceneDraft(b: Pick<PlanBeat, 'visual'>): SceneDraft {
  const shots = (b.visual?.shots ?? []).slice(0, PLAN_LIMITS.shots);
  return { scene: b.visual?.scene ?? '', shots: [...shots, ...Array(PLAN_LIMITS.shots - shots.length).fill('')] };
}

/** Did the operator change the beat's text? Fields left empty on a beat with fewer sub-scenes are not a change. */
export function sceneChanged(b: Pick<PlanBeat, 'visual'>, d: SceneDraft): boolean {
  const was = sceneDraft(b);
  return d.scene !== was.scene || d.shots.some((s, i) => s !== was.shots[i]);
}

/** What stops a beat's scene text from being saved or rendered, in the contract's limits. */
export function sceneProblems(beat: number, d: SceneDraft): string[] {
  const out: string[] = [];
  const check = (name: string, text: string, max: number) => {
    const t = text.trim();
    if (!t) out.push(`Beat ${beat}: ${name} is empty.`);
    else if (/[\r\n]/.test(t)) out.push(`Beat ${beat}: ${name} is one line.`);
    else if (t.length > max) out.push(`Beat ${beat}: ${name} is at most ${max} characters (${t.length}).`);
  };
  check('the main scene', d.scene, PLAN_LIMITS.scene);
  d.shots.forEach((s, i) => check(`sub-scene ${i + 1}`, s, PLAN_LIMITS.shot));
  return out;
}

/** The draft as the server takes it. */
export const sceneEdit = (beat: number, d: SceneDraft): SceneEdit => ({
  beat,
  scene: d.scene.trim(),
  shots: d.shots.map((s) => s.trim()),
  ...(d.opener ? { opener: 'new' as const } : {}),
});

const oneLine = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/**
 * v0.7: a motion beat's old opening shot is dropped when its main scene or
 * its first sub-scene changed and no new one is asked for (the studio's rule,
 * compared as it compares: spacing aside).
 */
export function openerDropped(b: Pick<PlanBeat, 'visual'>, d: SceneDraft): boolean {
  if (!isMotionBeat(b) || d.opener) return false;
  return oneLine(d.scene) !== oneLine(b.visual?.scene) || oneLine(d.shots[0]) !== oneLine(b.visual?.shots?.[0]);
}

/**
 * v0.7: what a re-render costs before it is written: $0.12 a beat for three
 * stills, about $0.80 for each new opening shot, and what is left under the
 * episode's cap now (null when the manifest has no cap).
 */
export function rerenderCost(drafts: SceneDraft[], cloud: Manifest['cloud'] | undefined): { beats: number; openers: number; stillsUsd: number; openersUsd: number; totalUsd: number; leftUsd: number | null } {
  const beats = drafts.length;
  const openers = drafts.filter((d) => d.opener).length;
  const stillsUsd = beats * RERENDER_USD.beat;
  const openersUsd = openers * RERENDER_USD.opener;
  const leftUsd = cloud && typeof cloud.capEpisodeUsd === 'number' ? Math.max(0, cloud.capEpisodeUsd - (cloud.spentUsd ?? 0)) : null;
  return { beats, openers, stillsUsd, openersUsd, totalUsd: stillsUsd + openersUsd, leftUsd };
}
