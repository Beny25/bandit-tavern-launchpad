import { useQuery } from '@tanstack/react-query';
import { erc20Abi, type Address } from 'viem';
import { getPublicClient, withReadRetry, type CurveState, type PoolStats } from '../data/ammora';
import { formatPrice, formatPricePerMillion, formatUnitsTrim } from '../lib/format';

/**
 * Trade page header stats (Ammora-style).
 * Adapted from the Phase 1 starter (10 Dec 2026): the chart itself now
 * lives in PriceChart.tsx (Vanilla, 11 Dec) with its own timeframe
 * tabs, so this component is stats only — no duplicate chart panel,
 * no dead timeframe buttons.
 *
 * Since 13 Des 2026 (Vanilla: "jadi satu di kolom chart, kayak di CEX")
 * the stats render INSIDE the chart panel: TokenDetail passes this
 * component as PriceChart's child, so stats row + chart are one card.
 * This component therefore has no outer .panel of its own — just the
 * .chart-stats block that PriceChart wraps.
 *
 * Rules (from the starter):
 * - Harga: from the existing spot-price helper (fetchPoolStats /
 *   fetchCurveSpot), scaled to 1e18. Never invented.
 * - Market cap = current price × totalSupply (ERC-20 totalSupply read
 *   live, on the token contract; null while loading/failing).
 * - Likuiditas: for a graduated token, the pool's quote reserve; for a
 *   token still on its curve, the quote raised on the curve.
 * - Volume 24h: from the on-chain Swap history (price-history query,
 *   same cache as PriceChart); null while loading/failing.
 * - Every cell without verified data shows "—" — never a guess.
 */

export function fetchTotalSupply(tokenAddress: Address): Promise<bigint> {
  return withReadRetry(() =>
    getPublicClient().readContract({
      address: tokenAddress,
      abi: erc20Abi,
      functionName: 'totalSupply',
    }),
  );
}

export function useTotalSupply(tokenAddress: Address, enabled = true) {
  return useQuery({
    queryKey: ['total-supply', tokenAddress],
    enabled,
    queryFn: () => fetchTotalSupply(tokenAddress),
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 1,
  });
}

export function TradeHeader(props: {
  /** Current spot price, scaled to 1e18 (from fetchPoolStats / fetchCurveSpot). */
  priceE18: bigint | null;
  symbol: string | null;
  decimals: number | null;
  graduated: boolean;
  curve: CurveState | null;
  poolStats: PoolStats | null;
  /** Live ERC-20 totalSupply (null while loading / on error). */
  totalSupply: bigint | null;
  /** 24h WETH volume in wei (null while loading / on error). */
  volume24hE18: bigint | null;
}) {
  const { priceE18, symbol, decimals, graduated, curve, poolStats, totalSupply, volume24hE18 } = props;

  const marketCapE18 =
    priceE18 != null && totalSupply != null && decimals != null
      ? (priceE18 * totalSupply) / 10n ** BigInt(decimals)
      : null;

  const liquidityE18 = graduated
    ? poolStats?.reserveQuote ?? null
    : curve?.quoteReserve ?? null;

  return (
    <div className="chart-stats" aria-label="Market stats">
      <dl className="stats-row">
        <div>
          <dt>Harga</dt>
          <dd>
            {formatPrice(priceE18)}{' '}
            <span className="muted small">
              WETH{priceE18 != null ? ` (${formatPricePerMillion(priceE18)} / 1M ${symbol ?? 'token'})` : ''}
            </span>
          </dd>
        </div>
        <div>
          <dt>Market cap</dt>
          <dd>{marketCapE18 != null ? `${formatUnitsTrim(marketCapE18)} WETH` : '—'}</dd>
        </div>
        <div>
          <dt>Likuiditas</dt>
          <dd>{liquidityE18 != null ? `${formatUnitsTrim(liquidityE18)} WETH` : '—'}</dd>
        </div>
        <div>
          <dt>Volume 24j</dt>
          <dd>{volume24hE18 != null ? `${formatUnitsTrim(volume24hE18)} WETH` : '—'}</dd>
        </div>
      </dl>
    </div>
  );
}
