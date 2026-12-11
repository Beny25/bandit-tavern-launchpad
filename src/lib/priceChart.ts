import { parseAbiItem, type Address } from 'viem';
import { getPublicClient, sqrtPriceToQuotePerBase, withReadRetry } from '../data/ammora';
import { AUTO_ROUTE, LOG_CHUNK_BLOCKS } from '../config/constants';

/**
 * Per-token price history for the trade-page chart.
 * Audit (11 Dec 2026): both venues emit their post-trade sqrtPrice in
 * every Swap, so price history is exact on-chain data — no indexer,
 * no invented points. Queries are address-filtered to THIS token's
 * curve + canonical pool only (never a global topic scan; the
 * compounding topic stays banned, see tradeActivity.ts).
 * GIWA blocks are exactly 1s, so block offsets map to seconds from
 * the head block timestamp. Window: last 24h (86,400 blocks), read
 * in ≤9,999-block chunks, 2 at a time to respect the public RPC.
 */
const CURVE_SWAP = parseAbiItem(
  'event Swap(address indexed trader, bool indexed baseForQuote, bool exactInput, uint256 amountIn, uint256 amountOut, uint256 fee, uint256 amountLeft, uint128 nextSqrtPrice, address recipient)',
);
const POOL_SWAP = parseAbiItem(
  'event Swap(address indexed sender, address indexed tokenIn, uint256 amountIn, uint256 amountOut, uint256 protocolFee, uint256 protocolFee2, uint256 referralFee, uint256 creatorFee, uint256 lpFee, uint128 sqrtPrice, address indexed recipient)',
);

export type PricePoint = {
  /** Unix seconds (head timestamp − block offset; 1s blocks). */
  time: number;
  /** WETH per 1,000,000 tokens — readable scale for tiny prices. */
  pricePerMillion: number;
  /** WETH leg of the swap. */
  volumeWeth: number;
};

export type PriceHistory = {
  points: PricePoint[];
  headTime: number;
  fromBlock: bigint;
  toBlock: bigint;
};

export async function fetchPriceHistory(args: {
  curveAddress: Address;
  poolAddress: Address | null;
  decimals: number | null;
}): Promise<PriceHistory> {
  const client = getPublicClient();
  const head = await withReadRetry(() => client.getBlock({ blockTag: 'latest' }));
  const toBlock = head.number;
  const headTime = Number(head.timestamp);
  const fromBlock = toBlock > 86_400n ? toBlock - 86_400n : 0n;

  const chunks: { from: bigint; to: bigint }[] = [];
  for (let from = fromBlock; from <= toBlock; from += LOG_CHUNK_BLOCKS + 1n) {
    const to = from + LOG_CHUNK_BLOCKS > toBlock ? toBlock : from + LOG_CHUNK_BLOCKS;
    chunks.push({ from, to });
  }

  const points: PricePoint[] = [];
  const weth = AUTO_ROUTE.wrappedNative.toLowerCase();
  const push = (blockNumber: bigint, sqrtPrice: bigint, volumeWei: bigint) => {
    const priceE18 = sqrtPriceToQuotePerBase(sqrtPrice, args.decimals);
    if (priceE18 == null) return;
    points.push({
      time: headTime - Number(toBlock - blockNumber),
      pricePerMillion: Number(priceE18) / 1e12,
      volumeWeth: Number(volumeWei) / 1e18,
    });
  };

  // 2 chunks in flight; each chunk reads curve (+pool) logs.
  for (let i = 0; i < chunks.length; i += 2) {
    await Promise.all(
      chunks.slice(i, i + 2).map(async (c) => {
        const [curveLogs, poolLogs] = await Promise.all([
          withReadRetry(() =>
            client.getLogs({ address: args.curveAddress, event: CURVE_SWAP, fromBlock: c.from, toBlock: c.to }),
          ),
          args.poolAddress
            ? withReadRetry(() =>
                client.getLogs({ address: args.poolAddress!, event: POOL_SWAP, fromBlock: c.from, toBlock: c.to }),
              )
            : Promise.resolve([]),
        ]);
        for (const log of curveLogs) {
          const a = log.args;
          if (a.nextSqrtPrice == null || log.blockNumber == null) continue;
          // baseForQuote = sell (WETH out); otherwise buy (WETH in).
          push(log.blockNumber, a.nextSqrtPrice, a.baseForQuote ? (a.amountOut ?? 0n) : (a.amountIn ?? 0n));
        }
        for (const log of poolLogs) {
          const a = log.args;
          if (a.sqrtPrice == null || log.blockNumber == null) continue;
          push(
            log.blockNumber,
            a.sqrtPrice,
            a.tokenIn?.toLowerCase() === weth ? (a.amountIn ?? 0n) : (a.amountOut ?? 0n),
          );
        }
      }),
    );
  }
  points.sort((x, y) => x.time - y.time);
  return { points, headTime, fromBlock, toBlock };
}
