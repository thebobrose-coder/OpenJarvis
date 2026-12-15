import { ago } from '../../lib/age';
import { daysLeftWords, fmtUsdc, LOW_BALANCE, walletRead, type TradingStatus } from '../../lib/trading-api';
import { shortDateTime } from '../shared/format';

/**
 * The data wallet beside the day's x402 spend (contract v1.37.8, §8.1): the
 * USDC balance, the days it lasts at the week's busiest day, and the figure's
 * age. The trader reads it once per ET date, so a day-old figure is normal.
 * A low balance is a warning line, not an alert; a failed read keeps the last
 * good figure and says since when. Nothing to show renders nothing, never zero.
 */
export function WalletBalance({ x, now, size = 'card' }: { x: TradingStatus['x402']; now: number; size?: 'card' | 'summary' }) {
  const w = walletRead(x);
  if (!w) return null;
  const small = size === 'summary' ? 'text-ui-11' : 'text-ui-11-5';
  const days = daysLeftWords(w.daysLeft);
  const state = w.failedAt ? 'unread' : w.low ? 'low' : 'ok';
  return (
    <div className={`flex flex-col gap-0.5 ${size === 'summary' ? 'text-ui-11-5' : 'text-ui-12'}`} data-wallet={state}>
      {w.balance != null && (
        <p className="tabular-nums" style={{ color: 'var(--color-text-secondary)' }}>
          Data wallet{' '}
          <span className="font-medium" data-wallet-balance style={{ color: w.low ? 'var(--color-warning)' : 'var(--color-text)' }}>
            {fmtUsdc(w.balance)} USDC
          </span>
          {days && <span data-wallet-days> · {days}</span>}
          {!w.failedAt && w.checkedAt && (
            <span data-wallet-age title={`Read ${shortDateTime(w.checkedAt)}; the trader reads it once a day`} style={{ color: 'var(--color-text-tertiary)' }}>
              {' '}
              · read {ago(w.checkedAt, now)}
            </span>
          )}
        </p>
      )}
      {w.failedAt && (
        <p className={small} role="status" data-wallet-unread title={`The last read failed ${shortDateTime(w.failedAt)}`} style={{ color: 'var(--color-warning)' }}>
          {w.balance != null
            ? `Not read since ${shortDateTime(w.checkedAt ?? w.failedAt)}: this is the last good figure.`
            : `Data wallet not read: the read failed ${shortDateTime(w.failedAt)}.`}
        </p>
      )}
      {w.low && (
        <p className={small} role="status" data-wallet-low style={{ color: 'var(--color-warning)' }}>
          {LOW_BALANCE}
        </p>
      )}
    </div>
  );
}
