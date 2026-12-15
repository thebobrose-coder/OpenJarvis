import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { daysLeftWords, LOW_BALANCE, topRowGreen, walletRead, type TradingStatus } from '../../lib/trading-api';
import { shortDateTime } from '../shared/format';
import { TradingSummaryView } from '../Dashboard/TradingSummaryPanel';
import { SpendCard } from './SpendCard';
import { StatusStrip } from './StatusStrip';
import { WalletBalance } from './WalletBalance';

// Invented numbers only: this repo is public. No address, key or id is in the feed.
const NOW = Date.parse('2026-10-06T17:00:00Z');

type X402 = NonNullable<TradingStatus['x402']>;
const SPEND: X402 = { day: '2026-10-06', payments: 3, total_usdc: '0.030000', daily_cap_usdc: '3.00', entry_pool_usdc: '0.030000', exit_reserve_usdc: '0.000000', under_cap: true };
const NORMAL: X402 = { ...SPEND, balance_usdc: '9.390000', balance_checked_at: '2026-10-06T09:00:00Z', days_left: '29.3', low_balance: false, balance_read_failed_at: null };
const LOW: X402 = { ...NORMAL, balance_usdc: '1.200000', days_left: '3.8', low_balance: true };
const UNREAD: X402 = { ...NORMAL, balance_checked_at: '2026-10-05T09:00:00Z', balance_read_failed_at: '2026-10-06T09:00:05Z' };
const NONE: X402 = { ...SPEND, balance_usdc: null, balance_checked_at: null, days_left: null, low_balance: null, balance_read_failed_at: null };

function status(x402: X402): TradingStatus {
  return {
    generated_at: '2026-10-06T16:55:00Z',
    age_seconds: 300,
    stale: false,
    written_at: '2026-10-06T16:54:25Z',
    kill: { local_file: false, aws_flag: false, last_cause: null },
    heartbeat: { last_ok: true, alarm: 'OK' },
    x402,
    sleeves: {},
    nightly: { last_report: '2026-10-05', next_run: '2026-10-07T05:20:00Z', last_backup_copy: '2026-10-06T05:30:00Z' },
  };
}

const wallet = (x: X402 | undefined) => renderToStaticMarkup(<WalletBalance x={x} now={NOW} />);

describe('the data wallet beside the x402 spend', () => {
  it('a normal balance: the figure, the days left and its age, no warning', () => {
    const html = wallet(NORMAL);
    expect(html).toContain('data-wallet="ok"');
    expect(html).toContain('9.39 USDC');
    expect(html).toContain('about 29 days left');
    expect(html).toContain('read 8 h ago');
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('var(--color-warning)');
  });

  it('a figure a day old is normal: still no warning', () => {
    const html = wallet({ ...NORMAL, balance_checked_at: '2026-10-05T14:00:00Z' });
    expect(html).toContain('read 27 h ago');
    expect(html).not.toContain('var(--color-warning)');
  });

  it('a low balance reads as a warning with the words to act on', () => {
    const html = wallet(LOW);
    expect(html).toContain('data-wallet="low"');
    expect(html).toContain('1.20 USDC');
    expect(html).toContain('about 3.8 days left');
    expect(html).toMatch(/role="status" data-wallet-low="true" style="color:var\(--color-warning\)">Low balance: add USDC to the data wallet\./);
    expect(LOW_BALANCE).toContain('add USDC to the data wallet');
    expect(html).not.toContain('var(--color-error)');
  });

  it('a failed read keeps the last good figure and says since when', () => {
    const html = wallet(UNREAD);
    expect(html).toContain('data-wallet="unread"');
    expect(html).toContain('9.39 USDC');
    expect(html).toContain(`Not read since ${shortDateTime('2026-10-05T09:00:00Z')}`);
    expect(html).toContain(`title="The last read failed ${shortDateTime('2026-10-06T09:00:05Z')}"`);
    expect(html).not.toContain('data-wallet-age');
    // A read that failed before any succeeded has no figure, and says so.
    const never = wallet({ ...NONE, balance_read_failed_at: '2026-10-06T09:00:05Z' });
    expect(never).toContain('Data wallet not read');
    expect(never).not.toContain('USDC');
  });

  it('all four figures null, or a trader without the keys, shows nothing, never zero', () => {
    expect(walletRead(NONE)).toBeNull();
    expect(walletRead(SPEND)).toBeNull();
    expect(walletRead(undefined)).toBeNull();
    expect(wallet(NONE)).toBe('');
    expect(wallet(SPEND)).toBe('');
    expect(renderToStaticMarkup(<SpendCard status={status(NONE)} now={NOW} />)).not.toContain('data-wallet');
  });

  it('days left null (a week with no spend) shows the balance alone', () => {
    const html = wallet({ ...NORMAL, days_left: null });
    expect(html).toContain('9.39 USDC');
    expect(html).not.toContain('data-wallet-days');
    expect(html).not.toContain('days left');
    expect(daysLeftWords(null)).toBeNull();
    expect(daysLeftWords(1)).toBe('about 1 day left');
    expect(daysLeftWords(0)).toBe('about 0 days left');
  });

  it('shows on the spend card and on the Dashboard summary', () => {
    expect(renderToStaticMarkup(<SpendCard status={status(NORMAL)} now={NOW} />)).toContain('data-wallet="ok"');
    const summary = renderToStaticMarkup(<TradingSummaryView status={status(LOW)} now={NOW} />);
    expect(summary).toContain('data-wallet="low"');
    expect(summary).toContain(LOW_BALANCE);
    expect(renderToStaticMarkup(<TradingSummaryView status={status(NONE)} now={NOW} />)).not.toContain('data-wallet');
  });

  it('the folded status line names the balance; a low or unread wallet unfolds it', () => {
    expect(topRowGreen(status(NORMAL))).toBe(true);
    expect(topRowGreen(status(NONE))).toBe(true);
    const folded = renderToStaticMarkup(<StatusStrip status={status(NORMAL)} config={null} now={NOW} />);
    expect(folded).toContain('data-status-row="folded"');
    expect(folded).toContain('wallet 9.39 USDC');
    expect(renderToStaticMarkup(<StatusStrip status={status(NONE)} config={null} now={NOW} />)).not.toContain('· wallet ');
    for (const x of [LOW, UNREAD]) {
      expect(topRowGreen(status(x))).toBe(false);
      expect(renderToStaticMarkup(<StatusStrip status={status(x)} config={null} now={NOW} />)).toContain('data-status-row="full"');
    }
  });
});
