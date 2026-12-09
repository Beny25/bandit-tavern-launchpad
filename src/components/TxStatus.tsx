import { GIWA_EXPLORER_URL } from '../config/constants';
import type { TxFlowState } from '../hooks/useTxFlow';
import { shortAddress } from '../lib/format';

/** Inline transaction status: phase, error, explorer links. Honest, no fake progress. */
export function TxStatus({ state }: { state: TxFlowState }) {
  if (state.phase === 'idle') return null;
  if (state.phase === 'error') {
    return (
      <div className="alert alert-danger tx-status" role="alert">
        <strong>{state.stepLabel} failed:</strong> {state.message}
        {state.hashes.length ? (
          <span className="tx-links">
            {state.hashes.map((h) => (
              <a key={h} href={`${GIWA_EXPLORER_URL}/tx/${h}`} target="_blank" rel="noreferrer">
                {shortAddress(h)} ↗
              </a>
            ))}
          </span>
        ) : null}
      </div>
    );
  }
  if (state.phase === 'success') {
    return (
      <div className="alert alert-success tx-status" role="status">
        <strong>Confirmed on GIWA Sepolia ✓</strong>
        <span className="tx-links">
          {state.hashes.map((h) => (
            <a key={h} href={`${GIWA_EXPLORER_URL}/tx/${h}`} target="_blank" rel="noreferrer">
              {shortAddress(h)} ↗
            </a>
          ))}
        </span>
      </div>
    );
  }
  const label =
    state.phase === 'building'
      ? `Preparing ${state.stepLabel}…`
      : state.phase === 'simulating'
        ? `Checking ${state.stepLabel} before you sign…`
        : state.phase === 'awaiting-signature'
          ? `Confirm ${state.stepLabel} in your wallet…`
          : `${state.stepLabel} pending…`;
  return (
    <div className="alert alert-warn tx-status" role="status" aria-live="polite">
      {label}
      {state.phase === 'pending' ? (
        <span className="tx-links">
          <a href={`${GIWA_EXPLORER_URL}/tx/${state.hash}`} target="_blank" rel="noreferrer">
            {shortAddress(state.hash)} ↗
          </a>
        </span>
      ) : null}
    </div>
  );
}
