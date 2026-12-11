import { useEffect, useState, type ReactNode } from 'react';
import { Drawer } from '../shared/Drawer';
import { Check, Film, Link2, PlayCircle, RotateCcw, Save, Undo2, X } from 'lucide-react';
import {
  ACTION_NOTE_MAX,
  G0_NOTE_MAX,
  MAX_REWRITES,
  type ActionFile,
  type Claim,
  type EpisodeAction,
  type EpisodeDetail,
  type G0Body,
  type G0File,
  type Manifest,
  type Plan,
  type PlanBeat,
  type PublishFile,
  type SceneEdit,
  type ShortEntry,
  type SourceCopyHit, PLAN_LIMITS, PUBLISH_LIMITS, RERENDER_USD } from '../../lib/studio-api';
import { ago } from '../../lib/waiting-api';
import { shortDateTime } from '../shared/format';
import { Chip, ExtLink, Quiet, SmallButton } from '../shared/ui';
import {
  ACTION_LABEL,
  actionConfirm,
  actionOutcome,
  actionsFor,
  beatMarks,
  beatVisual,
  canonPath,
  droppedSources,
  fmtBytes,
  fmtDuration,
  fmtMinutes,
  fmtUsd,
  g0Body,
  g0Notes,
  isCanonSource,
  isMotionBeat,
  linkProblem,
  needsRuling,
  openerDropped,
  parseTags,
  publishEditable,
  publishProblems,
  rerenderCost,
  rewriteConfirm,
  sceneChanged,
  sceneDraft,
  sceneEdit,
  sceneEditable,
  sceneProblems,
  scriptSections,
  SHORT_TONE,
  shortRunName,
  stageInfo,
  stageNotes,
  untilRun,
  type SceneDraft,
} from './episodes';
import type { RunStatus } from './EpisodesPanel';

const field = {
  background: 'var(--color-surface)',
  color: 'var(--color-text)',
  border: '1px solid var(--color-border)',
} as const;

export interface EpisodeActions {
  /** Resolves when saved; the page reloads the episode. */
  onSaveScript: (edit: { script?: string; claims?: Claim[] }) => Promise<void>;
  /** v0.7: the changed beats of the visual plan, at G0 only; the page reloads the episode. */
  onSavePlan: (beats: SceneEdit[]) => Promise<void>;
  onG0: (body: G0Body) => Promise<G0File>;
  onSavePublish: (body: PublishFile) => Promise<void>;
  /** v0.4.5: write action.json (retry, reject, requeue; v0.5 link with `url`; v0.7 rerender with `beats`); the page reloads the episode. */
  onAction: (body: { action: EpisodeAction; note?: string; url?: string; beats?: SceneEdit[] }) => Promise<ActionFile>;
  /** A media file of this episode as an object URL (the caller revokes it on close). */
  loadMedia: (name: string) => Promise<string>;
}

/** Run studio now, as the panel's button has it, for the drawer's "Waiting for the studio" line. */
export interface RunControl {
  onRun: () => void;
  status: RunStatus;
  availableAt: number | null;
}

const ACTION_ICON: Record<EpisodeAction, typeof RotateCcw> = { retry: RotateCcw, reject: X, requeue: Undo2, link: Link2, rerender: RotateCcw };

/**
 * The operator's episode actions (foundry-studio.md v0.4.5): Retry on a
 * stopped episode, Reject before the pipeline, Requeue seed on an ended one
 * that still holds its seed. Each is a one-line confirm with an optional
 * note, written as action.json for the studio's next run. While one waits,
 * the bar says so with the next-run time and offers Run now; after the run,
 * the studio's last stage note is the outcome (a refusal in the warning
 * style). At G0 the review's own Reject stands, so Reject is not repeated.
 */
export function EpisodeActionsBar({
  detail,
  actions,
  now,
  initialAction = null,
  run,
  nextRunAt = null,
}: {
  detail: EpisodeDetail;
  actions: EpisodeActions;
  now: number;
  /** Opened armed from a row button or a held-seed Requeue link. */
  initialAction?: EpisodeAction | null;
  run?: RunControl;
  nextRunAt?: number | null;
}) {
  const ep = detail.summary;
  const m = detail.manifest;
  const [arm, setArm] = useState<EpisodeAction | null>(initialAction);
  const [note, setNote] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [sent, setSent] = useState<ActionFile | null>(null);
  const atG0 = m.stage === 'awaiting-g0' && !detail.g0Pending;
  // The manifest is the fuller read; the summary carries the same v0.5 keys.
  const state = { ...ep, shortStates: m.shorts ? m.shorts.map((s) => s.state) : ep.shortStates, episodeUrl: m.episodeUrl ?? ep.episodeUrl };
  const rules = actionsFor(state);
  const offered = rules.actions.filter((a) => !(atG0 && a === 'reject'));
  // v0.5.1: shown but not sendable (Reject on `submitted`), with the studio's reason.
  const blocked = Object.entries(rules.disabled) as [EpisodeAction, string][];
  const hint = rules.hint;
  const pending = detail.summary.actionPending ?? sent;
  const outcome = pending ? null : actionOutcome(m);
  const armed = arm && offered.includes(arm) ? arm : null;
  const urlProblem = armed === 'link' ? linkProblem(url) : null;

  const send = async (action: EpisodeAction) => {
    setBusy(true);
    setMessage(null);
    try {
      setSent(await actions.onAction({ action, ...(action === 'link' ? { url: url.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) }));
      setArm(null);
      setNote('');
      setUrl('');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!offered.length && !blocked.length && !pending && !outcome && !hint) return null;
  const coolingDown = run != null && run.availableAt != null && run.availableAt > now;
  return (
    <div className="flex flex-col gap-2 rounded-lg p-3" style={{ background: 'var(--color-bg-secondary)' }} data-episode-actions>
      {pending && (
        <p role="status" className="flex flex-wrap items-center gap-1.5">
          <Chip tone="accent">waiting for the studio</Chip>
          <span style={{ color: 'var(--color-text)' }}>{ACTION_LABEL[pending.action].toLowerCase()}</span>
          {pending.url && <span style={{ color: 'var(--color-text-secondary)' }}>{pending.url}</span>}
          {(pending.beats ?? []).length > 0 && (
            <span style={{ color: 'var(--color-text-secondary)' }}>
              beat{(pending.beats ?? []).length > 1 ? 's' : ''} {(pending.beats ?? []).map((b) => b.beat).join(', ')}
            </span>
          )}
          {pending.note &&<span style={{ color: 'var(--color-text-tertiary)' }}>“{pending.note}”</span>}
          <span className="text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
            sent {ago(pending.at, now)}
            {untilRun(nextRunAt, now) ? ` · next run ${untilRun(nextRunAt, now)}` : ''}
          </span>
          {run && (
            <SmallButton onClick={run.onRun} disabled={run.status === 'running' || coolingDown} title="Start the studio's task now instead of waiting for its next run">
              <PlayCircle size={11} /> {run.status === 'running' ? 'Starting…' : coolingDown ? 'Ran just now' : 'Run now'}
            </SmallButton>
          )}
        </p>
      )}
      {outcome && (
        <p role="status" className="text-ui-11-5" style={{ color: outcome.refused ? 'var(--color-warning)' : 'var(--color-text-secondary)' }}>
          Studio: {outcome.note}
        </p>
      )}
      {hint && <Quiet>{hint}</Quiet>}
      {message && (
        <p role="alert" className="text-ui-11-5" style={{ color: 'var(--color-error)' }}>
          {message}
        </p>
      )}
      {!pending && (offered.length > 0 || blocked.length > 0) && (
        armed ? (
          <div className="flex flex-col gap-1.5">
            <span style={{ color: 'var(--color-text)' }}>{actionConfirm(armed, { stage: ep.stage, stoppedReason: m.stoppedReason ?? ep.stoppedReason })}</span>
            {armed === 'link' && (
              <>
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value.slice(0, 500))}
                  placeholder="https://www.youtube.com/watch?v=… or https://youtu.be/…"
                  aria-label="Full episode URL"
                  className="w-full rounded-md px-2 py-1 text-ui-12"
                  style={field}
                />
                {url.trim() && urlProblem && (
                  <span role="alert" className="text-ui-11-5" style={{ color: 'var(--color-warning)' }}>
                    {urlProblem}
                  </span>
                )}
              </>
            )}
            <input
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, ACTION_NOTE_MAX))}
              placeholder="Note for the studio's log (optional)"
              aria-label="Action note"
              className="w-full rounded-md px-2 py-1 text-ui-12"
              style={field}
            />
            <div className="flex flex-wrap gap-1.5">
              <SmallButton tone={armed === 'reject' ? 'error' : 'accent'} onClick={() => void send(armed)} disabled={busy || !!urlProblem}>
                Confirm {ACTION_LABEL[armed].toLowerCase()}
              </SmallButton>
              <SmallButton onClick={() => setArm(null)} disabled={busy}>
                Cancel
              </SmallButton>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {offered.map((a) => {
              const Icon = ACTION_ICON[a];
              return (
                <SmallButton key={a} tone={a === 'reject' ? 'error' : 'neutral'} onClick={() => setArm(a)} disabled={busy}>
                  <Icon size={11} /> {ACTION_LABEL[a]}
                </SmallButton>
              );
            })}
            {blocked.map(([a, why]) => {
              const Icon = ACTION_ICON[a];
              return (
                <span key={a} className="flex flex-wrap items-center gap-1.5" data-action-disabled={a}>
                  <SmallButton tone="neutral" onClick={() => {}} disabled title={why}>
                    <Icon size={11} /> {ACTION_LABEL[a]}
                  </SmallButton>
                  <span className="text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
                    {why}
                  </span>
                </span>
              );
            })}
          </div>
        )
      )}
    </div>
  );
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-ui-11 uppercase tracking-wide" style={{ color: 'var(--color-text-tertiary)' }}>
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Problems({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="text-ui-11-5 pl-4 list-disc" style={{ color: 'var(--color-warning)' }}>
      {items.map((p) => (
        <li key={p}>{p}</li>
      ))}
    </ul>
  );
}

/** The sentence with the shared words marked, when they appear in it as written. */
function Marked({ sentence, run }: { sentence: string; run: string }) {
  const at = run ? sentence.toLowerCase().indexOf(run.toLowerCase()) : -1;
  if (at < 0) return <>{sentence}</>;
  return (
    <>
      {sentence.slice(0, at)}
      <mark style={{ background: 'var(--color-accent-subtle)', color: 'var(--color-text)' }}>{sentence.slice(at, at + run.length)}</mark>
      {sentence.slice(at + run.length)}
    </>
  );
}

/**
 * The studio's source-copy check (v0.1.4), by beat: each sentence that
 * follows a source's wording, the shared words, and the source. A note for
 * the operator, never a block on Approve. A draft written before the check
 * carries no `sourceCopy` key and reads "not checked".
 */
export function SourceCopy({
  hits,
  beats,
  index,
  sources,
}: {
  hits: SourceCopyHit[] | undefined;
  beats: PlanBeat[];
  index: { n: number; url: string }[] | null;
  /** The manifest's source list, the fallback name when the snapshot is missing. */
  sources: string[];
}) {
  if (hits === undefined) {
    return <Quiet>Not checked: this draft was written before the studio’s source-copy check. Its next script pass runs it.</Quiet>;
  }
  if (hits.length === 0) return <Quiet>No sentence follows a source’s wording.</Quiet>;
  const byBeat = new Map<number, SourceCopyHit[]>();
  for (const h of hits) byBeat.set(h.beat, [...(byBeat.get(h.beat) ?? []), h]);
  const sourceUrl = (n: number) => index?.find((e) => e.n === n)?.url ?? (index ? null : sources[n - 1] ?? null);
  return (
    <ol className="flex flex-col gap-2">
      {[...byBeat.entries()]
        .sort(([a], [b]) => a - b)
        .map(([beat, list]) => (
          <li key={beat} className="flex flex-col gap-1.5 rounded-md px-2 py-1.5" style={{ background: 'var(--color-bg-secondary)' }} data-copy-beat={beat}>
            <span className="font-medium" style={{ color: 'var(--color-text)' }}>
              Beat {beat}
              {beats.find((b) => b.beat === beat)?.heading ? `: ${beats.find((b) => b.beat === beat)?.heading}` : ''} · {list.length} hit{list.length > 1 ? 's' : ''}
            </span>
            {list.map((h, i) => {
              const url = sourceUrl(h.sourceN);
              return (
                <div key={i} className="flex flex-col gap-0.5">
                  <span style={{ color: 'var(--color-text)' }}>
                    <Marked sentence={h.sentence} run={h.run} />
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5 text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
                    <Chip tone={h.kind === 'run' ? 'warning' : 'muted'}>{h.kind === 'run' ? 'copied run' : 'dense overlap'}</Chip>
                    <span>shared: “{h.run}”</span>
                    {url && isCanonSource(url) ? (
                      <span title={canonPath(url)}>source {h.sourceN} (canon)</span>
                    ) : url ? (
                      <span style={{ color: 'var(--color-accent)' }}>
                        <ExtLink url={url}>source {h.sourceN}</ExtLink>
                      </span>
                    ) : (
                      <span>source {h.sourceN}</span>
                    )}
                  </span>
                </div>
              );
            })}
          </li>
        ))}
    </ol>
  );
}

/**
 * The visual plan per beat: kind, what it shows, the sound line, the claims it
 * carries. A v0.4 `scene` or `motion` beat shows its scene sentence, its
 * shots, a motion mark and the overlay's kind; the pull quote shows once, on
 * its beat. Older kinds (still, kinetic, chart, timeline) render as before.
 */
export function PlanTable({
  beats,
  copyHits,
  pullQuote,
  scenes,
}: {
  beats: PlanBeat[];
  copyHits?: Record<number, number>;
  pullQuote?: Plan['pullQuote'];
  /** v0.7: the scene fields, on `scene` and `motion` beats only. Absent, the table is read-only. */
  scenes?: SceneFields;
}) {
  return (
    <ol className="flex flex-col gap-1.5">
      {beats.map((b) => (
        <li key={b.beat} className="flex flex-col gap-0.5 rounded-md px-2 py-1.5" style={{ background: 'var(--color-bg-secondary)' }}>
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium" style={{ color: 'var(--color-text)' }}>
              {b.beat}. {b.heading}
            </span>
            {b.visual?.kind && <Chip tone="accent">{b.visual.kind}</Chip>}
            {beatMarks(b).map((mark) => (
              <Chip key={mark} tone={mark === 'motion' ? 'accent' : 'muted'}>
                {mark}
              </Chip>
            ))}
            {b.words != null && <Chip tone="muted">{b.words} words</Chip>}
            {b.sound && <Chip tone="muted">{b.sound}</Chip>}
            {(b.claimIds ?? []).length > 0 && <Chip tone="muted">{(b.claimIds ?? []).join(', ')}</Chip>}
            {copyHits?.[b.beat] ? <Chip tone="warning">{copyHits[b.beat]} source-copy hit{copyHits[b.beat] > 1 ? 's' : ''}</Chip> : null}
            {scenes && sceneEditable(b) && !scenes.drafts[b.beat] && (
              <SmallButton onClick={() => scenes.onOpen(b)} disabled={scenes.disabled} title={scenes.openTitle}>
                {scenes.openLabel}
              </SmallButton>
            )}
          </span>
          {scenes?.drafts[b.beat] ? (
            <SceneInputs beat={b} draft={scenes.drafts[b.beat]} scenes={scenes} />
          ) : (
            <>
              {beatVisual(b) && (
                <span className="text-ui-11-5" style={{ color: 'var(--color-text-secondary)' }}>
                  {beatVisual(b)}
                </span>
              )}
              {(b.visual?.shots ?? []).length > 0 && (
                <ul className="text-ui-11 pl-4 list-disc" style={{ color: 'var(--color-text-tertiary)' }}>
                  {b.visual?.shots?.map((shot, i) => (
                    <li key={i}>{shot}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          {pullQuote && pullQuote.beat === b.beat && (
            <span className="text-ui-11-5 italic" style={{ color: 'var(--color-text)' }} title="The pull quote: on screen on this beat, said word for word">
              “{pullQuote.text}”
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

/** What `PlanTable` needs to show a beat's scene fields (v0.7). */
export interface SceneFields {
  drafts: Record<number, SceneDraft>;
  openLabel: string;
  openTitle: string;
  onOpen: (b: PlanBeat) => void;
  onClose: (beat: number) => void;
  onChange: (beat: number, draft: SceneDraft) => void;
  /** A rerender with the episode's motion on: a motion beat gets the "new opening shot" tick. */
  opener: boolean;
  disabled: boolean;
}

const oneLineText = (text: string, max: number) => text.replace(/[\r\n]+/g, ' ').slice(0, max);

/** One beat's main scene and three sub-scenes as fields; the first sub-scene is the beat's opening picture. */
function SceneInputs({ beat, draft, scenes }: { beat: PlanBeat; draft: SceneDraft; scenes: SceneFields }) {
  const n = beat.beat;
  const label = 'text-ui-10-5 uppercase tracking-wide';
  return (
    <div className="flex flex-col gap-1.5 mt-1" data-scene-edit={n}>
      <label className="flex flex-col gap-0.5">
        <span className={`flex justify-between ${label}`} style={{ color: 'var(--color-text-tertiary)' }}>
          Main scene{' '}
          <span>
            {draft.scene.trim().length} / {PLAN_LIMITS.scene}
          </span>
        </span>
        <textarea
          value={draft.scene}
          onChange={(e) => scenes.onChange(n, { ...draft, scene: oneLineText(e.target.value, PLAN_LIMITS.scene) })}
          rows={2}
          disabled={scenes.disabled}
          aria-label={`Main scene, beat ${n}`}
          className="w-full rounded px-1.5 py-1 text-ui-12 resize-y"
          style={field}
        />
      </label>
      {draft.shots.map((shot, i) => (
        <label key={i} className="flex flex-col gap-0.5">
          <span className={`flex justify-between ${label}`} style={{ color: 'var(--color-text-tertiary)' }}>
            Sub-scene {i + 1}
            {i === 0 ? ' · the opening picture' : ''}{' '}
            <span>
              {shot.trim().length} / {PLAN_LIMITS.shot}
            </span>
          </span>
          <input
            value={shot}
            onChange={(e) => scenes.onChange(n, { ...draft, shots: draft.shots.map((s, k) => (k === i ? oneLineText(e.target.value, PLAN_LIMITS.shot) : s)) })}
            disabled={scenes.disabled}
            placeholder="A framing of the main scene, a few words"
            aria-label={`Sub-scene ${i + 1}, beat ${n}`}
            className="w-full rounded px-1.5 py-1 text-ui-11-5"
            style={field}
          />
        </label>
      ))}
      {scenes.opener && isMotionBeat(beat) && (
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={!!draft.opener} disabled={scenes.disabled} onChange={(e) => scenes.onChange(n, { ...draft, opener: e.target.checked })} aria-label={`New opening shot, beat ${n}`} />
          <span>
            New opening shot <span style={{ color: 'var(--color-text-tertiary)' }}>(about {fmtUsd(RERENDER_USD.opener)}; started from the new first still)</span>
          </span>
        </label>
      )}
      <div>
        <SmallButton onClick={() => scenes.onClose(n)} disabled={scenes.disabled}>
          Leave this beat as it is
        </SmallButton>
      </div>
    </div>
  );
}

/**
 * The visual plan with the operator's scene fields (foundry-studio.md v0.7).
 * - `plan`, at G0: edit a beat's main scene and sub-scenes and save; only the
 *   changed beats are sent, and the studio renders them after the approve.
 * - `rerender`, while the cut is assembling: every opened beat is rendered
 *   again from its fields, changed or not, as one action. The confirm shows
 *   the cost before anything is written.
 */
export function ScenePlan({
  detail,
  actions,
  mode,
  copyHits,
  initialOpen = [],
  initialConfirm = false,
  onDirty,
  onSaved,
}: {
  detail: EpisodeDetail;
  actions: EpisodeActions;
  mode: 'plan' | 'rerender';
  copyHits?: Record<number, number>;
  /** Beats opened at first render (tests). */
  initialOpen?: number[];
  initialConfirm?: boolean;
  /** `plan` only: there are unsaved scene edits. */
  onDirty?: (dirty: boolean) => void;
  onSaved?: () => void;
}) {
  const m = detail.manifest;
  const beats = detail.plan?.beats ?? [];
  const beatOf = (n: number) => beats.find((b) => b.beat === n);
  const [drafts, setDrafts] = useState<Record<number, SceneDraft>>(() =>
    Object.fromEntries(initialOpen.flatMap((n) => (beatOf(n) && sceneEditable(beatOf(n)!) ? [[n, sceneDraft(beatOf(n)!)]] : []))),
  );
  const [confirm, setConfirm] = useState(initialConfirm);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const rerender = mode === 'rerender';
  const open = Object.keys(drafts)
    .map(Number)
    .filter((n) => beatOf(n))
    .sort((a, b) => a - b);
  // At G0 only a changed beat is sent; a re-render sends every opened beat (the same text asks for the same scene again).
  const picked = rerender ? open : open.filter((n) => sceneChanged(beatOf(n)!, drafts[n]));
  const problems = picked.flatMap((n) => sceneProblems(n, drafts[n]));
  const waiting = rerender ? detail.summary.actionPending : null;
  const dirty = !rerender && picked.length > 0;
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);
  const names = `beat${picked.length > 1 ? 's' : ''} ${picked.join(', ')}`;
  const cost = rerenderCost(picked.map((n) => drafts[n]), m.cloud);
  const dropped = rerender ? picked.filter((n) => openerDropped(beatOf(n)!, drafts[n])) : [];

  const send = async () => {
    setBusy(true);
    setMessage(null);
    const body = picked.map((n) => sceneEdit(n, drafts[n]));
    try {
      if (rerender) {
        await actions.onAction({ action: 'rerender', beats: body });
        setMessage({ ok: true, text: `Render again written for ${names}. The studio applies it on its next run; its note is the answer.` });
      } else {
        await actions.onSavePlan(body);
        setMessage({ ok: true, text: `Saved ${names}. The studio renders from this text after the approve.` });
        onSaved?.();
      }
      setDrafts({});
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };

  const scenes: SceneFields = {
    drafts,
    openLabel: rerender ? 'Render again' : 'Edit scenes',
    openTitle: rerender ? 'Make this beat’s three stills again, from this text or a changed one' : 'Edit this beat’s main scene and its three sub-scenes',
    onOpen: (b) => setDrafts((d) => ({ ...d, [b.beat]: sceneDraft(b) })),
    onClose: (n) =>
      setDrafts((d) => {
        const { [n]: _closed, ...rest } = d;
        return rest;
      }),
    onChange: (n, draft) => setDrafts((d) => ({ ...d, [n]: draft })),
    opener: rerender && !!m.cloud?.omniAllowed,
    disabled: busy || !!waiting,
  };

  return (
    <div className="flex flex-col gap-2" data-scene-plan={mode}>
      <Quiet>
        {rerender
          ? 'While the cut is assembling, a beat’s three stills can be made again: from the same text for a second try, or from changed text. Open every beat you want in one go; one action waits at a time.'
          : 'Each scene or motion beat has a main scene and three sub-scenes, each a framing of it. The first sub-scene is the beat’s opening picture.'}
      </Quiet>
      {waiting && <Quiet>An action is waiting for the studio’s next run; render again after it.</Quiet>}
      <PlanTable beats={beats} copyHits={copyHits} pullQuote={detail.plan?.pullQuote} scenes={scenes} />
      {picked.length > 0 && <Problems items={problems} />}
      {message && (
        <p role={message.ok ? 'status' : 'alert'} className="text-ui-11-5" style={{ color: message.ok ? 'var(--color-success)' : 'var(--color-error)' }}>
          {message.text}
        </p>
      )}
      {rerender && confirm && picked.length > 0 ? (
        <div className="flex flex-col gap-1 rounded-md p-2" style={{ border: '1px solid var(--color-accent-subtle)' }} data-rerender-confirm>
          <span style={{ color: 'var(--color-text)' }}>Render {names} again?</span>
          <ul className="text-ui-11-5 pl-4 list-disc" style={{ color: 'var(--color-text-secondary)' }}>
            <li>
              {cost.beats} beat{cost.beats > 1 ? 's' : ''} × {fmtUsd(RERENDER_USD.beat)} for three stills each: {fmtUsd(cost.stillsUsd)}
            </li>
            {cost.openers > 0 && (
              <li>
                {cost.openers} new opening shot{cost.openers > 1 ? 's' : ''} × about {fmtUsd(RERENDER_USD.opener)}: about {fmtUsd(cost.openersUsd)}
              </li>
            )}
            <li>
              <b style={{ color: 'var(--color-text)' }}>
                Total: {cost.openers > 0 ? 'about ' : ''}
                {fmtUsd(cost.totalUsd)}
              </b>
              {cost.leftUsd != null ? `; ${fmtUsd(cost.leftUsd)} is left under this episode’s cap of ${fmtUsd(m.cloud?.capEpisodeUsd)}.` : '.'}
            </li>
            {cost.leftUsd != null && cost.totalUsd > cost.leftUsd && (
              <li style={{ color: 'var(--color-warning)' }}>That is more than what is left: the studio will refuse it and render nothing.</li>
            )}
            {dropped.map((n) => (
              <li key={n} data-opener-dropped={n}>
                Beat {n}: its main scene or first sub-scene changed, so its old opening shot is dropped and the stills carry the beat. Tick “New opening shot” to make a new one.
              </li>
            ))}
            <li>The cut and the thumbnails are made again. A thumbnail already picked keeps its file name and now shows a new picture.</li>
            <li>
              {detail.publish
                ? 'The publish form is already saved, so the studio submits this episode on its next run. It applies this first only if it is written before that run.'
                : 'This closes when the publish form is saved: the studio submits the episode on its next run after that.'}
            </li>
          </ul>
          <div className="flex flex-wrap gap-1.5">
            <SmallButton tone="accent" onClick={() => void send()} disabled={busy || problems.length > 0}>
              Confirm render again
            </SmallButton>
            <SmallButton onClick={() => setConfirm(false)} disabled={busy}>
              Cancel
            </SmallButton>
          </div>
        </div>
      ) : (
        picked.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {rerender ? (
              <SmallButton tone="accent" onClick={() => setConfirm(true)} disabled={busy || !!waiting || problems.length > 0}>
                <RotateCcw size={11} /> Render {names} again…
              </SmallButton>
            ) : (
              <SmallButton tone="accent" onClick={() => void send()} disabled={busy || problems.length > 0}>
                <Save size={11} /> Save scenes ({names})
              </SmallButton>
            )}
            <SmallButton onClick={() => setDrafts({})} disabled={busy}>
              Discard
            </SmallButton>
          </div>
        )
      )}
    </div>
  );
}

/**
 * The claims, one check box each; Approve waits for all of them. A v0.5
 * `canon` claim has its own chip and shows its repo path as text (never a
 * link, never "unsourced"); an edit changes its text only, so its kind and
 * source reach claims.json as the studio wrote them.
 */
export function ClaimsTable({
  claims,
  checked,
  onCheck,
  editing,
  onEdit,
  disabled,
}: {
  claims: Claim[];
  checked: Set<string>;
  onCheck: (id: string, on: boolean) => void;
  editing: boolean;
  onEdit: (claim: Claim) => void;
  disabled?: boolean;
}) {
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Claims">
      {claims.map((c) => (
        <li key={c.id} className="flex items-start gap-2 rounded-md px-2 py-1.5" style={{ background: 'var(--color-bg-secondary)' }} data-claim={c.id}>
          <input
            type="checkbox"
            aria-label={`Checked ${c.id}`}
            checked={checked.has(c.id)}
            disabled={disabled}
            onChange={(e) => onCheck(c.id, e.target.checked)}
            className="mt-0.5 cursor-pointer"
          />
          <div className="flex flex-col gap-1 flex-1 min-w-0">
            <span className="flex flex-wrap items-center gap-1.5">
              <code className="text-ui-11">{c.id}</code>
              <Chip tone="muted">beat {c.beat}</Chip>
              {c.kind === 'canon' ? (
                <Chip tone="success" title="Read from the company's canon, not the web">
                  canon
                </Chip>
              ) : editing ? (
                <select value={c.kind} onChange={(e) => onEdit({ ...c, kind: e.target.value as Claim['kind'] })} className="rounded px-1 text-ui-11" style={field} aria-label={`Kind ${c.id}`}>
                  <option value="fact">fact</option>
                  <option value="lore">lore</option>
                </select>
              ) : (
                <Chip tone={c.kind === 'lore' ? 'accent' : 'neutral'}>{c.kind}</Chip>
              )}
              {needsRuling(c) && (
                <Chip tone="error" title="The studio's audit found this fact uncited: rule on it (edit the source, make it lore, or rewrite)">
                  unsourced: needs a ruling
                </Chip>
              )}
            </span>
            {editing ? (
              <>
                <textarea value={c.text} onChange={(e) => onEdit({ ...c, text: e.target.value })} rows={2} className="w-full rounded px-1.5 py-1 text-ui-12 resize-y" style={field} aria-label={`Text ${c.id}`} />
                {c.kind === 'canon' ? (
                  <CanonPath source={c.source} />
                ) : (
                  <input
                    value={c.source}
                    onChange={(e) => onEdit({ ...c, source: e.target.value.trim() })}
                    placeholder="https:// source, unsourced, or empty for lore"
                    className="w-full rounded px-1.5 py-1 text-ui-11-5"
                    style={field}
                    aria-label={`Source ${c.id}`}
                  />
                )}
              </>
            ) : (
              <>
                <span style={{ color: 'var(--color-text)' }}>{c.text}</span>
                {isCanonSource(c.source) && <CanonPath source={c.source} />}
                {c.source.startsWith('https://') && (
                  <span className="text-ui-11 truncate" style={{ color: 'var(--color-accent)' }}>
                    <ExtLink url={c.source}>{c.source}</ExtLink>
                  </span>
                )}
              </>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** A canon source's repo path, as text: the studio read it from disk, so there is nothing to open. */
function CanonPath({ source }: { source: string }) {
  return (
    <span className="text-ui-11 truncate" style={{ color: 'var(--color-text-tertiary)' }} data-canon-source>
      {canonPath(source)}
    </span>
  );
}

type Arm = 'approve' | 'rewrite' | 'reject' | null;

/**
 * G0 (foundry-studio.md `g0.json`): the script with inline edit, every claim
 * checked by the operator, the visual plan, the motion-shots switch (on by
 * default per channel, v0.4; unticked sends `motion: "off"`), and Approve,
 * Request rewrite or Reject, each with a confirm step. The decision is a file
 * the studio reads on its next run; nothing here narrates or publishes.
 */
export function G0Review({ detail, actions, now }: { detail: EpisodeDetail; actions: EpisodeActions; now: number }) {
  const m = detail.manifest;
  const plan = detail.plan?.beats ?? [];
  const [script, setScript] = useState(detail.script ?? '');
  const [claims, setClaims] = useState<Claim[]>(detail.claims ?? []);
  const [editing, setEditing] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [motion, setMotion] = useState(true);
  const [note, setNote] = useState('');
  const [arm, setArm] = useState<Arm>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [savedEdit, setSavedEdit] = useState(false);
  // v0.7: the visual plan's scene fields have unsaved edits, or were saved at this G0.
  const [planDirty, setPlanDirty] = useState(false);
  const [savedPlan, setSavedPlan] = useState(false);
  const planEdited = savedPlan || !!detail.planEdited;
  const [sent, setSent] = useState<G0File | null>(null);

  const dirty = script !== (detail.script ?? '') || JSON.stringify(claims) !== JSON.stringify(detail.claims ?? []);
  const sections = scriptSections(script);
  const unchecked = claims.filter((c) => !checked.has(c.id));
  const rewrites = m.rewrites ?? 0;
  const notes = g0Notes(m);
  const copyHits: Record<number, number> = {};
  for (const h of m.sourceCopy ?? []) copyHits[h.beat] = (copyHits[h.beat] ?? 0) + 1;
  const refusals = stageNotes(m).filter((n) => /refused|waits|unknown/i.test(n));
  const approveProblems = [
    ...(unchecked.length ? [`Check every claim: ${unchecked.length} of ${claims.length} not checked.`] : []),
    ...(plan.length && sections !== plan.length ? [`The script has ${sections} beat headings and the plan ${plan.length}: the studio approves only one heading per beat.`] : []),
    ...(dirty ? ['Save or discard your edits first.'] : []),
    ...(planDirty ? ['Save or discard your visual plan edits first.'] : []),
  ];

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await actions.onSaveScript({
        ...(script !== (detail.script ?? '') ? { script } : {}),
        ...(JSON.stringify(claims) !== JSON.stringify(detail.claims ?? []) ? { claims } : {}),
      });
      setSavedEdit(true);
      setEditing(false);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const discard = () => {
    setScript(detail.script ?? '');
    setClaims(detail.claims ?? []);
    setEditing(false);
  };

  const decide = async (decision: NonNullable<Arm>) => {
    setBusy(true);
    setMessage(null);
    try {
      setSent(await actions.onG0(g0Body(decision, { note, motion, checked, edited: savedEdit || savedPlan || detail.edited })));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setArm(null);
    }
  };

  if (sent) {
    return (
      <p role="status" className="rounded-lg p-3" style={{ border: '1px solid var(--color-accent-subtle)' }}>
        <Chip tone="success">{sent.decision}</Chip> written. The studio applies it on its next run (every 10 minutes, or Run studio now).
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <Section title="For G0">
        <div className="flex flex-wrap gap-1.5">
          <Chip tone={rewrites >= MAX_REWRITES ? 'warning' : 'muted'}>
            rewrites {rewrites} / {MAX_REWRITES}
          </Chip>
          {m.prescreen && <Chip tone={m.prescreen.verdict === 'pass' ? 'success' : 'error'}>pre-screen {m.prescreen.verdict}</Chip>}
          {(detail.edited || m.operatorEdited) && <Chip tone="accent">edited by you</Chip>}
          <span className="text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
            at G0 {ago(detail.summary.since, now)}
          </span>
        </div>
        {notes.length > 0 && <Problems items={notes} />}
        {refusals.length > 0 && (
          <ul className="text-ui-11-5 pl-4 list-disc" style={{ color: 'var(--color-error)' }}>
            {refusals.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title={`Script (${sections} beats)`}
        aside={
          editing ? (
            <span className="flex gap-1.5">
              <SmallButton tone="accent" onClick={() => void save()} disabled={!dirty || busy}>
                <Save size={11} /> Save edits
              </SmallButton>
              <SmallButton onClick={discard} disabled={busy}>
                Discard
              </SmallButton>
            </span>
          ) : (
            <SmallButton onClick={() => setEditing(true)}>Edit script and claims</SmallButton>
          )
        }
      >
        {editing ? (
          <textarea
            value={script}
            onChange={(e) => setScript(e.target.value)}
            rows={24}
            aria-label="Script"
            className="w-full rounded-md px-2 py-1.5 text-ui-12-5 resize-y"
            style={{ ...field, fontFamily: 'inherit' }}
          />
        ) : (
          <pre className="whitespace-pre-wrap text-ui-12-5 rounded-md p-2 max-h-[60vh] overflow-y-auto" style={{ fontFamily: 'inherit', background: 'var(--color-bg-secondary)', color: 'var(--color-text)' }}>
            {detail.script ?? 'No script.md yet.'}
          </pre>
        )}
      </Section>

      <Section title={`Claims (${checked.size} / ${claims.length} checked)`}>
        <ClaimsTable
          claims={claims}
          checked={checked}
          editing={editing}
          disabled={busy}
          onCheck={(id, on) =>
            setChecked((s) => {
              const next = new Set(s);
              if (on) next.add(id);
              else next.delete(id);
              return next;
            })
          }
          onEdit={(c) => setClaims((list) => list.map((x) => (x.id === c.id ? c : x)))}
        />
      </Section>

      <Section title={`Source copy${m.sourceCopy ? ` (${m.sourceCopy.length})` : ''}`}>
        <SourceCopy hits={m.sourceCopy} beats={plan} index={detail.sourceIndex} sources={m.sources ?? []} />
      </Section>

      {plan.length > 0 && (
        <Section title="Visual plan">
          <ScenePlan detail={detail} actions={actions} mode="plan" copyHits={copyHits} onDirty={setPlanDirty} onSaved={() => setSavedPlan(true)} />
        </Section>
      )}

      <Section title="Decision">
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={motion} onChange={(e) => setMotion(e.target.checked)} aria-label="Motion shots" />
          <span>
            Motion shots: {motion ? 'on (channel default)' : 'off for this episode'}{' '}
            <span style={{ color: 'var(--color-text-tertiary)' }}>(a cloud motion opener on the beats the plan marks, at most 8; counts against the caps)</span>
          </span>
        </label>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value.slice(0, G0_NOTE_MAX))}
          rows={3}
          placeholder="Note (the rewrite instructions; optional for approve or reject)"
          aria-label="G0 note"
          className="w-full rounded-md px-2 py-1.5 text-ui-12 resize-y"
          style={field}
        />
        <Problems items={approveProblems} />
        {message && (
          <p role="alert" className="text-ui-11-5" style={{ color: 'var(--color-error)' }}>
            {message}
          </p>
        )}
        {arm ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span>
              {arm === 'approve' ? `Approve${motion ? '' : ' without motion shots'} and send it to narration?` : arm === 'rewrite' ? rewriteConfirm(planEdited) : 'Reject this episode? It ends here.'}
            </span>
            <SmallButton tone={arm === 'reject' ? 'error' : 'success'} onClick={() => void decide(arm)} disabled={busy}>
              Confirm {arm}
            </SmallButton>
            <SmallButton onClick={() => setArm(null)} disabled={busy}>
              Cancel
            </SmallButton>
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            <SmallButton tone="success" onClick={() => setArm('approve')} disabled={busy || approveProblems.length > 0}>
              <Check size={11} /> Approve
            </SmallButton>
            <SmallButton
              onClick={() => setArm('rewrite')}
              disabled={busy || dirty || planDirty || !note.trim() || rewrites >= MAX_REWRITES}
              title={rewrites >= MAX_REWRITES ? `${MAX_REWRITES} rewrites already: approve, edit or reject` : 'Write what to change in the note'}
            >
              <RotateCcw size={11} /> Request rewrite
            </SmallButton>
            <SmallButton tone="error" onClick={() => setArm('reject')} disabled={busy || dirty || planDirty}>
              <X size={11} /> Reject
            </SmallButton>
          </div>
        )}
      </Section>
    </div>
  );
}

/** A video from the episode folder, loaded on demand (the cut can be large). */
function Clip({ name, label, size, loadMedia }: { name: string; label: string; size: number; loadMedia: EpisodeActions['loadMedia'] }) {
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  if (url) return <video src={url} controls className="w-full rounded-md max-h-[50vh]" style={{ background: '#000' }} aria-label={label} />;
  return (
    <SmallButton
      onClick={() => {
        setState('loading');
        loadMedia(name).then(setUrl, () => setState('error'));
      }}
      disabled={state === 'loading'}
    >
      <Film size={11} /> {state === 'loading' ? 'Loading…' : state === 'error' ? `${label}: failed, retry` : `${label} (${fmtBytes(size)})`}
    </SmallButton>
  );
}

/** An image from the episode folder, loaded on demand (a Short's end card). */
function Still({ name, label, loadMedia }: { name: string; label: string; loadMedia: EpisodeActions['loadMedia'] }) {
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  if (url) return <img src={url} alt={label} className="w-full max-w-[12rem] rounded-md" />;
  return (
    <SmallButton
      onClick={() => {
        setState('loading');
        loadMedia(name).then(setUrl, () => setState('error'));
      }}
      disabled={state === 'loading'}
    >
      {state === 'loading' ? 'Loading…' : state === 'error' ? `${label}: failed, retry` : label}
    </SmallButton>
  );
}

/**
 * The per-beat Shorts of a published episode (v0.5 `manifest.shorts[]`): one
 * row per beat with its state as written, heading, length and run name, and
 * a preview of the cut and its end card once they exist. A failed Short is
 * resent by Retry on the episode. Each Short's G1 card carries its own
 * "set the related video" reminder, so it isn't repeated here.
 */
export function ShortsList({ detail, actions }: { detail: EpisodeDetail; actions: EpisodeActions }) {
  const m = detail.manifest;
  const shorts: ShortEntry[] = m.shorts ?? [];
  const media = detail.media.shorts ?? {};
  return (
    <div className="flex flex-col gap-2">
      {m.episodeUrl ? (
        <p>
          Full episode:{' '}
          <span style={{ color: 'var(--color-accent)' }}>
            <ExtLink url={m.episodeUrl}>{m.episodeUrl}</ExtLink>
          </span>
        </p>
      ) : (
        <Quiet>Not linked yet: the Shorts wait for the full episode’s URL (Link full episode, above).</Quiet>
      )}
      <ol className="flex flex-col gap-1.5" aria-label="Shorts">
        {shorts.map((s) => {
          const video = `beat-${s.beat}.mp4`;
          const card = `beat-${s.beat}-card.png`;
          return (
            <li key={s.beat} className="flex flex-col gap-1 rounded-md px-2 py-1.5" style={{ background: 'var(--color-bg-secondary)' }} data-short-beat={s.beat}>
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium" style={{ color: 'var(--color-text)' }}>
                  Beat {s.beat}
                  {s.heading ? `: ${s.heading}` : ''}
                </span>
                <Chip tone={SHORT_TONE[s.state] ?? 'neutral'}>{s.state}</Chip>
                {s.durationSeconds != null && <Chip tone="muted">{fmtDuration(s.durationSeconds)}</Chip>}
                {s.attempt > 1 && <Chip tone="muted">attempt {s.attempt}</Chip>}
                <code className="text-ui-10-5" style={{ color: 'var(--color-text-tertiary)' }}>
                  {shortRunName(m.propertyId, m.episodeId, s.beat)}
                </code>
                {s.confirmedAt && (
                  <span data-short-confirmed>
                    <Chip tone="success" title="Both halves published, on Postiz's word">
                      confirmed {shortDateTime(s.confirmedAt)}
                    </Chip>
                  </span>
                )}
              </span>
              {s.state === 'failed' && (
                <span className="text-ui-11-5" style={{ color: 'var(--color-error)' }}>
                  failed, use Retry on the episode{s.note ? `: ${s.note}` : ''}
                </span>
              )}
              {s.state === 'failed' && s.postiz?.error && (
                <span className="text-ui-11-5" style={{ color: 'var(--color-error)' }} data-short-postiz-error>
                  Postiz: {s.postiz.error}
                </span>
              )}
              {s.state !== 'failed' && s.note && (
                <span className="text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
                  {s.note}
                </span>
              )}
              {(video in media || card in media) && (
                <div className="flex flex-col gap-1.5">
                  {video in media && <Clip name={`shorts/${video}`} label={`Short, beat ${s.beat}`} size={media[video] ?? 0} loadMedia={actions.loadMedia} />}
                  {card in media && <Still name={`shorts/${card}`} label={`End card, beat ${s.beat}`} loadMedia={actions.loadMedia} />}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The three thumbnails, loaded as blobs; the operator picks one. */
function ThumbPicker({
  names,
  value,
  onPick,
  loadMedia,
  disabled,
}: {
  names: string[];
  value: string;
  onPick: (name: string) => void;
  loadMedia: EpisodeActions['loadMedia'];
  disabled: boolean;
}) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = names.join('|');
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    for (const n of key.split('|').filter(Boolean)) {
      loadMedia(`thumbs/${n}`).then(
        (u) => {
          made.push(u);
          if (alive) setUrls((s) => ({ ...s, [n]: u }));
          else URL.revokeObjectURL(u);
        },
        () => undefined,
      );
    }
    return () => {
      alive = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [key, loadMedia]);
  return (
    <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Thumbnail">
      {names.map((n) => (
        <button
          key={n}
          role="radio"
          aria-checked={value === n}
          disabled={disabled}
          onClick={() => onPick(n)}
          className="flex flex-col gap-1 rounded-md p-1 cursor-pointer disabled:cursor-default"
          style={{ border: `2px solid ${value === n ? 'var(--color-accent)' : 'var(--color-border)'}`, background: 'transparent' }}
        >
          {urls[n] ? <img src={urls[n]} alt={n} className="w-full aspect-video object-cover rounded" /> : <span className="w-full aspect-video rounded" style={{ background: 'var(--color-bg-secondary)' }} />}
          <span className="text-ui-10-5" style={{ color: 'var(--color-text-tertiary)' }}>
            {n}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * Title, description, tags and the thumbnail pick, written to publish.json
 * for the studio's submit step. Editable until the episode goes to G1.
 */
export function PublishForm({ detail, actions }: { detail: EpisodeDetail; actions: EpisodeActions }) {
  const m = detail.manifest;
  const saved = detail.publish;
  const [title, setTitle] = useState(saved?.title ?? m.title ?? '');
  const [description, setDescription] = useState(saved?.description ?? '');
  const [tags, setTags] = useState((saved?.tags ?? []).join(', '));
  const [thumbnail, setThumbnail] = useState(saved?.thumbnail ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const editable = publishEditable(m as EpisodeDetail['manifest'] & { executionArn?: string });
  const thumbs = detail.media.thumbs;
  const body: PublishFile = { title: title.trim().replace(/\s+/g, ' '), description: description.trim(), tags: parseTags(tags), thumbnail };
  const problems = thumbs.length ? publishProblems(body, thumbs) : [];
  const changed = JSON.stringify(body) !== JSON.stringify(saved ?? null);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await actions.onSavePublish(body);
      setMessage({ ok: true, text: 'publish.json saved. The studio submits on its next run once the cut is assembled.' });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {!thumbs.length && <Quiet>The form opens once the cut is assembled and the thumbnails exist.</Quiet>}
      <label className="flex flex-col gap-1">
        <span className="flex justify-between text-ui-10-5 uppercase tracking-wide" style={{ color: 'var(--color-text-tertiary)' }}>
          Title <span>{body.title.length} / 100</span>
        </span>
        <input value={title} onChange={(e) => setTitle(e.target.value.slice(0, PUBLISH_LIMITS.titleMax))} disabled={!editable} className="rounded-md px-2 py-1 text-ui-12-5" style={field} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-ui-10-5 uppercase tracking-wide" style={{ color: 'var(--color-text-tertiary)' }}>
          Description
        </span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} disabled={!editable} rows={5} className="rounded-md px-2 py-1.5 text-ui-12 resize-y" style={field} />
        <span className="text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
          The studio adds the chapters and the channel’s fixed footer below it.
        </span>
      </label>
      {(detail.chapters ?? []).length > 0 && (
        <details>
          <summary className="cursor-pointer text-ui-11-5">Chapters ({(detail.chapters ?? []).length})</summary>
          <pre className="whitespace-pre-wrap text-ui-11-5 mt-1" style={{ fontFamily: 'inherit' }}>
            {(detail.chapters ?? []).join('\n')}
          </pre>
        </details>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-ui-10-5 uppercase tracking-wide" style={{ color: 'var(--color-text-tertiary)' }}>
          Tags, comma-separated
        </span>
        <input value={tags} onChange={(e) => setTags(e.target.value)} disabled={!editable} className="rounded-md px-2 py-1 text-ui-12" style={field} />
      </label>
      {thumbs.length > 0 && <ThumbPicker names={thumbs} value={thumbnail} onPick={setThumbnail} loadMedia={actions.loadMedia} disabled={!editable} />}
      <Problems items={problems} />
      {message && (
        <p role="status" className="text-ui-11-5" style={{ color: message.ok ? 'var(--color-success)' : 'var(--color-error)' }}>
          {message.text}
        </p>
      )}
      {editable ? (
        <div>
          <SmallButton tone="accent" onClick={() => void save()} disabled={busy || !thumbs.length || problems.length > 0 || !changed}>
            <Save size={11} /> Save publish.json
          </SmallButton>
        </div>
      ) : (
        <Quiet>Submitted: the title and thumbnail are with the pipeline now.</Quiet>
      )}
    </div>
  );
}

/** Everything after G0: media, scan verdicts, spend, the publish fields and the visibility. */
export function EpisodeInfo({ detail, actions, now }: { detail: EpisodeDetail; actions: EpisodeActions; now: number }) {
  const m = detail.manifest;
  const cloud = m.cloud;
  const verdicts = (m.stages ?? []).filter((s) => ['scanning', 'at-g1', 'stopped', 'rejected'].includes(s.stage) && s.note);
  const vis = detail.visibility;
  return (
    <div className="flex flex-col gap-5">
      {detail.g0Pending && (
        <p role="status" className="rounded-lg p-3" style={{ border: '1px solid var(--color-accent-subtle)' }}>
          <Chip tone="accent">{detail.g0Pending.decision}</Chip> written {ago(detail.g0Pending.at, now)}; the studio applies it on its next run.
        </p>
      )}
      {(detail.media.short != null || detail.media.cut != null) && (
        <Section title="Cut">
          <div className="flex flex-col gap-2">
            {detail.media.short != null && <Clip name="short.mp4" label="The 60 s cut" size={detail.media.short} loadMedia={actions.loadMedia} />}
            {detail.media.cut != null && <Clip name="cut.mp4" label="The full cut" size={detail.media.cut} loadMedia={actions.loadMedia} />}
          </div>
        </Section>
      )}

      {(m.shorts ?? []).length > 0 && (
        <Section title={`Shorts (${(m.shorts ?? []).length})`}>
          <ShortsList detail={detail} actions={actions} />
        </Section>
      )}

      <Section title="Checks and spend">
        <div className="flex flex-wrap gap-1.5">
          {m.prescreen && <Chip tone={m.prescreen.verdict === 'pass' ? 'success' : 'error'}>pre-screen {m.prescreen.verdict}</Chip>}
          {detail.narration && <Chip tone={detail.narration.ok ? 'success' : 'error'}>narration {detail.narration.ok ? fmtDuration(detail.narration.seconds) : detail.narration.error}</Chip>}
          <Chip tone="muted">GPU {fmtMinutes(m.gpuMinutes)}</Chip>
          {cloud && (
            <Chip tone="muted">
              cloud {fmtUsd(cloud.spentUsd)} / {fmtUsd(cloud.capEpisodeUsd)}
              {cloud.omniAllowed ? ' · motion shots on' : ''}
            </Chip>
          )}
          {m.durationSeconds != null && <Chip tone="muted">{fmtDuration(m.durationSeconds)}</Chip>}
        </div>
        {verdicts.length > 0 && (
          <ul className="text-ui-11-5 pl-4 list-disc">
            {verdicts.map((s, i) => (
              <li key={i} style={{ color: s.ok ? 'var(--color-text-secondary)' : 'var(--color-error)' }}>
                {stageInfo(s.stage).label}: {s.note}
              </li>
            ))}
          </ul>
        )}
        {(cloud?.items ?? []).length > 0 && (
          <ul className="text-ui-11" style={{ color: 'var(--color-text-tertiary)' }}>
            {(cloud?.items ?? []).map((it, i) => (
              <li key={i}>
                {it.kind} {fmtUsd(it.usd)}
                {it.note ? ` · ${it.note}` : ''}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Publish">
        {vis && (
          <p>
            {vis.number != null ? `Episode ${vis.number} on this channel: ` : ''}
            publishes <b style={{ color: 'var(--color-text)' }}>{vis.visibility.toUpperCase()}</b>
            {vis.visibility === 'unlisted' ? ` (the first ${vis.first} do).` : '.'}
          </p>
        )}
        <p className="text-ui-11-5 rounded-md p-2" style={{ border: '1px solid var(--color-warning)' }}>
          AI label: the narration and imagery are synthetic. Set YouTube’s “altered or synthetic content” disclosure on the video before it goes public.
        </p>
        <PublishForm detail={detail} actions={actions} />
      </Section>

      {(detail.plan?.beats ?? []).length > 0 &&
        (m.stage === 'assembling' ? (
          // v0.7: the one window for a re-render, from the end of the visuals until the episode is submitted.
          <Section title="Visual plan">
            <ScenePlan detail={detail} actions={actions} mode="rerender" />
          </Section>
        ) : (
          <details>
            <summary className="cursor-pointer text-ui-11-5">Visual plan</summary>
            <div className="mt-2">
              <PlanTable beats={detail.plan?.beats ?? []} />
            </div>
          </details>
        ))}
      {detail.script && (
        <details>
          <summary className="cursor-pointer text-ui-11-5">Approved script</summary>
          <pre className="whitespace-pre-wrap text-ui-12 mt-1" style={{ fontFamily: 'inherit' }}>
            {detail.script}
          </pre>
        </details>
      )}
    </div>
  );
}

/**
 * v0.5.1: the episode past G1, waiting on Postiz. `submitted` names the post's
 * publish date when Postiz has one; `upload-failed` shows the stage's last
 * note verbatim (Postiz's message and the two remedies). Nothing otherwise.
 */
export function PostizLine({ m }: { m: Manifest }) {
  if (m.stage === 'submitted') {
    const when = m.postiz?.publishDate;
    return (
      <span data-postiz="submitted" style={{ color: 'var(--color-text-secondary)' }}>
        Waiting on Postiz{when ? `: it has the post for ${shortDateTime(when)}` : ''}.
      </span>
    );
  }
  if (m.stage === 'upload-failed') {
    const notes = stageNotes(m);
    const last = notes[notes.length - 1] ?? m.postiz?.error;
    return last ? (
      <span data-postiz="upload-failed" role="status" style={{ color: 'var(--color-error)' }}>
        {last}
      </span>
    ) : null;
  }
  return null;
}

/** The drawer's body: the G0 review while the episode waits on it, otherwise the episode's detail. */
export function EpisodeDrawerView({
  detail,
  loading,
  error,
  actions,
  now,
  initialAction = null,
  run,
  nextRunAt = null,
}: {
  detail: EpisodeDetail | null;
  loading: boolean;
  error: string | null;
  actions: EpisodeActions;
  now: number;
  /** v0.4.5: the action the drawer opened armed with (a row button, a held-seed Requeue link). */
  initialAction?: EpisodeAction | null;
  run?: RunControl;
  nextRunAt?: number | null;
}) {
  if (!detail) return <Quiet>{loading ? 'Loading…' : error ?? 'Nothing to show.'}</Quiet>;
  const m = detail.manifest;
  const stage = stageInfo(m.stage);
  const atG0 = m.stage === 'awaiting-g0' && !detail.g0Pending;
  const dropped = droppedSources(m);
  const droppedUrls = new Set(dropped.map((d) => d.url));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip tone={stage.tone}>{stage.label}</Chip>
          <Chip tone="accent">{detail.channel?.channelName ?? m.propertyId}</Chip>
          {m.episodeClass && <Chip tone="muted">{m.episodeClass}</Chip>}
          {m.targetMinutes != null && <Chip tone="muted">{m.targetMinutes} min target</Chip>}
          {detail.paused && <Chip tone="warning">channel paused</Chip>}
        </div>
        {m.topic && <span style={{ color: 'var(--color-text-secondary)' }}>{m.topic}</span>}
        {(m.sources ?? []).length > 0 && (
          <span className="flex flex-wrap gap-x-3 text-ui-11" style={{ color: 'var(--color-accent)' }}>
            {(m.sources ?? []).map((u, i) =>
              droppedUrls.has(u) ? (
                <span key={i} data-source-dropped style={{ color: 'var(--color-warning)' }}>
                  <ExtLink url={u}>
                    <s>Source {i + 1}</s> not read
                  </ExtLink>
                </span>
              ) : (
                <ExtLink key={i} url={u}>
                  Source {i + 1}
                </ExtLink>
              ),
            )}
          </span>
        )}
        {dropped.length > 0 && (
          // v0.6, the operator's ruling: a dropped source is visible at G0; it never gates approve.
          <div role="note" data-dropped-sources className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-ui-11-5" style={{ border: '1px solid var(--color-warning)', color: 'var(--color-text-secondary)' }}>
            <span style={{ color: 'var(--color-warning)' }}>
              The studio could not read {dropped.length} of {(m.sources ?? []).length || dropped.length} {((m.sources ?? []).length || dropped.length) === 1 ? 'source' : 'sources'}; the script was written without {dropped.length === 1 ? 'it' : 'them'}.
            </span>
            <ul className="flex flex-col gap-0.5">
              {dropped.map((d) => (
                <li key={d.url} className="break-all">
                  <ExtLink url={d.url}>{d.url}</ExtLink>
                  {d.reason ? ` (${d.reason})` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}
        {(m.canonSources ?? []).length > 0 && (
          <span className="flex flex-wrap gap-x-3 text-ui-11" style={{ color: 'var(--color-text-tertiary)' }} data-canon-sources>
            {(m.canonSources ?? []).map((p) => (
              <span key={p} title="Canon: read from the repo, never fetched">
                canon: {p}
              </span>
            ))}
          </span>
        )}
        {m.stoppedReason && <span style={{ color: 'var(--color-error)' }}>{m.stoppedReason}</span>}
        <PostizLine m={m} />
      </div>
      {error && (
        <p role="alert" className="text-ui-11-5" style={{ color: 'var(--color-error)' }}>
          {error}
        </p>
      )}
      <EpisodeActionsBar key={`${m.episodeId}-${initialAction ?? ''}`} detail={detail} actions={actions} now={now} initialAction={initialAction} run={run} nextRunAt={nextRunAt} />
      {atG0 ? <G0Review key={m.episodeId} detail={detail} actions={actions} now={now} /> : <EpisodeInfo key={m.episodeId} detail={detail} actions={actions} now={now} />}
      <details>
        <summary className="cursor-pointer text-ui-11-5">Stage history ({(m.stages ?? []).length})</summary>
        <ul className="text-ui-11 mt-1 flex flex-col gap-0.5">
          {[...(m.stages ?? [])].reverse().map((s, i) => (
            <li key={i} style={{ color: s.ok ? 'var(--color-text-secondary)' : 'var(--color-error)' }}>
              {ago(s.at, now)} · {s.stage}
              {s.note ? `: ${s.note}` : ''}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

/** The drawer shell: portalled to <body> like the other drawers; Escape closes it. */
export function EpisodeDrawer({
  open,
  title,
  onClose,
  ...view
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  detail: EpisodeDetail | null;
  loading: boolean;
  error: string | null;
  actions: EpisodeActions;
  now: number;
  initialAction?: EpisodeAction | null;
  run?: RunControl;
  nextRunAt?: number | null;
}) {
  if (!open) return null;
  return (
    <Drawer open onClose={onClose} label="Episode" width="wide">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-ui-15 font-semibold" style={{ color: 'var(--color-text)' }}>
          {title}
        </h2>
        <button onClick={onClose} aria-label="Close" className="cursor-pointer" style={{ background: 'transparent', border: 'none', color: 'inherit' }}>
          <X size={16} />
        </button>
      </header>
      <EpisodeDrawerView {...view} />
    </Drawer>
  );
}
