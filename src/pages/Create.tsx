import { useEffect, useMemo, useRef, useState } from 'react';
import { useAccount, useBalance } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { parseUnits, type Address } from 'viem';
import { GIWA_SEPOLIA_CHAIN_ID, PLANNED_ECONOMICS, QUALIFIED_CONFIG, TAVERN_TOKEN } from '../config/constants';
import { GatedButton, TestnetBadge } from '../components/ui';
import { TxStatus } from '../components/TxStatus';
import { WalletButton } from '../components/Wallet';
import { GetEthPrompt } from '../components/GetEth';
import { useTxFlow, type TxStep } from '../hooks/useTxFlow';
import { navigate } from '../components/Shell';
import { bpsToPct, identiconColors, shortAddress } from '../lib/format';
import { useCreatorLaunches, useLaunch, useLaunches } from '../hooks/useLaunches';
import { processImageUpload, type ProcessedImage } from '../lib/imageUpload';
import {
  buildApproveTx,
  buildCreatePlan,
  buildMetadataUri,
  buildWrapTx,
  dedupeLaunches,
  parseLaunchReceipt,
  planTrade,
  type LaunchDraft,
  type LaunchSummary,
} from '../data/ammora';
import { saveOwnLaunch } from '../lib/storage';

const EMPTY: LaunchDraft = {
  name: '', symbol: '', description: '', imageUrl: '',
  website: '', twitter: '', telegram: '', firstBuyEth: '',
};

function validate(d: LaunchDraft): Partial<Record<keyof LaunchDraft, string>> {
  const e: Partial<Record<keyof LaunchDraft, string>> = {};
  if (d.name.trim().length < 2) e.name = 'Name needs at least 2 characters.';
  if (d.name.trim().length > 48) e.name = 'Keep the name under 48 characters.';
  if (!/^[A-Za-z0-9]{2,10}$/.test(d.symbol.trim())) e.symbol = 'Symbol: 2–10 letters/numbers, no $ or spaces.';
  if (d.description.trim().length > 500) e.description = 'Description max 500 characters.';
  for (const k of ['imageUrl', 'website'] as const) {
    if (d[k].trim() && !/^https:\/\/.+/i.test(d[k].trim())) e[k] = 'Use a full https:// URL.';
  }
  if (d.twitter.trim() && !/^@?[A-Za-z0-9_]{1,15}$/.test(d.twitter.trim()))
    e.twitter = 'X handle only, e.g. @yourhandle.';
  if (d.telegram.trim() && !/^@?[A-Za-z0-9_]{4,32}$/.test(d.telegram.trim()))
    e.telegram = 'Telegram handle only, e.g. @yourgroup.';
  if (d.firstBuyEth.trim()) {
    const n = Number(d.firstBuyEth);
    if (!Number.isFinite(n) || n <= 0) e.firstBuyEth = 'First buy must be a positive amount.';
    else if (n > 1) e.firstBuyEth = 'Keep the testnet first buy ≤ 1 ETH.';
  }
  return e;
}

export default function Create() {
  const { address, isConnected, chainId } = useAccount();
  const flow = useTxFlow();
  const queryClient = useQueryClient();
  const wrongChain = isConnected && chainId !== GIWA_SEPOLIA_CHAIN_ID;
  const { data: ethBalance } = useBalance({
    address, chainId: GIWA_SEPOLIA_CHAIN_ID, query: { enabled: !!address },
  });
  const lowEth = isConnected && !wrongChain && ethBalance != null && ethBalance.value < 100_000_000_000_000n;
  const [draft, setDraft] = useState<LaunchDraft>(EMPTY);
  const [touched, setTouched] = useState(false);
  // Uploaded logo (shrunk client-side to a thumbnail data-URI that fits
  // the SDK's 2048-byte metadata cap). Takes precedence over Image URL.
  const [uploaded, setUploaded] = useState<(ProcessedImage & { name: string }) | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [launching, setLaunching] = useState(false);
  const launchingRef = useRef(false);
  // Duplicate name/symbol warning (Beny launched Baby Bandit Tavern
  // twice): check typed name/symbol against known launches — Discover
  // scan cache (includes own launches merged in) + creator launches +
  // featured $TAVERN. Warning only, never blocks.
  const discoverQ = useLaunches(true);
  const creatorQ = useCreatorLaunches(address);
  const featuredQ = useLaunch(TAVERN_TOKEN.address);
  const [debouncedIdentity, setDebouncedIdentity] = useState({ name: '', symbol: '' });
  useEffect(() => {
    const t = setTimeout(
      () => setDebouncedIdentity({ name: draft.name, symbol: draft.symbol }),
      400,
    );
    return () => clearTimeout(t);
  }, [draft.name, draft.symbol]);
  const knownLaunches = useMemo(
    () =>
      dedupeLaunches([
        ...(featuredQ.data ? [featuredQ.data] : []),
        ...(creatorQ.data ?? []),
        ...discoverQ.items,
      ]),
    [featuredQ.data, creatorQ.data, discoverQ.items],
  );
  const duplicateMatches = useMemo(() => {
    const name = debouncedIdentity.name.trim().toLowerCase();
    const symbol = debouncedIdentity.symbol.trim().replace(/^\$/, '').toLowerCase();
    if (name.length < 2 && symbol.length < 2) return [];
    return knownLaunches.filter(
      (l) =>
        (name.length >= 2 && l.name?.trim().toLowerCase() === name) ||
        (symbol.length >= 2 && l.symbol?.trim().replace(/^\$/, '').toLowerCase() === symbol),
    );
  }, [debouncedIdentity, knownLaunches]);
  const errors = useMemo(() => validate(draft), [draft]);
  const effectiveDraft = useMemo<LaunchDraft>(
    () => (uploaded ? { ...draft, imageUrl: uploaded.dataUri } : draft),
    [draft, uploaded],
  );
  // Exact on-chain metadata size; name/description edits after upload
  // can push it over the cap, so re-check on every draft change.
  const metadataLength = useMemo(
    () => buildMetadataUri(effectiveDraft).length,
    [effectiveDraft],
  );
  const metadataTooLong = metadataLength > 2048;
  const valid = Object.keys(errors).length === 0 && !metadataTooLong && !uploading;

  async function onImageFile(file: File | undefined) {
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const processed = await processImageUpload(
        file,
        (dataUri) => buildMetadataUri({ ...draft, imageUrl: dataUri }).length <= 2048,
      );
      setUploaded({ ...processed, name: file.name });
    } catch (err) {
      setUploaded(null);
      setUploadError(err instanceof Error ? err.message : 'Image upload failed.');
    } finally {
      setUploading(false);
    }
  }
  const set = (k: keyof LaunchDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setDraft((d) => ({ ...d, [k]: k === 'symbol' ? e.target.value.toUpperCase() : e.target.value }));


  async function launchToken() {
    // Hard double-submit guard: a second tap while the flow is starting
    // must never create a twin launch (flow.busy can lag a render).
    if (!address || !valid || launchingRef.current) return;
    launchingRef.current = true;
    setLaunching(true);
    try {
      await launchTokenInner();
    } finally {
      launchingRef.current = false;
      setLaunching(false);
    }
  }

  async function launchTokenInner() {
    if (!address || !valid) return;
    setTouched(true);
    const creator = address as Address;
    let created: { token: Address; curve: Address; configId: bigint; configHash: string } | null = null;
    const steps: TxStep[] = [
      {
        label: 'Create launch',
        build: async () => (await buildCreatePlan(effectiveDraft)).transaction,
      },
    ];
    const firstBuy = draft.firstBuyEth.trim() ? parseUnits(draft.firstBuyEth.trim(), 18) : 0n;
    if (firstBuy > 0n) {
      steps.push({ label: 'Wrap ETH → WETH (first buy)', build: async () => buildWrapTx(firstBuy) });
      steps.push({
        label: 'Approve WETH (exact amount)',
        build: async (receipts) => {
          created = await parseLaunchReceipt(receipts[0]);
          return buildApproveTx({
            token: '0x4200000000000000000000000000000000000006',
            spender: created.curve,
            amount: firstBuy,
          });
        },
      });
      steps.push({
        label: 'First buy',
        build: async (receipts) => {
          if (!created) created = await parseLaunchReceipt(receipts[0]);
          const launch: LaunchSummary = {
            id: created.token, tokenAddress: created.token, curveAddress: created.curve,
            creatorAddress: creator, partnerAddress: null,
            configId: created.configId.toString(), configHash: created.configHash,
            protocolVersion: 4, metadataUri: '', status: 'ACTIVE', createdBlock: null,
            createdTxHash: receipts[0].transactionHash, canonicalPool: null,
            blacklisted: false, quarantined: false, source: 'local',
            name: draft.name.trim(), symbol: draft.symbol.trim(), decimals: null,
            description: draft.description.trim() || null,
            imageUrl: effectiveDraft.imageUrl.trim() || null, progressBps: 0,
          };
          const plan = await planTrade({
            launch, amountIn: firstBuy, baseForQuote: false, slippageBps: 300, recipient: creator,
          });
          return plan.transaction;
        },
      });
    }
    const receipts = await flow.run(steps);
    if (receipts && receipts[0]) {
      try {
        const parsed = created ?? (await parseLaunchReceipt(receipts[0]));
        saveOwnLaunch({
          tokenAddress: parsed.token,
          curveAddress: parsed.curve,
          creatorAddress: creator,
          configId: parsed.configId.toString(),
          configHash: parsed.configHash as `0x${string}`,
          name: draft.name.trim(),
          symbol: draft.symbol.trim(),
          imageUrl: effectiveDraft.imageUrl.trim() || undefined,
          createdTxHash: receipts[0].transactionHash,
          savedAt: Date.now(),
        });
        queryClient.invalidateQueries({ queryKey: ['launches'] });
        queryClient.invalidateQueries({ queryKey: ['holdings'] });
        navigate({ page: 'token', token: parsed.token });
      } catch {
        /* receipt parse failed — tx hashes are shown in TxStatus */
      }
    }
  }

  const metadataPreview = {
    name: draft.name.trim() || null,
    symbol: draft.symbol.trim() || null,
    description: draft.description.trim() || null,
    image: uploaded
      ? `data:image thumbnail (${uploaded.width}×${uploaded.height}, ~${uploaded.bytes} bytes)`
      : draft.imageUrl.trim() || null,
    links: {
      website: draft.website.trim() || null,
      twitter: draft.twitter.trim() || null,
      telegram: draft.telegram.trim() || null,
    },
  };
  const ident = identiconColors(draft.symbol || 'bandit');

  return (
    <section className="section">
      <div className="section-head">
        <TestnetBadge />
        <h1 className="page-title">Create a token</h1>
        <p className="muted">
          Launch on GIWA Sepolia under Bandit Tavern's own graduation-qualified
          Ammora Config. We refuse to launch anyone into the quarantined Config #6.
        </p>
      </div>

      <div className="create-layout">
        <form
          className="panel form-panel"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
          }}
        >
          <label className="field">
            <span>Token name *</span>
            <input value={draft.name} onChange={set('name')} placeholder="e.g. Tavern Gold" maxLength={64} />
            {touched && errors.name ? <small className="error-text">{errors.name}</small> : null}
          </label>
          <label className="field">
            <span>Symbol *</span>
            <input value={draft.symbol} onChange={set('symbol')} placeholder="e.g. GOLD" maxLength={10} />
            {touched && errors.symbol ? <small className="error-text">{errors.symbol}</small> : null}
          </label>
          {duplicateMatches.length > 0 ? (
            <div className="alert alert-warn duplicate-warning" role="alert">
              <p>
                ⚠️ <strong>Same name or symbol already exists.</strong> Launching a
                duplicate is allowed on-chain, but it confuses buyers — check this
                isn't the token you already launched:
              </p>
              <ul>
                {duplicateMatches.slice(0, 5).map((l) => (
                  <li key={l.tokenAddress}>
                    <button
                      type="button"
                      className="text-btn duplicate-link"
                      onClick={() => navigate({ page: 'token', token: l.tokenAddress })}
                    >
                      {l.name ?? 'Unnamed token'}
                      {l.symbol ? ` ($${l.symbol})` : ''} · {shortAddress(l.tokenAddress)} →
                    </button>
                  </li>
                ))}
              </ul>
              <small className="muted">
                Checked {knownLaunches.length} known launches (recent Discover scan,
                your launches, featured $TAVERN); older launches beyond the scanned
                range may not appear.
              </small>
            </div>
          ) : null}
          <label className="field">
            <span>Description</span>
            <textarea value={draft.description} onChange={set('description')} rows={4} maxLength={600}
              placeholder="What is this coin, in one honest paragraph?" />
            {touched && errors.description ? <small className="error-text">{errors.description}</small> : null}
          </label>
          <div className="field">
            <span>Token image — upload from device</span>
            {uploaded ? (
              <div className="upload-preview">
                <img className="token-avatar" src={uploaded.dataUri} alt="Uploaded token logo" width={64} height={64} />
                <div>
                  <p className="small">{uploaded.name}</p>
                  <p className="muted small">
                    Shrunk to {uploaded.width}×{uploaded.height} (~{uploaded.bytes} bytes) to fit
                    the on-chain metadata cap — this logo shows on cards and the token page.
                  </p>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      setUploaded(null);
                      setUploadError(null);
                    }}
                  >
                    Remove uploaded image
                  </button>
                </div>
              </div>
            ) : (
              <label className="btn btn-outline-gold btn-block upload-btn">
                {uploading ? 'Shrinking image…' : '📷 Choose image from device'}
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  disabled={uploading}
                  onChange={(e) => {
                    void onImageFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
            )}
            <small className="muted">
              Auto-cropped square and compressed in your browser; nothing is uploaded to a server —
              the thumbnail itself goes into the on-chain metadata.
            </small>
            {uploadError ? <small className="error-text">{uploadError}</small> : null}
            {uploaded && metadataTooLong ? (
              <small className="error-text">
                Metadata is now {metadataLength}/2048 bytes — shorten the name/description or
                remove the uploaded image.
              </small>
            ) : null}
          </div>
          <label className="field">
            <span>…or Image URL (https)</span>
            <input value={draft.imageUrl} onChange={set('imageUrl')} placeholder="https://…/logo.png" inputMode="url" />
            {uploaded ? (
              <small className="muted">Uploaded image takes precedence — the URL is ignored while it is set.</small>
            ) : null}
            {touched && errors.imageUrl ? <small className="error-text">{errors.imageUrl}</small> : null}
          </label>
          <div className="field-row">
            <label className="field">
              <span>Website</span>
              <input value={draft.website} onChange={set('website')} placeholder="https://…" inputMode="url" />
              {touched && errors.website ? <small className="error-text">{errors.website}</small> : null}
            </label>
            <label className="field">
              <span>X handle</span>
              <input value={draft.twitter} onChange={set('twitter')} placeholder="@yourhandle" />
              {touched && errors.twitter ? <small className="error-text">{errors.twitter}</small> : null}
            </label>
            <label className="field">
              <span>Telegram</span>
              <input value={draft.telegram} onChange={set('telegram')} placeholder="@yourgroup" />
              {touched && errors.telegram ? <small className="error-text">{errors.telegram}</small> : null}
            </label>
          </div>
          <label className="field">
            <span>Optional first buy (testnet ETH → WETH)</span>
            <input value={draft.firstBuyEth} onChange={set('firstBuyEth')} placeholder="0.01" inputMode="decimal" />
            {touched && errors.firstBuyEth ? <small className="error-text">{errors.firstBuyEth}</small> : null}
            <small className="muted">First buy runs right after creation in the same flow (wrap → approve → buy, each signed by you). Keep ETH aside for gas.</small>
          </label>

          {!isConnected ? (
            <p className="alert alert-warn">Connect a wallet (top right) — the creator wallet signs the launch and receives creator fees.</p>
          ) : null}
          {lowEth ? (
            <GetEthPrompt message="Your GIWA ETH balance is nearly empty — launching needs a little testnet ETH for gas (and any first buy)." />
          ) : null}
          {touched && !valid ? <p className="error-text">Fix the highlighted fields to preview your launch.</p> : null}
          {touched && valid ? (
            <p className="success-text">✓ Draft is valid. Metadata preview is ready.</p>
          ) : null}

          <button type="submit" className="btn btn-outline-gold btn-block btn-lg">
            Validate draft
          </button>
          {!QUALIFIED_CONFIG ? (
            <GatedButton
              label="Launch token — Config unavailable"
              hint="Bandit Tavern's graduation-qualified Config could not be loaded, so launching is refused in code. Quarantined Config #6 is hard-blocked."
            />
          ) : !isConnected ? (
            <WalletButton />
          ) : (
            <button
              type="button"
              className="btn btn-gold btn-block btn-lg"
              disabled={!valid || flow.busy || launching || wrongChain}
              onClick={launchToken}
            >
              {wrongChain
                ? 'Switch to GIWA Sepolia'
                 : flow.busy || launching
                  ? 'Launching…'
                  : `Launch ${draft.symbol.trim() ? '$' + draft.symbol.trim() : 'token'} on GIWA Sepolia`}
            </button>
          )}
          <TxStatus state={flow.state} />
        </form>

        <aside className="create-side">
          <div className="panel preview-card">
            <h2>Preview</h2>
            <div className="preview-head">
              {uploaded || (draft.imageUrl && !errors.imageUrl) ? (
                <img className="token-avatar" src={uploaded ? uploaded.dataUri : draft.imageUrl} alt="" width={64} height={64}
                  onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')} />
              ) : (
                <span className="token-avatar token-avatar-fallback" style={{ width: 64, height: 64, background: ident.bg, color: ident.fg }}>
                  {(draft.symbol || 'BT').slice(0, 2)}
                </span>
              )}
              <div>
                <h3>{draft.name.trim() || 'Your token name'}</h3>
                <p className="muted">{draft.symbol.trim() ? `$${draft.symbol.trim()}` : '$SYMBOL'} · GIWA Sepolia</p>
              </div>
            </div>
            <p className="muted">{draft.description.trim() || 'Your description will appear here and on the token page.'}</p>
            <details className="metadata-details">
              <summary>Metadata JSON preview</summary>
              <pre>{JSON.stringify(metadataPreview, null, 2)}</pre>
            </details>
          </div>

          <div className="panel">
            <h2>Fee split — Config #178</h2>
            <p className="muted small">
              Bandit Tavern Config economics. Pre-graduation
              trading fees split three ways; after graduation, creator + tavern earn via LP positions.
            </p>
            <div className="fee-bar" role="img" aria-label="Fee split bar">
              <span style={{ width: `${PLANNED_ECONOMICS.creatorFeeShareBps / 100}%` }} className="fee-creator" />
              <span style={{ width: `${PLANNED_ECONOMICS.partnerFeeShareBps / 100}%` }} className="fee-partner" />
              <span style={{ width: `${PLANNED_ECONOMICS.protocolFeeShareBps / 100}%` }} className="fee-protocol" />
            </div>
            <dl className="fact-grid">
              <div><dt>Creator (you)</dt><dd>{bpsToPct(PLANNED_ECONOMICS.creatorFeeShareBps, 0)}</dd></div>
              <div><dt>Bandit Tavern</dt><dd>{bpsToPct(PLANNED_ECONOMICS.partnerFeeShareBps, 0)}</dd></div>
              <div><dt>Ammora protocol</dt><dd>{bpsToPct(PLANNED_ECONOMICS.protocolFeeShareBps, 0)}</dd></div>
            </dl>
            <dl className="fact-grid">
              <div><dt>Quote asset</dt><dd>WETH (wrap ETH first)</dd></div>
              <div><dt>Graduation threshold</dt><dd>0.01 WETH (qualified Config policy)</dd></div>
              <div><dt>Pool creation fee</dt><dd>0 ETH — read from Config at launch, never assumed</dd></div>
              <div><dt>Creator pays</dt><dd>Issuance gas + pool creation fee</dd></div>
            </dl>
          </div>
        </aside>
      </div>
    </section>
  );
}
