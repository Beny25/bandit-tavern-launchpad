import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLaunch, useLaunches } from '../hooks/useLaunches';
import { TAVERN_TOKEN } from '../config/constants';
import { fetchTokenLogos, sqrtPriceToQuotePerBase, type LaunchSummary } from '../data/ammora';
import { EmptyState, ErrorState, ProgressBar, SkeletonCards, StatusBadge, TestnetBadge, TokenAvatar } from '../components/ui';
import { navigate } from '../components/Shell';
import {
  formatPctChange,
  formatPrice,
  formatUnitsTrim,
  formatUsdApprox,
  shortAddress,
  timeAgoFromBlock,
} from '../lib/format';
import {
  fetchTradeActivity24h,
  loadCachedTradeActivity,
  type TokenActivity,
  type TradeActivity24h,
} from '../lib/tradeActivity';
import { useEthUsd } from '../lib/ethPrice';

type DiscoverTab = 'hot' | 'new' | 'gainers' | 'losers' | 'graduated';
const TABS: Array<{ id: DiscoverTab; label: string }> = [
  { id: 'hot', label: '🔥 Hot' },
  { id: 'new', label: 'New Launches' },
  { id: 'gainers', label: 'Top Gainers' },
  { id: 'losers', label: 'Top Losers' },
  { id: 'graduated', label: '🎓 Graduated' },
];

type Filter = 'all' | 'live' | 'graduating' | 'graduated';
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'live', label: 'Live' },
  { id: 'graduating', label: 'Graduating' },
  { id: 'graduated', label: 'Graduated' },
];

const PAGE_SIZE = 12;

type GridEntry =
  | { kind: 'featured'; launch: LaunchSummary }
  | { kind: 'featured-pending' }
  | { kind: 'launch'; launch: LaunchSummary };

/** Compact page list: 1 … 4 5 6 … 12 (all pages when there are few). */
function pageItems(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set([1, 2, current - 1, current, current + 1, total - 1, total]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out: Array<number | 'ellipsis'> = [];
  for (const p of sorted) {
    if (out.length > 0 && typeof out[out.length - 1] === 'number' && p - (out[out.length - 1] as number) > 1) {
      out.push('ellipsis');
    }
    out.push(p);
  }
  return out;
}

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
  const [tab, setTab] = useState<DiscoverTab>('hot');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(1);
  // 24h on-chain trade activity (curve + graduated-pool Swap events).
  // Seeded from the last-known-good aggregation so Hot never flashes
  // empty; refresh scans only new blocks (data layer cache).
  const activityQ = useQuery<TradeActivity24h>({
    queryKey: ['trade-activity-24h'],
    queryFn: () => fetchTradeActivity24h(),
    initialData: () => loadCachedTradeActivity() ?? undefined,
    initialDataUpdatedAt: () => loadCachedTradeActivity()?.fetchedAt,
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 1,
  });
  const ethUsd = useEthUsd().data ?? null;
  const launchesRef = useRef<HTMLElement | null>(null);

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

  // Pagination: 12 cards per page (3 rows on desktop) over the filtered results. The featured
  // $TAVERN card (or its pending skeleton) counts as the first card, so
  // page 1 of the default view holds featured + 11 scanned launches.
  // "Load older launches" appends to `items`, which honestly grows the
  // page count; enrichment already covers every loaded launch in
  // Multicall3 batches, so filters/counts stay correct on every page.
  const entries = useMemo<GridEntry[]>(() => {
    const list: GridEntry[] = [];
    if (showFeatured && featured) list.push({ kind: 'featured', launch: featured });
    else if (featuredPending) list.push({ kind: 'featured-pending' });
    for (const l of visible) list.push({ kind: 'launch', launch: l });
    return list;
  }, [visible, showFeatured, featured, featuredPending]);
  const pageCount = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);
  const pageEntries = entries.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const rangeStart = entries.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(entries.length, currentPage * PAGE_SIZE);

  const goToPage = (p: number) => {
    setPage(Math.min(Math.max(1, p), pageCount));
    launchesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const headBlock = launches.headBlock;
  const liveCount = items.filter((l) => l.status === 'ACTIVE').length;
  const graduatedCount =
    items.filter((l) => l.status === 'MIGRATED').length +
    (!featuredInList && featured?.status === 'MIGRATED' ? 1 : 0);
  const loadedCount = items.length + (featured && !featuredInList ? 1 : 0);
  const launchByToken = useMemo(() => {
    const map = new Map<string, LaunchSummary>();
    for (const l of items) map.set(l.tokenAddress.toLowerCase(), l);
    if (featured) map.set(featured.tokenAddress.toLowerCase(), featured);
    return map;
  }, [items, featured]);
  const activity = activityQ.data ?? null;
  const activityByToken = useMemo(() => {
    const map = new Map<string, TokenActivity>();
    for (const t of activity?.hot ?? []) map.set(t.tokenAddress.toLowerCase(), t);
    return map;
  }, [activity]);
  // Activity rows come from swap events, not the listing scan, so tokens
  // older than the scanned history never had their LaunchCreated metadata
  // read. Fetch logos for the visible ranked rows that don't already have
  // one (identity cache → creation metadata); initials remain only for
  // tokens confirmed to have no image. Non-blocking: rows render first,
  // logos pop in when resolved.
  const logoTokens = useMemo(() => {
    if (!activity) return [];
    const seen = new Set<string>();
    const out: LaunchSummary['tokenAddress'][] = [];
    for (const list of [activity.hot, activity.gainers, activity.losers]) {
      for (const t of list.slice(0, ACTIVITY_LIMIT)) {
        const key = t.tokenAddress.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        if (t.imageUrl || launchByToken.get(key)?.imageUrl) continue;
        out.push(t.tokenAddress);
      }
    }
    return out;
  }, [activity, launchByToken]);
  const logosQ = useQuery<Record<string, string>>({
    queryKey: ['token-logos', logoTokens.map((t) => t.toLowerCase()).join(',')],
    queryFn: () => fetchTokenLogos(logoTokens),
    enabled: logoTokens.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  });
  const logoByToken = logosQ.data ?? {};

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

      <section id="launches" className="section" ref={launchesRef}>
        <div className="section-head">
          <h2>Launches</h2>
          <p className="muted">
            Real launches and real trades read from GIWA Sepolia chain logs. No invented tokens, prices or activity, ever.
          </p>
        </div>

        <div className="discover-tabs" role="tablist" aria-label="Discover views">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? 'discover-tab active' : 'discover-tab'}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab !== 'new' ? (
          <ActivityView
            tab={tab}
            activity={activity}
            isPending={activityQ.isPending}
            isError={activityQ.isError && !activity}
            isFetching={activityQ.isFetching}
            onRetry={() => activityQ.refetch()}
            launchByToken={launchByToken}
            activityByToken={activityByToken}
            logoByToken={logoByToken}
            featured={featured}
            ethUsd={ethUsd}
          />
        ) : (
          <>
        <div className="toolbar">
          <label className="search-box">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              placeholder="Search name, symbol or address…"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPage(1); }}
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
                onClick={() => { setFilter(f.id); setPage(1); }}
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
          <>
            <div className="card-grid">
              {pageEntries.map((entry) =>
                entry.kind === 'featured-pending' ? (
                  <div key="featured-pending" className="launch-card launch-card-featured skeleton-card" aria-busy="true" aria-label="Loading featured launch">
                    <p className="featured-label">★ Featured — first tavern launch</p>
                    <div className="skeleton skeleton-avatar" />
                    <div className="skeleton skeleton-line w60" />
                    <div className="skeleton skeleton-bar" />
                  </div>
                ) : (
                  <LaunchCard
                    key={entry.launch.id}
                    launch={entry.launch}
                    headBlock={headBlock}
                    featured={entry.kind === 'featured'}
                  />
                ),
              )}
            </div>
            {pageCount > 1 ? (
              <nav className="pagination" aria-label="Launch pages">
                <p className="muted small pagination-range">
                  Showing {rangeStart}–{rangeEnd} of {entries.length} launches · Page {currentPage} of {pageCount}
                </p>
                <div className="pagination-controls">
                  <button
                    type="button"
                    className="page-btn page-btn-nav"
                    disabled={currentPage <= 1}
                    onClick={() => goToPage(currentPage - 1)}
                    aria-label="Previous page"
                  >
                    ← Prev
                  </button>
                  {pageItems(currentPage, pageCount).map((item, i) =>
                    item === 'ellipsis' ? (
                      <span key={`ellipsis-${i}`} className="page-ellipsis" aria-hidden="true">…</span>
                    ) : (
                      <button
                        key={item}
                        type="button"
                        className={item === currentPage ? 'page-btn active' : 'page-btn'}
                        aria-current={item === currentPage ? 'page' : undefined}
                        aria-label={`Page ${item}`}
                        onClick={() => goToPage(item)}
                      >
                        {item}
                      </button>
                    ),
                  )}
                  <button
                    type="button"
                    className="page-btn page-btn-nav"
                    disabled={currentPage >= pageCount}
                    onClick={() => goToPage(currentPage + 1)}
                    aria-label="Next page"
                  >
                    Next →
                  </button>
                </div>
              </nav>
            ) : null}
          </>
        )}

          </>
        )}

        {launches.isSuccess && (tab === 'new' || tab === 'graduated') ? (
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
        detail={remainingDetail(l)}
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

/** "0.0042 WETH to graduate" when the curve quote leg is known. */
function remainingDetail(l: LaunchSummary): string | undefined {
  if (l.status === 'MIGRATED' || l.status === 'MIGRATION_READY') return undefined;
  const target = l.progressTargetWeth;
  const current = l.progressCurrentWeth;
  if (target == null || current == null || target <= 0n) return undefined;
  const remaining = target > current ? target - current : 0n;
  return `${formatUnitsTrim(remaining, 18, 6)} WETH to graduate`;
}

const ACTIVITY_LIMIT = 10; // Hot/Gainers/Losers/Graduated top 10 (pinned $TAVERN separate)
const USD_DISCLAIMER =
  '≈$ prices are estimates from the public ETH/USD price. These are GIWA Sepolia testnet tokens with no real monetary value — activity can include bots and wash trades.';

function ActivityView({
  tab,
  activity,
  isPending,
  isError,
  isFetching,
  onRetry,
  launchByToken,
  activityByToken,
  logoByToken,
  featured,
  ethUsd,
}: {
  tab: Exclude<DiscoverTab, 'new'>;
  activity: TradeActivity24h | null;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  onRetry: () => void;
  launchByToken: Map<string, LaunchSummary>;
  activityByToken: Map<string, TokenActivity>;
  logoByToken: Record<string, string>;
  featured: LaunchSummary | null;
  ethUsd: number | null;
}) {
  if (tab === 'graduated') {
    const graduated = [...launchByToken.values()]
      .filter((l) => l.status === 'MIGRATED')
      .sort((a, b) => {
        const av = activityByToken.get(a.tokenAddress.toLowerCase())?.volumeWeth ?? 0n;
        const bv = activityByToken.get(b.tokenAddress.toLowerCase())?.volumeWeth ?? 0n;
        return bv > av ? 1 : bv < av ? -1 : 0;
      });
    return (
      <div className="activity-view">
        <p className="muted small activity-note">
          Graduated tokens from the loaded launch history, ranked by 24h pool volume.
          Load older launches below to widen the list.
        </p>
        {graduated.length === 0 ? (
          <EmptyState
            title="No graduated tokens in the loaded history yet"
            body="Graduated tokens appear here once their curve migrates to a pool. Load older launches below, or check New Launches."
          />
        ) : (
          <div className="activity-list">
            {graduated.slice(0, ACTIVITY_LIMIT).map((l, i) => (
              <ActivityRow
                key={l.tokenAddress}
                rank={i + 1}
                launch={l}
                stats={activityByToken.get(l.tokenAddress.toLowerCase()) ?? null}
                logoUrl={logoByToken[l.tokenAddress.toLowerCase()] ?? null}
                ethUsd={ethUsd}
                pinned={l.tokenAddress.toLowerCase() === TAVERN_TOKEN.address.toLowerCase()}
              />
            ))}
          </div>
        )}
        <p className="muted small activity-disclaimer">{USD_DISCLAIMER}</p>
      </div>
    );
  }

  if (isPending && !activity) {
    return (
      <div className="activity-list" aria-busy="true" aria-label="Loading 24h trade activity">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="activity-row skeleton-card">
            <div className="skeleton skeleton-avatar" />
            <div className="skeleton skeleton-line w60" />
            <div className="skeleton skeleton-line w40" />
          </div>
        ))}
        <p className="muted small">Scanning the last 24h of on-chain trades…</p>
      </div>
    );
  }
  if (isError || !activity) {
    return (
      <ErrorState
        title="Couldn't read 24h trade activity"
        body="GIWA Sepolia RPC didn't respond for the trade scan. We won't fake a Hot list — try again in a moment."
        onRetry={onRetry}
      />
    );
  }

  const tavernKey = TAVERN_TOKEN.address.toLowerCase();
  const tavernStats = activity.hot.find((t) => t.tokenAddress.toLowerCase() === tavernKey) ?? null;
  const ranked =
    tab === 'hot' ? activity.hot : tab === 'gainers' ? activity.gainers : activity.losers;
  const rows = ranked
    .filter((t) => !(tab === 'hot' && t.tokenAddress.toLowerCase() === tavernKey))
    .slice(0, ACTIVITY_LIMIT);
  const tabNote =
    tab === 'hot'
      ? 'Most traded in the last 24h (curve + graduated-pool swaps). $TAVERN is pinned first as the tavern identity — its stats are real.'
      : tab === 'gainers'
        ? 'Biggest price rise vs 24h ago (venue spot price at the window start; tokens launched inside the window use their first trade). Thin trades swing hard — trade count is shown next to every %.'
        : 'Biggest price drop vs 24h ago (venue spot price at the window start; tokens launched inside the window use their first trade). Thin trades swing hard — trade count is shown next to every %.';

  return (
    <div className="activity-view">
      <p className="muted small activity-note">{tabNote}</p>
      {activity.stale && !isFetching && Date.now() - activity.fetchedAt > 180_000 ? (
        <p className="muted small activity-stale" role="status">
          Showing last known 24h activity — the latest refresh didn't land.
        </p>
      ) : isFetching ? (
        <p className="muted small activity-stale" role="status">Refreshing 24h activity…</p>
      ) : null}
      <div className="activity-list">
        {tab === 'hot' ? (
          <ActivityRow
            pinned
            launch={featured}
            stats={tavernStats}
            fallbackName={TAVERN_TOKEN.name}
            fallbackSymbol={TAVERN_TOKEN.symbol}
            fallbackToken={TAVERN_TOKEN.address}
            logoUrl={logoByToken[TAVERN_TOKEN.address.toLowerCase()] ?? null}
            ethUsd={ethUsd}
          />
        ) : null}
        {rows.map((t, i) => (
          <ActivityRow
            key={t.tokenAddress}
            rank={i + 1}
            launch={launchByToken.get(t.tokenAddress.toLowerCase()) ?? null}
            stats={t}
            logoUrl={logoByToken[t.tokenAddress.toLowerCase()] ?? null}
            ethUsd={ethUsd}
          />
        ))}
      </div>
      {rows.length === 0 ? (
        <EmptyState
          title="No trades in the last 24h for this view"
          body="When tokens trade on their curve or graduated pool, they show up here from on-chain swap events."
        />
      ) : null}
      <TopTraders activity={activity} />
      <p className="muted small activity-disclaimer">{USD_DISCLAIMER}</p>
    </div>
  );
}

function ActivityRow({
  rank,
  pinned,
  launch,
  stats,
  fallbackName,
  fallbackSymbol,
  fallbackToken,
  logoUrl,
  ethUsd,
}: {
  rank?: number;
  pinned?: boolean;
  launch: LaunchSummary | null;
  stats: TokenActivity | null;
  fallbackName?: string;
  fallbackSymbol?: string;
  fallbackToken?: string;
  logoUrl?: string | null;
  ethUsd: number | null;
}) {
  const tokenAddress = (stats?.tokenAddress ?? launch?.tokenAddress ?? fallbackToken) as string;
  const name = launch?.name ?? stats?.name ?? fallbackName ?? 'Unnamed token';
  const symbol = launch?.symbol ?? stats?.symbol ?? fallbackSymbol ?? null;
  const decimals = launch?.decimals ?? stats?.decimals ?? null;
  const priceE18 = sqrtPriceToQuotePerBase(stats?.lastSqrtPrice, decimals);
  const usd =
    priceE18 != null && ethUsd != null
      ? formatUsdApprox((Number(priceE18) / 1e18) * ethUsd)
      : null;
  const pct = formatPctChange(stats?.priceChangePct);
  const pctUp = (stats?.priceChangePct ?? 0) > 0;
  const pctDown = (stats?.priceChangePct ?? 0) < 0;
  const graduated = launch?.status === 'MIGRATED';
  return (
    <article
      className={`activity-row ${pinned ? 'activity-row-pinned' : ''}`}
      onClick={() => navigate({ page: 'token', token: tokenAddress })}
      onKeyDown={(e) => e.key === 'Enter' && navigate({ page: 'token', token: tokenAddress })}
      tabIndex={0}
      role="link"
      aria-label={`View ${name}`}
    >
      <div className="activity-row-main">
        {rank != null ? <span className="activity-rank">{rank}</span> : null}
        <TokenAvatar
          launch={{
            tokenAddress: tokenAddress as LaunchSummary['tokenAddress'],
            imageUrl: launch?.imageUrl ?? stats?.imageUrl ?? logoUrl ?? null,
            symbol,
          }}
          size={38}
        />
        <div className="activity-row-title">
          <h3>
            <span className="activity-row-name">{name}</span>
            {pinned ? (
              <span className="badge badge-pinned" title="Pinned" aria-label="Pinned">
                📌
              </span>
            ) : null}
            {graduated ? <span className="badge badge-graduated">Graduated 🎓</span> : null}
          </h3>
          <p className="muted">
            {symbol ? `$${symbol}` : shortAddress(tokenAddress)}
            {priceE18 != null ? (
              <>
                {' · '}
                {usd ? <span className="activity-usd">{usd}</span> : null}
                {usd ? ' · ' : ''}
                {formatPrice(priceE18)} WETH
              </>
            ) : null}
          </p>
        </div>
        <div className="activity-row-stats">
          {pct ? (
            <span className={`activity-pct ${pctUp ? 'pct-up' : pctDown ? 'pct-down' : ''}`}>
              {pct}
              <span className="activity-pct-trades"> · {stats?.tradeCount ?? 0} trades</span>
            </span>
          ) : (
            <span className="activity-pct muted">
              {stats ? `${stats.tradeCount} trades` : '0 trades · 24h'}
            </span>
          )}
          <span className="muted small">
            {stats
              ? `${stats.tradeCount} trade${stats.tradeCount === 1 ? '' : 's'} · ${formatUnitsTrim(stats.volumeWeth, 18, 4)} WETH vol · 24h`
              : 'No trades in the last 24h'}
          </span>
        </div>
      </div>
      {launch && !graduated ? (
        <ProgressBar
          bps={
            launch.status === 'MIGRATION_READY' ? 10000 : launch.progressBps
          }
          labelText={launch.status === 'MIGRATION_READY' ? '100% — ready to graduate' : undefined}
          detail={remainingDetail(launch)}
        />
      ) : graduated ? (
        <ProgressBar bps={10000} labelText="100% — graduated 🎓" />
      ) : null}
    </article>
  );
}

function TopTraders({ activity }: { activity: TradeActivity24h }) {
  const traders = activity.topTraders.slice(0, 10);
  if (traders.length === 0) return null;
  return (
    <section className="top-traders" aria-label="Top traders, last 24 hours">
      <h3>Top Traders · 24h</h3>
      <p className="muted small">
        By on-chain sender volume (curve + graduated-pool swaps). Routers and bots can appear — this is raw chain activity, not a leaderboard of people.
      </p>
      <ol className="trader-list">
        {traders.map((t, i) => (
          <li key={t.address} className="trader-row">
            <span className="activity-rank">{i + 1}</span>
            <span className="mono trader-addr">{shortAddress(t.address)}</span>
            <span className="muted small">
              {t.tradeCount} trade{t.tradeCount === 1 ? '' : 's'}
            </span>
            <span className="trader-vol">{formatUnitsTrim(t.volumeWeth, 18, 4)} WETH</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
