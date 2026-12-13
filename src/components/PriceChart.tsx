import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  createChart,
  type CandlestickData,
  type HistogramData,
  type UTCTimestamp,
} from 'lightweight-charts';
import { fetchPriceHistory, type PricePoint } from '../lib/priceChart';

const RANGES = [
  { id: '15m', label: '15m', windowSec: 900, candleSec: 60 },
  { id: '1h', label: '1H', windowSec: 3600, candleSec: 300 },
  { id: '4h', label: '4H', windowSec: 14_400, candleSec: 900 },
  { id: '1d', label: '1D', windowSec: 86_400, candleSec: 3600 },
] as const;
type RangeId = (typeof RANGES)[number]['id'];

function fmtPrice(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v >= 100) return v.toFixed(2);
  if (v >= 1) return v.toFixed(4);
  if (v >= 0.001) return v.toFixed(6);
  return v.toPrecision(3);
}

function buildCandles(
  points: PricePoint[],
  headTime: number,
  windowSec: number,
  candleSec: number,
  spotPerMillion: number | null,
): { candles: CandlestickData[]; volumes: HistogramData[]; tradesInWindow: number } {
  const start = Math.floor((headTime - windowSec) / candleSec) * candleSec;
  const end = Math.floor(headTime / candleSec) * candleSec;
  const inWindow = points.filter((p) => p.time >= start);
  const before = [...points].reverse().find((p) => p.time < start);
  let prevClose = before?.pricePerMillion ?? inWindow[0]?.pricePerMillion ?? spotPerMillion;
  const candles: CandlestickData[] = [];
  const volumes: HistogramData[] = [];
  if (prevClose == null) return { candles, volumes, tradesInWindow: inWindow.length };
  let idx = 0;
  for (let t = start; t <= end; t += candleSec) {
    const bucket: PricePoint[] = [];
    while (idx < inWindow.length && inWindow[idx].time < t + candleSec) {
      if (inWindow[idx].time >= t) bucket.push(inWindow[idx]);
      idx += 1;
    }
    // Honest flat candle for quiet stretches: open=close=last known
    // price, zero volume. Never interpolated movement.
    const open = prevClose;
    const close = bucket.length ? bucket[bucket.length - 1].pricePerMillion : prevClose;
    const high = bucket.length ? Math.max(open, ...bucket.map((p) => p.pricePerMillion)) : prevClose;
    const low = bucket.length ? Math.min(open, ...bucket.map((p) => p.pricePerMillion)) : prevClose;
    candles.push({ time: t as UTCTimestamp, open, high, low, close });
    volumes.push({
      time: t as UTCTimestamp,
      value: bucket.reduce((s, p) => s + p.volumeWeth, 0),
      color: close >= open ? 'rgba(127,176,105,0.55)' : 'rgba(224,101,90,0.55)',
    });
    prevClose = close;
  }
  return { candles, volumes, tradesInWindow: inWindow.length };
}

export function PriceChart(props: {
  curveAddress: Address;
  poolAddress: Address | null;
  decimals: number | null;
  symbol: string | null;
  /** Current spot, priceE18 (WETH per token ×1e18). */
  spotPriceE18: bigint | null;
  /** Optional header block rendered inside the same chart card, above
   * the chart head — used for the TradeHeader stats (CEX-style: stats
   * + chart in one panel). */
  children?: ReactNode;
}) {
  const [range, setRange] = useState<RangeId>('1h');
  const [showInfo, setShowInfo] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const q = useQuery({
    queryKey: ['price-history', props.curveAddress, props.poolAddress],
    queryFn: () =>
      fetchPriceHistory({
        curveAddress: props.curveAddress,
        poolAddress: props.poolAddress,
        decimals: props.decimals,
      }),
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 1,
  });

  const spotPerMillion =
    props.spotPriceE18 != null ? Number(props.spotPriceE18) / 1e12 : null;
  const cfg = RANGES.find((r) => r.id === range) ?? RANGES[1];
  const built = useMemo(
    () =>
      q.data
        ? buildCandles(q.data.points, q.data.headTime, cfg.windowSec, cfg.candleSec, spotPerMillion)
        : null,
    [q.data, cfg, spotPerMillion],
  );
  const changePct = useMemo(() => {
    if (!built || built.candles.length < 2) return null;
    const first = built.candles[0].open;
    const last = built.candles[built.candles.length - 1].close;
    return first > 0 ? ((last - first) / first) * 100 : null;
  }, [built]);

  // Close the ⓘ popover with Escape.
  useEffect(() => {
    if (!showInfo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowInfo(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showInfo]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !built || built.candles.length === 0) return;
    const chart = createChart(host, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#a89f8d',
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: 'rgba(232,184,75,0.06)' },
        horzLines: { color: 'rgba(232,184,75,0.06)' },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: 'rgba(232,184,75,0.18)' },
      timeScale: {
        borderColor: 'rgba(232,184,75,0.18)',
        timeVisible: true,
        secondsVisible: false,
      },
      localization: { priceFormatter: fmtPrice },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: true, pinch: true },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: '#7fb069',
      downColor: '#e0655a',
      borderUpColor: '#7fb069',
      borderDownColor: '#e0655a',
      wickUpColor: '#7fb069',
      wickDownColor: '#e0655a',
      priceFormat: { type: 'custom', formatter: fmtPrice, minMove: 0.000001 },
    });
    candles.setData(built.candles);
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: 'volume',
      priceFormat: { type: 'volume' },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume.setData(built.volumes);
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [built]);

  return (
    <div className="panel chart-panel">
      {props.children}
      <div className="chart-head">
        <div>
          <h2>Price chart</h2>
          <p className="muted small chart-sub">
            WETH per 1M {props.symbol ?? 'tokens'}
            {changePct != null ? (
              <span className={changePct >= 0 ? 'chart-up' : 'chart-down'}>
                {' '}· {changePct >= 0 ? '+' : ''}{changePct.toFixed(2)}% ({cfg.label})
              </span>
            ) : null}
          </p>
        </div>
        <div className="chart-head-right">
          <div className="chart-ranges" role="tablist" aria-label="Chart timeframe">
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                role="tab"
                aria-selected={range === r.id}
                className={range === r.id ? 'chart-range active' : 'chart-range'}
                onClick={() => setRange(r.id)}
              >
                {r.label}
              </button>
            ))}
          </div>
          <div className="chart-info">
            <button
              type="button"
              className="chart-info-btn"
              aria-label="Tentang chart ini"
              aria-expanded={showInfo}
              onClick={() => setShowInfo((v) => !v)}
            >
              ⓘ
            </button>
            {showInfo ? (
              <div className="chart-info-pop" role="dialog" aria-label="Tentang chart ini">
                <p>Harga &amp; volume dari swap on-chain 24 jam terakhir (GIWA Sepolia).</p>
                <p>Harga dalam WETH per 1M token. Garis datar berarti tidak ada swap di jendela ini; gap antar trade tetap di harga terakhir.</p>
                <p>Sel tanpa data tampil "—". Testnet — tanpa nilai uang nyata.</p>
                <button type="button" className="text-btn" onClick={() => setShowInfo(false)}>
                  Tutup
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {q.isPending ? (
        <div className="chart-host chart-state" aria-busy="true">
          <div className="skeleton skeleton-bar tall" />
          <p className="muted small">Reading swap history from GIWA Sepolia…</p>
        </div>
      ) : q.isError && !q.data ? (
        <div className="chart-host chart-state">
          <p className="muted small">Chart history couldn't be read from the RPC just now.</p>
          <button type="button" className="text-btn" onClick={() => q.refetch()}>Retry read</button>
        </div>
      ) : built && built.candles.length > 0 ? (
        <>
          <div ref={hostRef} className="chart-host" aria-label={`Price chart, ${cfg.label} timeframe`} />
          <p className="muted small chart-foot">
            {built.tradesInWindow === 0
              ? 'No swaps in this window'
              : `${built.tradesInWindow} swap${built.tradesInWindow === 1 ? '' : 's'} in window`}
          </p>
        </>
      ) : (
        <div className="chart-host chart-state">
          <p className="muted small">No price history yet — the first swap will start this chart.</p>
        </div>
      )}
    </div>
  );
}
