import { useQuery } from '@tanstack/react-query';
import { isAddress, type Address } from 'viem';
import { useCurveState, useLaunch } from '../hooks/useLaunches';
import { fetchMigrationProgress, fetchPoolStats, sqrtPriceToQuotePerBase } from '../data/ammora';
import { AUTO_ROUTE, GIWA_EXPLORER_URL } from '../config/constants';
import { ErrorState, ProgressBar, StatusBadge, TokenAvatar } from '../components/ui';
import { MigrateButton, MobileTradeBar, TradePanel } from '../components/TradePanel';
import { PriceChart } from '../components/PriceChart';
import { TradeHeader, useTotalSupply } from '../components/TradeHeader';
import { fetchPriceHistory } from '../lib/priceChart';
import { navigate } from '../components/Shell';
import { bpsToPct, formatUnitsTrim, shortAddress } from '../lib/format';

export default function TokenDetail({ token }: { token: string }) {
  const valid = isAddress(token);
  const launchQ = useLaunch(valid ? (token as Address) : undefined);
  const launch = launchQ.data;
  const curveQ = useCurveState(launch);
  const progressQ = useQuery({
    queryKey: ['migration-progress', launch?.curveAddress],
    enabled: !!launch && launch.protocolVersion === 4 && !launch.quarantined,
    queryFn: () => fetchMigrationProgress(launch!.curveAddress),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: 1,
  });
  // Graduated tokens price off the ARL pool, not the closed curve. The
  // stats row renders in every state; if this read fails it says so
  // honestly instead of disappearing (the old flicker/vanish bug).
  const preGraduated =
    launch?.status === 'MIGRATED' || progressQ.data?.migrated === true || curveQ.data?.status === 3;
  const prePoolRaw = launch?.canonicalPool ?? curveQ.data?.canonicalPool ?? progressQ.data?.canonicalPool;
  const prePool =
    prePoolRaw && prePoolRaw !== '0x0000000000000000000000000000000000000000' ? prePoolRaw : null;
  const poolQ = useQuery({
    queryKey: ['pool-stats', prePool],
    enabled: preGraduated && !!prePool,
    queryFn: () => fetchPoolStats(prePool!),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: 1,
  });
  // Trade header stats: live total supply + 24h WETH volume. The volume
  // query reuses PriceChart's ['price-history', curve, pool] cache key,
  // so header and chart share one 24h swap scan (prePool === poolAddress
  // below: same three sources, computed here before the early returns).
  const supplyQ = useTotalSupply(token as Address, valid);
  const historyQ = useQuery({
    queryKey: ['price-history', launch?.curveAddress, prePool],
    enabled: !!launch,
    queryFn: () =>
      fetchPriceHistory({
        curveAddress: launch!.curveAddress,
        poolAddress: prePool,
        decimals: launch!.decimals,
      }),
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 1,
  });
  const volume24hE18 =
    historyQ.data != null
      ? BigInt(
          Math.round(
            historyQ.data.points.reduce((sum, p) => sum + p.volumeWeth, 0) * 1e18,
          ),
        )
      : null;

  if (!valid) {
    return (
      <section className="section narrow">
        <ErrorState title="Invalid token address" body="That link doesn't contain a valid EVM address." onRetry={() => navigate({ page: 'discover' })} />
      </section>
    );
  }
  if (launchQ.isPending) {
    return (
      <section className="section narrow" aria-busy="true">
        <div className="skeleton skeleton-line w60 tall" />
        <div className="skeleton skeleton-bar tall" />
        <p className="muted">Loading launch from GIWA Sepolia chain…</p>
      </section>
    );
  }
  if (launchQ.isError || !launch) {
    return (
      <section className="section narrow">
        <ErrorState
          title="Launch not found"
          body="No Ammora V4 launch exists for this address on GIWA Sepolia (or the RPC couldn't be reached). Check the link and try again."
          onRetry={() => launchQ.refetch()}
        />
      </section>
    );
  }

  const curve = curveQ.data;
  // Three independent reads (launch enrichment, migration progress, curve
  // state) land at different times and refetch on different cadences.
  // Graduation is terminal, so ANY source reporting it wins — otherwise a
  // migrated curve (quoteReserve back to 0 after reserves move to the pool)
  // can flash "0.0% to graduation" next to the Graduated panel while the
  // slower read is still in flight or a transient refetch fails.
  const readyToMigrate =
    launch.status === 'MIGRATION_READY' || progressQ.data?.ready === true || curve?.status === 2;
  const graduated =
    launch.status === 'MIGRATED' || progressQ.data?.migrated === true || curve?.status === 3;
  const progressBps = graduated || readyToMigrate
    ? 10000
    : (progressQ.data?.progressBps ?? launch.progressBps);
  const progressPending =
    progressBps == null && (progressQ.isPending || curveQ.isPending);
  const curvePending = !curve && curveQ.isPending;
  const pool = launch.canonicalPool ?? curve?.canonicalPool ?? progressQ.data?.canonicalPool;
  const poolAddress =
    pool && pool !== '0x0000000000000000000000000000000000000000' ? pool : null;
  const poolStats =
    poolQ.data &&
    poolQ.data.baseToken.toLowerCase() === launch.tokenAddress.toLowerCase() &&
    poolQ.data.quoteToken.toLowerCase() === AUTO_ROUTE.wrappedNative.toLowerCase()
      ? poolQ.data
      : null;
  const priceE18 = graduated
    ? sqrtPriceToQuotePerBase(poolStats?.sqrtPrice, launch.decimals)
    : curve && curve.quoteToken.toLowerCase() === AUTO_ROUTE.wrappedNative.toLowerCase()
      ? sqrtPriceToQuotePerBase(curve.sqrtPrice, launch.decimals)
      : null;
  const pricePending = graduated
    ? !!poolAddress && poolQ.isPending && !poolQ.data
    : curvePending;
  const effectiveStatus = graduated
    ? 'MIGRATED'
    : readyToMigrate
      ? 'MIGRATION_READY'
      : launch.status;

  return (
    <section className="section token-page">
      <button type="button" className="back-link" onClick={() => navigate({ page: 'discover' })}>
        ← All launches
      </button>

      <header className="token-header">
        <TokenAvatar launch={launch} size={72} />
        <div className="token-header-text">
          <h1>{launch.name ?? 'Unnamed token'}</h1>
          <p className="muted">
            {launch.symbol ? `$${launch.symbol} · ` : ''}
            <span className="mono">{shortAddress(launch.tokenAddress)}</span>
          </p>
          <div className="badge-row">
            <StatusBadge status={effectiveStatus} quarantined={launch.quarantined} />
            <span className="badge badge-muted">Config #{launch.configId || '—'}</span>
            <span className="badge badge-muted">Ammora V{launch.protocolVersion || '?'}</span>
          </div>
        </div>
      </header>

      {launch.quarantined ? (
        <div className="alert alert-danger" role="alert">
          <strong>Quarantined Config #6.</strong> Ammora's graduation-readiness notice says this
          policy can sell all base inventory and fail migration, leaving the curve stuck.
          Bandit Tavern blocks trading against it.
        </div>
      ) : null}
      {launch.blacklisted ? (
        <div className="alert alert-danger" role="alert">
          This launch is flagged in discovery data.
        </div>
      ) : null}

      {launch.description ? <p className="token-desc">{launch.description}</p> : null}

      <div className="token-layout">
        <div className="token-main">
          <PriceChart
            curveAddress={launch.curveAddress}
            poolAddress={poolAddress}
            decimals={launch.decimals}
            symbol={launch.symbol}
            spotPriceE18={priceE18}
          >
            <TradeHeader
              priceE18={priceE18}
              symbol={launch.symbol}
              decimals={launch.decimals}
              graduated={graduated}
              curve={curve ?? null}
              poolStats={poolStats}
              totalSupply={supplyQ.data ?? null}
              volume24hE18={volume24hE18}
            />
          </PriceChart>
          <div className="panel">
            <h2>Bonding curve</h2>
            <ProgressBar
              bps={progressBps}
              pending={progressPending}
              labelText={
                graduated
                  ? '100% — graduated 🎓'
                  : readyToMigrate
                    ? '100% — ready to graduate'
                    : undefined
              }
              detail={
                !graduated && !readyToMigrate && curve && curve.migrationQuoteThreshold > 0n
                  ? `${formatUnitsTrim(
                      curve.migrationQuoteThreshold > curve.quoteReserve
                        ? curve.migrationQuoteThreshold - curve.quoteReserve
                        : 0n,
                      18,
                      6,
                    )} WETH to graduate`
                  : undefined
              }
            />
            {progressQ.isError && !progressQ.data && progressBps == null && !launch.quarantined ? (
              <p className="muted small">On-chain progress read failed (RPC). Retry in a moment.</p>
            ) : null}
            {/* Price/stats row: ALWAYS rendered once the launch loads —
                live, ready, graduated, loading, or read-failed. Values
                come from the curve (live) or the ARL pool (graduated);
                anything unreadable is labeled, never hidden or guessed. */}
            {/* Price + quote raised now live in TradeHeader inside the
                chart panel above; this row keeps only the curve-panel
                facts (tokens on curve, progress). */}
            <dl className="stats-row" aria-label="Bonding curve statistics">
              <div>
                <dt>Tokens on curve</dt>
                <dd>
                  {graduated
                    ? 'Migrated to pool'
                    : curve
                      ? `${formatUnitsTrim(curve.baseReserve, launch.decimals ?? 18, 2)} ${launch.symbol ?? ''}`
                      : curvePending
                        ? '…'
                        : '—'}
                </dd>
              </div>
              <div>
                <dt>Progress</dt>
                <dd>
                  {graduated
                    ? '100% — graduated 🎓'
                    : readyToMigrate
                      ? '100% — ready'
                      : progressBps != null
                        ? bpsToPct(progressBps, 1)
                        : progressPending
                          ? '…'
                          : '—'}
                </dd>
              </div>
            </dl>
            {graduated && poolStats ? (
              <p className="muted small">
                Pool reserves: {formatUnitsTrim(poolStats.reserveBase, launch.decimals ?? 18, 2)}{' '}
                {launch.symbol ?? ''} · {formatUnitsTrim(poolStats.reserveQuote)} WETH
                {poolStats.feeBps != null ? ` · pool fee ${bpsToPct(poolStats.feeBps, 2)}` : ''}
              </p>
            ) : null}
            {graduated && !poolStats && !pricePending ? (
              <p className="muted small">
                Pool price couldn't be read from GIWA Sepolia RPC just now — shown as unavailable
                rather than guessed.{' '}
                <button type="button" className="text-btn" onClick={() => poolQ.refetch()}>Retry read</button>
              </p>
            ) : null}
            <dl className="fact-grid">
              <div>
                <dt>Graduation threshold</dt>
                <dd>{curve ? `${formatUnitsTrim(curve.migrationQuoteThreshold)} WETH` : curvePending ? '…' : '—'}</dd>
              </div>
              <div>
                <dt>Curve fee</dt>
                <dd>{curve ? bpsToPct(curve.currentFeeBps, 2) : curvePending ? '…' : '—'}</dd>
              </div>
              <div><dt>Creator</dt><dd className="mono">{shortAddress(launch.creatorAddress)}</dd></div>
              <div>
                <dt>Partner recipient</dt>
                <dd className="mono">{curve ? shortAddress(curve.partnerRecipient) : shortAddress(launch.partnerAddress)}</dd>
              </div>
              <div><dt>Curve</dt><dd className="mono">{shortAddress(launch.curveAddress)}</dd></div>
              <div><dt>Quote token (WETH)</dt><dd className="mono">{curve ? shortAddress(curve.quoteToken) : shortAddress(AUTO_ROUTE.wrappedNative)}</dd></div>
            </dl>
            {curveQ.isError && !curve && launch.protocolVersion === 4 ? (
              <p className="muted small">
                Curve state couldn't be read from GIWA Sepolia RPC just now.{' '}
                <button type="button" className="text-btn" onClick={() => curveQ.refetch()}>Retry read</button>
              </p>
            ) : null}
            {launch.protocolVersion !== 4 ? (
              <p className="muted small">
                This is a V{launch.protocolVersion || '?'} launch. Bandit Tavern's curve panel targets
                the V4 auto-route generation; on-chain data above is still shown honestly.
              </p>
            ) : null}
            <div className="link-row">
              <a href={`${GIWA_EXPLORER_URL}/address/${launch.tokenAddress}`} target="_blank" rel="noreferrer">Token on explorer ↗</a>
              <a href={`${GIWA_EXPLORER_URL}/address/${launch.curveAddress}`} target="_blank" rel="noreferrer">Curve on explorer ↗</a>
              {launch.createdTxHash ? (
                <a href={`${GIWA_EXPLORER_URL}/tx/${launch.createdTxHash}`} target="_blank" rel="noreferrer">Creation tx ↗</a>
              ) : null}
            </div>
          </div>

          {readyToMigrate && !graduated ? (
            <div className="panel panel-gold">
              <h2>Ready to graduate</h2>
              <p className="muted">
                The curve hit its threshold. Migration is a separate permissionless transaction
                that creates the ARL pool.
              </p>
              <MigrateButton launch={launch} />
            </div>
          ) : null}
          {/* Graduated panel lives once, in the trade column (TradePanel).
              A second copy used to render here under the curve panel. */}
        </div>

        <aside className="token-side">
          <TradePanel
            launch={{
              ...launch,
              canonicalPool:
                pool && pool !== '0x0000000000000000000000000000000000000000'
                  ? pool
                  : launch.canonicalPool,
            }}
            graduated={graduated}
          />
        </aside>
      </div>
      <MobileTradeBar graduated={graduated} pool={poolAddress} symbol={launch.symbol} />
    </section>
  );
}

