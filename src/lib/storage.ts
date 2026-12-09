import type { Address, Hex } from 'viem';

/** A launch this browser created (Stage 3+) or pinned. Empty initially —
 *  merged with the data-API listing so own launches show even before the
 *  indexer picks them up. Never seeded with invented tokens. */
export type OwnLaunch = {
  tokenAddress: Address;
  curveAddress: Address;
  creatorAddress: Address;
  configId: string;
  configHash: Hex;
  name?: string;
  symbol?: string;
  imageUrl?: string;
  createdTxHash?: Hex;
  savedAt: number;
};

const KEY = 'bandit-tavern:own-launches:v1';

export function loadOwnLaunches(): OwnLaunch[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (x): x is OwnLaunch =>
        !!x && typeof x === 'object' &&
        typeof (x as OwnLaunch).tokenAddress === 'string' &&
        typeof (x as OwnLaunch).curveAddress === 'string',
    );
    // Dedupe by token (case-insensitive), newest save first — older
    // builds could persist the same launch more than once.
    const seen = new Set<string>();
    return valid.filter((l) => {
      const key = l.tokenAddress.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } catch {
    return [];
  }
}

export function saveOwnLaunch(launch: OwnLaunch): OwnLaunch[] {
  const existing = loadOwnLaunches().filter(
    (l) => l.tokenAddress.toLowerCase() !== launch.tokenAddress.toLowerCase(),
  );
  const next = [launch, ...existing];
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable — listing simply won't persist */
  }
  return next;
}
