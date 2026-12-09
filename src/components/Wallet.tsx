import { useEffect, useRef, useState } from 'react';
import { useAccount, useBalance, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { formatUnits } from 'viem';
import { giwaSepolia } from '../config/wagmi';
import {
  GIWA_EXPLORER_URL,
  GIWA_RPC_URL,
  GIWA_SEPOLIA_CHAIN_ID,
} from '../config/constants';
import { shortAddress } from '../lib/format';
import { TestnetBadge } from './ui';

/**
 * Land every connected wallet on GIWA Sepolia. connect() already requests
 * chain 91342; if the wallet still comes up on another network, prompt
 * wallet_switchEthereumChain once per connection, with
 * wallet_addEthereumChain parameters so wallets that don't know GIWA
 * Sepolia yet can add it (RPC + explorer + ETH) in the same prompt.
 */
function useAutoSwitchToGiwa() {
  const { isConnected, chainId } = useAccount();
  const { switchChain } = useSwitchChain();
  const promptedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!isConnected || chainId === GIWA_SEPOLIA_CHAIN_ID) {
      if (!isConnected) promptedFor.current = null;
      return;
    }
    const key = `${chainId}`;
    if (promptedFor.current === key) return;
    promptedFor.current = key;
    switchChain({
      chainId: giwaSepolia.id,
      addEthereumChainParameter: {
        chainName: 'GIWA Sepolia',
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: [GIWA_RPC_URL],
        blockExplorerUrls: [GIWA_EXPLORER_URL],
      },
    });
  }, [isConnected, chainId, switchChain]);
}

export function WalletButton() {
  useAutoSwitchToGiwa();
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
              Bandit Tavern runs on GIWA Sepolia testnet — connecting lands you on chain 91342
              automatically. Testnet ETH only — never real funds.
            </p>
            <div className="connector-list">
              {connectors.map((c) => {
                const isWalletConnect = c.id === 'walletConnect';
                return (
                  <button
                    key={c.uid}
                    type="button"
                    className="connector-btn"
                    disabled={isPending}
                    onClick={() => connect({ connector: c, chainId: GIWA_SEPOLIA_CHAIN_ID })}
                  >
                    <span className="connector-mark" aria-hidden="true">
                      {isWalletConnect ? '⬡' : '♠'}
                    </span>
                    <span>
                      <strong>{isWalletConnect ? 'WalletConnect' : 'Browser Wallet'}</strong>
                      <small>
                        {isWalletConnect
                          ? 'QR code or mobile wallet deep-link'
                          : hasInjected
                            ? 'Detected in this browser'
                            : 'No injected wallet detected'}
                      </small>
                    </span>
                    <span aria-hidden="true">→</span>
                  </button>
                );
              })}
            </div>
            {!hasInjected ? (
              <p className="muted modal-copy">
                No browser wallet found — use WalletConnect above to connect a mobile wallet.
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
                onClick={() =>
                  switchChain({
                    chainId: giwaSepolia.id,
                    addEthereumChainParameter: {
                      chainName: 'GIWA Sepolia',
                      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
                      rpcUrls: [GIWA_RPC_URL],
                      blockExplorerUrls: [GIWA_EXPLORER_URL],
                    },
                  })
                }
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
