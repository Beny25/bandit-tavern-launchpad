/**
 * Ammora data adapter — the ONLY file that talks to the SDK / chain / explorer.
 *
 * Stage 3a: the hosted data API was verified dead (OPEN-ITEMS.md §a), so
 * listing is ON-CHAIN FIRST:
 *  - Discover/creator listing: factory `LaunchCreated` logs via RPC
 *    eth_getLogs in ≤9,999-block chunks, recent-first, paginated by scanning
 *    further back ("load more"). Blockscout API is the fallback if RPC logs fail.
 *  - Token detail: factory curveForToken/tokenForCurve + curve state reads
 *    (works for any launch, no scan needed).
 *  - Enrichment: ERC-20 name/symbol/decimals multicall, metadataUri JSON
 *    (https/ipfs/data: inline — most live launches use data: URIs),
 *    graduation progress + status derived from migration-progress reads.
 *  - Execution plans (unsigned): SDK plan builders for swap/migrate/create,
 *    fee-vault claim, WETH wrap, exact ERC-20 approvals. Every transaction is
 *    simulated, then signed by the USER's wallet — nothing auto-sends.
 * The SDK is dynamically imported so its ~1.6MB root entry stays out of the
 * initial bundle and loads as its own chunk on first data need.
 */
import {
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  erc20Abi,
  parseAbi,
  parseAbiItem,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { giwaSepolia, giwaTransport } from '../config/wagmi';
import { applyCachedStatuses, rememberLaunchStatuses } from '../lib/launchStateCache';
import {
  applyCachedIdentities,
  cachedIdentity,
  cleanStr,
  rememberIdentities,
  withCachedIdentity,
} from '../lib/identityCache';
import {
  AUTO_ROUTE,
  FACTORY_START_BLOCK,
  GIWA_EXPLORER_URL,
  LOG_CHUNK_BLOCKS,
  QUALIFIED_CONFIG,
  assertNotQuarantinedConfig,
  isQuarantinedConfig,
} from '../config/constants';
import { loadOwnLaunches } from '../lib/storage';

export type LaunchStatus = 'PENDING' | 'ACTIVE' | 'MIGRATION_READY' | 'MIGRATED' | 'FLAGGED' | 'UNKNOWN';

export type LaunchSummary = {
  id: string;
  tokenAddress: Address;
  curveAddress: Address;
  creatorAddress: Address;
  partnerAddress: Address | null;
  configId: string;
  configHash: string;
  protocolVersion: number;
  metadataUri: string;
  status: LaunchStatus;
  createdBlock: string | null;
  createdTxHash: string | null;
  canonicalPool: Address | null;
  blacklisted: boolean;
  quarantined: boolean;
  source: 'chain' | 'explorer' | 'local';
  // enrichment (filled in when readable; null = honestly unknown)
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  description: string | null;
  imageUrl: string | null;
  progressBps: number | null;
  /** Quote (WETH) raised toward graduation; null when unread/unknown. */
  progressCurrentWeth?: bigint | null;
  /** Quote (WETH) graduation threshold; null when unread/unknown. */
  progressTargetWeth?: bigint | null;
  /** Status came from the last-known-good cache (refresh read failed/lagged). */
  statusStale?: boolean;
};

export type CurveState = {
  configId: bigint;
  baseToken: Address;
  quoteToken: Address;
  creator: Address;
  /** Q64.64 sqrt price (sqrtPriceX64); see sqrtPriceToQuotePerBase. */
  sqrtPrice: bigint;
  status: number;
  currentFeeBps: number;
  baseReserve: bigint;
  quoteReserve: bigint;
  migrationQuoteThreshold: bigint;
  migrationBaseThreshold: bigint;
  canonicalPool: Address;
  partnerRecipient: Address;
  feeVault: Address;
  asOfBlock: bigint;
};

export type MigrationProgress = {
  ready: boolean;
  migrated: boolean;
  current: bigint;
  target: bigint;
  progressBps: number;
  canonicalPool: Address;
  asOfBlock: bigint;
};

export type QuoteResult = {
  amountIn: bigint;
  amountOut: bigint;
  amountLeft: bigint;
  fee: bigint;
  minimumAmountOut: bigint;
  fillKind: 'full' | 'graduation-boundary' | 'terminal-dust' | 'partial';
  asOfBlock: bigint;
};

/** Unsigned transaction for the user's wallet to sign. Never auto-sent. */
export type UnsignedTx = { to: Address; data: Hex; value?: bigint };

let publicClient: PublicClient | null = null;
export function getPublicClient(): PublicClient {
  if (!publicClient) {
    // Same fallback transport as wagmi reads: canonical GIWA RPC first,
    // Flashblocks RPC when the primary errors/times out/rate-limits.
    publicClient = createPublicClient({ chain: giwaSepolia, transport: giwaTransport });
  }
  return publicClient;
}

/**
 * Retry a read with exponential backoff + jitter before giving up.
 * The public GIWA RPC rate-limits bursts; a short backed-off retry
 * (on top of the transport fallback) rides out most hiccups so the UI
 * never has to show "unknown"/"read failed" for a transient blip.
 */
export async function withReadRetry<T>(
  fn: () => Promise<T>,
  attempts = 3,
  baseDelayMs = 700,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === attempts - 1) break;
      const delay = baseDelayMs * 2 ** attempt + Math.random() * 300;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastErr;
}

type Sdk = typeof import('@ammora-protocol/sdk');
let sdkPromise: Promise<Sdk> | null = null;
export function loadSdk(): Promise<Sdk> {
  if (!sdkPromise) sdkPromise = import('@ammora-protocol/sdk');
  return sdkPromise;
}

const LAUNCH_CREATED = parseAbiItem(
  'event LaunchCreated(address indexed token, address indexed curve, address indexed creator, uint256 configId, bytes32 configHash, uint16 protocolVersion, string metadataURI)',
);
const LAUNCH_CREATED_TOPIC =
  '0x0d8c51804d67b6aa256e855176d3b6f5d0cc3657138b63947cc9eb5a1908d00a' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;

function launchFromEvent(input: {
  token: Address;
  curve: Address;
  creator: Address;
  configId: bigint;
  configHash: string;
  protocolVersion: number;
  metadataUri: string;
  blockNumber: bigint | null;
  txHash: string | null;
  source: 'chain' | 'explorer';
}): LaunchSummary {
  const configId = input.configId.toString();
  return {
    id: `${input.token}-${input.blockNumber ?? 'x'}`,
    tokenAddress: input.token,
    curveAddress: input.curve,
    creatorAddress: input.creator,
    partnerAddress: null,
    configId,
    configHash: input.configHash,
    protocolVersion: input.protocolVersion,
    metadataUri: input.metadataUri,
    status: 'UNKNOWN', // derived from migration-progress enrichment
    createdBlock: input.blockNumber != null ? input.blockNumber.toString() : null,
    createdTxHash: input.txHash,
    canonicalPool: null,
    blacklisted: false,
    quarantined: isQuarantinedConfig({ configId, configHash: input.configHash }),
    source: input.source,
    name: null,
    symbol: null,
    decimals: null,
    description: null,
    imageUrl: null,
    progressBps: null,
  };
}

/**
 * Dedupe launches by token address (case-insensitive), keeping the
 * richest copy: chain/explorer data beats a locally saved stub, and
 * enriched fields (name/status/progress/pool) beat empty ones. Applied
 * at every merge point (log scan, explorer fallback, own-launch merge,
 * creator list) so the same token can never render twice. Distinct
 * tokens that merely share a name/symbol are NOT merged.
 */
export function dedupeLaunches(items: LaunchSummary[]): LaunchSummary[] {
  const score = (l: LaunchSummary) =>
    (l.source !== 'local' ? 8 : 0) +
    (l.metadataUri ? 4 : 0) +
    (l.name ? 2 : 0) +
    (l.status !== 'UNKNOWN' ? 2 : 0) +
    (l.progressBps != null ? 1 : 0) +
    (l.canonicalPool ? 1 : 0) +
    (l.imageUrl ? 1 : 0);
  const byToken = new Map<string, LaunchSummary>();
  for (const item of items) {
    const key = item.tokenAddress.toLowerCase();
    const prev = byToken.get(key);
    if (!prev) {
      byToken.set(key, item);
      continue;
    }
    // Richest copy is the base, but identity fields merge from ANY
    // copy — a winning copy with a failed name read must not discard
    // the name another copy resolved ("Unnamed" downgrade).
    const [base, other] = score(item) > score(prev) ? [item, prev] : [prev, item];
    byToken.set(key, {
      ...base,
      name: cleanStr(base.name) ?? cleanStr(other.name),
      symbol: cleanStr(base.symbol) ?? cleanStr(other.symbol),
      decimals: base.decimals ?? other.decimals,
      description: cleanStr(base.description) ?? cleanStr(other.description),
      imageUrl: cleanStr(base.imageUrl) ?? cleanStr(other.imageUrl),
      metadataUri: base.metadataUri || other.metadataUri,
      canonicalPool: base.canonicalPool ?? other.canonicalPool,
      createdBlock: base.createdBlock ?? other.createdBlock,
      createdTxHash: base.createdTxHash ?? other.createdTxHash,
      progressBps: base.progressBps ?? other.progressBps,
      progressCurrentWeth: base.progressCurrentWeth ?? other.progressCurrentWeth ?? null,
      progressTargetWeth: base.progressTargetWeth ?? other.progressTargetWeth ?? null,
      configId: base.configId !== '0' ? base.configId : other.configId,
      configHash: cleanStr(base.configHash) ?? cleanStr(other.configHash) ?? base.configHash,
    });
  }
  // Preserve first-seen order of each token.
  const seen = new Set<string>();
  const out: LaunchSummary[] = [];
  for (const item of items) {
    const key = item.tokenAddress.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(byToken.get(key)!);
  }
  return out;
}

/* ---------------- on-chain listing (factory logs, recent-first) ---------------- */

export type LaunchPage = {
  items: LaunchSummary[];
  /** Pass back as `beforeBlock` to scan further into the past. Null = reached factory start. */
  nextBeforeBlock: string | null;
  headBlock: string;
  scannedToBlock: string;
  source: 'chain' | 'explorer';
};

const PAGE_TARGET = 24; // launches per page (scan chunks until reached)
const MAX_CHUNKS_PER_PAGE = 8; // ≤ ~80k blocks per page request

/**
 * Scan factory LaunchCreated logs backwards from `beforeBlock` (default: head)
 * in ≤9,999-block chunks until PAGE_TARGET launches are found or the chunk
 * budget is spent. Falls back to the Blockscout logs API if RPC logs fail.
 */
export async function fetchLaunchPage(opts?: {
  beforeBlock?: bigint;
  creator?: Address;
}): Promise<LaunchPage> {
  const client = getPublicClient();
  const head = await client.getBlockNumber();
  let to = opts?.beforeBlock != null && opts.beforeBlock < head ? opts.beforeBlock : head;
  const items: LaunchSummary[] = [];
  let scannedTo = to;
  try {
    for (let chunk = 0; chunk < MAX_CHUNKS_PER_PAGE && to >= FACTORY_START_BLOCK; chunk++) {
      const from = to - LOG_CHUNK_BLOCKS + 1n > FACTORY_START_BLOCK ? to - LOG_CHUNK_BLOCKS + 1n : FACTORY_START_BLOCK;
      const logs = await client.getLogs({
        address: AUTO_ROUTE.launchFactory,
        event: LAUNCH_CREATED,
        args: opts?.creator ? { creator: opts.creator } : undefined,
        fromBlock: from,
        toBlock: to,
      });
      scannedTo = from;
      for (const log of [...logs].reverse()) {
        if (!log.args.token || !log.args.curve || !log.args.creator) continue;
        items.push(
          launchFromEvent({
            token: log.args.token,
            curve: log.args.curve,
            creator: log.args.creator,
            configId: log.args.configId ?? 0n,
            configHash: log.args.configHash ?? '',
            protocolVersion: log.args.protocolVersion ?? 0,
            metadataUri: log.args.metadataURI ?? '',
            blockNumber: log.blockNumber,
            txHash: log.transactionHash,
            source: 'chain',
          }),
        );
      }
      if (items.length >= PAGE_TARGET || from <= FACTORY_START_BLOCK) break;
      to = from - 1n;
    }
  } catch (err) {
    if (items.length === 0) return fetchLaunchPageFromExplorer(head, opts?.creator);
    throw err;
  }
  const reachedStart = scannedTo <= FACTORY_START_BLOCK;
  return {
    items: dedupeLaunches(items),
    nextBeforeBlock: reachedStart ? null : (scannedTo - 1n).toString(),
    headBlock: head.toString(),
    scannedToBlock: scannedTo.toString(),
    source: 'chain',
  };
}

/** Blockscout fallback: factory logs filtered by LaunchCreated topic. */
async function fetchLaunchPageFromExplorer(head: bigint, creator?: Address): Promise<LaunchPage> {
  const url =
    `${GIWA_EXPLORER_URL}/api/v2/addresses/${AUTO_ROUTE.launchFactory}/logs` +
    `?topic=${LAUNCH_CREATED_TOPIC}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Explorer fallback failed (HTTP ${res.status}).`);
  const json = (await res.json()) as {
    items?: Array<{
      block_number?: number;
      transaction_hash?: string;
      decoded?: { parameters?: Array<{ name: string; value: string }> };
    }>;
  };
  const items: LaunchSummary[] = [];
  for (const it of json.items ?? []) {
    const p = new Map((it.decoded?.parameters ?? []).map((x) => [x.name, x.value]));
    const token = p.get('token');
    const curve = p.get('curve');
    const creatorAddr = p.get('creator');
    if (!token || !curve || !creatorAddr) continue;
    if (creator && creatorAddr.toLowerCase() !== creator.toLowerCase()) continue;
    items.push(
      launchFromEvent({
        token: token as Address,
        curve: curve as Address,
        creator: creatorAddr as Address,
        configId: BigInt(p.get('configId') ?? '0'),
        configHash: p.get('configHash') ?? '',
        protocolVersion: Number(p.get('protocolVersion') ?? 0),
        metadataUri: p.get('metadataURI') ?? '',
        blockNumber: it.block_number != null ? BigInt(it.block_number) : null,
        txHash: it.transaction_hash ?? null,
        source: 'explorer',
      }),
    );
  }
  return {
    items: dedupeLaunches(items),
    nextBeforeBlock: null, // explorer pagination not wired; RPC path is primary
    headBlock: head.toString(),
    scannedToBlock: items.length ? (items[items.length - 1].createdBlock ?? head.toString()) : head.toString(),
    source: 'explorer',
  };
}

/** Creator's launches: indexed-topic log scan (creator is an indexed arg). */
export async function fetchCreatorLaunches(creator: Address): Promise<LaunchSummary[]> {
  const page = await fetchLaunchPage({ creator });
  return page.items;
}

export async function fetchChainHead(): Promise<{ blockNumber: string }> {
  const head = await getPublicClient().getBlockNumber();
  return { blockNumber: head.toString() };
}

/**
 * Metadata URI for one launch, from its LaunchCreated event.
 * The factory/curve expose no metadata getter (it lives only in the event),
 * and an eth_getLogs scan for an old token would need hundreds of 10k-block
 * chunks. Instead: Blockscout knows the token's creation tx (the factory
 * created it), and that tx's receipt carries the LaunchCreated log.
 * Verified live for $TAVERN: metadata image is a 64×64 mascot data-URI.
 * Cached per token; any failure returns null and the UI keeps its honest
 * initials fallback — never a guessed logo.
 */
type CreationMetadata =
  | { metadataUri: string; blockNumber: bigint; txHash: string }
  /** Creation tx read fine but carries no Ammora LaunchCreated for this
   * token (other launchpad) — a confirmed answer, safe to remember. */
  | 'none'
  /** Explorer/RPC failure — unknown, must stay retryable. */
  | null;

const creationMetaCache = new Map<string, Promise<CreationMetadata>>();

function fetchCreationMetadata(token: Address) {
  const key = token.toLowerCase();
  let cached = creationMetaCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(`${GIWA_EXPLORER_URL}/api/v2/addresses/${token}`, {
          signal: ctrl.signal,
        });
        clearTimeout(t);
        if (!res.ok) return null;
        const json = (await res.json()) as { creation_transaction_hash?: string | null };
        const txHash = json.creation_transaction_hash;
        if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) return null;
        const receipt = await getPublicClient().getTransactionReceipt({
          hash: txHash as Hex,
        });
        for (const log of receipt.logs) {
          if (log.address.toLowerCase() !== AUTO_ROUTE.launchFactory.toLowerCase()) continue;
          if (log.topics[0] !== LAUNCH_CREATED_TOPIC) continue;
          const decoded = decodeEventLog({
            abi: [LAUNCH_CREATED],
            data: log.data,
            topics: log.topics,
          });
          if (decoded.args.token?.toLowerCase() !== key) continue;
          return {
            metadataUri: decoded.args.metadataURI ?? '',
            blockNumber: receipt.blockNumber,
            txHash,
          };
        }
        return 'none';
      } catch {
        return null;
      }
    })();
    creationMetaCache.set(key, cached);
    // Failures are not answers: evict so the next caller retries
    // instead of initials sticking for the whole session.
    void cached.then((result) => {
      if (result === null && creationMetaCache.get(key) === cached) {
        creationMetaCache.delete(key);
      }
    });
  }
  return cached;
}

/**
 * Logos for activity rows (Hot/Gainers/Losers/Graduated). Those rows are
 * built from swap events, not the listing scan, so a token older than the
 * scanned history never had its LaunchCreated metadata read — its logo
 * only existed if the identity cache happened to know it, and initials
 * showed forever even when the token HAS an image (verified 10 Dec 2026:
 * ~14% of recent launches carry one; the rest truly have none — metadata
 * keys are just name/symbol/description, and non-Ammora pool tokens like
 * WOWO/NUMEN/ASHN have no LaunchCreated at all).
 *
 * Resolution order per token: identity cache → creation metadata
 * (Blockscout creation tx → LaunchCreated metadataURI → image field).
 * Positives persist into the identity cache; confirmed-no-image tokens
 * are remembered for the session so refreshes don't re-ask the explorer.
 * Best-effort and concurrency-capped; failures simply leave initials.
 */
const logoCheckedNoImage = new Set<string>();

export async function fetchTokenLogos(
  tokens: Address[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const missing: Address[] = [];
  for (const token of tokens) {
    const key = token.toLowerCase();
    if (out[key] || missing.some((m) => m.toLowerCase() === key)) continue;
    const cached = cachedIdentity(token)?.imageUrl;
    if (cached) out[key] = cached;
    else if (!logoCheckedNoImage.has(key)) missing.push(token);
  }
  let cursor = 0;
  const resolved: Array<{ tokenAddress: Address; imageUrl: string }> = [];
  await Promise.all(
    Array.from({ length: Math.min(4, missing.length) }, async () => {
      while (cursor < missing.length) {
        const token = missing[cursor++];
        const key = token.toLowerCase();
        const creation = await fetchCreationMetadata(token);
        if (creation === 'none') {
          // Other launchpad — no Ammora metadata exists to carry a logo.
          logoCheckedNoImage.add(key);
          continue;
        }
        if (!creation) continue; // explorer/RPC failure — retry next time
        const meta = await fetchMetadata(creation.metadataUri);
        const image = cleanStr(meta.imageUrl);
        if (image) {
          out[key] = image;
          resolved.push({ tokenAddress: token, imageUrl: image });
        } else if (
          !creation.metadataUri ||
          creation.metadataUri.startsWith('data:application/json')
        ) {
          // Inline metadata read deterministically: no image field means
          // the token truly has no logo. (https/ipfs metadata failures
          // stay retryable instead of being remembered as no-logo.)
          logoCheckedNoImage.add(key);
        }
      }
    }),
  );
  if (resolved.length > 0) rememberIdentities(resolved);
  return out;
}

/**
 * Resolve one launch by token OR curve address via factory registry reads +
 * curve state. No log scan, works for launches of any age.
 */
export async function fetchLaunch(tokenOrCurve: Address): Promise<LaunchSummary> {
  const sdk = await loadSdk();
  const client = getPublicClient();
  const factoryAbi = sdk.ammoraLaunchFactoryV4Abi;
  const curveForToken = (await client.readContract({
    address: AUTO_ROUTE.launchFactory,
    abi: factoryAbi,
    functionName: 'curveForToken',
    args: [tokenOrCurve],
  })) as Address;
  let token = tokenOrCurve;
  let curve = curveForToken;
  if (!curve || curve === ZERO) {
    const tokenForCurve = (await client.readContract({
      address: AUTO_ROUTE.launchFactory,
      abi: factoryAbi,
      functionName: 'tokenForCurve',
      args: [tokenOrCurve],
    })) as Address;
    if (!tokenForCurve || tokenForCurve === ZERO) {
      throw new Error('No Ammora V4 launch found for this address on GIWA Sepolia.');
    }
    token = tokenForCurve;
    curve = tokenOrCurve;
  }
  const state = await fetchCurveState(curve);
  let configHash = '';
  try {
    configHash = (await client.readContract({
      address: AUTO_ROUTE.configRegistry,
      abi: sdk.ammoraLaunchConfigRegistryV4Abi,
      functionName: 'configHash',
      args: [state.configId],
    })) as string;
  } catch {
    /* hash unreadable — quarantine check still applies by configId */
  }
  // Logo/description live in the LaunchCreated metadata — fetch it so the
  // token page + featured card render the real image, not initials.
  const creationRaw = await fetchCreationMetadata(token);
  const creation = creationRaw && creationRaw !== 'none' ? creationRaw : null;
  const launch = launchFromEvent({
    token,
    curve,
    creator: state.creator,
    configId: state.configId,
    configHash,
    protocolVersion: 4,
    metadataUri: creation?.metadataUri ?? '',
    blockNumber: creation?.blockNumber ?? null,
    txHash: creation?.txHash ?? null,
    source: 'chain',
  });
  launch.partnerAddress = state.partnerRecipient;
  launch.canonicalPool = state.canonicalPool !== ZERO ? state.canonicalPool : null;
  return launch;
}

/** Merge chain listing with locally persisted own launches (dedupe by token). */
export function mergeWithOwnLaunches(chainItems: LaunchSummary[]): LaunchSummary[] {
  const seen = new Set(chainItems.map((l) => l.tokenAddress.toLowerCase()));
  const own: LaunchSummary[] = loadOwnLaunches()
    .filter((l) => !seen.has(l.tokenAddress.toLowerCase()))
    .map((l) => ({
      id: `local-${l.tokenAddress}`,
      tokenAddress: l.tokenAddress,
      curveAddress: l.curveAddress,
      creatorAddress: l.creatorAddress,
      partnerAddress: null,
      configId: l.configId,
      configHash: l.configHash,
      protocolVersion: 4,
      metadataUri: '',
      status: 'UNKNOWN' as LaunchStatus,
      createdBlock: null,
      createdTxHash: l.createdTxHash ?? null,
      canonicalPool: null,
      blacklisted: false,
      quarantined: isQuarantinedConfig({ configId: l.configId, configHash: l.configHash }),
      source: 'local' as const,
      name: l.name ?? null,
      symbol: l.symbol ?? null,
      decimals: null,
      description: null,
      imageUrl: l.imageUrl ?? null,
      progressBps: null,
    }));
  return dedupeLaunches([...own, ...chainItems]);
}

/* ---------------- enrichment: ERC-20 identity + metadata JSON ---------------- */

function metadataUrl(uri: string): string | null {
  if (!uri) return null;
  if (uri.startsWith('ipfs://')) return `https://ipfs.io/ipfs/${uri.slice('ipfs://'.length)}`;
  if (uri.startsWith('https://') || uri.startsWith('http://')) return uri;
  return null;
}

function parseMetadataJson(json: Record<string, unknown>): Partial<LaunchSummary> {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const image =
    str(json.image) ?? str(json.imageUrl) ?? str(json.image_url) ?? str(json.logo) ??
    str(json.logoUrl) ?? str(json.icon);
  return {
    name: str(json.name),
    symbol: str(json.symbol),
    description: str(json.description),
    // data: image URIs render fine in <img>; https/ipfs normalized
    imageUrl: image ? (image.startsWith('data:image/') ? image : metadataUrl(image) ?? image) : null,
  };
}

async function fetchMetadata(uri: string): Promise<Partial<LaunchSummary>> {
  if (!uri) return {};
  // Inline metadata — the common case for live GIWA launches.
  if (uri.startsWith('data:application/json')) {
    try {
      const comma = uri.indexOf(',');
      if (comma < 0) return {};
      const payload = uri.slice(comma + 1);
      let text: string;
      if (uri.slice(0, comma).includes('base64')) {
        text = atob(payload);
      } else {
        // Some launchers embed raw (unencoded) JSON — decodeURIComponent
        // throws on a stray '%' in e.g. a description, so fall back raw.
        try {
          text = decodeURIComponent(payload);
        } catch {
          text = payload;
        }
      }
      return parseMetadataJson(JSON.parse(text) as Record<string, unknown>);
    } catch {
      return {};
    }
  }
  const url = metadataUrl(uri);
  if (!url) return {};
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return {};
    return parseMetadataJson((await res.json()) as Record<string, unknown>);
  } catch {
    return {};
  }
}

/**
 * Enrich launches with ERC-20 name/symbol/decimals + metadata.
 * A listing page can hold far more than PAGE_TARGET items (one 9,999-block
 * chunk returned 75 launches live), so there is NO small default cap:
 * identity reads are batched through Multicall3 in sequential chunks of
 * 20 tokens (60 calls) — a handful of RPC requests for the whole page.
 * Failures leave fields null — the UI shows address-based fallbacks.
 */
export async function enrichLaunches(
  items: LaunchSummary[],
  limit = Number.POSITIVE_INFINITY,
): Promise<LaunchSummary[]> {
  const slice = items.slice(0, limit);
  const rest = items.slice(limit);
  const client = getPublicClient();
  // Identity never downgrades: fill from the persistent cache first
  // (seeded from holdings LKG/logos/own launches), remember anything
  // already known, and only read what is still missing.
  const seeded = applyCachedIdentities(slice);
  rememberIdentities(seeded);
  const erc20: Array<{ name: string | null; symbol: string | null; decimals: number | null }> =
    seeded.map((l) => ({
      name: cleanStr(l.name),
      symbol: cleanStr(l.symbol),
      decimals: l.decimals,
    }));
  const readIdentityBatch = async (indexes: number[]) => {
    const contracts = indexes.flatMap((i) => [
      { address: seeded[i].tokenAddress, abi: erc20Abi, functionName: 'name' as const },
      { address: seeded[i].tokenAddress, abi: erc20Abi, functionName: 'symbol' as const },
      { address: seeded[i].tokenAddress, abi: erc20Abi, functionName: 'decimals' as const },
    ]);
    const results = await withReadRetry(() =>
      client.multicall({ contracts, allowFailure: true }),
    );
    indexes.forEach((i, j) => {
      // Per-call failures inside an allowFailure multicall do not
      // throw, so withReadRetry alone never sees them — empty/failed
      // fields stay null here and the retry rounds below re-read
      // exactly those tokens. Empty strings count as unknown.
      erc20[i] = {
        name: erc20[i].name ?? (results[j * 3]?.status === 'success' ? cleanStr(String(results[j * 3].result)) : null),
        symbol: erc20[i].symbol ?? (results[j * 3 + 1]?.status === 'success' ? cleanStr(String(results[j * 3 + 1].result)) : null),
        decimals: erc20[i].decimals ?? (results[j * 3 + 2]?.status === 'success' ? Number(results[j * 3 + 2].result) : null),
      };
    });
  };
  const TOKENS_PER_BATCH = 20;
  const all = seeded.map((_, i) => i);
  for (let start = 0; start < all.length; start += TOKENS_PER_BATCH) {
    try {
      await readIdentityBatch(all.slice(start, start + TOKENS_PER_BATCH));
    } catch {
      /* batch RPC failure — retry rounds + identity cache cover it */
    }
  }
  // Identity retry rounds: re-read only tokens still missing a
  // name/symbol, in smaller batches with backoff. A transient
  // rate-limit must not leave a known token "Unnamed".
  for (let round = 0; round < 2; round++) {
    const missing = all.filter((i) => !erc20[i].name || !erc20[i].symbol);
    if (missing.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 700 * 2 ** round));
    for (let start = 0; start < missing.length; start += 5) {
      try {
        await readIdentityBatch(missing.slice(start, start + 5));
      } catch {
        /* keep nulls; cache fill below still applies */
      }
    }
  }
  // Metadata: data: URIs parse locally (the common case); https/ipfs
  // fetches are concurrency-capped so a big page can't burst the network.
  const metas: Array<Partial<LaunchSummary>> = seeded.map(() => ({}));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(8, seeded.length) }, async () => {
      while (cursor < seeded.length) {
        const i = cursor++;
        metas[i] = await fetchMetadata(seeded[i].metadataUri);
      }
    }),
  );
  const enriched = seeded.map((l, i) => ({
    ...l,
    name: cleanStr(l.name) ?? erc20[i].name ?? cleanStr(metas[i].name) ?? null,
    symbol: cleanStr(l.symbol) ?? erc20[i].symbol ?? cleanStr(metas[i].symbol) ?? null,
    decimals: l.decimals ?? erc20[i].decimals,
    description: cleanStr(l.description) ?? cleanStr(metas[i].description) ?? null,
    imageUrl: cleanStr(l.imageUrl) ?? cleanStr(metas[i].imageUrl) ?? null,
  }));
  // Persist every resolved identity, then fill any still-missing
  // field from the cache — a failed read can never downgrade a
  // previously resolved name/symbol/logo/config to "Unnamed".
  const identityCache = rememberIdentities(enriched);
  const filled = enriched.map((l) => withCachedIdentity(l, identityCache));
  return [...filled, ...applyCachedIdentities(rest)];
}

/* ---------------- curve reads (V4) ---------------- */

async function curveClient(curve: Address) {
  const sdk = await loadSdk();
  // Cross-check pinned addresses against the SDK catalog entry.
  const dep = sdk.giwaSepoliaAutoRouteDeployment;
  const launchFactory = (dep?.contracts?.launch?.factory ?? AUTO_ROUTE.launchFactory) as Address;
  const feePolicy = (dep?.contracts?.launch?.feePolicy ?? AUTO_ROUTE.feePolicy) as Address;
  return new sdk.AmmoraV4LaunchCurveClient(getPublicClient(), curve, { launchFactory, feePolicy });
}

export async function fetchCurveState(curve: Address): Promise<CurveState> {
  const client = await curveClient(curve);
  const block = await getPublicClient().getBlockNumber();
  const s = await client.getStateAtBlock(block);
  return {
    configId: s.configId,
    baseToken: s.baseToken,
    quoteToken: s.quoteToken,
    creator: s.creator,
    sqrtPrice: s.sqrtPrice,
    status: s.status,
    currentFeeBps: s.currentFeeBps,
    baseReserve: s.baseReserve,
    quoteReserve: s.quoteReserve,
    migrationQuoteThreshold: s.migrationQuoteThreshold,
    migrationBaseThreshold: s.migrationBaseThreshold,
    canonicalPool: s.canonicalPool,
    partnerRecipient: s.partnerRecipient,
    feeVault: s.feeVault,
    asOfBlock: s.asOfBlock,
  };
}

export async function fetchMigrationProgress(curve: Address): Promise<MigrationProgress> {
  const client = await curveClient(curve);
  const block = await getPublicClient().getBlockNumber();
  const p = await client.getMigrationProgressAtBlock(block);
  // Terminal states are 100% by definition. Post-migration quoteReserve is
  // 0 (reserves moved to the pool), so any reserve/threshold ratio reads
  // 0% — never let that contradict the Graduated state.
  const progressBps = p.migrated || p.ready ? 10000 : p.progressBps;
  return { ...p, progressBps, canonicalPool: p.canonicalPool as Address };
}

/**
 * Human price (quote token per 1 base token, both in whole-token units)
 * from a Q64.64 sqrt price, scaled by 1e18. Mirrors the SDK's own
 * encodePrice/priceReport math: price = sqrt^2 * 10^baseDec /
 * (2^128 * 10^quoteDec). Returns null for a zero/unreadable sqrt price —
 * callers must show "unavailable", never a guessed number.
 */
export function sqrtPriceToQuotePerBase(
  sqrtPrice: bigint | null | undefined,
  baseDecimals: number | null | undefined,
  quoteDecimals = 18,
): bigint | null {
  if (!sqrtPrice || sqrtPrice === 0n || baseDecimals == null) return null;
  const numerator = sqrtPrice * sqrtPrice * 10n ** BigInt(baseDecimals) * 10n ** 18n;
  const denominator = 2n ** 128n * 10n ** BigInt(quoteDecimals);
  const scaled = numerator / denominator;
  return scaled === 0n ? null : scaled;
}

export type PoolStats = {
  baseToken: Address;
  quoteToken: Address;
  /** Q64.64 sqrt price, same encoding as the launch curve. */
  sqrtPrice: bigint;
  reserveBase: bigint;
  reserveQuote: bigint;
  feeBps: number | null;
};

const ARL_POOL_ABI = parseAbi([
  'function sqrtPrice() view returns (uint128)',
  'function baseToken() view returns (address)',
  'function quoteToken() view returns (address)',
  'function reserveBase() view returns (uint256)',
  'function reserveQuote() view returns (uint256)',
  'function feeBps() view returns (uint16)',
]);

/**
 * Live ARL pool state for a graduated launch (one Multicall3 request).
 * Verified against the $TAVERN pool 0x2147…5429: sqrtPrice exactly 2.0
 * (Q64.64), reserves 998,000 TAVERN / 0.003992 WETH, feeBps 100.
 * Throws if the core reads fail; UI keeps the stats row and says the
 * pool price couldn't be read instead of hiding it.
 */
export async function fetchPoolStats(pool: Address): Promise<PoolStats> {
  const client = getPublicClient();
  const fns = ['sqrtPrice', 'baseToken', 'quoteToken', 'reserveBase', 'reserveQuote', 'feeBps'] as const;
  const results = await client.multicall({
    contracts: fns.map((functionName) => ({ address: pool, abi: ARL_POOL_ABI, functionName })),
    allowFailure: true,
  });
  const [sqrtPrice, baseToken, quoteToken, reserveBase, reserveQuote, feeBps] = results;
  if (
    sqrtPrice?.status !== 'success' ||
    baseToken?.status !== 'success' ||
    quoteToken?.status !== 'success' ||
    reserveBase?.status !== 'success' ||
    reserveQuote?.status !== 'success'
  ) {
    throw new Error('Pool state could not be read from GIWA Sepolia RPC.');
  }
  return {
    sqrtPrice: sqrtPrice.result as bigint,
    baseToken: baseToken.result as Address,
    quoteToken: quoteToken.result as Address,
    reserveBase: reserveBase.result as bigint,
    reserveQuote: reserveQuote.result as bigint,
    feeBps: feeBps?.status === 'success' ? Number(feeBps.result) : null,
  };
}

/**
 * Progress + derived status for listing cards (V4).
 * Status is derived from the curve read itself (migrated/ready), never
 * guessed: a successful read on a non-ready curve means it is live.
 *
 * Batched through Multicall3: only the 6 fields progress needs per curve
 * (status, quoteReserve, migrationQuoteThreshold, sqrtPrice,
 * launchContext→migrationSqrtPrice, canonicalPool), 10 curves per RPC
 * request, sequential batches. The previous implementation called the
 * SDK's getMigrationProgressAtBlock per card — 18 parallel eth_calls +
 * a getBlockNumber each, ~456 burst requests for 24 cards — so the RPC
 * rate-limited most of them and cards showed "Status unknown".
 * Progress formula mirrors the SDK exactly.
 */
export async function enrichProgress(
  items: LaunchSummary[],
  limit = Number.POSITIVE_INFINITY,
): Promise<LaunchSummary[]> {
  const targets = items.slice(0, limit);
  const rest = items.slice(limit);
  const eligible = targets.filter((l) => l.protocolVersion === 4 && !l.quarantined);
  if (eligible.length === 0) return applyCachedIdentities(items);
  const sdk = await loadSdk();
  const client = getPublicClient();
  const abi = sdk.ammoraLaunchPoolV4Abi;
  const FNS = [
    'status',
    'quoteReserve',
    'migrationQuoteThreshold',
    'sqrtPrice',
    'launchContext',
    'canonicalPool',
  ] as const;
  const byToken = new Map<string, LaunchSummary>();
  const CURVES_PER_BATCH = 10;
  for (let start = 0; start < eligible.length; start += CURVES_PER_BATCH) {
    const batch = eligible.slice(start, start + CURVES_PER_BATCH);
    let results;
    try {
      results = await withReadRetry(() =>
        client.multicall({
          contracts: batch.flatMap((l) =>
            FNS.map((functionName) => ({ address: l.curveAddress, abi, functionName })),
          ),
          allowFailure: true,
        }),
      );
    } catch {
      continue; // batch unreadable after retries — cached status fills in below
    }
    batch.forEach((l, j) => {
      const r = results.slice(j * FNS.length, (j + 1) * FNS.length);
      if (r[0]?.status !== 'success') return;
      const status = Number(r[0].result);
      const quoteReserve = r[1]?.status === 'success' ? (r[1].result as bigint) : 0n;
      const quoteThreshold = r[2]?.status === 'success' ? (r[2].result as bigint) : 0n;
      const sqrtPrice = r[3]?.status === 'success' ? (r[3].result as bigint) : 0n;
      const migrationSqrtPrice =
        r[4]?.status === 'success'
          ? ((r[4].result as readonly unknown[])[3] as bigint)
          : 0n;
      const pool = r[5]?.status === 'success' ? (r[5].result as Address) : null;
      const migrated = status === 3;
      const ready = status === 2;
      const usesQuote = quoteThreshold !== 0n;
      const current = usesQuote ? quoteReserve : sqrtPrice;
      const target = usesQuote ? quoteThreshold : migrationSqrtPrice;
      const progressBps =
        migrated || status >= 2 || current >= target
          ? 10000
          : target === 0n
            ? 0
            : Number((current * 10000n) / target);
      byToken.set(l.tokenAddress.toLowerCase(), {
        ...l,
        progressBps,
        progressCurrentWeth: usesQuote ? (migrated || ready ? quoteThreshold : quoteReserve) : null,
        progressTargetWeth: usesQuote ? quoteThreshold : null,
        status: (migrated ? 'MIGRATED' : ready ? 'MIGRATION_READY' : 'ACTIVE') as LaunchStatus,
        canonicalPool: pool && pool !== ZERO ? pool : l.canonicalPool,
      });
    });
  }
  const merged = [
    ...targets.map((l) => byToken.get(l.tokenAddress.toLowerCase()) ?? l),
    ...rest,
  ];
  // Never downgrade: remember freshly resolved statuses, then fill any
  // UNKNOWN/less-advanced status from the last-known-good cache (marked
  // statusStale) instead of flashing "Status unknown" on an RPC hiccup.
  rememberLaunchStatuses(merged);
  rememberIdentities(merged);
  return applyCachedIdentities(applyCachedStatuses(merged));
}

/** Real exact-input quote read. Throws for quarantined curves. Never sends. */
export async function fetchQuote(input: {
  launch: LaunchSummary;
  amountIn: string;
  amountInDecimals: number;
  baseForQuote: boolean;
  slippageBps: number;
}): Promise<QuoteResult> {
  assertNotQuarantinedConfig({ configId: input.launch.configId, configHash: input.launch.configHash });
  const sdk = await loadSdk();
  const client = await curveClient(input.launch.curveAddress);
  const amountIn = parseUnits(input.amountIn, input.amountInDecimals);
  const block = await getPublicClient().getBlockNumber();
  const quote = await client.quoteExactInputAtBlock(amountIn, input.baseForQuote, block);
  const fill = sdk.classifyAmmoraV4ExactInputFill(quote, input.baseForQuote);
  const minimumAmountOut = (quote.amountOut * BigInt(10000 - input.slippageBps)) / 10000n;
  return {
    amountIn: quote.amountIn,
    amountOut: quote.amountOut,
    amountLeft: quote.amountLeft,
    fee: quote.fee,
    minimumAmountOut,
    fillKind: fill.kind,
    asOfBlock: quote.asOfBlock,
  };
}

/* ---------------- portfolio holdings ---------------- */

/**
 * ERC-20 balances for one owner across many tokens, batched through
 * Multicall3 in sequential chunks (50 balanceOf calls per request).
 * Failed reads are omitted from the map — never reported as zero, so the
 * UI can stay honest about what it could not check.
 */
export async function fetchTokenBalances(
  owner: Address,
  tokens: Address[],
): Promise<Map<string, bigint>> {
  const client = getPublicClient();
  const balances = new Map<string, bigint>();
  const TOKENS_PER_BATCH = 50;
  for (let start = 0; start < tokens.length; start += TOKENS_PER_BATCH) {
    const batch = tokens.slice(start, start + TOKENS_PER_BATCH);
    try {
      const results = await client.multicall({
        contracts: batch.map((token) => ({
          address: token,
          abi: erc20Abi,
          functionName: 'balanceOf' as const,
          args: [owner] as const,
        })),
        allowFailure: true,
      });
      batch.forEach((token, j) => {
        if (results[j]?.status === 'success') {
          balances.set(token.toLowerCase(), results[j].result as bigint);
        }
      });
    } catch {
      /* batch RPC failure — those tokens stay unchecked, not zero */
    }
  }
  return balances;
}

export type ExplorerHoldings = {
  /** Ammora launch summaries for tokens the wallet actually holds. */
  launches: LaunchSummary[];
  /** ERC-20s with a positive balance per the explorer (incl. non-Ammora). */
  explorerTokenCount: number;
};

const FACTORY_CURVE_ABI = parseAbi([
  'function curveForToken(address token) view returns (address)',
]);

/**
 * Discover held Ammora launch tokens via the Blockscout token-balances
 * index, so holdings are complete regardless of launch age — the
 * Discover scan-back only covers recent launches, which pushed older
 * buys (e.g. GMIG/GTEST) out of Portfolio. Explorer ERC-20 balances are
 * intersected with the Ammora factory (curveForToken != 0 = a launch
 * token; WETH and unrelated ERC-20s/NFTs are excluded), then each held
 * launch is resolved with fetchLaunch for real metadata/status/config.
 * Balances themselves are still verified on-chain via Multicall3
 * balanceOf in fetchTokenBalances — the explorer only discovers
 * candidates. Returns null when the explorer is unreachable so callers
 * fall back to the scan-based candidate list.
 */
export async function fetchExplorerHoldings(
  owner: Address,
): Promise<ExplorerHoldings | null> {
  let items: Array<{
    value?: string;
    token?: {
      address_hash?: string;
      type?: string;
    };
  }>;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(
      `${GIWA_EXPLORER_URL}/api/v2/addresses/${owner}/token-balances`,
      { signal: ctrl.signal },
    );
    clearTimeout(t);
    if (!res.ok) return null;
    const json = (await res.json()) as unknown;
    if (!Array.isArray(json)) return null;
    items = json;
  } catch {
    return null;
  }

  const weth = AUTO_ROUTE.wrappedNative.toLowerCase();
  const held: Address[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const addr = it.token?.address_hash;
    if (!addr || !/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
    if (it.token?.type && it.token.type !== 'ERC-20') continue;
    let value = 0n;
    try {
      value = BigInt(it.value ?? '0');
    } catch {
      continue;
    }
    if (value <= 0n) continue;
    const key = addr.toLowerCase();
    if (key === weth || seen.has(key)) continue;
    seen.add(key);
    held.push(addr as Address);
  }

  // Which of these are Ammora launch tokens? Factory registry check,
  // batched through Multicall3. Failed reads stay unknown (excluded
  // here; the scan-based candidates may still cover them).
  const client = getPublicClient();
  const ammoraTokens: Address[] = [];
  const TOKENS_PER_BATCH = 50;
  for (let start = 0; start < held.length; start += TOKENS_PER_BATCH) {
    const batch = held.slice(start, start + TOKENS_PER_BATCH);
    try {
      const results = await client.multicall({
        contracts: batch.map((token) => ({
          address: AUTO_ROUTE.launchFactory,
          abi: FACTORY_CURVE_ABI,
          functionName: 'curveForToken' as const,
          args: [token] as const,
        })),
        allowFailure: true,
      });
      batch.forEach((token, j) => {
        const r = results[j];
        if (r?.status === 'success' && (r.result as Address) !== ZERO) {
          ammoraTokens.push(token);
        }
      });
    } catch {
      /* batch RPC failure — those tokens stay undiscovered this round */
    }
  }

  // Resolve each held launch (metadata/status/config). Cap the fan-out;
  // a wallet holding more launch tokens than this still gets the scan
  // candidates for the rest.
  const settled = await Promise.allSettled(
    ammoraTokens.slice(0, 50).map((token) => fetchLaunch(token)),
  );
  const launches = settled
    .filter(
      (s): s is PromiseFulfilledResult<LaunchSummary> => s.status === 'fulfilled',
    )
    .map((s) => s.value);
  return { launches: dedupeLaunches(launches), explorerTokenCount: held.length };
}

/* ---------------- fee claims ---------------- */

export async function fetchClaimableFees(input: {
  feeVault: Address;
  beneficiary: Address;
  feeTokens: Address[];
}): Promise<Array<{ token: Address; amount: bigint }>> {
  const sdk = await loadSdk();
  const client = getPublicClient();
  const results = await withReadRetry(() =>
    client.multicall({
      contracts: input.feeTokens.map((token) => ({
        address: input.feeVault,
        abi: sdk.feeVaultAbi,
        functionName: 'claimable' as const,
        args: [token, input.beneficiary] as const,
      })),
      allowFailure: true,
    }),
  );
  // A failed claimable read must throw (→ query retry / last-known-good),
  // never masquerade as 0 claimable.
  if (results.some((r) => r?.status !== 'success')) {
    throw new Error('Claimable-fee read failed on GIWA Sepolia RPC.');
  }
  return input.feeTokens.map((token, i) => ({
    token,
    amount: results[i].result as bigint,
  }));
}

/* ---------------- execution plans (unsigned; user signs) ---------------- */

/** Simulate a transaction with eth_call + gas estimate. Throws readable errors. */
export async function simulateTx(input: {
  account: Address;
  tx: UnsignedTx;
}): Promise<{ gasEstimate: bigint }> {
  const client = getPublicClient();
  await client.call({
    account: input.account,
    to: input.tx.to,
    data: input.tx.data,
    value: input.tx.value ?? 0n,
  });
  const gasEstimate = await client.estimateGas({
    account: input.account,
    to: input.tx.to,
    data: input.tx.data,
    value: input.tx.value ?? 0n,
  });
  return { gasEstimate };
}

export async function fetchAllowance(input: {
  token: Address;
  owner: Address;
  spender: Address;
}): Promise<bigint> {
  return getPublicClient().readContract({
    address: input.token,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [input.owner, input.spender],
  });
}

/** Exact-amount ERC-20 approval (never unlimited). */
export function buildApproveTx(input: { token: Address; spender: Address; amount: bigint }): UnsignedTx {
  return {
    to: input.token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [input.spender, input.amount] }),
  };
}

const WETH_DEPOSIT_ABI = [parseAbiItem('function deposit() payable')] as const;

/** Wrap native ETH → WETH via the OP-Stack WETH predeploy deposit(). */
export function buildWrapTx(amountWei: bigint): UnsignedTx {
  return {
    to: AUTO_ROUTE.wrappedNative,
    data: encodeFunctionData({ abi: WETH_DEPOSIT_ABI, functionName: 'deposit' }),
    value: amountWei,
  };
}

const WETH_WITHDRAW_ABI = [parseAbiItem('function withdraw(uint256 amount)')] as const;

/** Unwrap WETH → native ETH via the OP-Stack WETH predeploy withdraw(). */
export function buildUnwrapTx(amountWei: bigint): UnsignedTx {
  return {
    to: AUTO_ROUTE.wrappedNative,
    data: encodeFunctionData({
      abi: WETH_WITHDRAW_ABI,
      functionName: 'withdraw',
      args: [amountWei],
    }),
  };
}

export type TradePlan = {
  transaction: UnsignedTx;
  approval: { token: Address; spender: Address; amount: bigint } | null;
  quote: QuoteResult;
};

/**
 * Plan a curve buy/sell via the SDK. Fresh quote first so the graduation-
 * boundary fill classification sets allowPartialFill correctly (SDK guidance:
 * true only for a buy that reaches the terminal boundary).
 */
export async function planTrade(input: {
  launch: LaunchSummary;
  amountIn: bigint;
  baseForQuote: boolean;
  slippageBps: number;
  recipient: Address;
}): Promise<TradePlan> {
  assertNotQuarantinedConfig({ configId: input.launch.configId, configHash: input.launch.configHash });
  const sdk = await loadSdk();
  const client = await curveClient(input.launch.curveAddress);
  const block = await getPublicClient().getBlockNumber();
  const fresh = await client.quoteExactInputAtBlock(input.amountIn, input.baseForQuote, block);
  const fill = sdk.classifyAmmoraV4ExactInputFill(fresh, input.baseForQuote);
  const plan = await client.planSwapExactInput({
    includedAmountIn: input.amountIn,
    baseForQuote: input.baseForQuote,
    allowPartialFill: fill.allowPartialFill,
    slippageBps: input.slippageBps,
    recipient: input.recipient,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
  });
  const req = plan.approvalRequirement;
  return {
    transaction: { to: plan.transaction.to, data: plan.transaction.data, value: plan.transaction.value },
    approval: req && req.amount > 0n ? { token: req.token, spender: req.spender, amount: req.amount } : null,
    quote: {
      amountIn: plan.quote.amountIn,
      amountOut: plan.quote.amountOut,
      amountLeft: plan.quote.amountLeft,
      fee: plan.quote.fee,
      minimumAmountOut: plan.quote.minimumAmountOut,
      fillKind: fill.kind,
      asOfBlock: plan.quote.asOfBlock,
    },
  };
}

/* ---------------- graduated ARL pool trading ----------------
 * SDK 0.3.9 DammV2Client (exported as ARLClient) quotes + plans direct
 * ERC-20 swaps against the graduated pool: quoteExactInput(tokenIn,
 * amountIn) and planSwapExactInput({tokenIn, amountIn, slippageBps,
 * recipient, deadline}) → unsigned tx + exact approvalRequirements.
 * Verified live 9 Dec 2026 on the $TAVERN pool 0x2147…5429: kind
 * 'concentrated' provenance OK, buy/sell quotes + plan OK (read-only,
 * nothing sent); 'compounding' correctly rejected by provenance.
 * Kind is resolved per pool by provenance (concentrated first, then
 * compounding) and cached — never trustPoolAddress. */

export type PoolQuoteResult = {
  amountIn: bigint;
  amountOut: bigint;
  fee: bigint;
  priceImpactBps: bigint;
  minimumAmountOut: bigint;
  poolKind: 'concentrated' | 'compounding';
};

const poolKindCache = new Map<string, 'concentrated' | 'compounding'>();

async function poolClient(pool: Address) {
  const sdk = await loadSdk();
  const dep = sdk.giwaSepoliaAutoRouteDeployment;
  const options = {
    deploymentSource: sdk.createAmmoraDeploymentSource([dep]),
    factoryProfiles: sdk.giwaSepoliaAutoRoutePoolProfiles,
  };
  const cached = poolKindCache.get(pool.toLowerCase());
  const kinds: Array<'concentrated' | 'compounding'> = cached
    ? [cached]
    : ['concentrated', 'compounding'];
  let lastError: unknown = null;
  for (const kind of kinds) {
    const client = new sdk.DammV2Client(
      getPublicClient(),
      pool,
      kind,
      kind === 'concentrated'
        ? dep.contracts.launch.concentratedFactory
        : dep.contracts.launch.compoundingFactory,
      kind === 'concentrated' ? dep.contracts.launch.concentratedPositionManager : undefined,
      options,
    );
    try {
      await client.getPoolProvenance();
      poolKindCache.set(pool.toLowerCase(), kind);
      return { client, kind };
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Pool provenance check failed');
}

/** Real exact-input quote from the graduated ARL pool. Never sends. */
export async function fetchPoolQuote(input: {
  launch: LaunchSummary;
  amountIn: string;
  amountInDecimals: number;
  baseForQuote: boolean;
  slippageBps: number;
}): Promise<PoolQuoteResult> {
  assertNotQuarantinedConfig({ configId: input.launch.configId, configHash: input.launch.configHash });
  const pool = input.launch.canonicalPool;
  if (!pool) throw new Error('Graduated pool address unknown');
  const { client, kind } = await poolClient(pool);
  const amountIn = parseUnits(input.amountIn, input.amountInDecimals);
  const tokenIn = input.baseForQuote ? input.launch.tokenAddress : AUTO_ROUTE.wrappedNative;
  const quote = await client.quoteExactInput(tokenIn, amountIn);
  return {
    amountIn,
    amountOut: quote.amountOut,
    fee: quote.fee,
    priceImpactBps: quote.priceImpactBps,
    minimumAmountOut: (quote.amountOut * BigInt(10000 - input.slippageBps)) / 10000n,
    poolKind: kind,
  };
}

/** Plan a graduated-pool buy/sell via the SDK. Unsigned; user signs. */
export async function planPoolTrade(input: {
  launch: LaunchSummary;
  amountIn: bigint;
  baseForQuote: boolean;
  slippageBps: number;
  recipient: Address;
}): Promise<{ transaction: UnsignedTx; approval: TradePlan['approval']; quote: PoolQuoteResult }> {
  assertNotQuarantinedConfig({ configId: input.launch.configId, configHash: input.launch.configHash });
  const pool = input.launch.canonicalPool;
  if (!pool) throw new Error('Graduated pool address unknown');
  const { client, kind } = await poolClient(pool);
  const tokenIn = input.baseForQuote ? input.launch.tokenAddress : AUTO_ROUTE.wrappedNative;
  const plan = await client.planSwapExactInput({
    tokenIn,
    amountIn: input.amountIn,
    slippageBps: input.slippageBps,
    recipient: input.recipient,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
  });
  const req = plan.approvalRequirements.find((r) => r.amount > 0n);
  return {
    transaction: { to: plan.transaction.to, data: plan.transaction.data },
    approval: req ? { token: req.token, spender: req.spender, amount: req.amount } : null,
    quote: {
      amountIn: input.amountIn,
      amountOut: plan.quote.amountOut,
      fee: plan.quote.fee,
      priceImpactBps: plan.quote.priceImpactBps,
      minimumAmountOut: plan.quote.minimumAmountOut,
      poolKind: kind,
    },
  };
}

/** Plan the permissionless graduation migration. */
export async function planMigrate(launch: LaunchSummary): Promise<UnsignedTx> {
  assertNotQuarantinedConfig({ configId: launch.configId, configHash: launch.configHash });
  const client = await curveClient(launch.curveAddress);
  const block = await getPublicClient().getBlockNumber();
  const plan = await client.planMigrateAtBlock(block);
  return { to: plan.transaction.to, data: plan.transaction.data, value: plan.transaction.value };
}

/** Plan a FeeVault claim for the connected beneficiary. */
export async function planClaimFees(input: {
  feeVault: Address;
  feeToken: Address;
  beneficiary: Address;
}): Promise<UnsignedTx> {
  const sdk = await loadSdk();
  return {
    to: input.feeVault,
    data: encodeFunctionData({
      abi: sdk.feeVaultAbi,
      functionName: 'claimFor',
      args: [input.feeToken, input.beneficiary, input.beneficiary],
    }),
  };
}

/* ---------------- create (refuses until qualified Config exists) ---------------- */

export type LaunchDraft = {
  name: string;
  symbol: string;
  description: string;
  imageUrl: string;
  website: string;
  twitter: string;
  telegram: string;
  firstBuyEth: string;
};

export function buildMetadataUri(draft: LaunchDraft): string {
  const metadata = {
    name: draft.name.trim(),
    symbol: draft.symbol.trim(),
    description: draft.description.trim() || undefined,
    image: draft.imageUrl.trim() || undefined,
    links: {
      website: draft.website.trim() || undefined,
      twitter: draft.twitter.trim() || undefined,
      telegram: draft.telegram.trim() || undefined,
    },
  };
  return `data:application/json,${encodeURIComponent(JSON.stringify(metadata))}`;
}

export type CreatePlan = {
  transaction: UnsignedTx;
  configId: bigint;
  configHash: string;
  poolCreationFee: bigint;
  metadataUri: string;
};

/**
 * Build the unsigned create-launch transaction. REFUSES while no qualified
 * Config is configured; when one is, re-reads it on-chain and verifies
 * id + hash + enabled before building. poolCreationFee comes from the Config
 * itself, never assumed.
 */
export async function buildCreatePlan(draft: LaunchDraft): Promise<CreatePlan> {
  if (!QUALIFIED_CONFIG) {
    throw new Error(
      'Bandit Tavern\'s graduation-qualified Config is not created yet (Stage 3b). ' +
        'We refuse to launch against the quarantined Config #6 or an unverified template.',
    );
  }
  assertNotQuarantinedConfig(QUALIFIED_CONFIG);
  const sdk = await loadSdk();
  const client = getPublicClient();
  const block = await client.getBlockNumber();
  const snapshot = await sdk.getAmmoraV4ConfigAtBlock(
    client,
    AUTO_ROUTE.configRegistry,
    QUALIFIED_CONFIG.configId,
    block,
  );
  if (snapshot.configHash.toLowerCase() !== QUALIFIED_CONFIG.configHash.toLowerCase()) {
    throw new Error('Configured Config hash does not match the on-chain Config. Refusing to launch.');
  }
  if (!snapshot.enabled) {
    throw new Error('The qualified Config is currently disabled on-chain. Refusing to launch.');
  }
  const metadataUri = buildMetadataUri(draft);
  const built = sdk.buildCreateAmmoraV4Launch(
    {
      name: draft.name.trim(),
      symbol: draft.symbol.trim(),
      metadataURI: metadataUri,
      creatorMetadataURI: '',
      tokenDecimals: snapshot.config.tokenDecimals,
    },
    QUALIFIED_CONFIG.configId,
    snapshot.config.poolCreationFee,
  );
  return {
    transaction: { to: AUTO_ROUTE.launchFactory, data: built.data, value: built.value },
    configId: QUALIFIED_CONFIG.configId,
    configHash: snapshot.configHash,
    poolCreationFee: snapshot.config.poolCreationFee,
    metadataUri,
  };
}

/** Parse a confirmed create-launch receipt into token/curve identity. */
export async function parseLaunchReceipt(receipt: {
  logs: readonly unknown[];
  blockNumber: bigint;
}): Promise<{ token: Address; curve: Address; creator: Address; configId: bigint; configHash: string }> {
  const sdk = await loadSdk();
  // SDK expects a viem TransactionReceipt; callers pass the real one.
  const parsed = sdk.parseAmmoraV4LaunchCreatedReceipt(
    receipt as Parameters<typeof sdk.parseAmmoraV4LaunchCreatedReceipt>[0],
    AUTO_ROUTE.launchFactory,
  );
  return {
    token: parsed.token,
    curve: parsed.curve,
    creator: parsed.creator,
    configId: parsed.configId,
    configHash: parsed.configHash,
  };
}
