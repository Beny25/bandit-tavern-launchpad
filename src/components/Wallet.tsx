import { useEffect, useState } from 'react';
import { useAccount, useBalance, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { formatUnits } from 'viem';
import { giwaSepolia } from '../config/wagmi';
import { GIWA_SEPOLIA_CHAIN_ID } from '../config/constants';
import { shortAddress } from '../lib/format';
import { TestnetBadge } from './ui';

export function WalletButton() {
  const { address, isConnected, chainId } = useAccount();
  const [open, setOpen] = useState(false);
  const wrongChain = isConnected && chainId !== GIWA_SEPOLIA_CHAIN_ID;
  return (
    <>
      <button
        type="button"
        className={`btn wallet-btn ${wrongChain ? 'btn-danger' : isConnected ? 'btn-outline-gold' : 'btn-gold'}`}
        onClick={() => setOpen(true)}
      >
        {wrongChain ? 'Wrong network' : isConnected ? shortAddress(address) : 'Connect wallet'}
      </button>
      {open ? <WalletModal onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function WalletModal({ onClose }: { onClose: () => void }) {
  const { address, isConnected, chainId, connector } = useAccount();
  const { connectors, connect, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: switching } = useSwitchChain();
  const { data: balance } = useBalance({
    address,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: { enabled: !!address && chainId === GIWA_SEPOLIA_CHAIN_ID },
  });
  const wrongChain = isConnected && chainId !== GIWA_SEPOLIA_CHAIN_ID;
  const hasInjected = typeof window !== 'undefined' && 'ethereum' in window;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Wallet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>{isConnected ? 'Your wallet' : 'Connect to the Tavern'}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <TestnetBadge />
        {!isConnected ? (
          <>
            <p className="muted modal-copy">
              Bandit Tavern runs on GIWA Sepolia testnet. Connect a browser wallet to preview
              launches, quotes and your portfolio. Testnet ETH only — never real funds.
            </p>
            <div className="connector-list">
              {connectors.map((c) => (
                <button
                  key={c.uid}
                  type="button"
                  className="connector-btn"
                  disabled={isPending}
                  onClick={() => connect({ connector: c, chainId: GIWA_SEPOLIA_CHAIN_ID })}
                >
                  <span className="connector-mark" aria-hidden="true">♠</span>
                  <span>
                    <strong>{c.name}</strong>
                    <small>{hasInjected ? 'Detected in this browser' : 'No injected wallet detected'}</small>
                  </span>
                  <span aria-hidden="true">→</span>
                </button>
              ))}
            </div>
            {!hasInjected ? (
              <p className="muted modal-copy">
                No browser wallet found. Install MetaMask (or another injected wallet), add GIWA
                Sepolia (chain 91342), then reconnect.
              </p>
            ) : null}
            {error ? <p className="error-text">{error.message.split('\n')[0]}</p> : null}
          </>
        ) : (
          <>
            <dl className="wallet-facts">
              <div><dt>Address</dt><dd className="mono">{shortAddress(address)}</dd></div>
              <div><dt>Connector</dt><dd>{connector?.name ?? 'Injected'}</dd></div>
              <div>
                <dt>Network</dt>
                <dd>{wrongChain ? `Chain ${chainId} (unsupported)` : 'GIWA Sepolia · 91342'}</dd>
              </div>
              <div>
                <dt>Balance</dt>
                <dd>
                  {wrongChain
                    ? '—'
                    : balance
                      ? `${Number(formatUnits(balance.value, balance.decimals)).toFixed(5)} ${balance.symbol} (testnet)`
                      : 'Loading…'}
                </dd>
              </div>
            </dl>
            {wrongChain ? (
              <button
                type="button"
                className="btn btn-gold btn-block"
                disabled={switching}
                onClick={() => switchChain({ chainId: giwaSepolia.id })}
              >
                {switching ? 'Switching…' : 'Switch to GIWA Sepolia'}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-outline btn-block"
              onClick={() => {
                disconnect();
                onClose();
              }}
            >
              Disconnect
            </button>
          </>
        )}
      </div>
    </div>
  );
}
