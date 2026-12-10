import {
  createPublicClient,
  defineChain,
  erc20Abi,
  fallback,
  http,
  parseAbi,
  parseAbiItem,
  type Address,
  type PublicClient,
} from 'viem';
import { AUTO_ROUTE, GIWA_RPC_URLS } from '../config/constants';
import { cachedIdentity, rememberIdentities } from './identityCache';

/**
 * Discover Hot / Gainers / Losers / Top Traders — Stage 1 data layer
 * (Beny, 10 Dec 2026; audit: DISCOVER-HOT-AUDIT.md). No UI wiring yet.
 *
 * Source: on-chain Swap events only, last 24h (GIWA block time is
 * exactly 1s, so 24h = 86,400 blocks):
 *  - ALC launch-curve Swap (per-curve contracts, topic-filtered globally)
 *  - ARL concentrated-pool Swap (graduated tokens, e.g. $TAVERN)
 * ⛔ The compounding-pool Swap topic is NEVER scanned globally: the audit
 * measured 68,656 events / 83 MB in 24h from a bot-flooded contract.
 * Known compounding pools may be added per-address via the explorer in
 * a later stage; v1 is curve + concentrated only.
 *
 * Derivations: trade count and WETH volume per token (curve + its pool
 * merged) from the events; price % change vs the venue spot sqrtPrice
 * AT the window-start block (archive read — the price 24h ago, even if
 * the token did not trade then; first-in-window trade is only a fallback
 * for tokens launched inside the window, labeled via priceChangeBasis);
 * top traders by WETH volume (curve `trader` / pool `sender` — routers
 * may appear as sender, so UI must label "by on-chain sender").
 * First→last-trade % understated moves that happened before the first
 * in-window trade ($TAVERN: pool sat at 4.0e-9 at window start, first
 * trade 18.5h ago already printed 1.05e-8).
 *
 * Cache: 10-minute buckets (600 blocks each, 144 buckets = 24h) in
 * localStorage
 * with the last scanned block, so refreshes scan only new blocks and
 * old hours expire cleanly. On RPC failure the last aggregation is
 * returned marked stale — never an empty list (never-downgrade rule).
 */

export const TRADE_WINDOW_BLOCKS = 86_400n; // 24h at exactly 1s/block
const BUCKET_BLOCKS = 600n; // 10 minutes of blocks
const BUCKETS_KEPT = 144; // 144 x 10min = 24h, aligned to bucket start
// Browser refresh resilience (10 Dec report: refresh kept failing and
// the stale warning stuck): 5 chunks x 2 topics = 10 parallel getLogs
// on top of the listing/featured queries rate-limits the public RPC.
// 2 chunks x 2 topics = 4 parallel getLogs (audit-proven 9,999-block
// ranges; halving the range only doubles request count).
const CHUNK_CONCURRENCY = 2;
const ACTIVITY_LOG_CHUNK_BLOCKS = 9_999n;
const CACHE_KEY = 'bandit-tavern:trade-activity:v1';
const ZERO = '0x0000000000000000000000000000000000000000';

const CURVE_SWAP = parseAbiItem(
  'event Swap(address indexed trader, bool indexed baseForQuote, bool exactInput, uint256 amountIn, uint256 amountOut, uint256 fee, uint256 amountLeft, uint128 nextSqrtPrice, address recipient)',
);
const POOL_SWAP = parseAbiItem(
  'event Swap(address indexed sender, address indexed tokenIn, uint256 amountIn, uint256 amountOut, uint256 protocolFee, uint256 protocolFee2, uint256 referralFee, uint256 creatorFee, uint256 lpFee, uint128 sqrtPrice, address indexed recipient)',
);
/** Compounding-pool Swap topic — documented so nobody scans it globally. */
export const COMPOUNDING_SWAP_TOPIC =
  '0xfaeac6a85d6f8d50a78e65608c180e081da9e273e6ca795c2981887b7f66c802';

const VENUE_ABI = parseAbi([
  'function baseToken() view returns (address)',
  'function quoteToken() view returns (address)',
  'function canonicalPool() view returns (address)',
]);

export type VenueKind = 'curve' | 'pool';

export type TradeEvent = {
  venue: Address;
  kind: VenueKind;
  trader: Address;
  /** WETH leg of the trade, raw wei. Null until venue quote is validated. */
  volumeWeth: bigint;
  sqrtPrice: bigint;
  blockNumber: bigint;
  logIndex: number;
};

export type TokenActivity = {
  tokenAddress: Address;
  curveAddress: Address | null;
  poolAddress: Address | null;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  imageUrl: string | null;
  tradeCount: number;
  volumeWeth: bigint;
  /**
   * Price change vs the reference sqrtPrice; null when no reference.
   * Basis 'window-start' = venue spot price at the window-start block
   * (archive read, the honest "vs 24h ago"); 'first-trade' = fallback
   * for tokens launched inside the window (needs ≥2 trades).
   */
  priceChangePct: number | null;
  priceChangeBasis: 'window-start' | 'first-trade' | null;
  lastSqrtPrice: bigint | null;
  lastTradeBlock: bigint;
  /** Estimated from head timestamp (1s blocks); null when unknown. */
  lastTradeAt: number | null;
};

export type TraderActivity = {
  address: Address;
  tradeCount: number;
  volumeWeth: bigint;
};

export type TradeActivity24h = {
  /** Ranked by trade count desc, then volume desc (Hot). */
  hot: TokenActivity[];
  /** ≥2 trades, price change desc. */
  gainers: TokenActivity[];
  /** ≥2 trades, price change asc. */
  losers: TokenActivity[];
  topTraders: TraderActivity[];
  windowFromBlock: bigint;
  windowToBlock: bigint;
  eventCount: number;
  /** Venues excluded because their quote token is not WETH. */
  excludedVenues: number;
  fetchedAt: number;
  /** True when served from last-known-good cache after a failed refresh. */
  stale: boolean;
};

/* ---------------- venue → token mapping ---------------- */

type VenueInfo = {
  kind: VenueKind;
  token: Address;
  quoteIsWeth: boolean;
  canonicalPool: Address | null;
};

/* ---------------- hourly buckets (persisted) ---------------- */

type VenueBucket = {
  count: number;
  volume: string; // bigint wei, decimal string
  firstBlock: string;
  firstLog: number;
  firstSqrt: string;
  lastBlock: string;
  lastLog: number;
  lastSqrt: string;
};

type HourBucket = {
  venues: Record<string, VenueBucket>;
  traders: Record<string, { count: number; volume: string }>;
};

type ActivityCache = {
  version: 1;
  lastScannedBlock: string;
  headTimestamp: number; // ms, at lastScannedBlock
  savedAt: number;
  buckets: Record<string, HourBucket>; // key: hour index (block / 3600)
  venueMap: Record<string, VenueInfo>;
  /** Venue spot sqrtPrice at windowFromBlock, per token (decimal string). */
  referencePrices?: {
    windowFromBlock: string;
    byToken: Record<string, string>;
  };
};

function readCache(): ActivityCache | null {
  try {
    const raw = globalThis.localStorage?.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActivityCache;
    if (parsed?.version !== 1 || !parsed.buckets || !parsed.venueMap) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(cache: ActivityCache): void {
  try {
    globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* storage full/unavailable — aggregation still returned in-memory */
  }
}

function bucketKey(block: bigint): string {
  return (block / BUCKET_BLOCKS).toString();
}

function emptyBucket(): HourBucket {
  return { venues: {}, traders: {} };
}

function addEventToBuckets(
  buckets: Record<string, HourBucket>,
  ev: TradeEvent,
): void {
  const key = bucketKey(ev.blockNumber);
  const bucket = (buckets[key] ??= emptyBucket());
  const venueKey = ev.venue.toLowerCase();
  const vb = bucket.venues[venueKey];
  if (!vb) {
    bucket.venues[venueKey] = {
      count: 1,
      volume: ev.volumeWeth.toString(),
      firstBlock: ev.blockNumber.toString(),
      firstLog: ev.logIndex,
      firstSqrt: ev.sqrtPrice.toString(),
      lastBlock: ev.blockNumber.toString(),
      lastLog: ev.logIndex,
      lastSqrt: ev.sqrtPrice.toString(),
    };
  } else {
    vb.count += 1;
    vb.volume = (BigInt(vb.volume) + ev.volumeWeth).toString();
    if (
      ev.blockNumber < BigInt(vb.firstBlock) ||
      (ev.blockNumber === BigInt(vb.firstBlock) && ev.logIndex < vb.firstLog)
    ) {
      vb.firstBlock = ev.blockNumber.toString();
      vb.firstLog = ev.logIndex;
      vb.firstSqrt = ev.sqrtPrice.toString();
    }
    if (
      ev.blockNumber > BigInt(vb.lastBlock) ||
      (ev.blockNumber === BigInt(vb.lastBlock) && ev.logIndex > vb.lastLog)
    ) {
      vb.lastBlock = ev.blockNumber.toString();
      vb.lastLog = ev.logIndex;
      vb.lastSqrt = ev.sqrtPrice.toString();
    }
  }
  const traderKey = ev.trader.toLowerCase();
  const tb = (bucket.traders[traderKey] ??= { count: 0, volume: '0' });
  tb.count += 1;
  tb.volume = (BigInt(tb.volume) + ev.volumeWeth).toString();
}

function pruneBuckets(
  buckets: Record<string, HourBucket>,
  headBlock: bigint,
): Record<string, HourBucket> {
  const currentHour = headBlock / BUCKET_BLOCKS;
  const oldestKept = currentHour - BigInt(BUCKETS_KEPT - 1);
  const out: Record<string, HourBucket> = {};
  for (const [key, bucket] of Object.entries(buckets)) {
    if (BigInt(key) >= oldestKept && BigInt(key) <= currentHour) {
      out[key] = bucket;
    }
  }
  return out;
}

/* ---------------- aggregation (pure, node-verifiable) ---------------- */

export function aggregateBuckets(
  buckets: Record<string, HourBucket>,
  venueMap: Record<string, VenueInfo>,
  headBlock: bigint,
  headTimestamp: number,
  referenceSqrtByToken?: Record<string, string>,
): Omit<TradeActivity24h, 'fetchedAt' | 'stale'> {
  const currentHour = headBlock / BUCKET_BLOCKS;
  const windowFromBlock = (currentHour - BigInt(BUCKETS_KEPT - 1)) * BUCKET_BLOCKS;

  type TokenAgg = {
    token: Address;
    curve: Address | null;
    pool: Address | null;
    count: number;
    volume: bigint;
    firstBlock: bigint;
    firstLog: number;
    firstSqrt: bigint;
    lastBlock: bigint;
    lastLog: number;
    lastSqrt: bigint;
  };
  const byToken = new Map<string, TokenAgg>();
  const byTrader = new Map<string, TraderActivity>();
  let eventCount = 0;
  const excluded = new Set<string>();

  for (const bucket of Object.values(buckets)) {
    for (const [venueKey, vb] of Object.entries(bucket.venues)) {
      const info = venueMap[venueKey];
      if (!info || !info.quoteIsWeth) {
        excluded.add(venueKey);
        continue;
      }
      eventCount += vb.count;
      const tokenKey = info.token.toLowerCase();
      let agg = byToken.get(tokenKey);
      if (!agg) {
        agg = {
          token: info.token,
          curve: null,
          pool: null,
          count: 0,
          volume: 0n,
          firstBlock: BigInt(vb.firstBlock),
          firstLog: vb.firstLog,
          firstSqrt: BigInt(vb.firstSqrt),
          lastBlock: BigInt(vb.lastBlock),
          lastLog: vb.lastLog,
          lastSqrt: BigInt(vb.lastSqrt),
        };
        byToken.set(tokenKey, agg);
      }
      if (info.kind === 'curve') {
        agg.curve = venueKey as Address;
        if (info.canonicalPool && info.canonicalPool.toLowerCase() !== ZERO) {
          agg.pool ??= info.canonicalPool;
        }
      } else {
        agg.pool = venueKey as Address;
      }
      agg.count += vb.count;
      agg.volume += BigInt(vb.volume);
      const fb = BigInt(vb.firstBlock);
      if (fb < agg.firstBlock || (fb === agg.firstBlock && vb.firstLog < agg.firstLog)) {
        agg.firstBlock = fb;
        agg.firstLog = vb.firstLog;
        agg.firstSqrt = BigInt(vb.firstSqrt);
      }
      const lb = BigInt(vb.lastBlock);
      if (lb > agg.lastBlock || (lb === agg.lastBlock && vb.lastLog > agg.lastLog)) {
        agg.lastBlock = lb;
        agg.lastLog = vb.lastLog;
        agg.lastSqrt = BigInt(vb.lastSqrt);
      }
    }
    for (const [traderKey, tb] of Object.entries(bucket.traders)) {
      // Trader volume was accumulated before venue validation; venues
      // with a non-WETH quote are rare (none in our configs) and their
      // volume leg is still the quote leg — excluded from token ranks
      // above, kept here only if the venue validated. Approximation is
      // avoided by filtering at ingest time (see fetchTradeActivity24h).
      const existing = byTrader.get(traderKey);
      if (existing) {
        existing.tradeCount += tb.count;
        existing.volumeWeth += BigInt(tb.volume);
      } else {
        byTrader.set(traderKey, {
          address: traderKey as Address,
          tradeCount: tb.count,
          volumeWeth: BigInt(tb.volume),
        });
      }
    }
  }

  const tokens: TokenActivity[] = [...byToken.values()].map((agg) => {
    const identity = cachedIdentity(agg.token);
    const referenceRaw = referenceSqrtByToken?.[agg.token.toLowerCase()];
    const referenceSqrt = referenceRaw ? BigInt(referenceRaw) : 0n;
    let priceChangePct: number | null = null;
    let priceChangeBasis: TokenActivity['priceChangeBasis'] = null;
    if (referenceSqrt > 0n && agg.lastSqrt > 0n) {
      priceChangePct =
        (Number(agg.lastSqrt) / Number(referenceSqrt)) ** 2 * 100 - 100;
      priceChangeBasis = 'window-start';
    } else if (agg.count >= 2 && agg.firstSqrt > 0n) {
      priceChangePct =
        (Number(agg.lastSqrt) / Number(agg.firstSqrt)) ** 2 * 100 - 100;
      priceChangeBasis = 'first-trade';
    }
    return {
      tokenAddress: agg.token,
      curveAddress: agg.curve,
      poolAddress: agg.pool,
      name: identity?.name ?? null,
      symbol: identity?.symbol ?? null,
      decimals: identity?.decimals ?? null,
      imageUrl: identity?.imageUrl ?? null,
      tradeCount: agg.count,
      volumeWeth: agg.volume,
      priceChangePct,
      priceChangeBasis,
      lastSqrtPrice: agg.lastSqrt > 0n ? agg.lastSqrt : null,
      lastTradeBlock: agg.lastBlock,
      lastTradeAt:
        headTimestamp > 0
          ? headTimestamp - Number(headBlock - agg.lastBlock) * 1000
          : null,
    };
  });

  const hot = [...tokens].sort(
    (a, b) =>
      b.tradeCount - a.tradeCount ||
      (b.volumeWeth > a.volumeWeth ? 1 : b.volumeWeth < a.volumeWeth ? -1 : 0),
  );
  const withChange = tokens.filter((t) => t.priceChangePct != null);
  const gainers = [...withChange].sort(
    (a, b) => (b.priceChangePct ?? 0) - (a.priceChangePct ?? 0),
  );
  const losers = [...withChange].sort(
    (a, b) => (a.priceChangePct ?? 0) - (b.priceChangePct ?? 0),
  );
  const topTraders = [...byTrader.values()].sort((a, b) =>
    b.volumeWeth > a.volumeWeth ? 1 : b.volumeWeth < a.volumeWeth ? -1 : 0,
  );

  return {
    hot,
    gainers,
    losers,
    topTraders,
    windowFromBlock,
    windowToBlock: headBlock,
    eventCount,
    excludedVenues: excluded.size,
  };
}

/* ---------------- chain fetch ---------------- */

// Self-contained read client mirroring config/wagmi's giwaSepolia +
// giwaTransport (canonical RPC first, Flashblocks fallback, 12s timeout,
// no per-endpoint retry). Kept local so this data layer stays importable
// outside the AppKit/wagmi bundle (node verification, future workers).
const giwaReadChain = defineChain({
  id: 91342,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [...GIWA_RPC_URLS] } },
  contracts: {
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' },
  },
  testnet: true,
});

let readClient: PublicClient | null = null;
function getReadClient(): PublicClient {
  if (!readClient) {
    readClient = createPublicClient({
      chain: giwaReadChain,
      transport: fallback(
        GIWA_RPC_URLS.map((url) => http(url, { timeout: 12_000, retryCount: 0 })),
      ),
    });
  }
  return readClient;
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === attempts - 1) break;
      await new Promise((resolve) =>
        setTimeout(resolve, 900 * 2 ** attempt + Math.random() * 400),
      );
    }
  }
  throw lastErr;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return out;
}

type RawSwap = {
  venue: Address;
  kind: VenueKind;
  trader: Address;
  tokenIn: Address | null; // pool only
  baseForQuote: boolean | null; // curve only
  amountIn: bigint;
  amountOut: bigint;
  sqrtPrice: bigint;
  blockNumber: bigint;
  logIndex: number;
};

async function fetchSwapLogs(
  client: PublicClient,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<RawSwap[]> {
  if (toBlock < fromBlock) return [];
  const chunks: Array<{ from: bigint; to: bigint }> = [];
  for (let from = fromBlock; from <= toBlock; from += ACTIVITY_LOG_CHUNK_BLOCKS) {
    const to =
      from + ACTIVITY_LOG_CHUNK_BLOCKS - 1n > toBlock
        ? toBlock
        : from + ACTIVITY_LOG_CHUNK_BLOCKS - 1n;
    chunks.push({ from, to });
  }
  const perChunk = await mapWithConcurrency(chunks, CHUNK_CONCURRENCY, async (c) => {
    const [curveLogs, poolLogs] = await Promise.all([
      withRetry(
        () => client.getLogs({ event: CURVE_SWAP, fromBlock: c.from, toBlock: c.to }),
        4,
      ),
      withRetry(
        () => client.getLogs({ event: POOL_SWAP, fromBlock: c.from, toBlock: c.to }),
        4,
      ),
    ]);
    const swaps: RawSwap[] = [];
    for (const log of curveLogs) {
      if (log.blockNumber == null || !log.args.trader) continue;
      swaps.push({
        venue: log.address,
        kind: 'curve',
        trader: log.args.trader,
        tokenIn: null,
        baseForQuote: log.args.baseForQuote ?? null,
        amountIn: log.args.amountIn ?? 0n,
        amountOut: log.args.amountOut ?? 0n,
        sqrtPrice: log.args.nextSqrtPrice ?? 0n,
        blockNumber: log.blockNumber,
        logIndex: log.logIndex ?? 0,
      });
    }
    for (const log of poolLogs) {
      if (log.blockNumber == null || !log.args.sender) continue;
      swaps.push({
        venue: log.address,
        kind: 'pool',
        trader: log.args.sender,
        tokenIn: log.args.tokenIn ?? null,
        baseForQuote: null,
        amountIn: log.args.amountIn ?? 0n,
        amountOut: log.args.amountOut ?? 0n,
        sqrtPrice: log.args.sqrtPrice ?? 0n,
        blockNumber: log.blockNumber,
        logIndex: log.logIndex ?? 0,
      });
    }
    return swaps;
  });
  return perChunk.flat();
}

/** Resolve venue → token/quote for venues not yet in the map (Multicall3). */
async function resolveVenues(
  client: PublicClient,
  venueMap: Record<string, VenueInfo>,
  swaps: RawSwap[],
): Promise<void> {
  const unknown = new Map<string, VenueKind>();
  for (const s of swaps) {
    const key = s.venue.toLowerCase();
    if (!venueMap[key]) unknown.set(key, s.kind);
  }
  const entries = [...unknown.entries()];
  const BATCH = 40;
  for (let start = 0; start < entries.length; start += BATCH) {
    const batch = entries.slice(start, start + BATCH);
    let results;
    try {
      results = await withRetry(() =>
        client.multicall({
          contracts: batch.flatMap(([venue, kind]) =>
          kind === 'curve'
            ? [
                { address: venue as Address, abi: VENUE_ABI, functionName: 'baseToken' as const },
                { address: venue as Address, abi: VENUE_ABI, functionName: 'quoteToken' as const },
                { address: venue as Address, abi: VENUE_ABI, functionName: 'canonicalPool' as const },
              ]
            : [
                { address: venue as Address, abi: VENUE_ABI, functionName: 'baseToken' as const },
                { address: venue as Address, abi: VENUE_ABI, functionName: 'quoteToken' as const },
              ],
        ),
          allowFailure: true,
        }),
      );
    } catch {
      // Venue resolution is best-effort: a rate-limited batch drops
      // those venues this round instead of failing the whole refresh
      // into the stale warning. Known venues still aggregate.
      continue;
    }
    let cursor = 0;
    for (const [venue, kind] of batch) {
      const width = kind === 'curve' ? 3 : 2;
      const r = results.slice(cursor, cursor + width);
      cursor += width;
      const base = r[0]?.status === 'success' ? (r[0].result as Address) : null;
      const quote = r[1]?.status === 'success' ? (r[1].result as Address) : null;
      if (!base || base.toLowerCase() === ZERO || !quote) continue; // retry next fetch
      venueMap[venue] = {
        kind,
        token: base,
        quoteIsWeth:
          quote.toLowerCase() === AUTO_ROUTE.wrappedNative.toLowerCase(),
        canonicalPool:
          kind === 'curve' && r[2]?.status === 'success'
            ? (r[2].result as Address)
            : null,
      };
    }
  }
}

/** Fill name/symbol for ranked tokens missing identity (Multicall3). */
async function enrichIdentities(
  client: PublicClient,
  tokens: TokenActivity[],
): Promise<void> {
  const missing = tokens.filter((t) => !t.name || !t.symbol || t.decimals == null);
  if (missing.length === 0) return;
  const BATCH = 50;
  const resolved: Array<{
    tokenAddress: Address;
    name: string | null;
    symbol: string | null;
    decimals: number | null;
    curveAddress: Address | undefined;
  }> = [];
  for (let start = 0; start < missing.length; start += BATCH) {
    const batch = missing.slice(start, start + BATCH);
    let results;
    try {
      results = await withRetry(() =>
        client.multicall({
          contracts: batch.flatMap((t) => [
            { address: t.tokenAddress, abi: erc20Abi, functionName: 'name' as const },
            { address: t.tokenAddress, abi: erc20Abi, functionName: 'symbol' as const },
            { address: t.tokenAddress, abi: erc20Abi, functionName: 'decimals' as const },
          ]),
          allowFailure: true,
        }),
      );
    } catch {
      continue; // identity stays honestly null; cache fills what it can
    }
    batch.forEach((t, i) => {
      const name =
        results[i * 3]?.status === 'success'
          ? String(results[i * 3].result)
          : null;
      const symbol =
        results[i * 3 + 1]?.status === 'success'
          ? String(results[i * 3 + 1].result)
          : null;
      const decimals =
        results[i * 3 + 2]?.status === 'success'
          ? Number(results[i * 3 + 2].result)
          : null;
      if (name) t.name = name;
      if (symbol) t.symbol = symbol;
      if (decimals != null && Number.isFinite(decimals)) t.decimals = decimals;
      if (name || symbol || decimals != null) {
        resolved.push({
          tokenAddress: t.tokenAddress,
          name,
          symbol,
          decimals,
          curveAddress: t.curveAddress ?? undefined,
        });
      }
    });
  }
  if (resolved.length > 0) rememberIdentities(resolved);
}

const SQRT_PRICE_ABI = parseAbi([
  'function sqrtPrice() view returns (uint128)',
]);

/**
 * Venue spot sqrtPrice AT the window-start block (archive read), per
 * token — the honest "price 24h ago" reference. Pool first (graduated
 * tokens: the pool may have sat untouched since migration, e.g.
 * $TAVERN at exactly 4.0e-9), curve second (tokens that graduated
 * inside the window, or never graduated). Tokens launched inside the
 * window resolve neither (contract did not exist) and fall back to
 * first-trade %. Best-effort: failures leave tokens on the fallback,
 * never fail the refresh. Cached per windowFromBlock in the activity
 * cache, so the 10-minute bucket roll is the only re-read cadence.
 */
async function fetchReferencePrices(
  client: PublicClient,
  tokens: TokenActivity[],
  windowFromBlock: bigint,
  cached: ActivityCache['referencePrices'],
): Promise<Record<string, string>> {
  const byToken: Record<string, string> =
    cached?.windowFromBlock === windowFromBlock.toString()
      ? { ...cached.byToken }
      : {};
  const missing = tokens.filter((t) => !byToken[t.tokenAddress.toLowerCase()]);
  if (missing.length === 0) return byToken;

  const rounds: Array<(t: TokenActivity) => Address | null> = [
    (t) => t.poolAddress,
    (t) => t.curveAddress,
  ];
  let unresolved = missing;
  for (const venueOf of rounds) {
    const candidates = unresolved
      .map((t) => ({ token: t, venue: venueOf(t) }))
      .filter((c): c is { token: TokenActivity; venue: Address } => c.venue != null);
    if (candidates.length === 0) continue;
    const BATCH = 50;
    const batches: Array<typeof candidates> = [];
    for (let start = 0; start < candidates.length; start += BATCH) {
      batches.push(candidates.slice(start, start + BATCH));
    }
    await mapWithConcurrency(batches, 3, async (batch) => {
      let results;
      try {
        results = await withRetry(
          () =>
            client.multicall({
              blockNumber: windowFromBlock,
              contracts: batch.map((c) => ({
                address: c.venue,
                abi: SQRT_PRICE_ABI,
                functionName: 'sqrtPrice' as const,
              })),
              allowFailure: true,
            }),
          2,
        );
      } catch {
        return; // fallback % for this batch; refresh still lands
      }
      batch.forEach((c, i) => {
        const r = results[i];
        if (r?.status === 'success' && (r.result as bigint) > 0n) {
          byToken[c.token.tokenAddress.toLowerCase()] = (
            r.result as bigint
          ).toString();
        }
      });
    });
    unresolved = unresolved.filter(
      (t) => !byToken[t.tokenAddress.toLowerCase()],
    );
    if (unresolved.length === 0) break;
  }
  return byToken;
}

/**
 * Fetch (or incrementally refresh) 24h trade activity.
 * First load scans 86,400 blocks in parallel 9,999-block chunks for the
 * curve + concentrated topics; later loads scan only blocks after the
 * cached lastScannedBlock. Any failure after a cache exists returns the
 * last aggregation with stale=true instead of throwing/emptying.
 */
export async function fetchTradeActivity24h(
  client: PublicClient = getReadClient(),
): Promise<TradeActivity24h> {
  const cache = readCache();
  try {
    const head = await withRetry(() => client.getBlock({ blockTag: 'latest' }));
    const headBlock = head.number;
    const headTimestamp = Number(head.timestamp) * 1000;
    const windowFrom =
      (headBlock / BUCKET_BLOCKS - BigInt(BUCKETS_KEPT - 1)) * BUCKET_BLOCKS;

    const buckets = pruneBuckets(cache?.buckets ?? {}, headBlock);
    const venueMap: Record<string, VenueInfo> = { ...(cache?.venueMap ?? {}) };
    const lastScanned = cache ? BigInt(cache.lastScannedBlock) : null;
    const scanFrom =
      lastScanned != null && lastScanned >= windowFrom
        ? lastScanned + 1n
        : windowFrom;

    if (scanFrom <= headBlock) {
      const swaps = await fetchSwapLogs(client, scanFrom, headBlock);
      await resolveVenues(client, venueMap, swaps);
      for (const s of swaps) {
        const info = venueMap[s.venue.toLowerCase()];
        // Only validated WETH-quote venues enter the buckets, so trader
        // volume is never polluted by a non-WETH quote leg. Unresolved
        // venues are dropped this round and re-scanned next refresh
        // only if still inside the window (lastScannedBlock advances
        // regardless — a venue that cannot resolve baseToken is not a
        // real Ammora curve/pool).
        if (!info || !info.quoteIsWeth) continue;
        const volumeWeth =
          s.kind === 'curve'
            ? s.baseForQuote
              ? s.amountOut // sell: WETH out
              : s.amountIn // buy: WETH in
            : s.tokenIn?.toLowerCase() ===
                AUTO_ROUTE.wrappedNative.toLowerCase()
              ? s.amountIn // buy: WETH in
              : s.amountOut; // sell: WETH out
        addEventToBuckets(buckets, {
          venue: s.venue,
          kind: s.kind,
          trader: s.trader,
          volumeWeth,
          sqrtPrice: s.sqrtPrice,
          blockNumber: s.blockNumber,
          logIndex: s.logIndex,
        });
      }
    }

    // Reference prices at the window-start block, then re-aggregate so
    // gainers/losers rank on the honest vs-24h-ago %.
    const preliminary = aggregateBuckets(buckets, venueMap, headBlock, headTimestamp);
    const referenceByToken = await fetchReferencePrices(
      client,
      preliminary.hot,
      preliminary.windowFromBlock,
      cache?.referencePrices,
    );

    const nextCache: ActivityCache = {
      version: 1,
      lastScannedBlock: headBlock.toString(),
      headTimestamp,
      savedAt: Date.now(),
      buckets,
      venueMap,
      referencePrices: {
        windowFromBlock: preliminary.windowFromBlock.toString(),
        byToken: referenceByToken,
      },
    };
    writeCache(nextCache);

    const aggregated = aggregateBuckets(
      buckets,
      venueMap,
      headBlock,
      headTimestamp,
      referenceByToken,
    );
    // Identity only for display-relevant rows (top of each list);
    // enriching all ~450 tokens every refresh was pure RPC load.
    // Lists share TokenActivity objects, so this covers gainers/losers.
    const displayTokens = [
      ...new Map(
        [...aggregated.hot.slice(0, 30), ...aggregated.gainers.slice(0, 30), ...aggregated.losers.slice(0, 30)].map(
          (t) => [t.tokenAddress.toLowerCase(), t],
        ),
      ).values(),
    ];
    await enrichIdentities(client, displayTokens);
    return { ...aggregated, fetchedAt: Date.now(), stale: false };
  } catch (err) {
    if (cache) {
      const headBlock = BigInt(cache.lastScannedBlock);
      const aggregated = aggregateBuckets(
        pruneBuckets(cache.buckets, headBlock),
        cache.venueMap,
        headBlock,
        cache.headTimestamp,
        cache.referencePrices?.byToken,
      );
      return { ...aggregated, fetchedAt: cache.savedAt, stale: true };
    }
    throw err;
  }
}

/** Last-known-good aggregation without touching the network (UI seed). */
export function loadCachedTradeActivity(): TradeActivity24h | null {
  const cache = readCache();
  if (!cache) return null;
  const headBlock = BigInt(cache.lastScannedBlock);
  const aggregated = aggregateBuckets(
    pruneBuckets(cache.buckets, headBlock),
    cache.venueMap,
    headBlock,
    cache.headTimestamp,
    cache.referencePrices?.byToken,
  );
  // Seed data is only "stale" once it is actually old; a cache saved
  // seconds ago must not flash the refresh-failed warning while the
  // first refresh is still in flight.
  return {
    ...aggregated,
    fetchedAt: cache.savedAt,
    stale: Date.now() - cache.savedAt > 180_000,
  };
}
