import { useEffect, useState, type ReactNode } from 'react';
import { WalletButton } from './Wallet';
import { GetEthPanel } from './GetEth';
import { GET_ETH_EVENT, type GetEthSection } from '../lib/getEth';
import { TestnetBadge } from './ui';
import { GIWA_EXPLORER_URL, TAVERN_TOKEN } from '../config/constants';

export type Route =
  | { page: 'discover' }
  | { page: 'create' }
  | { page: 'portfolio' }
  | { page: 'token'; token: string };

export function navigate(route: Route) {
  const hash =
    route.page === 'discover'
      ? '#/'
      : route.page === 'token'
        ? `#/token/${route.token}`
        : `#/${route.page}`;
  if (window.location.hash === hash) window.scrollTo({ top: 0, behavior: 'smooth' });
  else window.location.hash = hash;
}

const NAV: Array<{ page: Route['page']; label: string; glyph: string }> = [
  { page: 'discover', label: 'Discover', glyph: '♠' },
  { page: 'create', label: 'Create', glyph: '+' },
  { page: 'portfolio', label: 'Portfolio', glyph: '◆' },
];

export function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const active = route.page === 'token' ? 'discover' : route.page;
  const [getEthOpen, setGetEthOpen] = useState(false);
  const [getEthSection, setGetEthSection] = useState<GetEthSection | undefined>(undefined);
  useEffect(() => {
    const onOpen = (e: Event) => {
      setGetEthSection((e as CustomEvent<{ section?: GetEthSection }>).detail?.section);
      setGetEthOpen(true);
    };
    window.addEventListener(GET_ETH_EVENT, onOpen);
    return () => window.removeEventListener(GET_ETH_EVENT, onOpen);
  }, []);
  return (
    <div className="app-shell">
      <header className="topbar">
        <button type="button" className="brand" onClick={() => navigate({ page: 'discover' })}>
          <img className="brand-mark" src="/favicon.png" alt="" width={42} height={42} />
          <span className="brand-text">
            <strong>Bandit Tavern</strong>
            <small>Launchpad</small>
          </span>
        </button>
        <nav className="top-nav" aria-label="Primary">
          {NAV.map((n) => (
            <button
              key={n.page}
              type="button"
              className={active === n.page ? 'top-nav-link active' : 'top-nav-link'}
              onClick={() => navigate({ page: n.page } as Route)}
            >
              {n.label}
            </button>
          ))}
        </nav>
        <div className="topbar-actions">
          <span className="hide-mobile"><TestnetBadge /></span>
          <button
            type="button"
            className="btn btn-outline-gold get-eth-btn"
            onClick={() => { setGetEthSection(undefined); setGetEthOpen(true); }}
          >
            Get ETH
          </button>
          <WalletButton />
        </div>
      </header>

      <main className="page">{children}</main>

      <footer className="footer">
        <p>
          Bandit Tavern Launchpad · Built on Ammora · GIWA Sepolia Testnet.
          Testnet only — tokens here have no monetary value. Beta software; not audited.
        </p>
        <p className="footer-links">
          First launch, graduated on-chain:{' '}
          <button type="button" className="text-btn" onClick={() => navigate({ page: 'token', token: TAVERN_TOKEN.address })}>
            ${TAVERN_TOKEN.symbol} token page
          </button>{' '}
          ·{' '}
          <a href={`${GIWA_EXPLORER_URL}/address/${TAVERN_TOKEN.address}`} target="_blank" rel="noreferrer">
            $TAVERN on explorer
          </a>{' '}
          ·{' '}
          <a href={`${GIWA_EXPLORER_URL}/address/${TAVERN_TOKEN.pool}`} target="_blank" rel="noreferrer">
            graduated pool
          </a>
        </p>
        <p className="footer-identity">
          <a
            href="https://github.com/Beny25/bandit-tavern-launchpad"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub
          </a>{' '}
          ·{' '}
          <a href="https://x.com/Alidepok1" target="_blank" rel="noopener noreferrer">
            X (Twitter)
          </a>
        </p>
      </footer>

      <GetEthPanel open={getEthOpen} initialSection={getEthSection} onClose={() => setGetEthOpen(false)} />

      <nav className="bottom-nav" aria-label="Primary mobile">
        {NAV.map((n) => (
          <button
            key={n.page}
            type="button"
            className={active === n.page ? 'bottom-nav-link active' : 'bottom-nav-link'}
            aria-current={active === n.page ? 'page' : undefined}
            onClick={() => navigate({ page: n.page } as Route)}
          >
            <span className="bottom-nav-glyph" aria-hidden="true">{n.glyph}</span>
            <span>{n.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
