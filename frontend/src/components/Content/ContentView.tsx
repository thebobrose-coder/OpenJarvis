import { firstBlock } from '../../lib/voice-api';
import { useState } from 'react';
import { X } from 'lucide-react';
import type { ApprovalEdits, EpisodeClass, PromptAction, PropertyMotion, Proposal, SeedBody, VerifyResult } from '../../lib/content-api';
import { applyDecisions, type ContentFeedStates, type PendingDecision } from '../../hooks/useContentData';
import type { EpisodeAction, EpisodeDetail, EpisodeSummary, StudioStatus } from '../../lib/studio-api';
import { ContentHeader } from './ContentHeader';
import { ALL_PROPERTIES, matchesProperty } from './format';
import { HealthStrip } from './HealthStrip';
import { PerformancePanel } from './PerformancePanel';
import { ProposalsQueue, deskLanes, type DeskDecision, type QueueTab } from './ProposalsQueue';
import { SentList, isRefused, seedStates, sentGroups, sentLabel } from './SentList';
import { SeedbankStrip } from './SeedbankStrip';
import { Drawer } from '../shared/Drawer';
import { SeedComposer, draftFromPrompt, draftFromProposal, emptyDraft, episodeDraftFromPrompt, promptEpisodeClass, type SeedDraft } from './SeedComposer';
import { ThesisLane } from './ThesisLane';
import { ThesisPrompts } from './ThesisPrompts';
import { WinnersPanel } from './WinnersPanel';

export interface ContentViewProps {
  feeds: ContentFeedStates;
  pending: Record<string, PendingDecision>;
  selectedProperty: string;
  onSelectProperty: (id: string) => void;
  onApprove: (id: string, edits: ApprovalEdits) => void;
  onReject: (id: string, note: string) => void;
  /** Desks (hq 0020 P2): "Ask the desk" on a proposal, and a desk card's
   * filled-in editor. */
  onAskDesk?: (proposal: Proposal) => void;
  deskDecision?: DeskDecision | null;
  onPrompt: (id: string, action: PromptAction) => void;
  onResearch: () => void;
  researchStatus: 'idle' | 'queued' | 'error';
  researchAvailableAt: number | null;
  now?: number;
  notice?: string | null;
  onClearNotice?: () => void;
  /** For tests: which proposals tab opens first. */
  initialTab?: QueueTab;
  // v1.16 operator seeds.
  /** Resolves to the proposal id Hermes minted. */
  onQueueSeed?: (body: SeedBody) => Promise<string>;
  onVerifyProduct?: (property: string, handle: string) => Promise<VerifyResult>;
  onRunIntake?: () => void;
  intakeStatus?: 'idle' | 'running' | 'started' | 'ran_recently' | 'error';
  intakeAvailableAt?: number | null;
  /** Thesis prompts with a seed sent this session. */
  seededPrompts?: string[];
  /** For tests: the composer open with this draft. */
  initialComposer?: SeedDraft | null;
  /** The studio's one line in the header; the page is /studio (widescreen plan 5.2). */
  studio?: { text: string; onOpen: () => void } | null;
  /** The studio status, for a queued episode seed's place in its lane (v1.37). */
  studioStatus?: StudioStatus | null;
  /** The episode summaries, to tie a queued proposal to the episode it became (v1.37.1). */
  studioEpisodes?: EpisodeSummary[];
  /** For tests: the Sent tab's drawer open on this proposal. */
  initialSentOpen?: string | null;
}


/**
 * The Content page: the Foundry content loop per property (widescreen plan 4.4).
 * Header, health alerts, the seedbank, the proposals queue (with thesis prompts
 * beside it when there are any), the thesis lane where a property has one beside
 * performance, and the weekly winners. The studio has its own page since Phase 3. Generic by property. Pure:
 * everything comes in through props (see ContentPage).
 */
export function ContentView(props: ContentViewProps) {
  const { feeds, selectedProperty: selected } = props;
  const seedbank = feeds.content_seedbank.data;
  const proposals = feeds.content_proposals.data;

  const properties = [
    ...new Set([
      ...(seedbank?.properties ?? []).map((p) => p.id),
      ...(proposals?.pending ?? []).map((p) => p.property_id),
    ]),
  ];
  const showProperty = selected === ALL_PROPERTIES;

  const applied = applyDecisions(proposals, props.pending);
  const pending = applied.pending.filter((p) => matchesProperty(selected, p.property_id));
  const recent = applied.recent.filter((p) => matchesProperty(selected, p.property_id));
  const prompts = applied.prompts.filter((t) => matchesProperty(selected, t.property_id));
  // Every shown property that carries the key: a null lane gets a muted card, so the row
  // keeps one card per property. Nothing renders unless at least one lane is set.
  const thesisLanes = (seedbank?.properties ?? []).filter((p) => p.thesis_lane !== undefined && matchesProperty(selected, p.id));
  const anyThesisLane = thesisLanes.some((p) => p.thesis_lane != null);
  const alerts = (feeds.content_health.data?.alerts ?? []).filter((a) => !a.property || matchesProperty(selected, a.property));

  // The composer is open with a draft ("New seed" or a prompt's "Seed this");
  // a new key remounts it, so a new draft starts clean.
  const [composer, setComposer] = useState<{ draft: SeedDraft; key: number } | null>(
    props.initialComposer ? { draft: props.initialComposer, key: 0 } : null,
  );
  const seeds = props.onQueueSeed && props.onVerifyProduct ? { queue: props.onQueueSeed, verify: props.onVerifyProduct } : null;
  const openComposer = (draft: SeedDraft) => setComposer((c) => ({ draft, key: (c?.key ?? 0) + 1 }));

  // Queued theses' places in their lane, by Foundry signal id.
  const lanePositions: Record<string, number> = {};
  for (const p of seedbank?.properties ?? []) {
    for (const q of p.thesis_lane?.queue ?? []) {
      if (q.signal_id && q.lane_position != null) lanePositions[q.signal_id] = q.lane_position;
    }
  }

  const states = seedStates(lanePositions, props.studioStatus, props.studioEpisodes ?? []);

  const pillarsByProperty: Record<string, string[]> = {};
  for (const p of [...applied.pending, ...applied.recent]) {
    if (!p.pillar_hint) continue;
    const list = (pillarsByProperty[p.property_id] ??= []);
    if (!list.includes(p.pillar_hint)) list.push(p.pillar_hint);
  }

  const motionByProperty: Record<string, PropertyMotion | null> = {};
  const episodeClassesByProperty: Record<string, EpisodeClass[]> = {};
  const deskLanesByProperty: Record<string, string[]> = {};
  for (const p of seedbank?.properties ?? []) {
    motionByProperty[p.id] = p.motion ?? null;
    episodeClassesByProperty[p.id] = p.episode_classes ?? [];
    deskLanesByProperty[p.id] = deskLanes(p);
  }

  return (
    <div>
      <ContentHeader
        properties={properties}
        selectedProperty={selected}
        onSelectProperty={props.onSelectProperty}
        seedbank={seedbank}
        proposals={proposals}
        researchStatus={props.researchStatus}
        researchAvailableAt={props.researchAvailableAt}
        now={props.now ?? Date.now()}
        onResearch={props.onResearch}
        onNewSeed={seeds ? () => openComposer(emptyDraft(seedbank, showProperty ? undefined : selected)) : undefined}
        onRunIntake={props.onRunIntake}
        intakeStatus={props.intakeStatus}
        intakeAvailableAt={props.intakeAvailableAt}
        studio={props.studio ?? null}
      />

      {props.notice && (
        <div
          className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 mb-4 text-ui-12"
          style={{ border: '1px solid var(--color-warning)', color: 'var(--color-text-secondary)' }}
          role="status"
        >
          <span>{props.notice}</span>
          {props.onClearNotice && (
            <button onClick={props.onClearNotice} aria-label="Dismiss" className="cursor-pointer" style={{ background: 'transparent', border: 'none', color: 'inherit' }}>
              <X size={12} />
            </button>
          )}
        </div>
      )}

      {seeds && composer && (
        <Drawer open onClose={() => setComposer(null)} label="Seed composer" width="wide">
          <div className="grid grid-cols-12 gap-4">
            <SeedComposer
              key={composer.key}
              seedbank={seedbank}
              draft={composer.draft}
              proposals={[...applied.pending, ...applied.recent]}
              lanePositions={lanePositions}
              onQueue={seeds.queue}
              onVerify={seeds.verify}
              onClose={() => setComposer(null)}
            />
          </div>
        </Drawer>
      )}

      <HealthStrip alerts={alerts} showProperty={showProperty} state={{ loading: feeds.content_health.loading, error: feeds.content_health.error }} staleInputs={feeds.content_health.data?.stale_inputs} />

      <div className="grid grid-cols-12 gap-4 mb-4">
        <SeedbankStrip
          seedbank={seedbank}
          selectedProperty={selected}
          loading={feeds.content_seedbank.loading}
          error={feeds.content_seedbank.error}
        />
      </div>


      <div className="grid grid-cols-12 gap-4 mb-4 items-start">
        <ProposalsQueue
          pending={pending}
          sent={{
            label: sentLabel(sentGroups(recent)),
            body: (
              <SentList
                recent={recent}
                showProperty={showProperty}
                states={states}
                classesByProperty={episodeClassesByProperty}
                canResend={(p) => !!seeds && isRefused(p) && !p.resent_as && draftFromProposal(p, seedbank) != null}
                onResend={(p) => {
                  const draft = draftFromProposal(p, seedbank);
                  if (draft) openComposer(draft);
                }}
                initialOpen={props.initialSentOpen}
              />
            ),
          }}
          pillarsByProperty={pillarsByProperty}
          motionByProperty={motionByProperty}
          episodeClassesByProperty={episodeClassesByProperty}
          deskLanesByProperty={deskLanesByProperty}
          showProperty={showProperty}
          onApprove={props.onApprove}
          onReject={props.onReject}
          onAskDesk={props.onAskDesk}
          deskDecision={props.deskDecision}
          loading={feeds.content_proposals.loading}
          error={feeds.content_proposals.error}
          hasFeed={proposals != null}
          size={prompts.length ? 'wide' : 'full'}
          initialTab={props.initialTab}
          speech={firstBlock(proposals?.speech)}
        />
        <ThesisPrompts
          prompts={prompts}
          showProperty={showProperty}
          onMark={props.onPrompt}
          onSeed={seeds ? (t) => openComposer(draftFromPrompt(t, seedbank)) : undefined}
          onSeedEpisode={
            seeds
              ? (t) => {
                  const draft = episodeDraftFromPrompt(t, seedbank);
                  if (draft) openComposer(draft);
                }
              : undefined
          }
          episodeClassName={(t) => promptEpisodeClass(t, seedbank)?.name ?? null}
          seeded={props.seededPrompts}
        />
      </div>

      {anyThesisLane && (
        // The thesis lanes in a row of their own: three across at a third each.
        <div className="grid grid-cols-12 gap-4 mb-4">
          <ThesisLane properties={thesisLanes} showProperty={showProperty} />
        </div>
      )}

      <div className="grid grid-cols-12 gap-4 mb-4">
        <PerformancePanel
          performance={feeds.content_performance.data}
          selectedProperty={selected}
          loading={feeds.content_performance.loading}
          error={feeds.content_performance.error}
        />
      </div>

      <div className="grid grid-cols-12 gap-4 mb-10">
        <WinnersPanel
          winners={feeds.content_winners.data}
          selectedProperty={selected}
          showProperty={showProperty}
          loading={feeds.content_winners.loading}
          error={feeds.content_winners.error}
        />
      </div>

    </div>
  );
}
