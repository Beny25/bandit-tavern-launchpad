import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccount, useBalance } from 'wagmi';
import { AUTO_ROUTE, GIWA_SEPOLIA_CHAIN_ID } from '../config/constants';
import { useCreatorLaunches, useHoldings, type Holding } from '../hooks/useLaunches';
import { fetchClaimableFees, fetchCurveState, planClaimFees, type LaunchSummary } from '../data/ammora';
import { EmptyState, ErrorState, StatusBadge, TestnetBadge, TokenAvatar } from '../components/ui';
import { TxStatus } from '../components/TxStatus';
import { useTxFlow } from '../hooks/useTxFlow';
import { navigate } from '../components/Shell';
import { WalletButton } from '../components/Wallet';
import { GetEthPrompt } from '../components/GetEth';
import { formatUnitsTrim, shortAddress } from '../lib/format';
import { loadCachedClaimable, saveCachedClaimable } from '../lib/launchStateCache';

export default function Portfolio() {
  const { address, isConnected, chainId } = useAccount();
  const launchesQ = useCreatorLaunches(isConnected ? address : undefined);
  const holdingsQ = useHoldings(isConnected ? address : undefined);
  const { data: ethBalance } = useBalance({
    address, chainId: GIWA_SEPOLIA_CHAIN_ID, query: { enabled: !!address },
  });
  const { data: wethBalance } = useBalance({
    address, token: AUTO_ROUTE.wrappedNative, chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: { enabled: !!address },
  });
  const wrongChain = isConnected && chainId !== GIWA_SEPOLIA_CHAIN_ID;

  if (!isConnected) {
    return (
      <section className="section narrow">
        <div className="section-head">
          <TestnetBadge />
          <h1 className="page-title">Portfolio & claims</h1>
        </div>
        <EmptyState
          title="Connect your wallet"
          body="Your launches, balances and claimable creator/partner fees live here. Claims are signed by your wallet."
          action={<WalletButton />}
        />
      </section>
    );
  }

  const launches = launchesQ.data ?? [];
  return (
    <section className="section">
      <div className="section-head">
        <TestnetBadge />
        <h1 className="page-title">Portfolio & claims</h1>
        <p className="muted mono">{address}</p>
        {wrongChain ? (
          <p className="alert alert-warn">You're on chain {chainId}. Switch to GIWA Sepolia (91342) for balances and claims.</p>
        ) : (
          <dl className="hero-stats">
            <div><dt>ETH (gas)</dt><dd>{ethBalance ? Number(ethBalance.formatted).toFixed(5) : '…'}</dd></div>
            <div><dt>WETH</dt><dd>{wethBalance ? Number(wethBalance.formatted).toFixed(5) : '…'}</dd></div>
            <div><dt>Your launches</dt><dd>{launchesQ.isSuccess ? launches.length : '…'}</dd></div>
            <div><dt>Holdings</dt><dd>{holdingsQ.isPending ? '…' : holdingsQ.holdings.length}</dd></div>
          </dl>
        )}
      </div>
      {!wrongChain && ethBalance != null && ethBalance.value < 100_000_000_000_000n ? (
        <GetEthPrompt message="Your GIWA ETH balance is nearly empty — top up from a faucet or bridge Sepolia ETH over." />
      ) : null}

      <h2 className="subsection-title">Your holdings</h2>
      {holdingsQ.isPending ? (
        <div className="holdings-list" aria-busy="true" aria-label="Checking your token balances">
          {[0, 1].map((i) => (
            <div key={i} className="panel holding-row holding-skeleton">
              <span className="skeleton skeleton-avatar" />
              <span className="skeleton skeleton-line" />
              <span className="skeleton skeleton-line skeleton-line-short" />
            </div>
          ))}
        </div>
      ) : holdingsQ.isError ? (
        <ErrorState
          title="Couldn't check your holdings"
          body="Balance reads didn't respond. Your tokens are safe on-chain — retry in a moment."
          onRetry={() => holdingsQ.refetch()}
        />
      ) : holdingsQ.holdings.length === 0 ? (
        <EmptyState
          title="No holdings found"
          body={`Checked ${holdingsQ.checkedCount} Ammora launch tokens${holdingsQ.explorerOk ? ' found in this wallet via the explorer' : ' (featured $TAVERN, your launches, recent launches)'} — this wallet holds none of them yet. Buy on a token page and it will show up here.`}
          action={
            <button type="button" className="btn btn-gold" onClick={() => navigate({ page: 'discover' })}>
              Discover tokens
            </button>
          }
        />
      ) : (
        <>
          <div className="holdings-list">
            {holdingsQ.holdings.map((h) => (
              <HoldingRow key={h.launch.tokenAddress} holding={h} />
            ))}
          </div>
          <p className="muted small holdings-note">
            {holdingsQ.explorerStale
              ? 'Explorer lookup failed this refresh — showing your last known holdings; balances are still verified on-chain.'
              : holdingsQ.explorerOk
                ? `Found via the GIWA explorer's token balances for this wallet, filtered to Ammora launch tokens (WETH is shown above); balances verified on-chain. Checked ${holdingsQ.checkedCount} tokens.`
                : `Checked ${holdingsQ.checkedCount} tokens: featured $TAVERN, your launches and recent launches loaded from chain. Explorer lookup unavailable right now, so older holdings may not appear yet.`}
            {holdingsQ.isRefreshing ? ' Refreshing…' : ''} Tap a holding to trade it.
          </p>
        </>
      )}

      <h2 className="subsection-title">Your launches</h2>
      {launchesQ.isPending ? (
        <p className="muted" aria-busy="true">Loading your launches from chain logs + this browser…</p>
      ) : launchesQ.isError ? (
        <ErrorState
          title="Couldn't load your launches"
          body="Chain log scan didn't respond. Locally saved launches will still merge in once it recovers."
          onRetry={() => launchesQ.refetch()}
        />
      ) : launches.length === 0 ? (
        <EmptyState
          title="No launches yet"
          body="This wallet hasn't created a token found in recent chain logs or saved in this browser. Create your first launch."
          action={
            <button type="button" className="btn btn-gold" onClick={() => navigate({ page: 'create' })}>
              Create a token
            </button>
          }
        />
      ) : (
        <div className="portfolio-list">
          {launches.map((l) => (
            <PortfolioLaunch key={l.id} launch={l} beneficiary={address!} />
          ))}
        </div>
      )}
    </section>
  );
}

function PortfolioLaunch({ launch: l, beneficiary }: { launch: LaunchSummary; beneficiary: `0x${string}` }) {
  const flow = useTxFlow();
  const queryClient = useQueryClient();
  async function claim(feeToken: `0x${string}`, label: string) {
    if (!claimQ.data) return;
    const receipts = await flow.run([
      {
        label: `Claim ${label} fees`,
        build: () => planClaimFees({ feeVault: claimQ.data!.curve.feeVault, feeToken, beneficiary }),
      },
    ]);
    if (receipts) queryClient.invalidateQueries({ queryKey: ['claimable', l.curveAddress, beneficiary] });
  }
  const cachedClaimable = loadCachedClaimable(l.curveAddress, beneficiary);
  const claimQ = useQuery({
    queryKey: ['claimable', l.curveAddress, beneficiary],
    enabled: l.protocolVersion === 4 && !l.quarantined,
    queryFn: async () => {
      const curve = await fetchCurveState(l.curveAddress);
      const fees = await fetchClaimableFees({
        feeVault: curve.feeVault,
        beneficiary,
        feeTokens: [curve.quoteToken, l.tokenAddress],
      });
      saveCachedClaimable(l.curveAddress, beneficiary, { curve, fees });
      return { curve, fees };
    },
    // Last-known-good claimable shows immediately and survives a failed
    // refresh (marked stale below) instead of collapsing to an error.
    initialData: cachedClaimable
      ? { curve: cachedClaimable.curve, fees: cachedClaimable.fees }
      : undefined,
    initialDataUpdatedAt: cachedClaimable?.savedAt,
    staleTime: 30_000,
    retry: 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
  });
  const claimableStale = claimQ.isRefetchError && claimQ.data != null;

  return (
    <article className="panel portfolio-card">
      <div className="launch-card-top">
        <TokenAvatar launch={l} size={48} />
        <div className="launch-card-title">
          <h3>{l.name ?? 'Unnamed token'}</h3>
          <p className="muted">{l.symbol ? `$${l.symbol}` : shortAddress(l.tokenAddress)} · Config #{l.configId || '—'} · <span className="mono">{shortAddress(l.tokenAddress)}</span></p>
        </div>
        <StatusBadge status={l.status} quarantined={l.quarantined} />
      </div>

      {l.quarantined ? (
        <p className="quarantine-note">Quarantined Config #6 — claims/trading blocked in Bandit Tavern.</p>
      ) : claimQ.isPending ? (
        <p className="muted small" aria-busy="true">Reading claimable fees from the FeeVault…</p>
      ) : claimQ.isError ? (
        <p className="muted small">
          Claimable-fee read failed (RPC or curve shape).{' '}
          <button type="button" className="text-btn" onClick={() => claimQ.refetch()}>Retry</button>
        </p>
      ) : claimQ.data ? (
        <dl className="fact-grid">
          <div>
            <dt>Claimable WETH fees</dt>
            <dd>{formatUnitsTrim(claimQ.data.fees[0]?.amount ?? 0n)} WETH</dd>
          </div>
          <div>
            <dt>Claimable {l.symbol ?? 'token'} fees</dt>
            <dd>{formatUnitsTrim(claimQ.data.fees[1]?.amount ?? 0n, l.decimals ?? 18, 4)}</dd>
          </div>
          <div><dt>FeeVault</dt><dd className="mono">{shortAddress(claimQ.data.curve.feeVault)}</dd></div>
        </dl>
      ) : null}
      {claimableStale ? (
        <p className="muted small">
          Showing last known claimable fees — the RPC refresh failed.{' '}
          <button type="button" className="text-btn" onClick={() => claimQ.refetch()}>Retry</button>
        </p>
      ) : null}
      {l.statusStale ? (
        <p className="muted small">Status from the last successful read — RPC refresh is lagging.</p>
      ) : null}

      <div className="link-row">
        <button type="button" className="btn btn-outline" onClick={() => navigate({ page: 'token', token: l.tokenAddress })}>
          View token
        </button>
      </div>
      {claimQ.data && !l.quarantined ? (
        <div className="claim-row">
          <button
            type="button"
            className="btn btn-gold"
            disabled={flow.busy || (claimQ.data.fees[0]?.amount ?? 0n) === 0n}
            onClick={() => claim(claimQ.data!.curve.quoteToken, 'WETH')}
          >
            Claim WETH fees
          </button>
          <button
            type="button"
            className="btn btn-outline-gold"
            disabled={flow.busy || (claimQ.data.fees[1]?.amount ?? 0n) === 0n}
            onClick={() => claim(l.tokenAddress, l.symbol ?? 'token')}
          >
            Claim {l.symbol ?? 'token'} fees
          </button>
        </div>
      ) : null}
      <TxStatus state={flow.state} />
    </article>
  );
}

function HoldingRow({ holding: { launch: l, balance } }: { holding: Holding }) {
  return (
    <button
      type="button"
      className="panel holding-row"
      onClick={() => navigate({ page: 'token', token: l.tokenAddress })}
      aria-label={`Trade ${l.name ?? l.symbol ?? 'token'}`}
    >
      <TokenAvatar launch={l} size={32} />
      <span className="holding-main">
        <span className="holding-name">{l.name ?? 'Unnamed token'}</span>
        <span className="muted small holding-sub">
          {l.symbol ? `$${l.symbol}` : shortAddress(l.tokenAddress)} · #{l.configId || '—'} ·{' '}
          <span className="mono">{shortAddress(l.tokenAddress)}</span>
        </span>
      </span>
      <span className="holding-balance">
        {formatUnitsTrim(balance, l.decimals ?? 9, 4)}
        {l.symbol ? <span className="muted small"> {l.symbol}</span> : null}
      </span>
      <StatusBadge status={l.status} quarantined={l.quarantined} />
      <span className="holding-chevron" aria-hidden="true">›</span>
    </button>
  );
}
