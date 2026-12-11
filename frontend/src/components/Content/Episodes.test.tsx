import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ContentSeedbank, Lane, ThesisPrompt } from '../../lib/content-api';
import type { Claim, EpisodeDetail, EpisodeSummary, Manifest, Plan, StudioStatus } from '../../lib/studio-api';
import { EpisodeDrawer, EpisodeDrawerView, ScenePlan, type EpisodeActions } from './EpisodeDrawer';
import { EpisodesPanel } from './EpisodesPanel';
import { actionConfirm, actionOutcome, actionsFor, beatMarks, beatVisual, droppedSources, g0Body, g0Notes, isEpisodeId, linkProblem, nextRunAt, openerDropped, parseTags, publishEditable, publishProblems, rerenderCost, rewriteConfirm, sceneChanged, sceneDraft, sceneEdit, sceneProblems, scriptSections, stageNotes, untilRun } from './episodes';
import {
  SeedComposer,
  episodeDraftFromPrompt,
  isEpisode,
  parseSources,
  promptEpisodeClass,
  queriesAllowed,
  seedBody,
  seedProblems,
  seedVideoAllowed,
  type SeedForm,
} from './SeedComposer';
import { ThesisPrompts } from './ThesisPrompts';
import { ALL_PROPERTIES } from './format';
import { lane as baseLane } from '../../test/fixtures';

// Invented fixtures only: this repo is public.
const NOW = Date.parse('2026-10-24T06:00:00Z');
const EID = '01ABCDEFGHJKMNPQRSTVWXYZ00';

const CLAIMS: Claim[] = [
  { id: 'c1', beat: 1, text: 'A sample fact.', source: 'https://example.com/a', kind: 'fact' },
  { id: 'c2', beat: 2, text: 'An uncited sample fact.', source: 'unsourced', kind: 'fact' },
];
const SCRIPT = '## [Beat 1: ONE]\n\nSample one.\n\n## [Beat 2: TWO]\n\nSample two.\n';

function manifest(over: Partial<Manifest> = {}): Manifest {
  return {
    episodeId: EID,
    propertyId: 'alpha',
    stage: 'awaiting-g0',
    episodeClass: 'sample-class',
    targetMinutes: 8,
    sources: ['https://example.com/a'],
    topic: 'Sample topic about budget rigs',
    title: 'SAMPLE TITLE',
    stages: [
      { stage: 'scripted', at: '2026-10-24T05:50:00Z', ok: true, note: '1 pass; for G0: beat 1: it ran 226 words; keep it under 145; beat 2: too long' },
      { stage: 'awaiting-g0', at: '2026-10-24T05:50:00Z', ok: true },
    ],
    prescreen: { passes: 1, verdict: 'pass', reasons: [] },
    cloud: { capEpisodeUsd: 2, spentUsd: 0, omniAllowed: false, items: [] },
    gpuMinutes: 3.5,
    rewrites: 0,
    ...over,
  };
}

function summary(over: Partial<EpisodeSummary> = {}): EpisodeSummary {
  return {
    episodeId: EID,
    propertyId: 'alpha',
    stage: 'awaiting-g0',
    since: '2026-10-24T05:50:00Z',
    updatedAt: '2026-10-24T05:50:00Z',
    title: 'SAMPLE TITLE',
    topic: 'Sample topic',
    episodeClass: 'sample-class',
    targetMinutes: 8,
    gpuMinutes: 3.5,
    spentUsd: 0,
    durationSeconds: null,
    youtubeVisibility: null,
    postId: null,
    stoppedReason: null,
    stageNote: null,
    rewrites: 0,
    g0Pending: false,
    actionPending: null,
    seedHeld: false,
    ...over,
  };
}

function detail(over: Partial<EpisodeDetail> = {}, m: Partial<Manifest> = {}): EpisodeDetail {
  return {
    summary: summary({ stage: m.stage ?? 'awaiting-g0' }),
    manifest: manifest(m),
    script: SCRIPT,
    claims: CLAIMS,
    plan: {
      beats: [
        { beat: 1, heading: 'ONE', words: 120, visual: { kind: 'still', prompt: 'A sample still.' }, sound: 'rain', claimIds: ['c1'] },
        { beat: 2, heading: 'TWO', visual: { kind: 'kinetic', lines: ['Line one.', 'Line two.'] }, claimIds: ['c2'] },
      ],
    },
    chapters: null,
    publish: null,
    narration: null,
    g0Pending: null,
    g0History: [],
    actionHistory: [],
    media: { cut: null, short: null, thumbs: [] },
    version: 'v1',
    edited: false,
    channel: null,
    visibility: { visibility: 'unlisted', number: 1, first: 5 },
    paused: false,
    sourceIndex: null,
    ...over,
  };
}

const ACTIONS: EpisodeActions = {
  onSaveScript: vi.fn(async () => undefined),
  onSavePlan: vi.fn(async () => undefined),
  onG0: vi.fn(async () => ({ decision: 'approve' as const, at: '', claimsChecked: [], edited: false })),
  onSavePublish: vi.fn(async () => undefined),
  onAction: vi.fn(async () => ({ action: 'retry' as const, at: '2026-10-24T06:00:00Z' })),
  loadMedia: vi.fn(async () => 'blob:x'),
};

const STATUS: StudioStatus = {
  generatedAt: '2026-10-24T05:55:00Z',
  paused: { alpha: false, beta: true },
  lanes: [
    { propertyId: 'alpha', queued: 0, inProduction: 1, published30d: 0, runwayDays: 7 },
    { propertyId: 'beta', queued: 0, inProduction: 0, published30d: 0, runwayDays: 0 },
  ],
  inFlight: [],
  spend: { month: '2026-10', alpha: { usd: 0.4, capUsd: 20, gpuMinutes: 21.7 } },
  lastRun: { at: '2026-10-24T05:55:00Z', ok: true, advanced: 1 },
  published: { alpha: 0, beta: 0 },
  channels: {
    alpha: { channelName: 'SAMPLE CHANNEL', lanePerWeek: 1, cloudCapUsdPerEpisode: 2, cloudCapUsdPerMonth: 20, gpuMinutesCap: 45, firstUnlisted: 5, episodeClasses: [] },
  },
  age_seconds: 300,
  stale: false,
};

const panel = (over: Partial<Parameters<typeof EpisodesPanel>[0]> = {}) =>
  renderToStaticMarkup(
    <EpisodesPanel
      status={STATUS}
      episodes={[summary()]}
      selectedProperty={ALL_PROPERTIES}
      showProperty
      loading={false}
      error={null}
      now={NOW}
      onOpen={() => undefined}
      onRun={() => undefined}
      onPause={() => undefined}
      {...over}
    />,
  );

describe('episodes helpers', () => {
  it('reads the G0 quality notes off the scripted stage', () => {
    expect(g0Notes(manifest())).toEqual(['beat 1: it ran 226 words; keep it under 145', 'beat 2: too long']);
    expect(g0Notes(manifest({ stages: [{ stage: 'scripted', at: '', ok: true, note: '1 pass' }] }))).toEqual([]);
  });

  it('collects the notes since the current stage began', () => {
    const m = manifest({
      stages: [
        { stage: 'scripted', at: '', ok: true, note: 'old' },
        { stage: 'awaiting-g0', at: '', ok: true },
        { stage: 'awaiting-g0', at: '', ok: false, note: 'G0 approve refused: claims not checked: c2' },
      ],
    });
    expect(stageNotes(m)).toEqual(['G0 approve refused: claims not checked: c2']);
  });

  it('counts beat headings and checks ids, tags and publish fields', () => {
    expect(scriptSections(SCRIPT)).toBe(2);
    expect(isEpisodeId(EID)).toBe(true);
    expect(isEpisodeId('00000000-0000-4000-8000-000000000000')).toBe(false);
    expect(parseTags(' one, ,two ')).toEqual(['one', 'two']);
    const ok = { title: 'A title', description: '', tags: [], thumbnail: 'thumb-1.jpg' };
    expect(publishProblems(ok, ['thumb-1.jpg'])).toEqual([]);
    expect(publishProblems({ ...ok, title: 'x', thumbnail: 'thumb-9.jpg' }, ['thumb-1.jpg'])).toHaveLength(2);
    expect(publishProblems({ ...ok, description: 'a <b>' }, ['thumb-1.jpg'])).toHaveLength(1);
    expect(publishEditable({ stage: 'assembling' })).toBe(true);
    expect(publishEditable({ stage: 'at-g1' })).toBe(false);
    expect(publishEditable({ stage: 'stopped', executionArn: 'arn' })).toBe(false);
  });
});

describe('EpisodesPanel', () => {
  it('shows each channel with its counts, spend, caps and episodes', () => {
    const html = panel();
    expect(html).toContain('SAMPLE CHANNEL');
    expect(html).toContain('in production');
    expect(html).toContain('$0.40 / $20.00');
    expect(html).toContain('21.7 min');
    expect(html).toContain('45 min');
    expect(html).toContain(`id="episode-${EID}"`);
    expect(html).toContain('Review G0');
    expect(html).toContain('Run studio now');
  });

  it('marks a paused channel and offers Resume, and never a publish button', () => {
    const html = panel();
    expect(html).toContain('paused');
    expect(html).toContain('Resume');
    expect(html).not.toMatch(/>\s*Publish\s*</);
  });

  it('shows a sent decision instead of Review G0', () => {
    const html = panel({ episodes: [summary({ g0Pending: true })] });
    expect(html).toContain('decision sent');
    expect(html).not.toContain('Review G0');
  });

  it('filters by property and hides without a studio', () => {
    expect(panel({ selectedProperty: 'beta' })).not.toContain('SAMPLE CHANNEL');
    expect(panel({ status: null })).toBe('');
  });

  it('warns on a failed run and cools the button down', () => {
    const html = panel({
      status: { ...STATUS, lastRun: { at: STATUS.generatedAt, ok: false, advanced: 0, note: 'sample failure' } },
      runStatus: 'started',
      runAvailableAt: NOW + 60_000,
    });
    expect(html).toContain('last run failed: sample failure');
    expect(html).toContain('Ran just now');
  });
});

describe('v0.1.3-v0.1.4 additions', () => {
  const view = (d: EpisodeDetail) => renderToStaticMarkup(<EpisodeDrawerView detail={d} loading={false} error={null} actions={ACTIONS} now={NOW} />);
  const HITS = [
    { beat: 2, sentence: 'The sample source says this almost word for word.', sourceN: 1, run: 'says this almost word for word', kind: 'run' as const },
    { beat: 2, sentence: 'Another dense sentence.', sourceN: 2, run: 'dense sentence', kind: 'density' as const },
  ];

  it('reads "not checked" on a draft without sourceCopy', () => {
    expect(view(detail())).toContain('Not checked: this draft was written before');
  });

  it('shows the hits by beat with the shared words marked and the source named from the snapshot', () => {
    const html = view(detail({ sourceIndex: [{ n: 1, url: 'https://example.com/a' }, { n: 2, url: 'https://example.com/b' }] }, { sourceCopy: HITS }));
    expect(html).toContain('Source copy (2)');
    expect(html).toContain('data-copy-beat="2"');
    expect(html).toContain('Beat 2: TWO · 2 hits');
    expect(html).toMatch(/<mark[^>]*>says this almost word for word<\/mark>/);
    expect(html).toContain('copied run');
    expect(html).toContain('dense overlap');
    expect(html).toContain('title="https://example.com/b"');
    expect(html).toContain('2 source-copy hits');
  });

  it('is a note, never a block on Approve', () => {
    const html = view(detail({}, { sourceCopy: HITS }));
    expect(html).not.toContain('source copy');
    expect(html).toContain('Check every claim: 2 of 2 not checked.');
    expect(html).not.toMatch(/Approve[^<]*source/i);
  });

  it('says so when the check found nothing', () => {
    expect(view(detail({}, { sourceCopy: [] }))).toContain('No sentence follows a source’s wording.');
  });

  it('puts the studio wait note on the card and the run error beside the button', () => {
    const html = panel({
      episodes: [summary({ stage: 'visualizing', stageNote: 'waiting for the operator fixed text' })],
      runStatus: 'error',
      runError: 'ERROR: The system cannot find the file specified.',
    });
    expect(html).toContain('waiting for the operator fixed text');
    expect(html).toContain('Run studio now failed: ERROR: The system cannot find the file specified.');
  });
});

describe('the episode drawer', () => {
  const view = (d: EpisodeDetail | null, over: Partial<Parameters<typeof EpisodeDrawerView>[0]> = {}) =>
    renderToStaticMarkup(<EpisodeDrawerView detail={d} loading={false} error={null} actions={ACTIONS} now={NOW} {...over} />);

  it('opens the G0 review at awaiting-g0', () => {
    const html = view(detail());
    expect(html).toContain('Sample one.');
    expect(html).toContain('A sample fact.');
    expect(html).toContain('unsourced: needs a ruling');
    expect(html).toContain('0 / 2 checked');
    expect(html).toContain('beat 1: it ran 226 words');
    expect(html).toContain('A sample still.');
    expect(html).toContain('Line one. / Line two.');
    expect(html).toContain('Motion shots: on (channel default)');
    expect(html).not.toContain('Omni');
    expect(html).toContain('rewrites 0 / 2');
  });

  it('keeps Approve disabled until every claim is checked, and motion shots on', () => {
    const html = view(detail());
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*?Approve/);
    expect(html).toContain('Check every claim: 2 of 2 not checked.');
    expect(html).toMatch(/<input type="checkbox" aria-label="Motion shots" checked=""\/>/);
  });

  it('sends motion: "off" only for an unticked approve, and never omni (v0.4)', () => {
    const base = { note: ' ', checked: ['c1', 'c2'], edited: false };
    expect(g0Body('approve', { ...base, motion: false })).toEqual({ decision: 'approve', motion: 'off', claimsChecked: ['c1', 'c2'], edited: false });
    const ticked = g0Body('approve', { ...base, motion: true });
    expect(ticked).toEqual({ decision: 'approve', claimsChecked: ['c1', 'c2'], edited: false });
    expect(ticked).not.toHaveProperty('motion');
    expect(ticked).not.toHaveProperty('omni');
    expect(g0Body('rewrite', { ...base, note: ' tighter ', motion: false })).toEqual({ decision: 'rewrite', note: 'tighter', claimsChecked: ['c1', 'c2'], edited: false });
  });

  it('renders a v0.4 scene beat beside an older still beat, with the pull quote once', () => {
    const scene = { kind: 'scene', scene: 'A sample scene sentence.', shots: ['Wide on the rig.', 'Close on the dial.'], motion: true, overlay: { kind: 'chart' as const } };
    expect(beatVisual({ visual: scene })).toBe('A sample scene sentence.');
    expect(beatMarks({ visual: scene })).toEqual(['2 shots', 'motion', 'chart overlay']);
    expect(beatMarks({ visual: { kind: 'still', prompt: 'A sample still.' } })).toEqual([]);
    const html = view(
      detail({
        plan: {
          pullQuote: { beat: 1, text: 'A sample quote.' },
          beats: [
            { beat: 1, heading: 'ONE', visual: scene, claimIds: ['c1'] },
            { beat: 2, heading: 'TWO', visual: { kind: 'still', prompt: 'A sample still.' }, claimIds: ['c2'] },
          ],
        },
      }),
    );
    expect(html).toContain('A sample scene sentence.');
    expect(html).toContain('Wide on the rig.');
    expect(html).toContain('>2 shots<');
    expect(html).toContain('>motion<');
    expect(html).toContain('chart overlay');
    expect(html).toContain('A sample quote.');
    expect(html).toContain('A sample still.');
    expect(html.split('A sample quote.').length).toBe(2);
  });

  it('warns when the script and the plan disagree on beats', () => {
    const html = view(detail({ script: '## [Beat 1: ONE]\n\nOnly one.\n' }));
    expect(html).toContain('The script has 1 beat headings and the plan 2');
  });

  it('stops rewrite at two', () => {
    const html = view(detail({}, { rewrites: 2 }));
    expect(html).toContain('rewrites 2 / 2');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="2 rewrites already/);
  });

  it('shows a waiting decision instead of the review', () => {
    const html = view(detail({ g0Pending: { decision: 'approve', at: '2026-10-24T05:58:00Z', claimsChecked: ['c1', 'c2'], edited: false } }));
    expect(html).toContain('the studio applies it on its next run');
    expect(html).not.toContain('0 / 2 checked');
  });

  it('after G0 shows the media, checks, publish form, visibility and the AI-label reminder, with no publish button', () => {
    const html = view(
      detail(
        { media: { cut: 120_000_000, short: 9_000_000, thumbs: ['thumb-1.jpg', 'thumb-2.jpg'] }, chapters: ['0:00 One'], visibility: { visibility: 'public', number: 6, first: 5 } },
        { stage: 'assembling', durationSeconds: 492, cloud: { capEpisodeUsd: 2, spentUsd: 0.5, omniAllowed: true, items: [{ kind: 'still', usd: 0.04, at: '' }] } },
      ),
    );
    expect(html).toContain('The 60 s cut (9 MB)');
    expect(html).toContain('The full cut (120 MB)');
    expect(html).toContain('Episode 6 on this channel');
    expect(html).toContain('PUBLIC');
    expect(html).toContain('altered or synthetic content');
    expect(html).toContain('Save publish.json');
    expect(html).toContain('thumb-2.jpg');
    expect(html).toContain('8:12');
    expect(html).toContain('motion shots on');
    expect(html).not.toMatch(/(<button[^>]*>|<\/svg>)\s*Publish\b/);
  });

  it('locks the publish form once submitted', () => {
    const html = view(detail({ media: { cut: 1, short: 1, thumbs: ['thumb-1.jpg'] } }, { stage: 'at-g1' }));
    expect(html).toContain('Submitted: the title and thumbnail are with the pipeline now.');
    expect(html).not.toContain('Save publish.json');
  });

  it('renders the drawer shell only when open', () => {
    const shell = (open: boolean) =>
      renderToStaticMarkup(<EpisodeDrawer open={open} title="SAMPLE TITLE" onClose={() => undefined} detail={detail()} loading={false} error={null} actions={ACTIONS} now={NOW} />);
    expect(shell(false)).toBe('');
    expect(shell(true)).toContain('role="dialog"');
  });
});

// -- the composer's episode lane (v1.17) ---------------------------------------

const lane = (over: Partial<Lane>): Lane => baseLane({ queued: 0, runway_days: 0, ...over });

const EPISODE_LANE = lane({ lane: 'episode', content_type: 'episode', cadence_per_week: 1 });
const SEEDBANK: ContentSeedbank = {
  generated_at: '2026-10-24T05:00:00Z',
  age_seconds: 60,
  stale: false,
  run_at: '2026-10-24T05:00:00Z',
  target_runway_days: 7,
  properties: [
    {
      id: 'alpha',
      lanes: [lane({}), lane({ lane: 'long', content_type: 'thesis', operator_only: true }), EPISODE_LANE],
      episode_classes: [
        { id: 'sample-briefing', name: 'Sample Briefing', operator_only: true },
        { id: 'sample-check', name: 'Sample Check', operator_only: false },
      ],
      motion: { lanes: ['short', 'episode'], durationSeconds: 8, monthlySecondsCap: 120, release: 'instagram' } as never,
    },
    { id: 'beta', lanes: [lane({})] },
  ],
};

const PROMPT: ThesisPrompt = {
  id: '00000000-0000-4000-8000-000000000001',
  property_id: 'alpha',
  status: 'open',
  signal: 'A sample signal',
  why_it_matters: 'Sample reason',
  links: ['https://example.com/a', 'http://example.com/b'],
  created_at: '2026-10-24T05:00:00Z',
};

const form = (over: Partial<SeedForm> = {}): SeedForm => ({
  property_id: 'alpha',
  text: 'Sample topic',
  pillar: '',
  product: '',
  url: 'https://example.com/ignored',
  queries: ['ignored'],
  priority: 2,
  episode: { cls: 'sample-check', sources: [' https://example.com/a '], minutes: 5 },
  ...over,
});

describe('the composer on the episode lane', () => {
  it('is its own lane: no target queries, no Video control', () => {
    expect(isEpisode(EPISODE_LANE)).toBe(true);
    expect(queriesAllowed(EPISODE_LANE)).toBe(false);
    expect(seedVideoAllowed(SEEDBANK.properties[0], EPISODE_LANE)).toBe(false);
  });

  it('sends the three fields and nothing the lane refuses', () => {
    expect(seedBody(form(), EPISODE_LANE)).toEqual({
      property_id: 'alpha',
      content_type: 'episode',
      text: 'Sample topic',
      episode_class: 'sample-check',
      sources: ['https://example.com/a'],
      target_minutes: 5,
      priority: 2,
    });
  });

  it('never sends the episode fields on another lane', () => {
    const body = seedBody(form(), lane({}));
    expect(body).not.toHaveProperty('episode_class');
    expect(body).not.toHaveProperty('sources');
    expect(body).not.toHaveProperty('target_minutes');
  });

  it('checks the class, sources and minutes', () => {
    expect(seedProblems(form(), EPISODE_LANE, null)).toEqual([]);
    // v2.7.1: 4-6 minutes, default 5.
    const bad = seedProblems(form({ episode: { cls: '', sources: ['http://x'], minutes: 7 } }), EPISODE_LANE, null);
    expect(bad).toEqual(['Pick the episode class.', 'Each source starts https:// and is at most 500 characters.', 'Target minutes: a whole number 4–6.']);
    expect(seedProblems(form({ episode: { cls: 'x', sources: [], minutes: 6 } }), EPISODE_LANE, null)).toEqual(['Give 1–10 sources.']);
    expect(seedProblems(form({ episode: { cls: 'x', sources: ['https://example.com/a'], minutes: 12 } }), EPISODE_LANE, null)).toEqual(['Target minutes: a whole number 4–6.']);
    expect(parseSources(' a \n\n b ')).toEqual(['a', 'b']);
  });

  it('offers a thesis prompt as the operator-only class, its https links as sources', () => {
    expect(promptEpisodeClass(PROMPT, SEEDBANK)?.name).toBe('Sample Briefing');
    expect(promptEpisodeClass({ ...PROMPT, property_id: 'beta' }, SEEDBANK)).toBeNull();
    const draft = episodeDraftFromPrompt(PROMPT, SEEDBANK);
    expect(draft).toMatchObject({ lane: 'episode', episode_class: 'sample-briefing', sources: ['https://example.com/a'], source_prompt_id: PROMPT.id });
  });

  it('renders the episode fields with the operator-only badge', () => {
    const draft = episodeDraftFromPrompt(PROMPT, SEEDBANK)!;
    const html = renderToStaticMarkup(
      <SeedComposer seedbank={SEEDBANK} draft={draft} onQueue={async () => 'id'} onVerify={async () => ({ state: 'unchecked', reason: 'x' })} onClose={() => undefined} />,
    );
    expect(html).toContain('Episode class');
    expect(html).toContain('Sample Briefing (yours only)');
    expect(html).toContain('operator-only');
    expect(html).toContain('Target minutes');
    expect(html).toContain('value="5"');
    expect(html).toContain('https://example.com/a');
    expect(html).not.toContain('Target queries');
    expect(html).not.toContain('<span class="text-ui-10-5 uppercase tracking-wide" style="color:var(--color-text-tertiary)">URL</span>');
  });

  it('puts a Seed as button on the thesis prompt', () => {
    const html = renderToStaticMarkup(
      <ThesisPrompts
        prompts={[PROMPT]}
        showProperty={false}
        onMark={() => undefined}
        onSeed={() => undefined}
        onSeedEpisode={() => undefined}
        episodeClassName={(t) => promptEpisodeClass(t, SEEDBANK)?.name ?? null}
      />,
    );
    expect(html).toContain('Seed as a Sample Briefing');
  });
});

describe('v0.4.5 episode actions', () => {
  const held = (over: Partial<EpisodeSummary> = {}, m: Partial<Manifest> = {}) =>
    detail({ summary: summary({ stage: m.stage ?? 'stopped', seedHeld: true, ...over }) }, { stage: 'stopped', stoppedReason: 'narration failed', ...m });
  const view = (d: EpisodeDetail, over: Partial<Parameters<typeof EpisodeDrawerView>[0]> = {}) =>
    renderToStaticMarkup(<EpisodeDrawerView detail={d} loading={false} error={null} actions={ACTIONS} now={NOW} {...over} />);
  const buttons = (html: string) => ['Retry', 'Reject', 'Requeue seed'].filter((b) => html.includes(`</svg> ${b}</button>`));

  it('offers the actions by stage and by the held seed', () => {
    expect(actionsFor({ stage: 'stopped', seedHeld: true }).actions).toEqual(['retry', 'reject', 'requeue']);
    expect(actionsFor({ stage: 'stopped', seedHeld: false }).actions).toEqual(['retry', 'reject']);
    expect(actionsFor({ stage: 'rejected', seedHeld: true }).actions).toEqual(['requeue']);
    expect(actionsFor({ stage: 'rejected', seedHeld: false }).actions).toEqual([]);
    expect(actionsFor({ stage: 'published', seedHeld: false }).actions).toEqual([]);
    for (const stage of ['queued', 'scripting', 'narrating', 'visualizing', 'assembling']) {
      expect(actionsFor({ stage, seedHeld: false }).actions).toEqual(['reject']);
    }
    for (const stage of ['scanning', 'at-g1', 'publishing']) {
      expect(actionsFor({ stage, seedHeld: false })).toEqual({ actions: [], hint: 'The pipeline has this episode: reject it at G1.', disabled: {} });
    }
  });

  it('names the stop reason in the retry confirm and the reject-first step in the requeue confirm', () => {
    expect(actionConfirm('retry', { stage: 'stopped', stoppedReason: 'narration failed' })).toContain('(narration failed)');
    expect(actionConfirm('requeue', { stage: 'stopped' })).toMatch(/^Reject this episode first/);
    expect(actionConfirm('requeue', { stage: 'rejected' })).toMatch(/^Send the topic back to its lane/);
    expect(actionConfirm('requeue', { stage: 'rejected' })).toContain('from the plan stage');
  });

  it('reads the outcome off the last stage note, refusals marked', () => {
    const st = (note: string) => ({ stages: [{ stage: 'stopped', at: '', ok: false }, { stage: 'stopped', at: '', ok: false, note }] });
    expect(actionOutcome(st('retried'))).toEqual({ note: 'retried', refused: false });
    expect(actionOutcome(st('seed requeued: back to the lane'))).toEqual({ note: 'seed requeued: back to the lane', refused: false });
    expect(actionOutcome(st('action requeue refused: the seed is live'))).toEqual({ note: 'action requeue refused: the seed is live', refused: true });
    expect(actionOutcome(st('waiting for the fixed text'))).toBeNull();
    expect(actionOutcome({ stages: [{ stage: 'queued', at: '', ok: true, note: 'retried' }, { stage: 'scripting', at: '', ok: true }] })).toBeNull();
  });

  it('counts the next run 10 minutes after the last one', () => {
    expect(nextRunAt(STATUS)).toBe(Date.parse('2026-10-24T06:05:00Z'));
    expect(nextRunAt(null)).toBeNull();
    expect(untilRun(NOW + 4 * 60_000, NOW)).toBe('in 4 min');
    expect(untilRun(NOW - 1, NOW)).toBe('any moment now');
    expect(untilRun(null, NOW)).toBe('');
  });

  it('shows Retry, Reject and Requeue seed on a stopped episode whose seed is held, with the reason', () => {
    const html = view(held());
    expect(buttons(html)).toEqual(['Retry', 'Reject', 'Requeue seed']);
    expect(html).toContain('narration failed');
    expect(html).toContain('data-episode-actions');
  });

  it('hides Requeue seed once the seed is free, and everything after the episode ends', () => {
    expect(buttons(view(held({ seedHeld: false })))).toEqual(['Retry', 'Reject']);
    expect(buttons(view(detail({ summary: summary({ stage: 'rejected', seedHeld: true }) }, { stage: 'rejected' })))).toEqual(['Requeue seed']);
    const ended = view(detail({ summary: summary({ stage: 'published' }) }, { stage: 'published' }));
    expect(buttons(ended)).toEqual([]);
    expect(ended).not.toContain('data-episode-actions');
  });

  it('points to G1 while the pipeline has the episode, and leaves Reject to the G0 review at G0', () => {
    const scanning = view(detail({ summary: summary({ stage: 'scanning' }) }, { stage: 'scanning' }));
    expect(buttons(scanning)).toEqual([]);
    expect(scanning).toContain('reject it at G1');
    const atG0 = view(detail());
    expect(atG0).not.toContain('data-episode-actions');
    expect(atG0).toContain('Reject</button>'); // the G0 review's own Reject
    const narrating = view(detail({ summary: summary({ stage: 'narrating' }) }, { stage: 'narrating' }));
    expect(buttons(narrating)).toEqual(['Reject']);
  });

  it('opens on the confirm when armed, with the note field', () => {
    const html = view(held(), { initialAction: 'requeue' });
    expect(buttons(html)).toEqual([]);
    expect(html).toContain('Reject this episode first, then send the topic back to its lane?');
    expect(html).toContain('Confirm requeue seed');
    expect(html).toContain('aria-label="Action note"');
    expect(html).toContain('Cancel');
  });

  it('ignores an armed action the stage no longer allows', () => {
    const html = view(held({ seedHeld: false }), { initialAction: 'requeue' });
    expect(buttons(html)).toEqual(['Retry', 'Reject']);
  });

  it('shows the waiting action with the next run and Run now, and no buttons', () => {
    const html = view(held({ actionPending: { action: 'retry', note: 'again', at: '2026-10-24T05:59:00Z' } }), {
      run: { onRun: () => undefined, status: 'idle', availableAt: null },
      nextRunAt: NOW + 3 * 60_000,
    });
    expect(html).toContain('waiting for the studio');
    expect(html).toContain('retry');
    expect(html).toContain('“again”');
    expect(html).toContain('next run in 3 min');
    expect(html).toContain('Run now');
    expect(buttons(html)).toEqual([]);
  });

  it('shows the outcome after the run, a refusal in the warning style', () => {
    const stages = (note: string) => [{ stage: 'stopped', at: '2026-10-24T05:50:00Z', ok: false }, { stage: 'stopped', at: '2026-10-24T05:58:00Z', ok: false, note }];
    const refused = view(held({}, { stages: stages('action requeue refused: the seed is live') }));
    expect(refused).toMatch(/color:var\(--color-warning\)[^>]*>Studio: action requeue refused: the seed is live/);
    const ok = view(held({}, { stages: stages('retried') }));
    expect(ok).toMatch(/color:var\(--color-text-secondary\)[^>]*>Studio: retried/);
  });

  it('puts the row actions on the card, the stop reason inline, and the sent chip while one waits', () => {
    const stopped = panel({ episodes: [summary({ stage: 'stopped', stoppedReason: 'render failed', seedHeld: true })] });
    expect(stopped).toContain('render failed');
    expect(buttons(stopped)).toEqual(['Retry', 'Reject', 'Requeue seed']);
    const waiting = panel({ episodes: [summary({ stage: 'stopped', stoppedReason: 'render failed', actionPending: { action: 'reject', at: '' } })] });
    expect(waiting).toContain('reject sent');
    expect(buttons(waiting)).toEqual([]);
    const atG0 = panel();
    expect(buttons(atG0)).toEqual([]);
    expect(atG0).toContain('Review G0');
  });

  it('renders the lane queue and the held seeds, including waiting for its post', () => {
    const html = panel({
      status: {
        ...STATUS,
        lanes: [
          {
            ...STATUS.lanes[0],
            queue: [
              { signalId: 'sig-1', title: 'Sample queued topic', episodeClass: 'sample-class', createdAt: '2026-10-24T04:00:00Z', source: 'operator', waitingForPost: false },
              { signalId: 'sig-2', title: 'Sample companion topic', episodeClass: 'sample-class', createdAt: '2026-10-24T05:00:00Z', source: 'companion', waitingForPost: true },
            ],
            heldSeeds: [{ episodeId: EID, signalId: 'sig-0', stage: 'rejected', title: 'Sample ended topic' }],
          },
          STATUS.lanes[1],
        ],
      },
    });
    expect(html).toContain('Queue (2)');
    expect(html).toContain('1.</span>');
    expect(html).toContain('Sample queued topic');
    expect(html).toContain('operator');
    expect(html).toContain('2 h ago');
    expect(html).toMatch(/Sample companion topic[\s\S]*waiting for its post/);
    expect(html).not.toMatch(/Sample queued topic[\s\S]*?waiting for its post[\s\S]*?Sample companion topic/);
    expect(html).toContain('Seeds held by ended episodes: 1');
    expect(html).toContain('data-held-seeds');
    expect(html).toMatch(/Sample ended topic[\s\S]*Requeue<\/button>/);
  });

  it('folds a long queue', () => {
    const queue = Array.from({ length: 6 }, (_, i) => ({ signalId: `sig-${i}`, title: `Topic ${i}`, episodeClass: null, createdAt: null, source: null }));
    const html = panel({ status: { ...STATUS, lanes: [{ ...STATUS.lanes[0], queue }, STATUS.lanes[1]] } });
    expect(html).toMatch(/<details><summary[^>]*>Queue \(6\)/);
  });
});

describe('v0.5 canon claims, the link action and per-beat Shorts', () => {
  const CANON = 'canon:kernel/sample-canon.md#Sample heading';
  const canonClaims: Claim[] = [CLAIMS[0], { id: 'c2', beat: 2, text: 'A sample canon line.', source: CANON, kind: 'canon' }];
  const view = (d: EpisodeDetail, over: Partial<Parameters<typeof EpisodeDrawerView>[0]> = {}) =>
    renderToStaticMarkup(<EpisodeDrawerView detail={d} loading={false} error={null} actions={ACTIONS} now={NOW} {...over} />);
  const SHORTS: NonNullable<Manifest['shorts']> = [
    { beat: 2, heading: 'TWO', state: 'pending', attempt: 0, at: '2026-10-24T05:00:00Z' },
    { beat: 3, heading: 'THREE', state: 'failed', attempt: 1, at: '2026-10-24T05:00:00Z', note: 'sample refusal' },
    { beat: 4, heading: 'FOUR', state: 'at-g1', attempt: 1, at: '2026-10-24T05:00:00Z', durationSeconds: 58 },
  ];
  const published = (m: Partial<Manifest> = {}, s: Partial<EpisodeSummary> = {}) =>
    detail(
      { summary: summary({ stage: 'published', shortStates: (m.shorts ?? SHORTS).map((x) => x.state), episodeUrl: m.episodeUrl ?? null, ...s }) },
      { stage: 'published', shorts: SHORTS, ...m },
    );

  it('shows a canon claim with its own chip and its path as text, never as a link or unsourced', () => {
    const html = view(detail({ claims: canonClaims }, { canonSources: ['kernel/sample-canon.md#Sample heading'] }));
    expect(html).toContain('>canon</span>');
    expect(html).toContain('data-canon-source');
    expect(html).toContain('kernel/sample-canon.md#Sample heading');
    expect(html).not.toContain(`title="${CANON}"`);
    expect(html).not.toContain('unsourced: needs a ruling');
    expect(html).toContain('data-canon-sources');
  });

  it('names a canon source in the source-copy list as text', () => {
    const html = view(
      detail({ sourceIndex: [{ n: 1, url: CANON }] }, { sourceCopy: [{ beat: 2, sentence: 'A sample line.', sourceN: 1, run: 'sample line', kind: 'run' }] }),
    );
    expect(html).toContain('source 1 (canon)');
    expect(html).not.toContain(`title="${CANON}"`);
  });

  it('offers Link only on an unlinked published episode with Shorts, and Retry when one failed', () => {
    expect(actionsFor({ stage: 'published', seedHeld: false, shortStates: ['pending'] }).actions).toEqual(['link']);
    expect(actionsFor({ stage: 'published', seedHeld: false, shortStates: ['pending', 'failed'] }).actions).toEqual(['retry', 'link']);
    expect(actionsFor({ stage: 'published', seedHeld: false, shortStates: ['failed'], episodeUrl: 'https://youtu.be/abc123' }).actions).toEqual(['retry']);
    expect(actionsFor({ stage: 'published', seedHeld: false, shortStates: [] }).actions).toEqual([]);
    expect(actionsFor({ stage: 'at-g1', seedHeld: false, shortStates: ['pending'] }).actions).toEqual([]);
  });

  it('accepts only a watch or youtu.be URL, as the studio does', () => {
    expect(linkProblem('https://www.youtube.com/watch?v=abc123XYZ')).toBeNull();
    expect(linkProblem('https://youtu.be/abc123XYZ')).toBeNull();
    expect(linkProblem(' https://youtube.com/watch?v=abc123XYZ&t=3 ')).toBeNull();
    expect(linkProblem('https://www.youtube.com/shorts/abc123XYZ')).toMatch(/Shorts URL/);
    expect(linkProblem('https://example.com/watch?v=abc123XYZ')).toMatch(/Only a youtube/);
    expect(linkProblem('http://youtu.be/abc123XYZ')).toMatch(/Only a youtube/);
    expect(linkProblem('')).toMatch(/Paste/);
  });

  it('puts Link full episode on the drawer behind the confirm, with the URL field', () => {
    const html = view(published());
    expect(html).toContain('</svg> Link full episode</button>');
    expect(html).toContain('</svg> Retry</button>');
    const armed = view(published(), { initialAction: 'link' });
    expect(armed).toContain('aria-label="Full episode URL"');
    expect(armed).toContain('Confirm link full episode');
    expect(armed).toMatch(/Confirm link full episode<\/button>/);
    expect(armed).toMatch(/<button[^>]*disabled=""[^>]*>Confirm link full episode/);
  });

  it('lists each Short with its state as written, heading, length, run name and the failed note', () => {
    const html = view(published());
    expect(html).toContain('Shorts (3)');
    for (const st of ['pending', 'failed', 'at-g1']) expect(html).toContain(`>${st}</span>`);
    expect(html).toContain('Beat 3: THREE');
    expect(html).toContain('0:58');
    expect(html).toContain(`alpha-episode-${EID}-short-4`);
    expect(html).toContain('failed, use Retry on the episode: sample refusal');
    expect(html).toContain('Not linked yet');
    expect(html).not.toContain('related video');
  });

  it('shows the linked URL, hides Link, and offers previews of the Short and its card', () => {
    const url = 'https://youtu.be/abc123XYZ';
    const html = view(published({ episodeUrl: url, shorts: [SHORTS[2]] }));
    expect(html).toContain(`title="${url}">${url}</button>`);
    expect(html).not.toContain('Link full episode</button>');
    const withMedia = view({ ...published({ episodeUrl: url, shorts: [SHORTS[2]] }), media: { cut: null, short: null, thumbs: [], shorts: { 'beat-4.mp4': 2_000_000, 'beat-4-card.png': 1000 } } });
    expect(withMedia).toContain('Short, beat 4 (2 MB)');
    expect(withMedia).toContain('End card, beat 4');
  });

  it('reads the link and Short-retry outcomes off the stage note', () => {
    const st = (note: string) => ({ stages: [{ stage: 'published', at: '', ok: true, note }] });
    expect(actionOutcome(st('episode link recorded: https://youtu.be/abc123XYZ'))?.refused).toBe(false);
    expect(actionOutcome(st('retry: 1 failed Short(s) back to pending'))?.refused).toBe(false);
    expect(actionOutcome(st('action link refused: the episode link must be the full episode URL'))?.refused).toBe(true);
    expect(actionConfirm('retry', { stage: 'published' })).toMatch(/failed Shorts/);
  });

  it('puts the pause flag line beside a paused channel', () => {
    const html = panel({ status: { ...STATUS, pauseReasons: { beta: '2026-10-20 sample-ledger-line 81%' } } });
    expect(html).toContain('data-pause-reason');
    expect(html).toContain('2026-10-20 sample-ledger-line 81%');
  });
});

describe('v0.5.1 Postiz stages: submitted and upload-failed', () => {
  const view = (d: EpisodeDetail) => renderToStaticMarkup(<EpisodeDrawerView detail={d} loading={false} error={null} actions={ACTIONS} now={NOW} />);
  const buttons = (html: string) => ['Retry', 'Reject', 'Requeue seed', 'Link full episode'].filter((b) => html.includes(`</svg> ${b}</button>`));
  const FAILED_NOTE =
    'Postiz could not upload to YouTube: sample quota message. Reschedule the post in Postiz (after 02:00 Central), or upload cut.mp4 by hand and use link.';
  const after = (stage: 'submitted' | 'upload-failed', m: Partial<Manifest> = {}) =>
    detail(
      { summary: summary({ stage, seedHeld: true }) },
      {
        stage,
        stages: [
          { stage: 'at-g1', at: '2026-10-24T04:00:00Z', ok: true },
          { stage: 'submitted', at: '2026-10-24T05:00:00Z', ok: true, note: 'waiting on Postiz' },
          ...(stage === 'upload-failed' ? [{ stage: 'upload-failed', at: '2026-10-24T05:40:00Z', ok: false, note: FAILED_NOTE }] : []),
        ],
        ...m,
      },
    );

  it('labels submitted "waiting on Postiz" with the publish date when Postiz has one', () => {
    const html = view(after('submitted', { postiz: { checkedAt: '2026-10-24T05:30:00Z', kind: 'waiting', publishDate: '2026-10-25T14:00:00Z' } }));
    expect(html).toContain('>waiting on Postiz</span>');
    expect(html).toContain('data-postiz="submitted"');
    expect(html).toContain('it has the post for');
    expect(view(after('submitted'))).not.toContain('it has the post for');
  });

  it('on submitted: Link offered, Retry hidden, Reject shown disabled with the studio reason', () => {
    const html = view(after('submitted'));
    // Reject renders, but only as the disabled button below.
    expect(buttons(html)).toEqual(['Reject', 'Link full episode']);
    expect(html.match(/<button[^>]*disabled=""[^>]*>/g)).toHaveLength(1);
    expect(html).toMatch(/data-action-disabled="reject"[^]*?<button[^>]*disabled=""[^>]*>[^]*?Reject<\/button>/);
    expect(html).toContain('Delete it in Postiz first');
    expect(actionsFor({ stage: 'submitted', seedHeld: true }).actions).toEqual(['link']);
  });

  it('on upload-failed: the last note verbatim, Reject and Link offered, Retry hidden', () => {
    const html = view(after('upload-failed'));
    expect(html).toContain('>upload failed</span>');
    expect(html).toContain('data-postiz="upload-failed"');
    expect(html).toContain('sample quota message. Reschedule the post in Postiz (after 02:00 Central), or upload cut.mp4 by hand and use link.');
    expect(buttons(html)).toEqual(['Reject', 'Link full episode']);
    expect(html).not.toContain('data-action-disabled');
    expect(actionsFor({ stage: 'upload-failed', seedHeld: true }).actions).toEqual(['reject', 'link']);
  });

  it('words the link confirm as the hand-upload confirmation', () => {
    expect(actionConfirm('link', { stage: 'upload-failed' })).toContain('your word that the video is up');
    expect(actionConfirm('link', { stage: 'published' })).toContain('starts cutting its Shorts');
  });

  it('keeps publish.json read-only once with Postiz', () => {
    expect(publishEditable({ stage: 'submitted' })).toBe(false);
    expect(publishEditable({ stage: 'upload-failed' })).toBe(false);
  });

  it("shows a failed Short's Postiz error by provider, and confirmedAt when both halves are live", () => {
    const html = view(
      detail(
        { summary: summary({ stage: 'published', shortStates: ['failed', 'published'], episodeUrl: 'https://youtu.be/abc123' }) },
        {
          stage: 'published',
          episodeUrl: 'https://youtu.be/abc123',
          shorts: [
            { beat: 2, heading: 'TWO', state: 'failed', attempt: 1, at: '2026-10-24T05:00:00Z', postiz: { checkedAt: '2026-10-24T05:30:00Z', kind: 'error', error: 'youtube: sample quota message' } },
            { beat: 3, heading: 'THREE', state: 'published', attempt: 1, at: '2026-10-24T05:00:00Z', confirmedAt: '2026-10-24T05:45:00Z' },
          ],
        },
      ),
    );
    expect(html).toContain('data-short-postiz-error');
    expect(html).toContain('Postiz: youtube: sample quota message');
    expect(html).toContain('data-short-confirmed');
    expect(html.match(/data-short-confirmed/g)).toHaveLength(1);
  });

  it('keeps an unknown stage as plain text', () => {
    expect(view(detail({ summary: summary({ stage: 'sample-new-stage' }) }, { stage: 'sample-new-stage' }))).toContain('>sample-new-stage</span>');
  });
});

describe('dropped sources (foundry-studio v0.6)', () => {
  const view = (d: EpisodeDetail) => renderToStaticMarkup(<EpisodeDrawerView detail={d} loading={false} error={null} actions={ACTIONS} now={NOW} />);
  const SOURCES = ['https://example.com/a', 'https://example.com/b', 'https://example.com/c', 'https://example.com/d'];
  const DROPPED = [{ url: 'https://example.com/c', reason: 'application/pdf', at: '2026-12-08T05:40:00Z' }];
  const NOTE = 'written by sample-model; dropped 1 of 4 sources: https://example.com/c (application/pdf); 1 pass; source copy: none; for G0: beat 2: too long';
  const STAGES = [
    { stage: 'scripted', at: '2026-12-08T05:50:00Z', ok: true, note: NOTE },
    { stage: 'awaiting-g0', at: '2026-12-08T05:50:00Z', ok: true },
  ];

  it('names each dropped source at G0, marked not read, and leaves approve as it was', () => {
    const plain = view(detail({}, { sources: SOURCES, stages: STAGES }));
    const html = view(detail({}, { sources: SOURCES, stages: STAGES, droppedSources: DROPPED }));
    expect(html).toContain('data-dropped-sources');
    expect(html).toContain('The studio could not read 1 of 4 sources; the script was written without it.');
    expect(html).toContain('https://example.com/c</button> (application/pdf)');
    expect(html.match(/data-source-dropped/g)?.length).toBe(1);
    expect(html).toContain('<s>Source 3</s> not read');
    expect(html).toContain('Source 4');
    // No gate: the approve control is the same with and without a dropped source.
    const approve = (h: string) => h.match(/<button[^>]*>(?:(?!<\/button>).)*Approve(?:(?!<\/button>).)*<\/button>/g);
    expect(approve(html)).toEqual(approve(plain));
    expect(approve(html)?.length).toBeGreaterThan(0);
    expect(plain).not.toContain('data-dropped-sources');
  });

  it('keeps the studio’s own line in the stage history and the G0 notes after it', () => {
    const m = manifest({ sources: SOURCES, stages: STAGES, droppedSources: DROPPED });
    expect(g0Notes(m)).toEqual(['beat 2: too long']);
    expect(view(detail({}, m))).toContain('dropped 1 of 4 sources: https://example.com/c (application/pdf)');
  });

  it('shows them off G0 too, and reads a manifest that lacks the field or a reason', () => {
    const html = view(detail({}, { stage: 'narrating', sources: SOURCES, droppedSources: [{ url: 'https://example.com/a' }, { url: 'https://example.com/b', reason: '312 characters of text' }] }));
    expect(html).toContain('The studio could not read 2 of 4 sources; the script was written without them.');
    expect(html).toContain('(312 characters of text)');
    expect(droppedSources({})).toEqual([]);
    expect(droppedSources({ droppedSources: [{ url: '' }, { url: 'https://example.com/a' }] })).toEqual([{ url: 'https://example.com/a', reason: '' }]);
  });

  it('prints a long stop reason whole', () => {
    const reason = `sources not read: ${SOURCES.map((u) => `${u} (${'x'.repeat(150)})`).join('; ')}. 0 of 4 read, and an episode goes on with at least 3`;
    expect(reason.length).toBeGreaterThan(500);
    expect(view(detail({}, { stage: 'stopped', stoppedReason: reason }))).toContain('0 of 4 read, and an episode goes on with at least 3');
  });
});

describe('the operator edits the visual plan (foundry-studio v0.7)', () => {
  const PLAN: Plan = {
    beats: [
      { beat: 1, heading: 'ONE', visual: { kind: 'motion', scene: 'A sample workshop at dusk.', shots: ['wide from the door', 'the bench up close', 'from above'], motion: true } },
      { beat: 2, heading: 'TWO', visual: { kind: 'scene', scene: 'A sample road at noon.', shots: ['wide', 'the verge'] } },
      { beat: 3, heading: 'THREE', visual: { kind: 'chart', chart: {} } },
    ],
  };
  const [B1, B2] = PLAN.beats;
  const CLOUD = { capEpisodeUsd: 10, spentUsd: 3.12, omniAllowed: true, items: [] };
  const view = (d: EpisodeDetail) => renderToStaticMarkup(<EpisodeDrawerView detail={d} loading={false} error={null} actions={ACTIONS} now={NOW} />);
  const at = (stage: string, over: Partial<EpisodeDetail> = {}, m: Partial<Manifest> = {}) => detail({ plan: PLAN, ...over }, { stage, cloud: CLOUD, ...m });
  const plan = (d: EpisodeDetail, mode: 'plan' | 'rerender', open: number[] = [], confirm = false) =>
    renderToStaticMarkup(<ScenePlan detail={d} actions={ACTIONS} mode={mode} initialOpen={open} initialConfirm={confirm} />);
  const count = (html: string, text: string) => html.split(text).length - 1;

  it('pads a beat with fewer sub-scenes to three fields, and does not call the empty ones a change', () => {
    expect(sceneDraft(B2)).toEqual({ scene: 'A sample road at noon.', shots: ['wide', 'the verge', ''] });
    expect(sceneChanged(B2, sceneDraft(B2))).toBe(false);
    expect(sceneChanged(B2, { ...sceneDraft(B2), shots: ['wide', 'the verge', 'from the ditch'] })).toBe(true);
    expect(sceneChanged(B1, { ...sceneDraft(B1), scene: 'A sample workshop at dawn.' })).toBe(true);
  });

  it('holds the contract’s limits in plain words', () => {
    expect(sceneProblems(1, sceneDraft(B1))).toEqual([]);
    expect(sceneProblems(2, sceneDraft(B2))).toEqual(['Beat 2: sub-scene 3 is empty.']);
    expect(sceneProblems(1, { scene: ' ', shots: ['a', 'x'.repeat(121), 'c\nd'] })).toEqual([
      'Beat 1: the main scene is empty.',
      'Beat 1: sub-scene 2 is at most 120 characters (121).',
      'Beat 1: sub-scene 3 is one line.',
    ]);
    expect(sceneProblems(1, { scene: 'x'.repeat(301), shots: ['a', 'b', 'c'] })).toEqual(['Beat 1: the main scene is at most 300 characters (301).']);
  });

  it('sends the trimmed text, and the opener only when ticked', () => {
    expect(sceneEdit(2, { scene: ' A road. ', shots: [' a', 'b ', 'c'] })).toEqual({ beat: 2, scene: 'A road.', shots: ['a', 'b', 'c'] });
    expect(sceneEdit(1, { scene: 'A', shots: ['a', 'b', 'c'], opener: true })).toEqual({ beat: 1, scene: 'A', shots: ['a', 'b', 'c'], opener: 'new' });
  });

  it('drops a motion beat’s old opener when the scene or the first sub-scene changed, unless a new one is ticked', () => {
    const d = sceneDraft(B1);
    expect(openerDropped(B1, d)).toBe(false);
    expect(openerDropped(B1, { ...d, scene: `  ${d.scene} ` })).toBe(false);
    expect(openerDropped(B1, { ...d, scene: 'Another place.' })).toBe(true);
    expect(openerDropped(B1, { ...d, shots: ['a new first', d.shots[1], d.shots[2]] })).toBe(true);
    expect(openerDropped(B1, { ...d, shots: [d.shots[0], 'a new second', d.shots[2]] })).toBe(false);
    expect(openerDropped(B1, { ...d, scene: 'Another place.', opener: true })).toBe(false);
    expect(openerDropped(B2, { ...sceneDraft(B2), scene: 'Another place.' })).toBe(false);
  });

  it('costs a re-render before it is written', () => {
    const cost = rerenderCost([sceneDraft(B1), { ...sceneDraft(B1), opener: true }], CLOUD);
    expect(cost.beats).toBe(2);
    expect(cost.openers).toBe(1);
    expect(cost.totalUsd).toBeCloseTo(1.04);
    expect(cost.leftUsd).toBeCloseTo(6.88);
    expect(rerenderCost([sceneDraft(B1)], undefined).leftUsd).toBeNull();
  });

  it('offers Edit scenes at G0 on scene and motion beats only', () => {
    const html = view(at('awaiting-g0'));
    expect(html).toContain('data-scene-plan="plan"');
    expect(count(html, '>Edit scenes</button>')).toBe(2);
    expect(html).toContain('The first sub-scene is the beat’s opening picture.');
    expect(html).not.toContain('Render again');
    expect(html).not.toContain('data-scene-edit');
  });

  it('opens a beat as one main scene and three sub-scenes, the first marked as the opening picture', () => {
    const html = plan(at('awaiting-g0'), 'plan', [2, 3]);
    expect(html).toContain('data-scene-edit="2"');
    expect(html).not.toContain('data-scene-edit="3"');
    expect(html).toContain('aria-label="Main scene, beat 2"');
    expect(count(html, 'aria-label="Sub-scene ')).toBe(3);
    expect(html).toContain('Sub-scene 1 · the opening picture');
    expect(html).not.toContain('Sub-scene 2 · the opening picture');
    // The studio left two sub-scenes: the third field is empty, and nothing is sent until the beat changes.
    expect(html).toContain('aria-label="Sub-scene 3, beat 2" class="w-full rounded px-1.5 py-1 text-ui-11-5" style="background:var(--color-surface);color:var(--color-text);border:1px solid var(--color-border)" value=""');
    expect(html).not.toContain('Save scenes');
    expect(html).not.toContain('New opening shot');
    expect(count(html, '>Edit scenes</button>')).toBe(1);
  });

  it('says a rewrite replaces an edited visual plan only when the plan was edited', () => {
    expect(rewriteConfirm(false)).toBe('Ask the studio for a rewrite?');
    expect(rewriteConfirm(true)).toBe('Ask the studio for a rewrite? A rewrite plans the episode again and replaces your edited visual plan.');
    expect(view(at('awaiting-g0', { planEdited: true, edited: true }))).toContain('edited by you');
  });

  it('prints the studio’s refusal of an edited plan with its other G0 refusals', () => {
    const note = 'G0 approve refused, the edited plan trips the pre-screen: beat 2 scene: prohibited phrase "sample phrase"';
    const html = view(
      at('awaiting-g0', {}, {
        stages: [
          { stage: 'scripted', at: '2026-10-24T05:50:00Z', ok: true, note: '1 pass; for G0: beats 2, 3 have fewer than three sub-scenes; beat 1: too long' },
          { stage: 'awaiting-g0', at: '2026-10-24T05:50:00Z', ok: true },
          { stage: 'awaiting-g0', at: '2026-10-24T05:58:00Z', ok: false, note },
        ],
      }),
    );
    expect(html).toContain('<li>G0 approve refused, the edited plan trips the pre-screen: beat 2 scene: prohibited phrase &quot;sample phrase&quot;</li>');
    expect(html).toContain('<li>beats 2, 3 have fewer than three sub-scenes</li>');
    expect(html).toContain('<li>beat 1: too long</li>');
  });

  it('splits the studio’s sub-scene and main-scene notes from the beat notes', () => {
    const m = { stages: [{ stage: 'scripted', at: '', ok: true, note: '1 pass; for G0: beat 3 has fewer than three sub-scenes; beat 4 has no main scene; beat 1: too long' }] };
    expect(g0Notes(m)).toEqual(['beat 3 has fewer than three sub-scenes', 'beat 4 has no main scene', 'beat 1: too long']);
  });

  it('offers Render again at assembling only', () => {
    const html = view(at('assembling'));
    expect(html).toContain('data-scene-plan="rerender"');
    expect(count(html, '>Render again</button>')).toBe(2);
    expect(html).not.toContain('Edit scenes');
    for (const stage of ['narrating', 'visualizing', 'scanning', 'at-g1', 'published', 'stopped']) {
      const other = view(at(stage));
      expect(other).not.toContain('Render again');
      expect(other).not.toContain('Edit scenes');
      expect(other).not.toContain('data-scene-plan');
    }
  });

  it('prefills the fields at assembling, with the new-opener tick on a motion beat while motion is on', () => {
    const html = plan(at('assembling'), 'rerender', [1, 2]);
    expect(html).toContain('value="wide from the door"');
    expect(count(html, 'New opening shot <')).toBe(1);
    expect(html).toContain('aria-label="New opening shot, beat 1"');
    // Unchanged text is allowed: every opened beat is in the action.
    expect(html).toContain('Render beats 1, 2 again…');
    // Beat 2 has two sub-scenes: the action needs all three.
    expect(html).toContain('Beat 2: sub-scene 3 is empty.');
    const off = plan(at('assembling', {}, { cloud: { ...CLOUD, omniAllowed: false } }), 'rerender', [1]);
    expect(off).not.toContain('New opening shot');
  });

  it('shows the cost and what changes before it writes', () => {
    const html = plan(at('assembling'), 'rerender', [1], true);
    expect(html).toContain('data-rerender-confirm');
    expect(html).toContain('Render beat 1 again?');
    expect(html).toContain('1 beat × $0.12 for three stills each: $0.12');
    expect(html).toContain('Total: $0.12');
    expect(html).toContain('$6.88 is left under this episode’s cap of $10.00.');
    expect(html).toContain('The cut and the thumbnails are made again.');
    expect(html).toContain('This closes when the publish form is saved');
    expect(html).not.toContain('data-opener-dropped');
    expect(html).not.toContain('more than what is left');
    expect(html).toContain('Confirm render again');
    const saved = plan(at('assembling', { publish: { title: 'T', description: '', tags: [], thumbnail: 'thumb-1.jpg' } }), 'rerender', [1], true);
    expect(saved).toContain('The publish form is already saved');
    const tight = plan(at('assembling', {}, { cloud: { ...CLOUD, spentUsd: 9.95 } }), 'rerender', [1], true);
    expect(tight).toContain('more than what is left');
  });

  it('holds the control while another action waits, and names the beats of a waiting re-render', () => {
    const pending = { action: 'rerender' as const, beats: [{ beat: 1, scene: 's', shots: ['a', 'b', 'c'] }, { beat: 2, scene: 's', shots: ['a', 'b', 'c'] }], at: '2026-10-24T05:59:00Z' };
    const d = at('assembling');
    const html = view({ ...d, summary: { ...d.summary, actionPending: pending } });
    expect(html).toContain('render again');
    expect(html).toContain('beats 1, 2');
    expect(html).toContain('An action is waiting for the studio’s next run; render again after it.');
    expect(html).toMatch(/disabled=""[^>]*title="Make this beat’s three stills again/);
  });

  it('reads the re-render’s outcome, wait, refusal and failure off the stage note', () => {
    const note = (n: string) => actionOutcome({ stages: [{ stage: 'assembling', at: '', ok: true, note: n }] });
    expect(note('rerender: beats 2, 5 (6 stills, 1 opener, $1.04)')).toEqual({ note: 'rerender: beats 2, 5 (6 stills, 1 opener, $1.04)', refused: false });
    expect(note('rerender: waiting on the new opener of beat 2')?.refused).toBe(false);
    expect(note('action rerender refused: beat 4 scene: prohibited phrase')?.refused).toBe(true);
    expect(note('action rerender failed: beat 4 shot 2: timeout; nothing was replaced')?.refused).toBe(true);
    expect(view(at('assembling', {}, { stages: [{ stage: 'assembling', at: '2026-10-24T05:58:00Z', ok: true, note: 'rerender: beat 1 (3 stills, $0.12)' }] }))).toContain('Studio: rerender: beat 1 (3 stills, $0.12)');
  });
});
