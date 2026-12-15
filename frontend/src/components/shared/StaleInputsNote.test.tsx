import { renderToStaticMarkup } from 'react-dom/server';
import { Activity } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import type { ComplianceFindings, MerchantStatus } from '../../lib/commerce-api';
import type { ContentPerformance, ContentWinners } from '../../lib/content-api';
import type { IgReach } from '../../lib/outreach-api';
import { staleInputFiles, type StaleInputs } from '../../lib/stale-inputs';
import { AdsFlightsTab } from '../Commerce/AdsFlightsTab';
import { CompliancePanel } from '../Commerce/CompliancePanel';
import { MerchantPanel } from '../Commerce/MerchantPanel';
import { HealthStrip } from '../Content/HealthStrip';
import { PerformancePanel } from '../Content/PerformancePanel';
import { WinnersPanel } from '../Content/WinnersPanel';
import { DashboardPanel } from '../Dashboard/DashboardPanel';
import { ReachStrip } from '../Outreach/OutreachView';
import { StaleInputsNote } from './StaleInputsNote';

// Invented fixtures only: this repo is public.
const META = { generated_at: '2026-01-05T12:45:00Z', age_seconds: 60, stale: false };
const STALE: StaleInputs = {
  note: 'inputs from 2026-01-02 05:00 CT',
  files: [
    { file: 'snapshot-a.json', written_at: '2026-01-02T11:00:00Z', age_hours: 73.6 },
    { file: 'export-b.json', written_at: '2026-01-04T08:00:00Z', age_hours: 28 },
  ],
};
const NOTE = 'Built on older inputs: inputs from 2026-01-02 05:00 CT';

describe('stale_inputs (contract v1.37.9)', () => {
  it('shows the note in the warning tone with the files on hover', () => {
    const html = renderToStaticMarkup(<StaleInputsNote inputs={STALE} />);
    expect(html).toContain('data-stale-inputs');
    expect(html).toContain('color:var(--color-warning)');
    expect(html).toContain(NOTE);
    expect(staleInputFiles(STALE)).toBe(
      'snapshot-a.json: 74 h old, written 2026-01-02T11:00:00Z\nexport-b.json: 28 h old, written 2026-01-04T08:00:00Z',
    );
    expect(html).toContain('snapshot-a.json: 74 h old');
    // A note with no file list still shows.
    expect(renderToStaticMarkup(<StaleInputsNote inputs={{ note: 'inputs from 2026-01-02 05:00 CT' }} />)).toContain(NOTE);
  });

  it('null shows nothing', () => {
    expect(renderToStaticMarkup(<StaleInputsNote inputs={null} />)).toBe('');
    expect(renderToStaticMarkup(<StaleInputsNote inputs={undefined} />)).toBe('');
    expect(staleInputFiles(null)).toBe('');
  });

  it('a panel puts it in its header, above the body, and the body still renders', () => {
    const panel = (s: StaleInputs | null) =>
      renderToStaticMarkup(
        <DashboardPanel icon={Activity} title="A feed" staleInputs={s}>
          <span>the figures</span>
        </DashboardPanel>,
      );
    const html = panel(STALE);
    expect(html.indexOf('A feed')).toBeLessThan(html.indexOf('data-stale-inputs'));
    expect(html.indexOf('data-stale-inputs')).toBeLessThan(html.indexOf('the figures'));
    expect(panel(null)).not.toContain('data-stale-inputs');
    expect(panel(null)).toContain('the figures');
  });

  it('the content panels read it from their feed: performance, winners, health', () => {
    const performance: ContentPerformance = { ...META, run_at: META.generated_at, properties: [], stale_inputs: STALE };
    const winners: ContentWinners = { ...META, run_at: META.generated_at, properties: [], stale_inputs: STALE };
    expect(renderToStaticMarkup(<PerformancePanel performance={performance} selectedProperty="all" />)).toContain(NOTE);
    expect(renderToStaticMarkup(<PerformancePanel performance={{ ...performance, stale_inputs: null }} selectedProperty="all" />)).not.toContain('data-stale-inputs');
    expect(renderToStaticMarkup(<WinnersPanel winners={winners} selectedProperty="all" showProperty />)).toContain(NOTE);
    // The health strip says it with no alert to show, and beside its alerts.
    expect(renderToStaticMarkup(<HealthStrip alerts={[]} showProperty={false} staleInputs={STALE} />)).toContain(NOTE);
    expect(renderToStaticMarkup(<HealthStrip alerts={[]} showProperty={false} staleInputs={null} />)).toBe('');
    const withAlert = renderToStaticMarkup(
      <HealthStrip alerts={[{ kind: 'sample_alert', severity: 'warn', message: 'a sample alert' }]} showProperty={false} staleInputs={STALE} />,
    );
    expect(withAlert).toContain(NOTE);
    expect(withAlert).toContain('a sample alert');
  });

  it('the commerce panels read it: Merchant Center, Compliance, and the flights from content_health', () => {
    const merchant: MerchantStatus = {
      ...META,
      run_at: META.generated_at,
      stale_inputs: STALE,
      stores: [
        { store: 'store-a', offers_total: 12, approved: 11, pending: 1, disapproved: 0, with_video: 2, last_checked: META.generated_at, role_confirmed: 'READ_ONLY' },
      ],
    };
    const m = renderToStaticMarkup(<MerchantPanel merchant={merchant} selectedStore="store-a" stores={[{ slug: 'store-a', display_name: 'Store A' }]} />);
    expect(m).toContain(NOTE);
    expect(m).toContain('data-merchant-store="store-a"');

    const findings: ComplianceFindings = { ...META, run_at: META.generated_at, counts: { open: 0 }, stale_inputs: STALE };
    const c = renderToStaticMarkup(<CompliancePanel findings={findings} />);
    expect(c).toContain(NOTE);
    expect(c).toContain('0 open findings');
    expect(renderToStaticMarkup(<CompliancePanel findings={{ ...findings, stale_inputs: null }} />)).not.toContain('data-stale-inputs');

    const hold = { run_at: META.generated_at, flights: { 'flight-a': { verdict: 'clear', open: 0, scope: 'sample scope' } }, stale_inputs: STALE };
    const f = renderToStaticMarkup(<AdsFlightsTab stores={[]} adsHold={hold} sparks={[]} />);
    expect(f).toContain(NOTE);
    expect(f).toContain('data-flight="flight-a"');
  });

  it('the outreach results strip reads it from ig_reach', () => {
    const reach: IgReach = { properties: [{ id: 'brand-a' }], stale_inputs: STALE } as IgReach;
    const state = { data: { ...META, ...reach }, loading: false, error: null };
    const html = renderToStaticMarkup(<ReachStrip reach={state as Parameters<typeof ReachStrip>[0]['reach']} brand="brand-a" />);
    expect(html).toContain(NOTE);
    expect(html).toContain('Median reach');
  });
});
