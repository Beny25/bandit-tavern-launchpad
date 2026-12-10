export function shortAddress(addr?: string | null): string {
  if (!addr || addr.length < 12) return addr ?? '—';
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function formatUnitsTrim(value: bigint | null | undefined, decimals = 18, maxFrac = 6): string {
  if (value == null) return '—';
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = abs % base;
  let fracStr = frac.toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
  const wholeStr = whole.toLocaleString('en-US');
  if (whole === 0n && frac !== 0n && fracStr === '') fracStr = '<0.' + '0'.repeat(maxFrac - 1) + '1';
  return `${neg ? '-' : ''}${wholeStr}${fracStr && !fracStr.startsWith('<') ? '.' + fracStr : fracStr.startsWith('<') ? ` (${fracStr})` : ''}`;
}

/**
 * Format a price scaled by 1e18 (quote per 1 base token). Launchpad
 * prices are tiny (e.g. $TAVERN pool = 0.000000004 WETH), so keep up to
 * 12 fractional digits instead of the usual 6 — trimming to 6 would
 * render every real price as 0.
 */
export function formatPrice(priceE18: bigint | null | undefined): string {
  if (priceE18 == null || priceE18 === 0n) return '—';
  const whole = priceE18 / 10n ** 18n;
  const frac = (priceE18 % 10n ** 18n).toString().padStart(18, '0');
  if (whole === 0n && frac.slice(0, 12) === '000000000000') return '<0.000000000001';
  const fracTrimmed = frac.slice(0, 12).replace(/0+$/, '');
  return `${whole.toLocaleString('en-US')}${fracTrimmed ? `.${fracTrimmed}` : ''}`;
}

/** Price of 1,000,000 tokens in quote units — the readable form of a tiny price. */
export function formatPricePerMillion(priceE18: bigint | null | undefined): string {
  if (priceE18 == null || priceE18 === 0n) return '—';
  // per-1M quote amount, scaled by 1e6 for formatUnitsTrim
  return formatUnitsTrim(priceE18 / 10n ** 6n, 6, 6);
}

export function formatCompact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(n);
}

export function bpsToPct(bps: number | null | undefined, digits = 1): string {
  if (bps == null || !Number.isFinite(bps)) return '—';
  return `${(bps / 100).toFixed(digits)}%`;
}

export function timeAgoFromBlock(createdBlock: string | null | undefined, headBlock: bigint | null): string | null {
  if (!createdBlock || headBlock == null) return null;
  try {
    const diff = headBlock - BigInt(createdBlock);
    if (diff < 0n) return null;
    const secs = Number(diff); // GIWA Sepolia ~1s blocks
    if (secs < 60) return `${secs}s ago`;
    if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
    if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
    return `${Math.floor(secs / 86400)}d ago`;
  } catch {
    return null;
  }
}

/** Deterministic tavern-toned identicon hue from an address (fallback art). */
export function identiconColors(seed: string): { bg: string; fg: string; glyph: string } {
  let h = 0;
  for (let i = 2; i < Math.min(seed.length, 18); i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const hues = [38, 28, 45, 18, 52, 33]; // gold/amber family only — no purple/blue
  const hue = hues[h % hues.length];
  return {
    bg: `hsl(${hue} 45% ${14 + (h % 8)}%)`,
    fg: `hsl(${hue} 80% 62%)`,
    glyph: seed.slice(2, 4).toUpperCase(),
  };
}

/** ≈$ estimate for a tiny token price; null-safe, never exponential. */
export function formatUsdApprox(usd: number | null | undefined): string | null {
  if (usd == null || !Number.isFinite(usd) || usd <= 0) return null;
  if (usd >= 1) return `≈$${usd.toLocaleString('en-US', { maximumFractionDigits: 4 })}`;
  if (usd >= 0.0001) return `≈$${usd.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
  const fixed = usd.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
  return fixed === '0' ? '<≈$0.000000000001' : `≈$${fixed}`;
}

/** Signed % change with display cap for thin-trade extremes. */
export function formatPctChange(pct: number | null | undefined): string | null {
  if (pct == null || !Number.isFinite(pct)) return null;
  if (pct > 999) return '>+999%';
  if (pct < -99.9) return '<-99.9%';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}
