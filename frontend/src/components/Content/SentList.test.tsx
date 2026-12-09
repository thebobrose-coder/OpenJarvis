import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ContentProposals, ContentSeedbank, Proposal } from '../../lib/content-api';
import type { ContentFeedStates } from '../../hooks/useContentData';
import type { EpisodeSummary, StudioStatus } from '../../lib/studio-api';
import { ContentView, type ContentViewProps } from './ContentView';
import { ALL_PROPERTIES, isPdfUrl, reasonLabel, reasonsLine } from './format';
import { DecidedItem, episodeEditProblems } from './ProposalsQueue';
import { SeedComposer, draftFromProposal, formLinks, resendNotice, seedBody, seedProblems, seedableLanes, type SeedForm } from './SeedComposer';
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

  const episode = (over: Partial<EpisodeSummary>): EpisodeSummary => ({ episodeId: '01SAMPLE', stage: 'narrating', updatedAt: '2026-12-08T10:00:00Z', ...over }) as EpisodeSummary;

  it('ties a queued proposal to the episode it became, by signal id or proposal id', () => {
    const eps = [
      episode({ episodeId: '01A', signalId: 'sig-a', stage: 'narrating' }),
      episode({ episodeId: '01B', proposalId: ID(40), stage: 'published' }),
      episode({ episodeId: '01C', signalId: 'sig-c', stage: 'stopped' }),
      episode({ episodeId: '01D' }),
    ];
    const s = seedStates({}, null, eps);
    expect(s['sig-a']).toMatchObject({ label: 'in the studio · narrating', tone: 'accent', episodeId: '01A' });
    expect(s['sig-c']).toMatchObject({ label: 'episode stopped', tone: 'muted' });
    expect(seedStateOf(proposal(5, { id: ID(40), result: { reasons: [] } }), s)).toMatchObject({ label: 'episode published', tone: 'success', episodeId: '01B' });
    expect(seedStateOf(proposal(5, { result: { reasons: [], signalId: 'sig-a' } }), s)?.label).toBe('in the studio · narrating');
  });

  it('lets the newest episode of a requeued seed stand, and the status override a summary', () => {
    const eps = [
      episode({ episodeId: '01NEW', signalId: 'sig-x', stage: 'awaiting-g0', updatedAt: '2026-12-08T12:00:00Z' }),
      episode({ episodeId: '01OLD', signalId: 'sig-x', stage: 'stopped', updatedAt: '2026-12-07T12:00:00Z' }),
      episode({ episodeId: '01HELD', signalId: 'sig-held', stage: 'rejected' }),
      episode({ episodeId: '01Q', signalId: 'sig-q1', stage: 'stopped' }),
    ];
    const s = seedStates({}, STUDIO, eps);
    expect(s['sig-x']).toMatchObject({ label: 'in the studio · awaiting g0', episodeId: '01NEW' });
    // Held and back-in-the-lane come from the status and win over the ended episode.
    expect(s['sig-held'].label).toBe('held in the studio · rejected');
    expect(s['sig-q1'].label).toBe('episode lane position 1');
  });

  it('reads inFlight signal ids once the studio writes them, and tolerates their absence', () => {
    const flying = { lanes: [], inFlight: [{ episodeId: '01F', propertyId: 'alpha', stage: 'visualizing', since: '', signalId: 'sig-f' }, { episodeId: '01G', propertyId: 'alpha', stage: 'narrating', since: '' }] } as unknown as StudioStatus;
    const s = seedStates({}, flying);
    expect(s['sig-f']).toMatchObject({ label: 'in the studio · visualizing', episodeId: '01F' });
    expect(Object.keys(s)).toEqual(['sig-f']);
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
    expect(html).toContain('Intake reasons: a source cannot be read by the studio (not a web page, or too little text)');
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
    expect(html).toContain('Intake reasons: a source cannot be read by the studio (not a web page, or too little text)');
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

describe('intake reason labels (v2.15)', () => {
  it('says the two source codes in plain words, side by side, and any other code from its id', () => {
    expect(reasonLabel('sources-unreachable')).toBe('a source could not be reached');
    expect(reasonLabel('sources-unreadable')).toContain('cannot be read by the studio');
    expect(reasonLabel('product-not-found')).toBe('product not found');
    expect(reasonsLine(['sources-unreachable', 'sources-unreadable'])).toBe(
      'Intake reasons: a source could not be reached; a source cannot be read by the studio (not a web page, or too little text)',
    );
  });

  it('shows both codes, the note and a moved source in the record', () => {
    const NOTE = 'no usable answer from: https://example.org/x (redirect count exceeded); not a page the studio can read: https://example.org/y (application/pdf)';
    const p = { ...REFUSED, result: { status: 'rejected', reasons: ['sources-unreachable', 'sources-unreadable'], note: NOTE, sourceRedirects: [{ url: 'https://example.org/a', finalUrl: 'https://example.org/b' }, { url: 7 }] } };
    const html = renderToStaticMarkup(<SentDrawer proposal={p} onClose={vi.fn()} />);
    expect(html).toContain('a source could not be reached; a source cannot be read by the studio');
    expect(html).toContain(NOTE);
    expect(html).toContain('https://example.org/a → https://example.org/b');
    expect(html.match(/<li class="break-all">https:\/\/example\.org\/a/g)?.length).toBe(1);
    const row = renderToStaticMarkup(
      <ul>
        <DecidedItem proposal={p} showProperty={false} />
      </ul>,
    );
    expect(row).toContain('a source could not be reached; a source cannot be read by the studio');
    expect(row).toContain(NOTE);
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
  const long = seedableLanes(SEEDBANK.properties[0]).find((l) => l.lane === 'long')!;
  const short = seedableLanes(SEEDBANK.properties[0]).find((l) => l.lane === 'short')!;

  it('fills a draft from the refused proposal on its own lane, every link kept', () => {
    const d = draftFromProposal(REFUSED, SEEDBANK);
    expect(d).toMatchObject({
      property_id: 'alpha',
      lane: 'short',
      text: REFUSED.topic,
      url: 'https://example.com/a',
      links: ['https://example.com/a', 'https://example.com/b', 'https://example.com/c'],
      pillar: 'grit',
      product: 'sample-mount',
      priority: 3,
      resend_of: REFUSED.id,
    });
    expect(d?.source_prompt_id).toBeUndefined();
    expect(d?.notice).toContain('linked to the refused one');
    expect(d?.notice).toContain('Hermes keeps its rationale, evidence, origin and format');
    expect(d?.notice).not.toContain('Not carried');
  });

  it('carries the episode fields and drops an unknown pillar', () => {
    const d = draftFromProposal({ ...EPISODE, status: 'intake_rejected', pillar_hint: 'gone' }, SEEDBANK);
    expect(d).toMatchObject({ lane: 'episode', episode_class: 'sample-class', sources: SOURCES, minutes: 5, url: '' });
    expect(d?.pillar).toBeUndefined();
    expect(d?.links).toBeUndefined();
  });

  it('carries the companion tag on a long-form proposal', () => {
    const p = proposal(8, { status: 'intake_rejected', lane: 'long', content_type: 'thesis', episode: { class: 'sample-class', target_minutes: 4 } });
    expect(draftFromProposal(p, SEEDBANK)?.tag).toEqual({ cls: 'sample-class', minutes: 4 });
    expect(draftFromProposal({ ...p, episode: { class: 'sample-class' } }, SEEDBANK)?.tag).toEqual({ cls: 'sample-class', minutes: null });
  });

  it('sends a desk proposal back to its desk, on the lane of its content type', () => {
    const d = draftFromProposal({ ...DESK, target_queries: ['budget rig'] }, SEEDBANK);
    expect(d).toMatchObject({ lane: 'long', desk: 'feed:sim', queries: ['budget rig'] });
  });

  it('says what is still not carried: links past five, and never the format', () => {
    const six = Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`);
    const p = proposal(9, { source_links: six, format: 'sample_format' });
    expect(resendNotice(p, short)).toContain('Not carried: 1 of 6 links (a seed takes 5).');
    expect(resendNotice(p, short)).toContain('Hermes keeps its rationale, evidence, origin and format');
    expect(resendNotice(proposal(9, { format: 'sample_format' }), short)).not.toContain('Not carried');
    expect(draftFromProposal({ ...p, status: 'intake_rejected' }, SEEDBANK)?.links).toHaveLength(5);
    expect(resendNotice(proposal(9, { source_links: [] }), long)).not.toContain('Not carried');
  });

  it('has no draft for a feed lane that is not a desk, an unknown lane or an unknown property', () => {
    expect(draftFromProposal({ ...DESK, lane: 'feed:other' }, SEEDBANK)).toBeNull();
    expect(draftFromProposal({ ...DESK, content_type: 'news' }, SEEDBANK)).toBeNull();
    expect(draftFromProposal({ ...SEED_REFUSED, lane: '?' }, SEEDBANK)).toBeNull();
    expect(draftFromProposal({ ...REFUSED, property_id: 'omega' }, SEEDBANK)).toBeNull();
    expect(draftFromProposal(REFUSED, null)).toBeNull();
  });

  const form = (over: Partial<SeedForm> = {}): SeedForm => ({ property_id: 'alpha', text: 'Sample title', pillar: '', product: '', url: '', queries: [], priority: 2, ...over });

  it('sends one link as url and several as source_links, never both', () => {
    expect(seedBody(form({ links: ['https://example.com/a'] }), long)).toMatchObject({ url: 'https://example.com/a' });
    const many = seedBody(form({ links: [' https://example.com/a ', 'https://example.com/b'] }), long);
    expect(many.source_links).toEqual(['https://example.com/a', 'https://example.com/b']);
    expect(many.url).toBeUndefined();
    expect(seedBody(form({ url: 'https://example.com/a' }), long).url).toBe('https://example.com/a');
    expect(formLinks(form({ links: [], url: 'https://example.com/a' }))).toEqual([]);
  });

  it('sends the tag, the desk and the resend link', () => {
    const body = seedBody(form({ links: ['https://example.com/a'], tag: { cls: 'sample-class', minutes: 5 }, desk: 'feed:sim', resent_from: ID(1), queries: ['Budget Rig'] }), long);
    expect(body).toMatchObject({ episode: { class: 'sample-class', target_minutes: 5 }, lane: 'feed:sim', resent_from: ID(1), target_queries: ['budget rig'] });
    expect(seedBody(form({ tag: { cls: 'sample-class', minutes: null } }), long).episode).toEqual({ class: 'sample-class' });
    expect(seedBody(form({ tag: { cls: '', minutes: null } }), long).episode).toBeUndefined();
    expect(seedBody(form({ tag: { cls: 'sample-class', minutes: null } }), short).episode).toBeUndefined();
    // No desk: an operator-only thesis takes no target queries.
    expect(seedBody(form({ queries: ['budget rig'] }), long).target_queries).toBeUndefined();
  });

  it('stops Queue on too many links, a tag with no link, and a PDF with Hermes’s words', () => {
    const six = Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`);
    expect(seedProblems(form({ links: six }), long, null)).toEqual(['Give at most 5 links.']);
    expect(seedProblems(form({ links: ['http://example.com/a'] }), long, null)[0]).toContain('Each link must start https://');
    expect(seedProblems(form({ links: [], tag: { cls: 'sample-class', minutes: null } }), long, null)[0]).toContain('needs at least one link');
    expect(seedProblems(form({ links: ['https://example.com/a'], tag: { cls: 'sample-class', minutes: 7 } }), long, null)[0]).toContain('Companion episode minutes');
    const pdf = 'https://example.com/report.PDF?x=1';
    expect(seedProblems(form({ links: [pdf], tag: { cls: 'sample-class', minutes: null } }), long, null)).toEqual([`source_links: ${pdf} is a PDF; the studio reads web pages only`]);
    // With no tag a PDF link is no episode's source: allowed.
    expect(seedProblems(form({ links: [pdf] }), long, null)).toEqual([]);
    const ep = seedableLanes(SEEDBANK.properties[0]).find((l) => l.lane === 'episode')!;
    expect(seedProblems(form({ episode: { cls: 'sample-class', sources: ['https://example.com/a.pdf/'], minutes: 5 } }), ep, null)).toEqual([
      'sources: https://example.com/a.pdf/ is a PDF; the studio reads web pages only',
    ]);
  });

  it('tells a PDF by its path only', () => {
    for (const u of ['https://example.com/a.pdf', 'https://example.com/a.PDF#p2', 'https://example.com/a.pdf?dl=1', 'https://example.com/a.pdf/']) expect(isPdfUrl(u)).toBe(true);
    for (const u of ['https://example.com/a', 'https://example.com/pdf', 'https://example.com/a.pdf.html', 'https://example.com/view?file=a.pdf']) expect(isPdfUrl(u)).toBe(false);
  });

  it('refuses a PDF in the approve editor too', () => {
    expect(episodeEditProblems({ episode: { cls: 'sample-class', sources: ['https://example.com/a.pdf'], minutes: null } })).toEqual([
      'sources: https://example.com/a.pdf is a PDF; the studio reads web pages only',
    ]);
    const links = ['https://example.com/a.pdf'];
    expect(episodeEditProblems({ tag: { cls: 'sample-class', minutes: null }, links })).toEqual(['source_links: https://example.com/a.pdf is a PDF; the studio reads web pages only']);
    expect(episodeEditProblems({ tag: { cls: '', minutes: null }, links })).toEqual([]);
  });

  const compose = (p: Proposal) =>
    renderToStaticMarkup(<SeedComposer seedbank={SEEDBANK} draft={draftFromProposal(p, SEEDBANK)!} onQueue={vi.fn()} onVerify={vi.fn()} onClose={vi.fn()} />);

  it('opens the composer filled, with the one line and the resend link in the body', () => {
    const html = compose(REFUSED);
    expect(html).toContain('Send again');
    expect(html).toContain('data-resend-note');
    expect(html).toContain(REFUSED.topic);
    expect(html).toContain('value="sample-mount"');
    expect(html).toContain('&quot;pillar_hint&quot;: &quot;grit&quot;');
    expect(html).toContain('&quot;priority&quot;: 3');
    expect(html).toContain(`&quot;resent_from&quot;: &quot;${REFUSED.id}&quot;`);
    expect(html).toContain('&quot;source_links&quot;');
    expect(html).toContain('3 / 5');
    expect(html).not.toContain('source_prompt_id');
    expect(html).not.toContain('&quot;url&quot;');
  });

  it('shows the desk and the companion tag on a desk resend only where they apply', () => {
    const desk = compose(DESK);
    expect(desk).toContain('aria-label="Desk"');
    expect(desk).toContain('&quot;lane&quot;: &quot;feed:sim&quot;');
    expect(desk).not.toContain('aria-label="Companion episode"');
    const tagged = compose(proposal(8, { status: 'intake_rejected', lane: 'long', content_type: 'thesis', episode: { class: 'sample-class' } }));
    expect(tagged).toContain('aria-label="Companion episode"');
    expect(tagged).toContain('&quot;class&quot;: &quot;sample-class&quot;');
    expect(tagged).not.toContain('aria-label="Desk"');
    expect(compose(REFUSED)).not.toContain('aria-label="Companion episode"');
  });
});

describe('resend links', () => {
  const OLD = { ...REFUSED, resent_as: ID(30) };
  const NEW = proposal(3, { id: ID(30), status: 'submitted', proposed_by: 'operator', resent_from: REFUSED.id });
  const list = (recent: Proposal[], over: Partial<Parameters<typeof SentList>[0]> = {}) =>
    renderToStaticMarkup(<SentList recent={recent} showProperty={false} canResend={(p) => isRefused(p) && !p.resent_as} onResend={vi.fn()} {...over} />);

  it('shows the link both ways, as buttons while both are in the feed', () => {
    const html = list([OLD, NEW]);
    expect(html).toContain(`Sent again as ${ID(30).slice(0, 8)}`);
    expect(html).toContain(`Sent again from ${REFUSED.id.slice(0, 8)}`);
    expect(html.match(/title="Open 0000/g)?.length).toBe(2);
    // A proposal already sent again offers no second resend.
    expect(html).not.toContain('Send again<');
  });

  it('shows plain text when the other end has left the feed', () => {
    const html = list([OLD]);
    expect(html).toContain(`Sent again as ${ID(30).slice(0, 8)}`);
    expect(html).toContain('not in the feed’s 30 days');
    expect(html).not.toContain('title="Open 0000');
  });

  it('shows the link in the drawer', () => {
    const html = list([OLD, NEW], { initialOpen: NEW.id });
    expect(html.split('aria-label="Sent proposal"')[1]).toContain(`Sent again from ${REFUSED.id.slice(0, 8)}`);
  });
});

describe('ContentView, the Sent tab', () => {
  const PROPOSALS: ContentProposals = { ...META, run_at: '2026-12-08T06:00:00Z', pending: [], recent_decided: ALL, thesis_prompts: [] };
  const s = <T,>(data: T | null) => ({ data, loading: false, error: null });
  const FEEDS: ContentFeedStates = {
      content_seedbank: s(SEEDBANK),
      content_proposals: s(PROPOSALS),
      content_performance: s(null),
      content_health: s(null),
      content_winners: s(null),
    youtube_performance: s(null),
  };
  function view(over: Partial<ContentViewProps> = {}) {
    return renderToStaticMarkup(
      <ContentView
        feeds={FEEDS}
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
    // The two refused seeds and, since v1.37, the refused desk proposal.
    expect(html.match(/Send again</g)?.length).toBe(3);
  });

  it('offers no resend on a proposal already sent again', () => {
    const feed = { ...PROPOSALS, recent_decided: [{ ...REFUSED, resent_as: ID(30) }] };
    const html = view({ feeds: { ...FEEDS, content_proposals: { data: feed, loading: false, error: null } } });
    expect(html).toContain('Sent again as');
    expect(html).not.toContain('Send again<');
  });

  it('offers no resend without the seed handlers', () => {
    expect(view({ onQueueSeed: undefined, onVerifyProduct: undefined })).not.toContain('Send again');
  });

  it('shows a queued proposal’s episode from the episode summaries', () => {
    const studioEpisodes = [{ episodeId: '01SAMPLE', signalId: 'sig-short', stage: 'assembling', updatedAt: '2026-12-08T10:00:00Z' }] as EpisodeSummary[];
    expect(view({ studioEpisodes })).toContain('in the studio · assembling');
  });

  it('opens the record from the tab', () => {
    const html = view({ initialSentOpen: EPISODE.id });
    expect(html).toContain('Sources (10)');
    expect(html).toContain('Hermes’s record of what was sent');
  });
});
