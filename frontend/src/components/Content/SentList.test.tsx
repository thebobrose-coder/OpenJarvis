import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ContentProposals, ContentSeedbank, Proposal } from '../../lib/content-api';
import type { ContentFeedStates } from '../../hooks/useContentData';
import type { StudioStatus } from '../../lib/studio-api';
import { ContentView, type ContentViewProps } from './ContentView';
import { ALL_PROPERTIES } from './format';
import { DecidedItem } from './ProposalsQueue';
import { SeedComposer, draftFromProposal, resendNotice, seedableLanes } from './SeedComposer';
import { SentDrawer, SentList, isRefused, seedStateOf, seedStates, sentGroups, sentLabel } from './SentList';
import { lane } from '../../test/fixtures';

// Neutral fixtures only: this repo is public, and real proposals name the
// operator's properties, products, pillars, sources and topics.
const META = { generated_at: '2026-12-08T12:00:00Z', age_seconds: 60, stale: false };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = Date.parse('2026-12-08T12:00:00Z');
const SOURCES = Array.from({ length: 10 }, (_, i) => `https://example.org/source-${i + 1}`);
const INTAKE_NOTE = 'https://example.org/source-2: not a web page (application/pdf)';

const SEEDBANK: ContentSeedbank = {
  ...META,
  run_at: '2026-12-08T05:30:00Z',
  target_runway_days: 7,
  properties: [
    {
      id: 'alpha',
      lanes: [
        lane({ lane: 'short' }),
        lane({ lane: 'long', content_type: 'thesis', operator_only: true, status: 'operator-only' }),
        lane({ lane: 'episode', content_type: 'episode' }),
        lane({ lane: 'feed:sim', content_type: 'thesis', seedable: false, feed_lane: true, proposable: true }),
      ],
      pillars: [{ id: 'grit', name: 'Sample Grit' }],
      episode_classes: [{ id: 'sample-class', name: 'Sample Class', operator_only: false }],
    },
  ],
};

function proposal(n: number, over: Partial<Proposal> = {}): Proposal {
  return {
    id: ID(n),
    property_id: 'alpha',
    lane: 'short',
    content_type: 'short',
    status: 'queued',
    topic: `Sample topic about budget rigs ${n}`,
    rationale: 'Sample rationale.',
    pillar_hint: 'grit',
    product_handle: 'sample-mount',
    source_links: ['https://example.com/a', 'https://example.com/b', 'https://example.com/c'],
    created_at: `2026-12-0${n}T08:00:00Z`,
    decided_at: `2026-12-0${n}T09:00:00Z`,
    note: null,
    approval: { by: 'operator', at: `2026-12-0${n}T09:00:00Z`, via: 'openjarvis', edited: false },
    result: null,
    priority: 3,
    proposed_by: 'content-strategist',
    ...over,
  };
}

const REFUSED = proposal(1, { status: 'intake_rejected', result: { status: 'rejected', reasons: ['sources-unreadable'], note: INTAKE_NOTE } });
const SEED_REFUSED = proposal(2, { status: 'rejected', note: 'seed refused: unknown-pillar: sample', proposed_by: 'operator' });
const WAITING = proposal(3, { status: 'submitted' });
const EPISODE = proposal(4, {
  lane: 'episode',
  content_type: 'episode',
  proposed_by: 'operator',
  episode_class: 'sample-class',
  sources: SOURCES,
  target_minutes: 5,
  source_links: [],
  result: { status: 'queued', reasons: [], signalId: 'sig-held', decidedAt: '2026-12-04T09:20:00Z' },
});
const QUEUED = proposal(5, { result: { status: 'queued', reasons: [], signalId: 'sig-short' } });
const REJECTED = proposal(6, { status: 'rejected', note: 'Sample reject note' });
const DESK = proposal(7, { status: 'intake_rejected', lane: 'feed:sim', content_type: 'thesis', result: { reasons: ['sample_reason_code'] } });
const ALL = [QUEUED, REJECTED, WAITING, SEED_REFUSED, EPISODE, REFUSED, DESK];

const STUDIO = {
  lanes: [
    {
      propertyId: 'alpha',
      queued: 2,
      inProduction: 0,
      published30d: 0,
      runwayDays: 7,
      queue: [
        { signalId: 'sig-q1', title: null, episodeClass: null, createdAt: null, source: null },
        { signalId: 'sig-q2', title: null, episodeClass: null, createdAt: null, source: null, waitingForPost: true },
      ],
      heldSeeds: [{ episodeId: '01SAMPLEEPISODE', signalId: 'sig-held', stage: 'rejected', title: 'Sample' }],
    },
  ],
} as unknown as StudioStatus;

describe('sent groups', () => {
  it('splits by where each one is, newest first', () => {
    const g = sentGroups(ALL);
    expect(g.refused.map((p) => p.id)).toEqual([ID(7), ID(2), ID(1)]);
    expect(g.waiting.map((p) => p.id)).toEqual([ID(3)]);
    expect(g.queued.map((p) => p.id)).toEqual([ID(5), ID(4)]);
    expect(g.closed.map((p) => p.id)).toEqual([ID(6)]);
    expect(isRefused(REJECTED)).toBe(false);
  });

  it('names refused and waiting in the tab label, and nothing when there are none', () => {
    expect(sentLabel(sentGroups(ALL))).toBe('Sent · 3 refused · 1 waiting');
    expect(sentLabel(sentGroups([QUEUED, REJECTED]))).toBe('Sent');
  });
});

describe('seed states', () => {
  const states = seedStates({ 'sig-long': 3 }, STUDIO);

  it('joins the long lane, the episode lane and held seeds by signal id', () => {
    expect(states['sig-long'].label).toBe('lane position 3');
    expect(states['sig-q1'].label).toBe('episode lane position 1');
    expect(states['sig-q2'].label).toContain('waits for its post');
    expect(states['sig-held']).toMatchObject({ label: 'held in the studio · rejected', tone: 'warning', episodeId: '01SAMPLEEPISODE' });
  });

  it('gives a state only to a queued proposal the feeds know', () => {
    expect(seedStateOf(EPISODE, states)?.label).toBe('held in the studio · rejected');
    expect(seedStateOf(QUEUED, states)).toBeNull();
    expect(seedStateOf({ ...EPISODE, status: 'submitted' }, states)).toBeNull();
    expect(seedStates({}, null)).toEqual({});
  });
});

describe('SentList', () => {
  const list = (over: Partial<Parameters<typeof SentList>[0]> = {}) =>
    renderToStaticMarkup(
      <SentList recent={ALL} showProperty={false} states={seedStates({}, STUDIO)} canResend={(p) => isRefused(p) && !p.lane.startsWith('feed:')} onResend={vi.fn()} {...over} />,
    );

  it('shows the groups in order, the closed ones folded', () => {
    const html = list();
    const at = (s: string) => html.indexOf(s);
    expect(at('Refused (3)')).toBeGreaterThan(-1);
    expect(at('Refused (3)')).toBeLessThan(at('Waiting for the intake (1)'));
    expect(at('Waiting for the intake (1)')).toBeLessThan(at('Queued (2)'));
    expect(at('Queued (2)')).toBeLessThan(at('Rejected and expired (1)'));
    expect(html).not.toContain('Sample reject note');
    expect(html).toContain('held in the studio · rejected');
  });

  it('prints the intake note on a refused row and says a waiting one is read at :20', () => {
    const html = list();
    expect(html).toContain('Intake reasons: sources unreadable');
    expect(html).toContain(INTAKE_NOTE);
    expect(html).toContain('Foundry reads it at :20 past the hour');
  });

  it('offers Send again on refused rows a seed can target, and nowhere else', () => {
    const html = list();
    expect(html.match(/Send again</g)?.length).toBe(2);
    const row = (p: Proposal) => html.slice(html.indexOf(`id="sent-${p.id}"`)).split('</li>')[0];
    expect(row(REFUSED)).toContain('Send again');
    expect(row(SEED_REFUSED)).toContain('Send again');
    expect(row(DESK)).not.toContain('Send again');
    expect(row(WAITING)).not.toContain('Send again');
    expect(row(QUEUED)).not.toContain('Send again');
    expect(list({ onResend: undefined })).not.toContain('Send again');
  });

  it('folds the queued group past five and says so when nothing was sent', () => {
    const many = Array.from({ length: 7 }, (_, i) => proposal(i + 1, { id: ID(20 + i) }));
    expect(list({ recent: many })).toContain('Show all 7');
    expect(list({ recent: [] })).toContain('Nothing sent or decided in the last 30 days.');
  });

  it('opens the record on a row', () => {
    const html = list({ initialOpen: EPISODE.id });
    expect(html).toContain('aria-label="Sent proposal"');
    expect(html).toContain('Sources (10)');
  });
});

describe('SentDrawer', () => {
  const drawer = (p: Proposal, over: Partial<Parameters<typeof SentDrawer>[0]> = {}) =>
    renderToStaticMarkup(<SentDrawer proposal={p} onClose={vi.fn()} {...over} />);

  it('lists every source, the state and the record-not-file line', () => {
    const states = seedStates({}, STUDIO);
    const html = drawer(EPISODE, { seedState: seedStateOf(EPISODE, states), classes: SEEDBANK.properties[0].episode_classes });
    for (const s of SOURCES) expect(html).toContain(s);
    expect(html).toContain('Hermes’s record of what was sent, not the outbox file');
    expect(html).toContain('held in the studio · rejected');
    expect(html).toContain('Episode 01SAMPLEEPISODE');
    expect(html).toContain('Sample Class');
    expect(html).toContain('signal sig-held');
    expect(html).toContain(EPISODE.id);
    expect(html).not.toContain('Send again');
  });

  it('shows the refusal with its note, every link, and Send again when offered', () => {
    const html = drawer(REFUSED, { onResend: vi.fn() });
    expect(html).toContain('Intake reasons: sources unreadable');
    expect(html).toContain(INTAKE_NOTE);
    expect(html).toContain('Links (3)');
    expect(html).toContain('https://example.com/c');
    expect(html).toContain('sample-mount');
    expect(html).toContain('Send again with changes');
  });

  it('says a waiting one cannot be changed', () => {
    expect(drawer(WAITING)).toContain('can’t be changed or withdrawn from here');
  });
});

describe('result note on a decided row', () => {
  it('prints the intake note beside the operator note, and only on a refusal', () => {
    const html = renderToStaticMarkup(
      <ul>
        <DecidedItem proposal={{ ...REFUSED, note: 'Sample approve note' }} showProperty={false} />
      </ul>,
    );
    expect(html).toContain('data-intake-note');
    expect(html).toContain(INTAKE_NOTE);
    expect(html).toContain('“Sample approve note”');
    const queued = renderToStaticMarkup(
      <ul>
        <DecidedItem proposal={{ ...QUEUED, result: { reasons: [], note: 'Sample queued note' } }} showProperty={false} />
      </ul>,
    );
    expect(queued).not.toContain('Sample queued note');
  });
});

describe('send again', () => {
  it('fills a draft from the refused proposal on its own lane', () => {
    const d = draftFromProposal(REFUSED, SEEDBANK);
    expect(d).toMatchObject({
      property_id: 'alpha',
      lane: 'short',
      text: REFUSED.topic,
      url: 'https://example.com/a',
      pillar: 'grit',
      product: 'sample-mount',
      priority: 3,
      resend_of: REFUSED.id,
    });
    expect(d?.source_prompt_id).toBeUndefined();
    expect(d?.notice).toContain('2 of 3 links (a seed takes one)');
    expect(d?.notice).toContain('Hermes’s rationale and evidence');
    expect(d?.notice).toContain('not linked');
  });

  it('carries the episode fields and drops an unknown pillar', () => {
    const d = draftFromProposal({ ...EPISODE, status: 'intake_rejected', pillar_hint: 'gone' }, SEEDBANK);
    expect(d).toMatchObject({ lane: 'episode', episode_class: 'sample-class', sources: SOURCES, minutes: 5, url: '' });
    expect(d?.pillar).toBeUndefined();
    // The operator's own seed with one link loses nothing but the link between the rows.
    expect(d?.notice).not.toContain('Not carried');
  });

  it('names a dropped companion tag', () => {
    const long = seedableLanes(SEEDBANK.properties[0]).find((l) => l.lane === 'long')!;
    const p = proposal(8, { lane: 'long', content_type: 'thesis', proposed_by: 'operator', source_links: [], episode: { class: 'sample-class' } });
    expect(resendNotice(p, long)).toContain('Not carried: the companion episode tag.');
  });

  it('has no draft for a desk lane, an unknown lane or an unknown property', () => {
    expect(draftFromProposal(DESK, SEEDBANK)).toBeNull();
    expect(draftFromProposal({ ...SEED_REFUSED, lane: '?' }, SEEDBANK)).toBeNull();
    expect(draftFromProposal({ ...REFUSED, property_id: 'omega' }, SEEDBANK)).toBeNull();
    expect(draftFromProposal(REFUSED, null)).toBeNull();
  });

  it('opens the composer filled, with the one line about what is not carried', () => {
    const html = renderToStaticMarkup(
      <SeedComposer seedbank={SEEDBANK} draft={draftFromProposal(REFUSED, SEEDBANK)!} onQueue={vi.fn()} onVerify={vi.fn()} onClose={vi.fn()} />,
    );
    expect(html).toContain('Send again');
    expect(html).toContain('data-resend-note');
    expect(html).toContain(REFUSED.topic);
    expect(html).toContain('value="sample-mount"');
    expect(html).toContain('&quot;pillar_hint&quot;: &quot;grit&quot;');
    expect(html).toContain('&quot;priority&quot;: 3');
    expect(html).not.toContain('source_prompt_id');
    expect(html).not.toContain('resend_of');
  });
});

describe('ContentView, the Sent tab', () => {
  const PROPOSALS: ContentProposals = { ...META, run_at: '2026-12-08T06:00:00Z', pending: [], recent_decided: ALL, thesis_prompts: [] };
  function view(over: Partial<ContentViewProps> = {}) {
    const s = <T,>(data: T | null) => ({ data, loading: false, error: null });
    const feeds: ContentFeedStates = {
      content_seedbank: s(SEEDBANK),
      content_proposals: s(PROPOSALS),
      content_performance: s(null),
      content_health: s(null),
      content_winners: s(null),
      youtube_performance: s(null),
    };
    return renderToStaticMarkup(
      <ContentView
        feeds={feeds}
        pending={{}}
        selectedProperty={ALL_PROPERTIES}
        onSelectProperty={vi.fn()}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onPrompt={vi.fn()}
        onResearch={vi.fn()}
        researchStatus="idle"
        researchAvailableAt={null}
        now={NOW}
        onQueueSeed={vi.fn()}
        onVerifyProduct={vi.fn()}
        initialTab="sent"
        studioStatus={STUDIO}
        {...over}
      />,
    );
  }

  it('labels the tab and shows the held episode seed under Queued', () => {
    const html = view();
    expect(html).toContain('Sent · 3 refused · 1 waiting');
    expect(html).toContain('held in the studio · rejected');
    expect(html.match(/Send again</g)?.length).toBe(2);
  });

  it('offers no resend without the seed handlers', () => {
    expect(view({ onQueueSeed: undefined, onVerifyProduct: undefined })).not.toContain('Send again');
  });

  it('opens the record from the tab', () => {
    const html = view({ initialSentOpen: EPISODE.id });
    expect(html).toContain('Sources (10)');
    expect(html).toContain('Hermes’s record of what was sent');
  });
});
