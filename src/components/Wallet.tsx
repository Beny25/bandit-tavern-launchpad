import { useCallback, useEffect, useRef, useState } from 'react';
import { useAccount, useBalance, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import type { Connector } from 'wagmi';
import { formatUnits } from 'viem';
import QRCode from 'qrcode';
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
  const { connectors, connect, isPending, error, reset } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: switching } = useSwitchChain();
  // WalletConnect pairing URI, captured from the provider's display_uri
  // event (showQrModal is off — see config/wagmi.ts). Rendered as QR for
  // desktop scanning and as an "Open wallet app" deep-link on mobile.
  const [wcUri, setWcUri] = useState<string | null>(null);
  const [wcQr, setWcQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const wcCleanup = useRef<(() => void) | null>(null);

  const clearWc = useCallback(() => {
    wcCleanup.current?.();
    wcCleanup.current = null;
    setWcUri(null);
    setWcQr(null);
    setCopied(false);
  }, []);

  useEffect(() => clearWc, [clearWc]);
  useEffect(() => {
    if (isConnected) clearWc();
  }, [isConnected, clearWc]);

  const connectWalletConnect = useCallback(
    async (c: Connector) => {
      reset();
      clearWc();
      try {
        const provider = (await c.getProvider()) as {
          on?: (event: string, handler: (uri: string) => void) => void;
          removeListener?: (event: string, handler: (uri: string) => void) => void;
        };
        const onUri = (uri: string) => {
          setWcUri(uri);
          QRCode.toDataURL(uri, {
            width: 288,
            margin: 2,
            color: { dark: '#0B0E13', light: '#F5EAD2' },
          })
            .then(setWcQr)
            .catch(() => setWcQr(null));
        };
        provider.on?.('display_uri', onUri);
        wcCleanup.current = () => provider.removeListener?.('display_uri', onUri);
      } catch {
        // Provider unavailable — connect() below surfaces the real error.
      }
      connect(
        { connector: c, chainId: GIWA_SEPOLIA_CHAIN_ID },
        { onError: () => clearWc() },
      );
    },
    [connect, reset, clearWc],
  );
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
            {!hasInjected ? (
              <p className="muted modal-copy">
                No browser wallet detected in this browser — tap{' '}
                <strong>WalletConnect</strong> below to open your mobile wallet app.
              </p>
            ) : null}
            <div className="connector-list">
              {connectors.map((c) => {
                const isWalletConnect = c.id === 'walletConnect';
                return (
                  <button
                    key={c.uid}
                    type="button"
                    className="connector-btn"
                    disabled={isPending}
                    onClick={() =>
                      isWalletConnect
                        ? void connectWalletConnect(c)
                        : connect({ connector: c, chainId: GIWA_SEPOLIA_CHAIN_ID })
                    }
                  >
                    <span className="connector-mark" aria-hidden="true">
                      {isWalletConnect ? '⬡' : '♠'}
                    </span>
                    <span>
                      <strong>{isWalletConnect ? 'WalletConnect' : 'Browser Wallet'}</strong>
                      <small>
                        {isWalletConnect
                          ? isPending && wcUri
                            ? 'Waiting for wallet approval…'
                            : 'QR code or mobile wallet deep-link'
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
            {wcUri ? (
              <div className="wc-panel" role="status">
                {wcQr ? (
                  <img
                    className="wc-qr"
                    src={wcQr}
                    alt="WalletConnect pairing QR code"
                    width={216}
                    height={216}
                  />
                ) : null}
                <p className="muted modal-copy">
                  Scan with your wallet app, or tap below on this phone. Approve the
                  connection in your wallet — it lands on GIWA Sepolia automatically.
                </p>
                <a className="btn btn-gold btn-block" href={wcUri}>
                  Open wallet app
                </a>
                <button
                  type="button"
                  className="btn btn-outline btn-block"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(wcUri)
                      .then(() => setCopied(true))
                      .catch(() => setCopied(false));
                  }}
                >
                  {copied ? 'Pairing link copied ✓' : 'Copy pairing link'}
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-block"
                  onClick={() => {
                    clearWc();
                    reset();
                  }}
                >
                  Cancel
                </button>
              </div>
            ) : null}
            {error ? (
              <p className="error-text">
                {error.message.split('\n')[0]}
                {/origin|allowlist|project/i.test(error.message)
                  ? ' — the Reown project may need this domain added under Allowed Domains.'
                  : ''}
              </p>
            ) : null}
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
