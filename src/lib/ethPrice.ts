import { useQuery } from '@tanstack/react-query';

/**
 * ETH/USD spot price for the ≈$ price display (Beny, 10 Dec 2026).
 * Public CoinGecko simple-price endpoint, no API key, cached 5 minutes
 * in localStorage. Any failure returns null and the UI falls back to
 * WETH-only prices — never a guessed dollar number. Testnet tokens
 * have no real monetary value; the USD figure is only an estimate
 * from the public ETH price and the UI says so wherever it appears.
 */

const CACHE_KEY = 'bandit-tavern:eth-usd:v1';
const CACHE_TTL_MS = 5 * 60_000;
const COINGECKO_URL =
  'https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd';

type CachedPrice = { usd: number; savedAt: number };

function readCache(): CachedPrice | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedPrice;
    if (!Number.isFinite(parsed?.usd) || parsed.usd <= 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function fetchEthUsd(): Promise<number | null> {
  const cached = readCache();
  if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) return cached.usd;
  try {
    const res = await fetch(COINGECKO_URL, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
    const json = (await res.json()) as { ethereum?: { usd?: number } };
    const usd = json.ethereum?.usd;
    if (!Number.isFinite(usd) || !usd || usd <= 0) throw new Error('No ETH price');
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ usd, savedAt: Date.now() }));
    } catch {
      /* storage unavailable — price still returned */
    }
    return usd;
  } catch {
    // Stale cache beats nothing for an estimate; no cache => WETH-only.
    return cached?.usd ?? null;
  }
}

export function useEthUsd() {
  return useQuery<number | null>({
    queryKey: ['eth-usd'],
    queryFn: fetchEthUsd,
    staleTime: CACHE_TTL_MS,
    refetchInterval: CACHE_TTL_MS,
    retry: 1,
  });
}
