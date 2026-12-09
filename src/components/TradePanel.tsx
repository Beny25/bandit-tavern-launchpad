import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccount, useBalance } from 'wagmi';
import { formatUnits, parseUnits, type Address, type Hex, type TransactionReceipt } from 'viem';
import {
  buildApproveTx,
  buildWrapTx,
  fetchAllowance,
  fetchPoolQuote,
  fetchQuote,
  planMigrate,
  planPoolTrade,
  planTrade,
  type LaunchSummary,
} from '../data/ammora';
import { AUTO_ROUTE, GIWA_EXPLORER_URL, GIWA_SEPOLIA_CHAIN_ID } from '../config/constants';
import { TxStatus } from './TxStatus';
import { WalletButton } from './Wallet';
import { GetEthPrompt } from './GetEth';
import { openGetEth } from '../lib/getEth';
import { useTxFlow, type TxStep } from '../hooks/useTxFlow';
import { useSuccessAutoDismiss } from '../hooks/useSuccessAutoDismiss';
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
 * tap always has visible effect. Graduated tokens trade in-app on the
 * ARL pool panel below, so the bar scrolls there too ("Trade $SYM") —
 * no duplicate "View pool" explorer button (Beny feedback 9 Dec).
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

  void pool;
  return (
    <div
      className={panelInView ? 'sticky-trade-bar is-hidden' : 'sticky-trade-bar'}
      aria-hidden={panelInView}
    >
      <span className="muted small">
        {graduated
          ? 'Graduated 🎓 · trade on the ARL pool'
          : 'Live on GIWA Sepolia · you sign every transaction'}
      </span>
      <button
        type="button"
        className="btn btn-gold"
        onClick={goToPanel}
        tabIndex={panelInView ? -1 : undefined}
      >
        {`Trade${symbol ? ` $${symbol}` : ''}`}
      </button>
    </div>
  );
}


type TradeIntent = {
  side: 'buy' | 'sell';
  amount: string;
  slippage: number;
  ts: number;
};

const TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** Amount of `token` transferred TO `recipient` in a receipt, if readable. */
function receivedFromReceipt(
  receipt: TransactionReceipt,
  token: Address,
  recipient: Address,
): bigint | null {
  let total = 0n;
  let found = false;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== token.toLowerCase()) continue;
    if (log.topics[0] !== TRANSFER_TOPIC) continue;
    const to = log.topics[2];
    if (!to || `0x${to.slice(26)}`.toLowerCase() !== recipient.toLowerCase()) continue;
    total += BigInt(log.data);
    found = true;
  }
  return found ? total : null;
}

export function TradePanel({ launch, graduated }: { launch: LaunchSummary; graduated: boolean }) {
  const { address, isConnected, chainId } = useAccount();
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('');
  const [slippage, setSlippage] = useState(100); // bps
  const [debounced, setDebounced] = useState('');
  const flow = useTxFlow();
  const queryClient = useQueryClient();
  // Success overlay is driven by a snapshot taken from the final
  // receipt, NOT by flow phase — panel refetches/resets must never make
  // the "purchase successful" animation vanish (Beny, 9 Dec 2026).
  const [successInfo, setSuccessInfo] = useState<{
    side: 'buy' | 'sell';
    hash: Hex;
    received: bigint | null;
    receivedSymbol: string;
    receivedDecimals: number;
  } | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(amount), 450);
    return () => clearTimeout(t);
  }, [amount]);
  // Success overlay auto-dismisses after 15s untouched; hover/touch/
  // focus pauses it so it never closes while being read (Beny, 9 Dec).
  const successDismissHandlers = useSuccessAutoDismiss(successInfo, () => setSuccessInfo(null));
  // Interrupted multi-step trade (approve landed, swap never sent —
  // mobile wallet round-trip / tab reload). Intent is persisted before
  // the flow starts and cleared on success; on mount we offer to finish.
  const [resumeIntent, setResumeIntent] = useState<TradeIntent | null>(null);

  const pool = launch.canonicalPool;
  const poolKnown = !!pool && pool !== '0x0000000000000000000000000000000000000000';
  const poolTrade = graduated && poolKnown && !launch.quarantined;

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

  const poolQuoteQ = useQuery({
    queryKey: ['pool-quote', pool, side, debounced, slippage],
    enabled: amountValid && poolTrade,
    queryFn: () =>
      fetchPoolQuote({
        launch,
        amountIn: debounced,
        amountInDecimals: inDecimals,
        baseForQuote: side === 'sell',
        slippageBps: slippage,
      }),
    staleTime: 5_000,
    retry: 0,
  });

  const balanceQuery = { enabled: !!address, staleTime: 0, refetchOnWindowFocus: true } as const;
  const { data: ethBalance, refetch: refetchEth } = useBalance({
    address,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: balanceQuery,
  });
  const { data: wethBalance, refetch: refetchWeth } = useBalance({
    address,
    token: AUTO_ROUTE.wrappedNative,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: balanceQuery,
  });
  const { data: tokenBalance, refetch: refetchToken } = useBalance({
    address,
    token: launch.tokenAddress,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: balanceQuery,
  });

  // Post-trade balance refresh: one refetch right after the receipt is
  // not enough — the public RPC can lag a few seconds behind the block
  // the wallet confirmed in, so the panel kept showing the pre-trade
  // balance and looked frozen (Beny, 9 Dec 2026: sold, balance stayed).
  // Poll every ~2s for up to ~30s until a balance actually moves from
  // the pre-trade snapshot, updating the rows + holdings live.
  const balancePollRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (balancePollRef.current != null) window.clearTimeout(balancePollRef.current);
    },
    [],
  );
  function refreshBalancesUntilChanged(snapshot: {
    eth: bigint | null;
    weth: bigint | null;
    token: bigint | null;
  }) {
    if (balancePollRef.current != null) window.clearTimeout(balancePollRef.current);
    let attempts = 0;
    const tick = async () => {
      attempts += 1;
      const [eth, weth, token] = await Promise.all([
        refetchEth().catch(() => null),
        refetchWeth().catch(() => null),
        refetchToken().catch(() => null),
      ]);
      queryClient.invalidateQueries({ queryKey: ['holdings'] });
      // The TOKEN balance is the one that must move: ETH (gas) and WETH
      // change on the approve step already, so stopping when *any*
      // balance moved ended the poll on the first tick while the token
      // read still lagged — GMIG showed 0 after a confirmed buy
      // (Beny, 9 Dec 2026). Only fall back to any-balance when the
      // token snapshot is unknown.
      const tokenChanged =
        snapshot.token != null && token?.data != null && token.data.value !== snapshot.token;
      const anyChanged =
        (snapshot.eth != null && eth?.data != null && eth.data.value !== snapshot.eth) ||
        (snapshot.weth != null && weth?.data != null && weth.data.value !== snapshot.weth) ||
        tokenChanged;
      const changed = snapshot.token != null ? tokenChanged : anyChanged;
      if (changed || attempts >= 15) {
        balancePollRef.current = null;
        return;
      }
      balancePollRef.current = window.setTimeout(() => void tick(), 2_000);
    };
    void tick();
  }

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

  const intentKey = address
    ? `bt-trade-intent:${launch.tokenAddress.toLowerCase()}:${address.toLowerCase()}`
    : null;

  // On mount / wallet connect: if a previous multi-step trade was
  // interrupted after approval (intent persisted, never cleared), offer
  // to finish it instead of silently resetting to trade start.
  useEffect(() => {
    if (!intentKey || !address) return;
    try {
      const raw = localStorage.getItem(intentKey);
      if (raw) {
        const intent = JSON.parse(raw) as TradeIntent;
        if (Date.now() - intent.ts <= 30 * 60 * 1000) {
          setResumeIntent(intent);
          return;
        }
        localStorage.removeItem(intentKey);
      }
    } catch {
      /* storage unavailable — fall through to allowance probe */
    }
    // No stored intent (e.g. interrupted on an older build): an exact
    // approval that is still sitting unused means the swap step never
    // ran — approvals here are exact-amount and consumed by the trade.
    // Offer to finish that buy/sell for the approved amount.
    if (!address || launch.quarantined) return;
    const spender = (poolTrade ? pool : launch.curveAddress) as Address | null;
    if (!spender) return;
    let cancelled = false;
    (async () => {
      const wethAllowance = await fetchAllowance({
        token: AUTO_ROUTE.wrappedNative,
        owner: address as Address,
        spender,
      }).catch(() => 0n);
      if (cancelled) return;
      if (wethAllowance > 0n) {
        setResumeIntent((prev) =>
          prev ?? { side: 'buy', amount: formatUnits(wethAllowance, 18), slippage: 100, ts: Date.now() },
        );
        return;
      }
      const tokenAllowance = await fetchAllowance({
        token: launch.tokenAddress,
        owner: address as Address,
        spender,
      }).catch(() => 0n);
      if (cancelled || tokenAllowance <= 0n) return;
      setResumeIntent((prev) =>
        prev ??
        {
          side: 'sell',
          amount: formatUnits(tokenAllowance, launch.decimals ?? 18),
          slippage: 100,
          ts: Date.now(),
        },
      );
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intentKey, poolTrade]);

  async function executeTrade(override?: TradeIntent) {
    if (!address) return;
    const tradeSide = override?.side ?? side;
    const tradeAmount = override?.amount ?? debounced;
    const tradeSlippage = override?.slippage ?? slippage;
    const tradeInDecimals = tradeSide === 'buy' ? 18 : (launch.decimals ?? 18);
    const tradeAmountWei = parseUnits(tradeAmount, tradeInDecimals);
    if (tradeAmountWei <= 0n) return;
    setResumeIntent(null);
    // Persist intent BEFORE the first wallet prompt so an interrupted
    // flow (tab reload returning from the wallet app) can be resumed.
    if (intentKey) {
      try {
        localStorage.setItem(
          intentKey,
          JSON.stringify({ side: tradeSide, amount: tradeAmount, slippage: tradeSlippage, ts: Date.now() }),
        );
      } catch { /* ignore */ }
    }
    const steps: TxStep[] = [];
    // Fresh balances decide wrap need (stale rows caused wrong steps).
    const [freshEth, freshWeth, freshToken] = await Promise.all([
      refetchEth(),
      refetchWeth(),
      refetchToken(),
    ]);
    // Pre-trade snapshot: post-receipt polling runs until a balance
    // moves from these values (RPC lag made rows look frozen).
    const balanceSnapshot = {
      eth: freshEth.data?.value ?? ethBalance?.value ?? null,
      weth: freshWeth.data?.value ?? wethBalance?.value ?? null,
      token: freshToken.data?.value ?? tokenBalance?.value ?? null,
    };
    const wethNow = freshWeth.data?.value ?? wethBalance?.value ?? 0n;
    if (tradeSide === 'buy' && tradeAmountWei > wethNow) {
      const shortfall = tradeAmountWei - wethNow;
      steps.push({ label: `Wrap ${formatUnitsTrim(shortfall, 18, 6)} ETH → WETH`, build: async () => buildWrapTx(shortfall) });
    }
    // Plan once for approval requirement; swap step re-plans fresh at send time.
    const planFn = poolTrade ? planPoolTrade : planTrade;
    const preview = await planFn({
      launch,
      amountIn: tradeAmountWei,
      baseForQuote: tradeSide === 'sell',
      slippageBps: tradeSlippage,
      recipient: address as Address,
    }).catch(() => null);
    if (preview?.approval) {
      const { token, spender, amount: approveAmount } = preview.approval;
      const allowance = await fetchAllowance({ token, owner: address as Address, spender }).catch(() => 0n);
      if (allowance < approveAmount) {
        steps.push({
          label: `Approve ${tradeSide === 'buy' ? 'WETH' : (launch.symbol ?? 'token')} (exact amount)`,
          build: async () => buildApproveTx({ token, spender, amount: approveAmount }),
        });
      }
    }
    steps.push({
      label: tradeSide === 'buy' ? `Buy ${launch.symbol ?? 'token'}` : `Sell ${launch.symbol ?? 'token'}`,
      build: async () => {
        const plan = await planFn({
          launch,
          amountIn: tradeAmountWei,
          baseForQuote: tradeSide === 'sell',
          slippageBps: tradeSlippage,
          recipient: address as Address,
        });
        return plan.transaction;
      },
    });
    // Number the steps so the wallet prompts are expected, not a surprise
    // second confirmation the user thinks is a duplicate.
    if (steps.length > 1) {
      steps.forEach((st, i) => {
        st.label = `Step ${i + 1} of ${steps.length}: ${st.label}`;
      });
    }
    let receipts: TransactionReceipt[] | null = null;
    try {
      receipts = await flow.run(steps);
      if (receipts) {
        if (intentKey) {
          try { localStorage.removeItem(intentKey); } catch { /* ignore */ }
        }
        const finalReceipt = receipts[receipts.length - 1];
        const outToken = (tradeSide === 'buy' ? launch.tokenAddress : AUTO_ROUTE.wrappedNative) as Address;
        setSuccessInfo({
          side: tradeSide,
          hash: finalReceipt.transactionHash,
          received: receivedFromReceipt(finalReceipt, outToken, address as Address),
          receivedSymbol: tradeSide === 'buy' ? (launch.symbol ?? 'tokens') : 'WETH',
          receivedDecimals: tradeSide === 'buy' ? (launch.decimals ?? 18) : 18,
        });
        queryClient.invalidateQueries({ queryKey: ['curve-state', launch.curveAddress] });
        queryClient.invalidateQueries({ queryKey: ['migration-progress', launch.curveAddress] });
        queryClient.invalidateQueries({ queryKey: ['launch', launch.tokenAddress] });
        queryClient.invalidateQueries({ queryKey: ['quote', launch.curveAddress] });
        queryClient.invalidateQueries({ queryKey: ['pool-quote', pool] });
        queryClient.invalidateQueries({ queryKey: ['pool-stats', pool] });
        queryClient.invalidateQueries({ queryKey: ['holdings'] });
      }
    } finally {
      // Balances must reflect reality after ANY outcome (success, partial
      // approval, failure) without a manual refresh. On a landed trade,
      // poll until the RPC shows the move (see refreshBalancesUntilChanged).
      if (receipts) {
        refreshBalancesUntilChanged(balanceSnapshot);
      } else {
        void refetchEth();
        void refetchWeth();
        void refetchToken();
      }
    }
  }

  const tradeDisabled =
    flow.busy ||
    !amountValid ||
    launch.quarantined ||
    insufficient ||
    (graduated ? !poolTrade : launch.protocolVersion !== 4);

  if (graduated && !poolTrade) {
    return (
      <div className="panel trade-panel" id="trade">
        <h2>Graduated 🎓</h2>
        <p className="muted">
          This token hit its threshold and migrated to its ARL pool — the bonding curve is closed.
          {launch.quarantined
            ? ' Trading is disabled here for quarantined Config #6.'
            : ' The pool address is still loading from chain.'}
        </p>
        <a
          className="btn btn-gold btn-block btn-lg"
          href={`${GIWA_EXPLORER_URL}/address/${poolKnown ? pool : launch.tokenAddress}`}
          target="_blank"
          rel="noreferrer"
        >
          View {poolKnown ? `pool ${shortAddress(pool as string)}` : 'token'} on explorer ↗
        </a>
        <p className="muted small">Live on GIWA Sepolia testnet — testnet tokens have no real-world value.</p>
      </div>
    );
  }

  const activeQuoteQ = poolTrade ? poolQuoteQ : quoteQ;

  return (
    <div className="panel trade-panel" id="trade">
      {poolTrade ? (
        <>
          <h2>Graduated 🎓 — trade on the pool</h2>
          <p className="muted small">
            The bonding curve is closed; buys and sells now swap against the ARL pool right here.{' '}
            <a href={`${GIWA_EXPLORER_URL}/address/${pool}`} target="_blank" rel="noreferrer">
              Pool {shortAddress(pool as string)} on explorer ↗
            </a>
          </p>
        </>
      ) : null}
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
        <>
          <div className="quick-amounts">
            {['0.001', '0.005', '0.01', '0.05'].map((v) => (
              <button key={v} type="button" className="chip" onClick={() => setAmount(v)}>
                {v} WETH
              </button>
            ))}
          </div>
          <button
            type="button"
            className="wrap-shortcut"
            onClick={() => openGetEth('wrap')}
          >
            Need WETH? Wrap test ETH →
          </button>
        </>
      ) : isConnected && !wrongChain && tokenBalance != null && tokenBalance.value > 0n ? (
        <div className="quick-amounts" aria-label="Sell a percentage of your balance">
          {[1, 10, 25, 50].map((pct) => (
            <button
              key={pct}
              type="button"
              className="chip"
              onClick={() =>
                setAmount(
                  formatUnits((tokenBalance.value * BigInt(pct)) / 100n, inDecimals),
                )
              }
            >
              {pct}%
            </button>
          ))}
          <button
            type="button"
            className="chip"
            onClick={() => setAmount(formatUnits(tokenBalance.value, inDecimals))}
          >
            Max
          </button>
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
        ) : !amountValid ? (
          <p className="muted">
            Enter an amount for a live quote from the {poolTrade ? 'pool' : 'curve'}.
          </p>
        ) : activeQuoteQ.isPending || activeQuoteQ.isFetching ? (
          <p className="muted">Quoting on-chain…</p>
        ) : activeQuoteQ.isError ? (
          <p className="error-text">
            Quote failed — this size is likely too large for the {poolTrade ? 'pool' : 'curve'}
            {' '}liquidity left (thin testnet pools reject big orders). Try a smaller amount, or{' '}
            <button type="button" className="text-btn" onClick={() => activeQuoteQ.refetch()}>Retry</button>
          </p>
        ) : poolTrade && poolQuoteQ.data ? (
          <dl className="quote-rows">
            <div>
              <dt>You receive ≈</dt>
              <dd>
                {formatUnitsTrim(poolQuoteQ.data.amountOut, outDecimals, 6)}{' '}
                {side === 'buy' ? (launch.symbol ?? 'tokens') : 'WETH'}
              </dd>
            </div>
            <div>
              <dt>Minimum out ({bpsToPct(slippage)} slippage)</dt>
              <dd>{formatUnitsTrim(poolQuoteQ.data.minimumAmountOut, outDecimals, 6)}</dd>
            </div>
            <div>
              <dt>Pool fee</dt>
              <dd>
                {formatUnitsTrim(poolQuoteQ.data.fee, inDecimals, 8)}{' '}
                {side === 'buy' ? 'WETH' : (launch.symbol ?? 'token')}
              </dd>
            </div>
            <div>
              <dt>Price impact</dt>
              <dd>{(Number(poolQuoteQ.data.priceImpactBps) / 100).toFixed(2)}%</dd>
            </div>
          </dl>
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
          onClick={() => void executeTrade()}
        >
          {wrongChain
            ? 'Switch to GIWA Sepolia'
            : flow.busy
              ? 'Working…'
              : launch.quarantined
                ? 'Blocked — quarantined Config #6'
                : side === 'buy'
                  ? `Buy ${launch.symbol ?? 'token'}${poolTrade ? ' on pool' : ''}`
                  : `Sell ${launch.symbol ?? 'token'}${poolTrade ? ' on pool' : ''}`}
        </button>
      )}
      <p className="muted small">
        Every transaction is checked before you sign it. Approvals are exact-amount only, and your
        minimum-out is enforced on-chain.
        {poolTrade ? ' Live on GIWA Sepolia testnet — testnet tokens have no real-world value.' : ''}
      </p>
      {resumeIntent && !flow.busy ? (
        <div className="alert alert-warn" role="status">
          <strong>Unfinished {resumeIntent.side}:</strong> you started a {resumeIntent.side} of{' '}
          {resumeIntent.amount} {resumeIntent.side === 'buy' ? 'WETH' : (launch.symbol ?? 'token')}{' '}
          earlier and an earlier step (wrap/approval) may already be confirmed in your wallet, but
          the {resumeIntent.side} itself has not landed. Finish it now — steps already done are
          skipped automatically.
          <div className="success-actions">
            <button
              type="button"
              className="btn btn-gold"
              onClick={() => {
                setSide(resumeIntent.side);
                setAmount(resumeIntent.amount);
                setSlippage(resumeIntent.slippage);
                void executeTrade(resumeIntent);
              }}
            >
              Finish {resumeIntent.side}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (intentKey) {
                  try { localStorage.removeItem(intentKey); } catch { /* ignore */ }
                }
                setResumeIntent(null);
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}
      {flow.state.phase === 'error' && flow.state.completedSteps > 0 && !flow.busy ? (
        <div className="alert alert-warn" role="alert">
          <strong>Earlier step confirmed, {side} not sent yet.</strong> Your wrap/approval is
          on-chain — retrying only runs the remaining step, it will not approve twice.
          <div className="success-actions">
            <button type="button" className="btn btn-gold" onClick={() => void executeTrade()}>
              Retry {side}
            </button>
          </div>
        </div>
      ) : null}
      <TxStatus state={flow.state} />
      {successInfo ? (
        <div className="success-overlay" role="status" aria-live="polite" {...successDismissHandlers}>
          <button
            type="button"
            className="success-close"
            aria-label="Close"
            onClick={() => setSuccessInfo(null)}
          >
            ×
          </button>
          <div className="success-burst" aria-hidden="true">
            {SUCCESS_PARTICLES.map((p, i) => (
              <span
                key={i}
                className="success-particle"
                style={
                  {
                    '--px': `${p.x}px`,
                    '--py': `${p.y}px`,
                    '--ps': `${p.s}px`,
                    '--pd': `${p.d}s`,
                  } as React.CSSProperties
                }
              />
            ))}
            <svg className="success-check" viewBox="0 0 72 72" width="84" height="84">
              <circle className="success-check-ring" cx="36" cy="36" r="32" />
              <path className="success-check-mark" d="M22 37.5 L32.5 48 L51 27" />
            </svg>
          </div>
          <h3 className="success-title">
            {successInfo.side === 'buy' ? 'Purchase successful 🎉' : 'Sale successful 🎉'}
            {poolTrade ? ' — pool swap confirmed' : ''}
          </h3>
          <p className="muted small success-detail">
            {successInfo.received != null
              ? `You received ${formatUnitsTrim(successInfo.received, successInfo.receivedDecimals, 6)} ${successInfo.receivedSymbol}. `
              : ''}
            Confirmed on GIWA Sepolia testnet. Testnet tokens have no real-world value.
          </p>
          <div className="success-actions">
            <a
              className="btn btn-outline"
              href={`${GIWA_EXPLORER_URL}/tx/${successInfo.hash}`}
              target="_blank"
              rel="noreferrer"
            >
              View transaction {shortAddress(successInfo.hash)} ↗
            </a>
            <button type="button" className="btn btn-gold" onClick={() => setSuccessInfo(null)}>
              Close
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Deterministic gold particles for the success burst (CSS custom props). */
const SUCCESS_PARTICLES = Array.from({ length: 18 }, (_, i) => {
  const angle = (i / 18) * Math.PI * 2;
  const dist = 52 + ((i * 37) % 40);
  return {
    x: Math.round(Math.cos(angle) * dist),
    y: Math.round(Math.sin(angle) * dist),
    s: 4 + ((i * 13) % 5),
    d: (i % 6) * 0.05,
  };
});
