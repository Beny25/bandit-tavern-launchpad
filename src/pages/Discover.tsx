import { useMemo, useState } from 'react';
import { useLaunch, useLaunches } from '../hooks/useLaunches';
import { TAVERN_TOKEN } from '../config/constants';
import type { LaunchSummary } from '../data/ammora';
import { EmptyState, ErrorState, ProgressBar, SkeletonCards, StatusBadge, TestnetBadge, TokenAvatar } from '../components/ui';
import { navigate } from '../components/Shell';
import { shortAddress, timeAgoFromBlock } from '../lib/format';

type Filter = 'all' | 'live' | 'graduating' | 'graduated';
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'live', label: 'Live' },
  { id: 'graduating', label: 'Graduating' },
  { id: 'graduated', label: 'Graduated' },
];

function matchesFilter(l: LaunchSummary, f: Filter): boolean {
  if (f === 'all') return true;
  if (f === 'live') return l.status === 'ACTIVE';
  if (f === 'graduating')
    return l.status === 'MIGRATION_READY' || (l.progressBps != null && l.progressBps >= 7500 && l.status === 'ACTIVE');
  return l.status === 'MIGRATED';
}

export default function Discover() {
  const launches = useLaunches();
  // $TAVERN (the tavern's first launch) is older than the scan-back range,
  // so it never appears in the factory-log listing. Pin it as a clearly
  // labeled featured card, read live from chain like any other launch,
  // and dedupe it out of the scanned list if older history reaches it.
  const featuredQ = useLaunch(TAVERN_TOKEN.address);
  const featured = featuredQ.data ?? null;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  const items = launches.items;
  const featuredInList = items.some(
    (l) => l.tokenAddress.toLowerCase() === TAVERN_TOKEN.address.toLowerCase(),
  );
  const matchesSearch = (l: LaunchSummary, q: string) =>
    !q ||
    [l.name, l.symbol, l.tokenAddress, l.curveAddress, l.creatorAddress]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q));
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(
      (l) =>
        // Featured card below renders $TAVERN; never show it twice.
        l.tokenAddress.toLowerCase() !== TAVERN_TOKEN.address.toLowerCase() &&
        matchesFilter(l, filter) &&
        matchesSearch(l, q),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, query, filter]);
  const showFeatured =
    featured != null &&
    matchesFilter(featured, filter) &&
    matchesSearch(featured, query.trim().toLowerCase());
  // While the featured live read is in flight its status is unknown;
  // show the skeleton only on the unfiltered, unsearched view.
  const featuredPending = featuredQ.isPending && filter === 'all' && query.trim() === '';

  const headBlock = launches.headBlock;
  const liveCount = items.filter((l) => l.status === 'ACTIVE').length;
  const graduatedCount =
    items.filter((l) => l.status === 'MIGRATED').length +
    (!featuredInList && featured?.status === 'MIGRATED' ? 1 : 0);
  const loadedCount = items.length + (featured && !featuredInList ? 1 : 0);

  return (
    <>
      <section className="hero">
        <div className="hero-head">
          <div className="hero-mascot-wrap" aria-hidden="true">
            <img className="hero-mascot" src="/mascot.webp" alt="" width={880} height={880} loading="eager" />
          </div>
          <div className="hero-title">
            <TestnetBadge />
            <h1>
              Launch your coin <span className="hero-gold">at the Bandit Tavern.</span>
            </h1>
          </div>
        </div>
        <div className="hero-inner">
          <p className="hero-copy">
            A premium mobile-first launchpad on GIWA Sepolia, powered by the Ammora SDK.
            Bonding-curve launches, honest graduation progress, creator fee sharing — testnet only.
          </p>
          <div className="hero-cta">
            <button type="button" className="btn btn-gold btn-lg" onClick={() => navigate({ page: 'create' })}>
              Create a token
            </button>
            <button type="button" className="btn btn-outline btn-lg" onClick={() => document.getElementById('launches')?.scrollIntoView({ behavior: 'smooth' })}>
              Explore launches
            </button>
          </div>
          {launches.isSuccess ? (
            <dl className="hero-stats" aria-label="Live on-chain stats">
              <div><dt>Launches loaded</dt><dd>{loadedCount}</dd></div>
              <div><dt>Live on curve</dt><dd>{liveCount}</dd></div>
              <div><dt>Graduated (loaded)</dt><dd>{graduatedCount}</dd></div>
              <div>
                <dt>Chain block</dt>
                <dd>{headBlock ? Number(headBlock).toLocaleString('en-US') : '—'}</dd>
              </div>
            </dl>
          ) : (
            <p className="hero-stats-note muted">
              {launches.isPending
                ? 'Loading live launches from GIWA Sepolia chain logs…'
                : 'Live stats unavailable right now — see the listing below.'}
            </p>
          )}
        </div>
      </section>

      <section id="launches" className="section">
        <div className="section-head">
          <h2>Launches</h2>
          <p className="muted">Real launches read from Ammora factory logs on GIWA Sepolia, newest first. No invented tokens, ever.</p>
        </div>

        <div className="toolbar">
          <label className="search-box">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              placeholder="Search name, symbol or address…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search launches"
            />
          </label>
          <div className="filter-row" role="tablist" aria-label="Filter launches">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={filter === f.id}
                className={filter === f.id ? 'chip active' : 'chip'}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {launches.isPending ? (
          <SkeletonCards />
        ) : launches.isError ? (
          <ErrorState
            title="Couldn't read launches from chain"
            body="GIWA Sepolia RPC (and the explorer fallback) didn't respond. Your locally saved launches (if any) still appear in Portfolio. Check your connection and try again — we won't fake a listing."
            onRetry={() => launches.refetch()}
          />
        ) : visible.length === 0 && !showFeatured && !featuredPending ? (
          <EmptyState
            title={items.length === 0 ? 'No launches found in scanned blocks' : 'Nothing matches that search'}
            body={
              items.length === 0
                ? 'No LaunchCreated events in the scanned block range. Load more history below, or create the first Bandit Tavern token.'
                : 'Try a different name, symbol, address or filter.'
            }
            action={
              <button type="button" className="btn btn-gold" onClick={() => navigate({ page: 'create' })}>
                Create a token
              </button>
            }
          />
        ) : (
          <div className="card-grid">
            {showFeatured && featured ? (
              <LaunchCard launch={featured} headBlock={headBlock} featured />
            ) : featuredPending ? (
              <div className="launch-card launch-card-featured skeleton-card" aria-busy="true" aria-label="Loading featured launch">
                <p className="featured-label">★ Featured — first tavern launch</p>
                <div className="skeleton skeleton-avatar" />
                <div className="skeleton skeleton-line w60" />
                <div className="skeleton skeleton-bar" />
              </div>
            ) : null}
            {visible.map((l) => (
              <LaunchCard key={l.id} launch={l} headBlock={headBlock} />
            ))}
          </div>
        )}

        {launches.isSuccess ? (
          <div className="load-more">
            <p className="muted small">
              {launches.source === 'explorer'
                ? 'Listing via explorer fallback (RPC logs unreachable).'
                : `Scanned back to block ${launches.scannedToBlock ? Number(launches.scannedToBlock).toLocaleString('en-US') : '—'}.`}
            </p>
            {launches.hasNextPage ? (
              <button
                type="button"
                className="btn btn-outline-gold"
                disabled={launches.isFetchingNextPage}
                onClick={() => launches.fetchNextPage()}
              >
                {launches.isFetchingNextPage ? 'Scanning older blocks…' : 'Load older launches'}
              </button>
            ) : (
              <p className="muted small">Reached the start of the factory — that's every launch.</p>
            )}
          </div>
        ) : null}
      </section>
    </>
  );
}

function LaunchCard({ launch: l, headBlock, featured }: { launch: LaunchSummary; headBlock: bigint | null; featured?: boolean }) {
  const age = timeAgoFromBlock(l.createdBlock, headBlock);
  return (
    <article
      className={`launch-card ${l.quarantined ? 'launch-card-quarantined' : ''} ${featured ? 'launch-card-featured' : ''}`}
      onClick={() => navigate({ page: 'token', token: l.tokenAddress })}
      onKeyDown={(e) => e.key === 'Enter' && navigate({ page: 'token', token: l.tokenAddress })}
      tabIndex={0}
      role="link"
      aria-label={`View ${l.name ?? l.symbol ?? shortAddress(l.tokenAddress)}`}
    >
      {featured ? <p className="featured-label">★ Featured — first tavern launch</p> : null}
      <div className="launch-card-top">
        <TokenAvatar launch={l} size={42} />
        <div className="launch-card-title">
          <h3>{l.name ?? 'Unnamed token'}</h3>
          <p className="muted">
            {l.symbol ? `$${l.symbol}` : shortAddress(l.tokenAddress)}
            {age ? ` · ${age}` : ''}
            {l.source === 'local' ? ' · saved locally' : ''}
          </p>
        </div>
        <StatusBadge status={l.status} quarantined={l.quarantined} />
      </div>
      {l.description ? <p className="launch-card-desc">{l.description}</p> : null}
      <ProgressBar
        bps={l.status === 'MIGRATED' || l.status === 'MIGRATION_READY' ? 10000 : l.progressBps}
        labelText={
          l.status === 'MIGRATED'
            ? '100% — graduated 🎓'
            : l.status === 'MIGRATION_READY'
              ? '100% — ready to graduate'
              : undefined
        }
      />
      <dl className="launch-card-facts">
        <div><dt>Creator</dt><dd className="mono">{shortAddress(l.creatorAddress)}</dd></div>
        <div><dt>Config</dt><dd>#{l.configId || '—'} · V{l.protocolVersion || '?'}</dd></div>
      </dl>
      {l.quarantined ? (
        <p className="quarantine-note">
          Uses quarantined Config #6 — graduation can fail. Trading is blocked in Bandit Tavern.
        </p>
      ) : null}
    </article>
  );
}
