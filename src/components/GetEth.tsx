import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useAccount, useBalance, useSendTransaction, useSwitchChain } from 'wagmi';
import { useAppKit } from '@reown/appkit/react';
import { useQueryClient } from '@tanstack/react-query';
import {
  createPublicClient,
  encodeFunctionData,
  formatEther,
  http,
  parseAbiItem,
  parseEther,
  type Address,
  type Hex,
} from 'viem';
import {
  AUTO_ROUTE,
  ETH_SEPOLIA_CHAIN_ID,
  ETH_SEPOLIA_EXPLORER_URL,
  ETH_SEPOLIA_RPC_URL,
  FAUCETS,
  GIWA_BRIDGE,
  GIWA_EXPLORER_URL,
  GIWA_RPC_URL,
  GIWA_SEPOLIA_CHAIN_ID,
} from '../config/constants';
import { ethereumSepolia, giwaSepolia } from '../config/wagmi';
import { buildUnwrapTx, buildWrapTx, getPublicClient } from '../data/ammora';
import { useTxFlow } from '../hooks/useTxFlow';
import { useSuccessAutoDismiss } from '../hooks/useSuccessAutoDismiss';
import { TxStatus } from './TxStatus';
import { formatUnitsTrim, shortAddress } from '../lib/format';
import { openGetEth, setBridgeMode, type GetEthSection } from '../lib/getEth';

const BRIDGE_ABI = [
  parseAbiItem('function bridgeETHTo(address _to, uint32 _minGasLimit, bytes _extraData) payable'),
] as const;
/** L2 gas for the deposit execution; standard OP Stack value used by Superbridge. */
const BRIDGE_MIN_GAS_LIMIT = 200_000;

const sepoliaClient = createPublicClient({
  chain: ethereumSepolia,
  transport: http(ETH_SEPOLIA_RPC_URL),
});

function readableError(err: unknown): string {
  const e = err as { shortMessage?: string; message?: string; name?: string };
  if (e?.name === 'UserRejectedRequestError' || /user rejected/i.test(e?.message ?? '')) {
    return 'Rejected in wallet — nothing was sent.';
  }
  return e?.shortMessage ?? e?.message ?? 'Something failed.';
}

function parseAmount(s: string): bigint | null {
  if (!s.trim()) return null;
  try {
    const v = parseEther(s.trim());
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

const sanitize = (s: string) => s.replace(/[^0-9.]/g, '');

type BridgePhase =
  | 'idle'
  | 'switching'
  | 'simulating'
  | 'awaiting-signature'
  | 'pending'
  | 'arriving'
  | 'arrived'
  | 'error';

type SuccessState = {
  title: string;
  detail: string;
  txUrl?: string;
  txLabel?: string;
  /** Bridge success: offer the switch back to GIWA right in the overlay. */
  switchBack?: boolean;
};

/** Deterministic gold particles for the success burst (CSS custom props). */
const PARTICLES = Array.from({ length: 18 }, (_, i) => {
  const angle = (i / 18) * Math.PI * 2;
  const dist = 74 + ((i * 37) % 46);
  return {
    x: `${Math.round(Math.cos(angle) * dist)}px`,
    y: `${Math.round(Math.sin(angle) * dist - 18)}px`,
    delay: `${(i % 6) * 45}ms`,
    size: `${4 + ((i * 13) % 4)}px`,
  };
});

/**
 * Get ETH panel: official faucets, Sepolia → GIWA bridge through the
 * official L1StandardBridge, and a 1:1 ETH ⇄ WETH mini swap. Everything is
 * user-signed; bridge/wrap transactions are simulated before signing.
 * Bridged/faucet ETH arrives as native ETH on GIWA (the gas token) —
 * wrapping is only for curve buys, and the trade flow already auto-wraps.
 */
export function GetEthPanel({
  open,
  onClose,
  initialSection,
}: {
  open: boolean;
  onClose: () => void;
  /** Land on this section (e.g. 'wrap' from a buy panel shortcut). */
  initialSection?: GetEthSection;
}) {
  const { open: openAppKit } = useAppKit();
  const { address, isConnected, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const queryClient = useQueryClient();
  const wrapFlow = useTxFlow();

  const [copied, setCopied] = useState(false);
  const [bridgeAmount, setBridgeAmount] = useState('');
  const [bridgePhase, setBridgePhase] = useState<BridgePhase>('idle');
  const [bridgeHash, setBridgeHash] = useState<Hex | null>(null);
  const [bridgeError, setBridgeError] = useState('');
  const bridgeBaseline = useRef<bigint | null>(null);
  const bridgeExpected = useRef<bigint>(0n);

  const [wrapDir, setWrapDir] = useState<'wrap' | 'unwrap'>('wrap');
  const [wrapAmount, setWrapAmount] = useState('');
  const [success, setSuccess] = useState<SuccessState | null>(null);

  // Success overlay auto-dismisses after 15s untouched; hover/touch/
  // focus pauses it (Beny, 9 Dec). The panel underneath keeps the
  // persistent state (e.g. bridge switch-back alert).
  const successDismissHandlers = useSuccessAutoDismiss(success, () => setSuccess(null));

  const { data: giwaEth, refetch: refetchGiwaEth } = useBalance({
    address,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: { enabled: !!address && open },
  });
  const { data: giwaWeth, refetch: refetchGiwaWeth } = useBalance({
    address,
    token: AUTO_ROUTE.wrappedNative,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: { enabled: !!address && open },
  });
  const { data: sepoliaEth, refetch: refetchSepoliaEth } = useBalance({
    address,
    chainId: ETH_SEPOLIA_CHAIN_ID,
    query: { enabled: !!address && open },
  });

  // While the panel is open the user may deliberately sit on Ethereum
  // Sepolia to bridge — suppress the auto-switch-back-to-GIWA prompt.
  useEffect(() => {
    setBridgeMode(open);
    return () => setBridgeMode(false);
  }, [open]);

  const wrapSectionRef = useRef<HTMLElement | null>(null);

  // Opened from a buy panel's "Need WETH?" shortcut: jump straight to
  // the ETH ⇄ WETH mini swap, wrap direction preselected.
  useEffect(() => {
    if (!open || initialSection !== 'wrap') return;
    setWrapDir('wrap');
    const id = window.requestAnimationFrame(() => {
      wrapSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => window.cancelAnimationFrame(id);
  }, [open, initialSection]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const switchToGiwa = useCallback(async () => {
    await switchChainAsync({
      chainId: giwaSepolia.id,
      addEthereumChainParameter: {
        chainName: 'GIWA Sepolia',
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: [GIWA_RPC_URL],
        blockExplorerUrls: [GIWA_EXPLORER_URL],
      },
    });
  }, [switchChainAsync]);

  const switchToSepolia = useCallback(async () => {
    await switchChainAsync({
      chainId: ethereumSepolia.id,
      addEthereumChainParameter: {
        chainName: 'Ethereum Sepolia',
        nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: [ETH_SEPOLIA_RPC_URL],
        blockExplorerUrls: [ETH_SEPOLIA_EXPLORER_URL],
      },
    });
  }, [switchChainAsync]);

  // Poll the GIWA balance after a bridge deposit until the funds land
  // (docs: ~1–3 minutes), then prompt the switch back home.
  useEffect(() => {
    if (bridgePhase !== 'arriving' || !address) return;
    let cancelled = false;
    const started = Date.now();
    const tick = async () => {
      try {
        const bal = await getPublicClient().getBalance({ address: address as Address });
        const baseline = bridgeBaseline.current ?? 0n;
        const target = baseline + (bridgeExpected.current * 99n) / 100n;
        if (!cancelled && bal >= target) {
          setBridgePhase('arrived');
          setSuccess({
            title: 'Bridge done — ETH landed on GIWA',
            detail: `${formatUnitsTrim(bridgeExpected.current, 18, 5)} ETH is now native ETH on GIWA Sepolia, ready for gas and launches.`,
            txUrl: bridgeHash ? `${ETH_SEPOLIA_EXPLORER_URL}/tx/${bridgeHash}` : undefined,
            txLabel: bridgeHash ? `View deposit transaction ${shortAddress(bridgeHash)} ↗` : undefined,
            switchBack: true,
          });
          void refetchGiwaEth();
          void queryClient.invalidateQueries();
          return;
        }
      } catch {
        /* RPC hiccup — keep polling */
      }
      if (!cancelled && Date.now() - started > 6 * 60_000) {
        setBridgePhase('error');
        setBridgeError(
          'Deposit confirmed on Ethereum Sepolia but not seen on GIWA yet. It usually lands within 1–3 minutes — check your GIWA balance on the explorer in a bit.',
        );
      }
    };
    const id = window.setInterval(() => void tick(), 10_000);
    void tick();
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [bridgePhase, address, bridgeHash, refetchGiwaEth, queryClient]);

  const bridgeWei = useMemo(() => parseAmount(bridgeAmount), [bridgeAmount]);
  const bridgeBusy = ['switching', 'simulating', 'awaiting-signature', 'pending', 'arriving'].includes(
    bridgePhase,
  );
  const bridgeInsufficient =
    bridgeWei != null && sepoliaEth != null && bridgeWei > sepoliaEth.value;

  async function runBridge() {
    if (!address || bridgeWei == null) return;
    setBridgeError('');
    setBridgeHash(null);
    try {
      if (chainId !== ETH_SEPOLIA_CHAIN_ID) {
        setBridgePhase('switching');
        await switchToSepolia();
      }
      bridgeBaseline.current = await getPublicClient()
        .getBalance({ address: address as Address })
        .catch(() => giwaEth?.value ?? 0n);
      bridgeExpected.current = bridgeWei;
      setBridgePhase('simulating');
      const args = [address as Address, BRIDGE_MIN_GAS_LIMIT, '0x'] as const;
      await sepoliaClient.simulateContract({
        address: GIWA_BRIDGE.l1StandardBridge,
        abi: BRIDGE_ABI,
        functionName: 'bridgeETHTo',
        args,
        account: address as Address,
        value: bridgeWei,
      });
      await sepoliaClient.estimateContractGas({
        address: GIWA_BRIDGE.l1StandardBridge,
        abi: BRIDGE_ABI,
        functionName: 'bridgeETHTo',
        args,
        account: address as Address,
        value: bridgeWei,
      });
      setBridgePhase('awaiting-signature');
      const hash = await sendTransactionAsync({
        to: GIWA_BRIDGE.l1StandardBridge,
        data: encodeFunctionData({ abi: BRIDGE_ABI, functionName: 'bridgeETHTo', args }),
        value: bridgeWei,
        chainId: ETH_SEPOLIA_CHAIN_ID,
      });
      setBridgeHash(hash);
      setBridgePhase('pending');
      const receipt = await sepoliaClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('Bridge deposit reverted on Ethereum Sepolia.');
      setBridgePhase('arriving');
      void refetchSepoliaEth();
    } catch (err) {
      setBridgePhase('error');
      setBridgeError(readableError(err));
    }
  }

  const wrapWei = useMemo(() => parseAmount(wrapAmount), [wrapAmount]);
  const wrapSource = wrapDir === 'wrap' ? giwaEth : giwaWeth;
  const wrapInsufficient = wrapWei != null && wrapSource != null && wrapWei > wrapSource.value;
  const onGiwa = chainId === GIWA_SEPOLIA_CHAIN_ID;

  async function runWrap() {
    if (wrapWei == null) return;
    const receipts = await wrapFlow.run([
      {
        label: wrapDir === 'wrap' ? 'Wrap ETH → WETH' : 'Unwrap WETH → ETH',
        build: async () => (wrapDir === 'wrap' ? buildWrapTx(wrapWei) : buildUnwrapTx(wrapWei)),
      },
    ]);
    if (receipts) {
      const hash = receipts[0]?.transactionHash;
      setSuccess({
        title: wrapDir === 'wrap' ? 'Wrap done' : 'Unwrap done',
        detail:
          wrapDir === 'wrap'
            ? `${formatUnitsTrim(wrapWei, 18, 5)} ETH → ${formatUnitsTrim(wrapWei, 18, 5)} WETH on GIWA Sepolia.`
            : `${formatUnitsTrim(wrapWei, 18, 5)} WETH → ${formatUnitsTrim(wrapWei, 18, 5)} ETH on GIWA Sepolia.`,
        txUrl: hash ? `${GIWA_EXPLORER_URL}/tx/${hash}` : undefined,
        txLabel: hash ? `View transaction ${shortAddress(hash)} ↗` : undefined,
      });
      void refetchGiwaEth();
      void refetchGiwaWeth();
      void queryClient.invalidateQueries();
    }
  }

  function setBridgeMax() {
    if (!sepoliaEth) return;
    const reserve = parseEther('0.0005'); // keep L1 gas aside
    const max = sepoliaEth.value > reserve ? sepoliaEth.value - reserve : 0n;
    setBridgeAmount(max > 0n ? formatEther(max) : '');
  }

  function setWrapMax() {
    if (!wrapSource) return;
    const reserve = wrapDir === 'wrap' ? parseEther('0.0001') : 0n; // keep GIWA gas aside
    const max = wrapSource.value > reserve ? wrapSource.value - reserve : 0n;
    setWrapAmount(max > 0n ? formatEther(max) : '');
  }

  async function copyAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable — address is shown for manual copy */
    }
  }

  if (!open) return null;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal-card get-eth-card"
        role="dialog"
        aria-modal="true"
        aria-label="Get testnet ETH"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>Get testnet ETH</h2>
            <p className="muted small">
              Native ETH on GIWA Sepolia — the gas token. Testnet only, no real value.
            </p>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>

        {isConnected && address ? (
          <dl className="balance-rows get-eth-balances">
            <div>
              <dt>GIWA Sepolia ETH</dt>
              <dd>{giwaEth ? `${formatUnitsTrim(giwaEth.value, 18, 5)} ETH` : '…'}</dd>
            </div>
            <div>
              <dt>GIWA WETH</dt>
              <dd>{giwaWeth ? `${formatUnitsTrim(giwaWeth.value, 18, 5)} WETH` : '…'}</dd>
            </div>
            <div>
              <dt>Ethereum Sepolia ETH</dt>
              <dd>{sepoliaEth ? `${formatUnitsTrim(sepoliaEth.value, 18, 5)} ETH` : '…'}</dd>
            </div>
          </dl>
        ) : (
          <div className="alert alert-warn">
            Connect a wallet first — faucets and the bridge send ETH to your address.
            <div className="get-eth-connect">
              <button type="button" className="btn btn-gold" onClick={() => void openAppKit()}>
                Connect wallet
              </button>
            </div>
          </div>
        )}

        {/* ---------- Faucets ---------- */}
        <section className="get-eth-section" aria-label="Faucets">
          <h3>1 · Faucet — free GIWA ETH</h3>
          <div className="faucet-list">
            {FAUCETS.map((f) => (
              <a key={f.url} className="faucet-row" href={f.url} target="_blank" rel="noreferrer">
                <span className="faucet-main">
                  <strong>{f.name}</strong>
                  <small className="muted">{f.note}</small>
                </span>
                <span className="faucet-amount">{f.amount} ↗</span>
              </a>
            ))}
          </div>
          {address ? (
            <div className="copy-row">
              <span className="mono small">{shortAddress(address)}</span>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => void copyAddress()}>
                {copied ? 'Copied ✓' : 'Copy my address'}
              </button>
            </div>
          ) : null}
        </section>

        {/* ---------- Bridge ---------- */}
        <section className="get-eth-section" aria-label="Bridge from Ethereum Sepolia">
          <h3>2 · Bridge Sepolia → GIWA</h3>
          <p className="muted small">
            Deposits through the official GIWA bridge contract (
            <a
              href={`${ETH_SEPOLIA_EXPLORER_URL}/address/${GIWA_BRIDGE.l1StandardBridge}`}
              target="_blank"
              rel="noreferrer"
            >
              L1StandardBridge {shortAddress(GIWA_BRIDGE.l1StandardBridge)} ↗
            </a>
            ) and lands as native ETH on GIWA in ~1–3 minutes. You sign on Ethereum Sepolia.
          </p>
          <label className="field">
            <span>Amount (Sepolia ETH)</span>
            <span className="amount-row">
              <input
                inputMode="decimal"
                placeholder="0.01"
                value={bridgeAmount}
                onChange={(e) => setBridgeAmount(sanitize(e.target.value))}
                aria-label="Bridge amount in Sepolia ETH"
              />
              <button type="button" className="btn btn-outline btn-sm" onClick={setBridgeMax} disabled={!sepoliaEth}>
                MAX
              </button>
            </span>
          </label>
          {bridgeInsufficient ? (
            <p className="error-text small">More than your Ethereum Sepolia balance (keep some aside for L1 gas).</p>
          ) : null}
          <button
            type="button"
            className="btn btn-gold btn-block"
            disabled={!isConnected || bridgeWei == null || bridgeInsufficient || bridgeBusy}
            onClick={() => void runBridge()}
          >
            {bridgePhase === 'switching'
              ? 'Switching to Ethereum Sepolia…'
              : bridgePhase === 'simulating'
                ? 'Checking bridge deposit…'
                : bridgePhase === 'awaiting-signature'
                  ? 'Confirm in your wallet…'
                  : bridgePhase === 'pending'
                    ? 'Deposit pending on Sepolia…'
                    : bridgePhase === 'arriving'
                      ? 'Waiting for ETH to land on GIWA…'
                      : chainId === ETH_SEPOLIA_CHAIN_ID
                        ? 'Bridge to GIWA Sepolia'
                        : 'Switch to Sepolia & bridge'}
          </button>
          {bridgeHash ? (
            <p className="muted small">
              Deposit tx:{' '}
              <a href={`${ETH_SEPOLIA_EXPLORER_URL}/tx/${bridgeHash}`} target="_blank" rel="noreferrer">
                {shortAddress(bridgeHash)} ↗
              </a>
              {bridgePhase === 'arriving' ? ' · usually lands in 1–3 minutes…' : ''}
            </p>
          ) : null}
          {bridgePhase === 'arrived' ? (
            <div className="alert alert-success">
              <strong>ETH landed on GIWA ✓</strong>
              <div className="get-eth-connect">
                <button
                  type="button"
                  className="btn btn-gold btn-sm"
                  onClick={() => void switchToGiwa().then(onClose).catch(() => undefined)}
                >
                  Switch back to GIWA Sepolia
                </button>
              </div>
            </div>
          ) : null}
          {bridgePhase === 'error' && bridgeError ? (
            <p className="alert alert-danger" role="alert">
              {bridgeError}
            </p>
          ) : null}
          <p className="muted small">
            ⚠️ One-way street for a while: withdrawing back GIWA → Ethereum Sepolia takes the
            ~7-day OP Stack challenge period. Only bridge testnet ETH you are happy to leave on
            GIWA. Prefer the official UI?{' '}
            <a href={GIWA_BRIDGE.officialBridgeUi} target="_blank" rel="noreferrer">
              sepolia-bridge.giwa.io ↗
            </a>
          </p>
        </section>

        {/* ---------- Wrap / unwrap ---------- */}
        <section className="get-eth-section" aria-label="Wrap or unwrap ETH" ref={wrapSectionRef}>
          <h3>3 · ETH ⇄ WETH mini swap</h3>
          <p className="muted small">
            1:1 wrap/unwrap on GIWA. Buys settle in WETH — the trade flow already wraps for you,
            this is for topping up or unwrapping by hand.
          </p>
          <div className="trade-tabs" role="tablist" aria-label="Wrap or unwrap">
            {(['wrap', 'unwrap'] as const).map((d) => (
              <button
                key={d}
                type="button"
                role="tab"
                aria-selected={wrapDir === d}
                className={wrapDir === d ? 'trade-tab active buy' : 'trade-tab'}
                onClick={() => setWrapDir(d)}
              >
                {d === 'wrap' ? 'ETH → WETH' : 'WETH → ETH'}
              </button>
            ))}
          </div>
          <label className="field">
            <span>{wrapDir === 'wrap' ? 'Wrap amount (ETH)' : 'Unwrap amount (WETH)'}</span>
            <span className="amount-row">
              <input
                inputMode="decimal"
                placeholder="0.001"
                value={wrapAmount}
                onChange={(e) => setWrapAmount(sanitize(e.target.value))}
                aria-label="Wrap amount"
              />
              <button type="button" className="btn btn-outline btn-sm" onClick={setWrapMax} disabled={!wrapSource}>
                MAX
              </button>
            </span>
          </label>
          {wrapInsufficient ? (
            <p className="error-text small">
              More than your {wrapDir === 'wrap' ? 'GIWA ETH' : 'WETH'} balance.
            </p>
          ) : null}
          {isConnected && !onGiwa ? (
            <button
              type="button"
              className="btn btn-outline-gold btn-block"
              onClick={() => void switchToGiwa().catch(() => undefined)}
            >
              Switch to GIWA Sepolia to wrap
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-gold btn-block"
              disabled={!isConnected || wrapWei == null || wrapInsufficient || wrapFlow.busy}
              onClick={() => void runWrap()}
            >
              {wrapFlow.busy
                ? 'Working…'
                : wrapDir === 'wrap'
                  ? 'Wrap ETH → WETH'
                  : 'Unwrap WETH → ETH'}
            </button>
          )}
          <TxStatus state={wrapFlow.state} />
        </section>

        {success ? (
          <div className="success-overlay" role="status" aria-live="polite" {...successDismissHandlers}>
            <button
              type="button"
              className="success-close"
              aria-label="Close"
              onClick={() => setSuccess(null)}
            >
              ×
            </button>
            <div className="success-burst" aria-hidden="true">
              {PARTICLES.map((p, i) => (
                <span
                  key={i}
                  className="success-particle"
                  style={
                    {
                      '--px': p.x,
                      '--py': p.y,
                      '--pd': p.delay,
                      '--ps': p.size,
                    } as CSSProperties
                  }
                />
              ))}
              <svg className="success-check" viewBox="0 0 72 72" width="84" height="84">
                <circle className="success-check-ring" cx="36" cy="36" r="32" />
                <path className="success-check-mark" d="M22 37.5 L32.5 48 L51 27" />
              </svg>
            </div>
            <h3 className="success-title">{success.title}</h3>
            <p className="muted small success-detail">{success.detail}</p>
            <div className="success-actions">
              {success.txUrl ? (
                <a
                  className="btn btn-outline"
                  href={success.txUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {success.txLabel ?? 'View transaction ↗'}
                </a>
              ) : null}
              {success.switchBack ? (
                <button
                  type="button"
                  className="btn btn-gold"
                  onClick={() =>
                    void switchToGiwa()
                      .then(() => {
                        setSuccess(null);
                        onClose();
                      })
                      .catch(() => setSuccess(null))
                  }
                >
                  Switch back to GIWA Sepolia
                </button>
              ) : null}
              <button
                type="button"
                className={success.switchBack ? 'btn btn-outline' : 'btn btn-gold'}
                onClick={() => setSuccess(null)}
              >
                Close
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Compact prompt shown where an empty GIWA balance blocks the flow. */
export function GetEthPrompt({ message }: { message: string }) {
  return (
    <div className="alert alert-warn get-eth-prompt">
      <span>{message}</span>
      <button
        type="button"
        className="btn btn-gold btn-sm"
        onClick={() => openGetEth()}
      >
        Get ETH
      </button>
    </div>
  );
}
