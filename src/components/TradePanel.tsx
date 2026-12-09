import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccount, useBalance } from 'wagmi';
import { parseUnits, type Address } from 'viem';
import {
  buildApproveTx,
  buildWrapTx,
  fetchAllowance,
  fetchQuote,
  planMigrate,
  planTrade,
  type LaunchSummary,
} from '../data/ammora';
import { AUTO_ROUTE, GIWA_EXPLORER_URL, GIWA_SEPOLIA_CHAIN_ID } from '../config/constants';
import { TxStatus } from './TxStatus';
import { WalletButton } from './Wallet';
import { GetEthPrompt } from './GetEth';
import { useTxFlow, type TxStep } from '../hooks/useTxFlow';
import { bpsToPct, formatUnitsTrim, shortAddress } from '../lib/format';

/** Permissionless graduation migration, user-signed. */
export function MigrateButton({ launch }: { launch: LaunchSummary }) {
  const { isConnected, chainId } = useAccount();
  const flow = useTxFlow();
  const queryClient = useQueryClient();
  const wrongChain = isConnected && chainId !== GIWA_SEPOLIA_CHAIN_ID;
  return (
    <div>
      {!isConnected ? (
        <WalletButton />
      ) : (
        <button
          type="button"
          className="btn btn-gold btn-block btn-lg"
          disabled={flow.busy || wrongChain}
          onClick={async () => {
            const receipts = await flow.run([
              { label: 'Migrate to ARL pool', build: () => planMigrate(launch) },
            ]);
            if (receipts) {
              queryClient.invalidateQueries({ queryKey: ['launch', launch.tokenAddress] });
              queryClient.invalidateQueries({ queryKey: ['curve-state', launch.curveAddress] });
              queryClient.invalidateQueries({ queryKey: ['migration-progress', launch.curveAddress] });
            }
          }}
        >
          {wrongChain ? 'Switch to GIWA Sepolia to migrate' : flow.busy ? 'Migrating…' : 'Migrate — graduate this token'}
        </button>
      )}
      <p className="muted small">Anyone can call migration once the threshold is hit. You pay only testnet gas.</p>
      <TxStatus state={flow.state} />
    </div>
  );
}

/**
 * Mobile sticky action bar (hidden ≥860px by CSS, desktop unchanged).
 * Previously rendered in App.tsx with a blind scrollIntoView('#trade'):
 * when the panel was already on screen (Beny's graduated $TAVERN
 * screenshot) the tap visibly did nothing. Now the bar knows the token
 * state, hides itself while the trade panel is in view, and tapping
 * smooth-scrolls + flashes a gold highlight ring on the panel so the
 * tap always has visible effect. Graduated with a known pool links
 * straight to the pool on the explorer — the honest next action.
 */
export function MobileTradeBar({
  graduated,
  pool,
  symbol,
}: {
  graduated: boolean;
  pool: string | null;
  symbol: string | null;
}) {
  const [panelInView, setPanelInView] = useState(false);

  useEffect(() => {
    const panel = document.getElementById('trade');
    if (!panel || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => setPanelInView(entries.some((e) => e.isIntersecting)),
      // Panel counts as "in view" only in the usable middle of the
      // viewport — not while it is still tucked under the sticky bars.
      { rootMargin: '-72px 0px -160px 0px', threshold: 0.15 },
    );
    io.observe(panel);
    return () => io.disconnect();
  }, [graduated]);

  function goToPanel() {
    const panel = document.getElementById('trade');
    if (!panel) return;
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    panel.classList.remove('trade-highlight');
    // Restart the highlight animation even on repeat taps.
    void panel.offsetWidth;
    panel.classList.add('trade-highlight');
    window.setTimeout(() => panel.classList.remove('trade-highlight'), 1900);
  }

  const poolKnown = graduated && pool && pool !== '0x0000000000000000000000000000000000000000';
  return (
    <div
      className={panelInView ? 'sticky-trade-bar is-hidden' : 'sticky-trade-bar'}
      aria-hidden={panelInView}
    >
      <span className="muted small">
        {graduated
          ? 'Graduated 🎓 · trading now happens on the pool'
          : 'Live on GIWA Sepolia · you sign every transaction'}
      </span>
      {poolKnown ? (
        <a
          className="btn btn-gold"
          href={`${GIWA_EXPLORER_URL}/address/${pool}`}
          target="_blank"
          rel="noreferrer"
          tabIndex={panelInView ? -1 : undefined}
        >
          View pool ↗
        </a>
      ) : (
        <button
          type="button"
          className="btn btn-gold"
          onClick={goToPanel}
          tabIndex={panelInView ? -1 : undefined}
        >
          {graduated ? 'Pool' : `Trade${symbol ? ` ${symbol}` : ''}`}
        </button>
      )}
    </div>
  );
}

export function TradePanel({ launch, graduated }: { launch: LaunchSummary; graduated: boolean }) {
  const { address, isConnected, chainId } = useAccount();
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('');
  const [slippage, setSlippage] = useState(100); // bps
  const [debounced, setDebounced] = useState('');
  const flow = useTxFlow();
  const queryClient = useQueryClient();
  useEffect(() => {
    const t = setTimeout(() => setDebounced(amount), 450);
    return () => clearTimeout(t);
  }, [amount]);

  const inDecimals = side === 'buy' ? 18 : (launch.decimals ?? 18);
  const outDecimals = side === 'buy' ? (launch.decimals ?? 18) : 18;
  const amountValid = useMemo(() => {
    const n = Number(debounced);
    return debounced.trim() !== '' && Number.isFinite(n) && n > 0;
  }, [debounced]);

  const quoteQ = useQuery({
    queryKey: ['quote', launch.curveAddress, side, debounced, slippage],
    enabled: amountValid && !launch.quarantined && !graduated && launch.protocolVersion === 4,
    queryFn: () =>
      fetchQuote({
        launch,
        amountIn: debounced,
        amountInDecimals: inDecimals,
        baseForQuote: side === 'sell',
        slippageBps: slippage,
      }),
    staleTime: 5_000,
    retry: 0,
  });

  const { data: ethBalance } = useBalance({
    address,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: { enabled: !!address },
  });
  const { data: wethBalance } = useBalance({
    address,
    token: AUTO_ROUTE.wrappedNative,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: { enabled: !!address },
  });
  const { data: tokenBalance } = useBalance({
    address,
    token: launch.tokenAddress,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: { enabled: !!address },
  });

  const wrongChain = isConnected && chainId !== GIWA_SEPOLIA_CHAIN_ID;
  const amountWei = amountValid ? parseUnits(debounced, inDecimals) : 0n;
  const needsWrap =
    side === 'buy' && amountValid && wethBalance != null && amountWei > wethBalance.value;
  const wrapShortfall = needsWrap && wethBalance ? amountWei - wethBalance.value : 0n;
  const insufficient =
    isConnected &&
    amountValid &&
    ((side === 'buy' && wethBalance != null && amountWei > wethBalance.value && ethBalance != null && wrapShortfall > ethBalance.value) ||
      (side === 'sell' && tokenBalance != null && amountWei > tokenBalance.value));

  async function executeTrade() {
    if (!address || !amountValid) return;
    const steps: TxStep[] = [];
    if (needsWrap) {
      steps.push({ label: `Wrap ${formatUnitsTrim(wrapShortfall, 18, 6)} ETH → WETH`, build: async () => buildWrapTx(wrapShortfall) });
    }
    // Plan once for approval requirement; swap step re-plans fresh at send time.
    const preview = await planTrade({
      launch,
      amountIn: amountWei,
      baseForQuote: side === 'sell',
      slippageBps: slippage,
      recipient: address as Address,
    }).catch(() => null);
    if (preview?.approval) {
      const { token, spender, amount: approveAmount } = preview.approval;
      const allowance = await fetchAllowance({ token, owner: address as Address, spender }).catch(() => 0n);
      if (allowance < approveAmount) {
        steps.push({
          label: `Approve ${side === 'buy' ? 'WETH' : (launch.symbol ?? 'token')} (exact amount)`,
          build: async () => buildApproveTx({ token, spender, amount: approveAmount }),
        });
      }
    }
    steps.push({
      label: side === 'buy' ? `Buy ${launch.symbol ?? 'token'}` : `Sell ${launch.symbol ?? 'token'}`,
      build: async () => {
        const plan = await planTrade({
          launch,
          amountIn: amountWei,
          baseForQuote: side === 'sell',
          slippageBps: slippage,
          recipient: address as Address,
        });
        return plan.transaction;
      },
    });
    const receipts = await flow.run(steps);
    if (receipts) {
      queryClient.invalidateQueries({ queryKey: ['curve-state', launch.curveAddress] });
      queryClient.invalidateQueries({ queryKey: ['migration-progress', launch.curveAddress] });
      queryClient.invalidateQueries({ queryKey: ['launch', launch.tokenAddress] });
      queryClient.invalidateQueries({ queryKey: ['quote', launch.curveAddress] });
    }
  }

  const tradeDisabled =
    flow.busy || !amountValid || launch.quarantined || graduated || launch.protocolVersion !== 4 || insufficient;

  if (graduated) {
    const pool = launch.canonicalPool;
    return (
      <div className="panel trade-panel" id="trade">
        <h2>Graduated 🎓</h2>
        <p className="muted">
          This token hit its threshold and migrated to its ARL pool — the bonding curve is closed,
          so there is nothing left to buy or sell here. Trading now happens on the pool.
        </p>
        {pool ? (
          <a
            className="btn btn-gold btn-block btn-lg"
            href={`${GIWA_EXPLORER_URL}/address/${pool}`}
            target="_blank"
            rel="noreferrer"
          >
            View pool {shortAddress(pool)} on explorer ↗
          </a>
        ) : (
          <a
            className="btn btn-gold btn-block btn-lg"
            href={`${GIWA_EXPLORER_URL}/address/${launch.tokenAddress}`}
            target="_blank"
            rel="noreferrer"
          >
            View token on explorer ↗
          </a>
        )}
        <p className="muted small">Live on GIWA Sepolia testnet — testnet tokens have no real-world value.</p>
      </div>
    );
  }

  return (
    <div className="panel trade-panel" id="trade">
      <div className="trade-tabs" role="tablist" aria-label="Buy or sell">
        {(['buy', 'sell'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={side === s}
            className={side === s ? `trade-tab active ${s}` : 'trade-tab'}
            onClick={() => setSide(s)}
          >
            {s === 'buy' ? 'Buy' : 'Sell'}
          </button>
        ))}
      </div>

      <label className="field">
        <span>{side === 'buy' ? 'You pay (WETH)' : `You sell (${launch.symbol ?? 'token'})`}</span>
        <input
          inputMode="decimal"
          placeholder="0.0"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
          aria-label="Amount"
        />
      </label>
      {side === 'buy' ? (
        <div className="quick-amounts">
          {['0.001', '0.005', '0.01', '0.05'].map((v) => (
            <button key={v} type="button" className="chip" onClick={() => setAmount(v)}>
              {v} WETH
            </button>
          ))}
        </div>
      ) : null}

      {isConnected && !wrongChain ? (
        <dl className="balance-rows">
          <div><dt>ETH (gas)</dt><dd>{ethBalance ? `${Number(ethBalance.formatted).toFixed(5)} ETH` : '…'}</dd></div>
          <div><dt>WETH</dt><dd>{wethBalance ? `${Number(wethBalance.formatted).toFixed(5)} WETH` : '…'}</dd></div>
          <div>
            <dt>{launch.symbol ?? 'Token'}</dt>
            <dd>{tokenBalance ? `${formatUnitsTrim(tokenBalance.value, tokenBalance.decimals, 4)}` : '…'}</dd>
          </div>
        </dl>
      ) : (
        <p className="muted small">
          {wrongChain
            ? 'Switch to GIWA Sepolia to trade.'
            : 'Connect a wallet to trade. Quotes below are live on-chain reads and work without connecting.'}
        </p>
      )}

      {needsWrap && isConnected && !wrongChain && !launch.quarantined ? (
        <div className="alert alert-warn">
          <strong>Wrap included:</strong> buys settle in WETH, not native ETH. This flow first wraps{' '}
          {formatUnitsTrim(wrapShortfall, 18, 6)} ETH → WETH (keep some ETH aside for gas), then
          approves the exact amount, then buys. Every step is checked first and signed by you.
        </div>
      ) : null}
      {insufficient ? (
        <div className="alert alert-danger">
          Insufficient {side === 'buy' ? 'ETH + WETH' : (launch.symbol ?? 'token')} balance for this amount.
        </div>
      ) : null}
      {isConnected && !wrongChain && side === 'buy' && ethBalance != null && wethBalance != null &&
      ethBalance.value + wethBalance.value < 100_000_000_000_000n ? (
        <GetEthPrompt message="Nearly out of GIWA ETH + WETH — grab faucet ETH or bridge Sepolia ETH over." />
      ) : null}

      {!launch.quarantined ? (
        <div className="slippage-row">
          <span className="muted small">Slippage</span>
          {[50, 100, 300].map((bps) => (
            <button
              key={bps}
              type="button"
              className={slippage === bps ? 'chip active' : 'chip'}
              onClick={() => setSlippage(bps)}
            >
              {bpsToPct(bps)}
            </button>
          ))}
        </div>
      ) : null}

      <div className="quote-box" aria-live="polite">
        {launch.quarantined ? (
          <p className="muted">Trading disabled for quarantined Config #6.</p>
        ) : graduated ? (
          <p className="muted">Curve closed — this token graduated to its pool.</p>
        ) : !amountValid ? (
          <p className="muted">Enter an amount for a live quote from the curve.</p>
        ) : quoteQ.isPending || quoteQ.isFetching ? (
          <p className="muted">Quoting on-chain…</p>
        ) : quoteQ.isError ? (
          <p className="error-text">
            Quote failed — the curve may reject this size, or RPC is unreachable.{' '}
            <button type="button" className="text-btn" onClick={() => quoteQ.refetch()}>Retry</button>
          </p>
        ) : quoteQ.data ? (
          <dl className="quote-rows">
            <div>
              <dt>You receive ≈</dt>
              <dd>
                {formatUnitsTrim(quoteQ.data.amountOut, outDecimals, 6)}{' '}
                {side === 'buy' ? (launch.symbol ?? 'tokens') : 'WETH'}
              </dd>
            </div>
            <div>
              <dt>Minimum out ({bpsToPct(slippage)} slippage)</dt>
              <dd>{formatUnitsTrim(quoteQ.data.minimumAmountOut, outDecimals, 6)}</dd>
            </div>
            <div><dt>Curve fee</dt><dd>{formatUnitsTrim(quoteQ.data.fee, inDecimals, 8)}</dd></div>
            <div><dt>Fill</dt><dd>{quoteQ.data.fillKind}</dd></div>
            {quoteQ.data.amountLeft > 0n ? (
              <div>
                <dt>Unused input returned</dt>
                <dd>{formatUnitsTrim(quoteQ.data.amountLeft, inDecimals, 8)}</dd>
              </div>
            ) : null}
            <div><dt>As of block</dt><dd>{quoteQ.data.asOfBlock.toString()}</dd></div>
          </dl>
        ) : null}
      </div>

      {!isConnected ? (
        <WalletButton />
      ) : (
        <button
          type="button"
          className="btn btn-gold btn-block btn-lg"
          disabled={tradeDisabled || wrongChain}
          onClick={executeTrade}
        >
          {wrongChain
            ? 'Switch to GIWA Sepolia'
            : flow.busy
              ? 'Working…'
              : launch.quarantined
                ? 'Blocked — quarantined Config #6'
                : graduated
                  ? 'Graduated — curve closed'
                  : side === 'buy'
                    ? `Buy ${launch.symbol ?? 'token'}`
                    : `Sell ${launch.symbol ?? 'token'}`}
        </button>
      )}
      <p className="muted small">
        Every transaction is checked before you sign it. Approvals are exact-amount only, and your
        minimum-out is enforced on-chain.
      </p>
      <TxStatus state={flow.state} />
    </div>
  );
}
