import { useQuery } from '@tanstack/react-query';
import { isAddress, type Address } from 'viem';
import { useCurveState, useLaunch } from '../hooks/useLaunches';
import { fetchMigrationProgress } from '../data/ammora';
import { AUTO_ROUTE, GIWA_EXPLORER_URL } from '../config/constants';
import { ErrorState, ProgressBar, StatusBadge, TokenAvatar } from '../components/ui';
import { MigrateButton, TradePanel } from '../components/TradePanel';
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
            />
            {progressQ.isError && !progressQ.data && progressBps == null && !launch.quarantined ? (
              <p className="muted small">On-chain progress read failed (RPC). Retry in a moment.</p>
            ) : null}
            <dl className="fact-grid">
              <div>
                <dt>Quote raised</dt>
                <dd>
                  {graduated
                    ? 'Migrated to pool'
                    : curve
                      ? `${formatUnitsTrim(curve.quoteReserve)} WETH`
                      : curvePending
                        ? '…'
                        : '—'}
                </dd>
              </div>
              <div>
                <dt>Graduation threshold</dt>
                <dd>{curve ? `${formatUnitsTrim(curve.migrationQuoteThreshold)} WETH` : curvePending ? '…' : '—'}</dd>
              </div>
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
    </section>
  );
}

