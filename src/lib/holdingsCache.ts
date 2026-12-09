import type { LaunchSummary } from '../data/ammora';
import { cleanStr } from './identityCache';

/**
 * Stability layer for Portfolio holdings (Beny, 9 Dec 2026: holdings
 * count flipped 2↔4 between loads and the BABY logo sometimes fell
 * back to initials).
 *
 * Root causes this fixes:
 * - Candidates arrive from several queries at different times, so a
 *   partial list (featured + own) rendered before the explorer
 *   discovery landed, then grew. Worse, an explorer failure returned
 *   null and replaced good discovery data, shrinking holdings back to
 *   the scan-only subset.
 * - Candidate merging was first-copy-wins, so a copy without a logo
 *   (explorer fetchLaunch path) shadowed a copy with one (creator log
 *   scan), flipping the avatar to initials.
 *
 * Rules: holdings never downgrade. The last-known-good list persists
 * per wallet in localStorage; fresh balance reads merge as a union by
 * token address; a holding is removed ONLY when an on-chain balanceOf
 * read verifies 0. Unchecked/failed reads keep the cached row.
 * Resolved logos persist per token and are reused across loads —
 * initials only when a logo was never resolved.
 */

export type CachedHolding = { launch: LaunchSummary; balance: bigint };

const STATUS_RANK: Record<LaunchSummary['status'], number> = {
  UNKNOWN: 0,
  PENDING: 1,
  ACTIVE: 2,
  MIGRATION_READY: 3,
  MIGRATED: 4,
  FLAGGED: 5,
};

const HOLDINGS_KEY = 'bandit-tavern:holdings-lkg:v1';
const LOGO_KEY = 'bandit-tavern:token-logos:v1';
const MAX_LOGOS = 200;
/** Don't persist giant inline images; data-URI thumbs are ~2 kB. */
const MAX_LOGO_CHARS = 262_144;

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable/full — stability cache simply won't persist */
  }
}

/* ---------------- last-known-good holdings ---------------- */

type StoredHolding = { launch: LaunchSummary; balance: string };

export function loadCachedHoldings(owner: string): CachedHolding[] {
  const all = readJson(HOLDINGS_KEY);
  if (!all || typeof all !== 'object') return [];
  const rows = (all as Record<string, unknown>)[owner.toLowerCase()];
  if (!Array.isArray(rows)) return [];
  const out: CachedHolding[] = [];
  const seen = new Set<string>();
  for (const row of rows as StoredHolding[]) {
    const launch = row?.launch;
    if (!launch || typeof launch.tokenAddress !== 'string') continue;
    const key = launch.tokenAddress.toLowerCase();
    if (seen.has(key)) continue;
    let balance: bigint;
    try {
      balance = BigInt(row.balance);
    } catch {
      continue;
    }
    if (balance <= 0n) continue;
    seen.add(key);
    out.push({ launch, balance });
  }
  return out;
}

export function saveCachedHoldings(owner: string, holdings: CachedHolding[]): void {
  const all = readJson(HOLDINGS_KEY);
  const record: Record<string, StoredHolding[]> =
    all && typeof all === 'object' ? (all as Record<string, StoredHolding[]>) : {};
  record[owner.toLowerCase()] = holdings.map((h) => ({
    launch: h.launch,
    balance: h.balance.toString(),
  }));
  writeJson(HOLDINGS_KEY, record);
}

/** Stable identity for a holdings list, to avoid state/effect loops. */
export function holdingsSignature(holdings: CachedHolding[]): string {
  return holdings
    .map((h) => `${h.launch.tokenAddress.toLowerCase()}:${h.balance.toString()}:${h.launch.name ?? ''}:${h.launch.symbol ?? ''}:${h.launch.configId}:${h.launch.imageUrl ?? ''}:${h.launch.status}`)
    .sort()
    .join('|');
}

/* ---------------- logo cache ---------------- */

export function loadLogoCache(): Record<string, string> {
  const parsed = readJson(LOGO_KEY);
  if (!parsed || typeof parsed !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [token, url] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof url === 'string' && url) out[token.toLowerCase()] = url;
  }
  return out;
}

export function cachedLogo(tokenAddress: string): string | null {
  return loadLogoCache()[tokenAddress.toLowerCase()] ?? null;
}

/** Persist any resolved logos; returns the merged cache. */
export function rememberLogos(
  launches: Array<Pick<LaunchSummary, 'tokenAddress' | 'imageUrl'>>,
): Record<string, string> {
  const cache = loadLogoCache();
  let changed = false;
  for (const l of launches) {
    if (!l.imageUrl || l.imageUrl.length > MAX_LOGO_CHARS) continue;
    const key = l.tokenAddress.toLowerCase();
    if (cache[key] !== l.imageUrl) {
      cache[key] = l.imageUrl;
      changed = true;
    }
  }
  if (changed) {
    const entries = Object.entries(cache).slice(-MAX_LOGOS);
    writeJson(LOGO_KEY, Object.fromEntries(entries));
    return Object.fromEntries(entries);
  }
  return cache;
}

/** Fill a missing logo from the persistent cache (never overwrite). */
export function withCachedLogo(
  launch: LaunchSummary,
  cache: Record<string, string>,
): LaunchSummary {
  if (launch.imageUrl) return launch;
  const url = cache[launch.tokenAddress.toLowerCase()];
  return url ? { ...launch, imageUrl: url } : launch;
}

/* ---------------- pure merge logic (simulated in tests) ---------------- */

/**
 * Merge duplicate copies of the same token from different sources,
 * keeping the richest field from ANY copy — a logo/name/status one
 * source resolved must not be lost because another source won.
 */
export function mergeLaunchCopies(copies: LaunchSummary[]): LaunchSummary[] {
  const byToken = new Map<string, LaunchSummary>();
  for (const copy of copies) {
    const key = copy.tokenAddress.toLowerCase();
    const prev = byToken.get(key);
    if (!prev) {
      byToken.set(key, copy);
      continue;
    }
    byToken.set(key, {
      ...prev,
      // Prefer a real chain/explorer identity over a local stub.
      ...(prev.source === 'local' && copy.source !== 'local'
        ? { source: copy.source, curveAddress: copy.curveAddress, configId: copy.configId, configHash: copy.configHash }
        : {}),
      configId: prev.configId !== '0' && prev.configId ? prev.configId : copy.configId,
      configHash: cleanStr(prev.configHash) ?? cleanStr(copy.configHash) ?? prev.configHash,
      name: cleanStr(prev.name) ?? cleanStr(copy.name),
      symbol: cleanStr(prev.symbol) ?? cleanStr(copy.symbol),
      decimals: prev.decimals ?? copy.decimals,
      description: cleanStr(prev.description) ?? cleanStr(copy.description),
      imageUrl: cleanStr(prev.imageUrl) ?? cleanStr(copy.imageUrl),
      metadataUri: prev.metadataUri || copy.metadataUri,
      canonicalPool: prev.canonicalPool ?? copy.canonicalPool,
      createdBlock: prev.createdBlock ?? copy.createdBlock,
      createdTxHash: prev.createdTxHash ?? copy.createdTxHash,
      // Most-advanced status wins (MIGRATED is terminal; a lagging copy
      // must never downgrade it). FLAGGED from either copy wins.
      status:
        prev.status === 'FLAGGED' || copy.status === 'FLAGGED'
          ? 'FLAGGED'
          : STATUS_RANK[copy.status] > STATUS_RANK[prev.status]
            ? copy.status
            : prev.status,
      statusStale:
        STATUS_RANK[copy.status] > STATUS_RANK[prev.status]
          ? copy.statusStale
          : prev.statusStale,
      progressBps: prev.progressBps ?? copy.progressBps,
    });
  }
  return [...byToken.values()];
}

/**
 * Union-merge fresh balance reads over last-known-good holdings.
 * - balance verified > 0 → row present with the fresh balance
 * - balance verified 0   → row removed (the ONLY removal path)
 * - token unchecked (absent from the map: RPC failure / not yet read)
 *   → cached row kept as-is, never downgraded
 * Launch metadata prefers the freshest candidate copy, with cached
 * fields filling gaps (logo included).
 */
export function mergeHoldings(
  cached: CachedHolding[],
  candidates: LaunchSummary[],
  balances: Map<string, bigint> | null | undefined,
): CachedHolding[] {
  const candidateByToken = new Map(
    candidates.map((l) => [l.tokenAddress.toLowerCase(), l]),
  );
  const out = new Map<string, CachedHolding>();

  for (const row of cached) {
    const key = row.launch.tokenAddress.toLowerCase();
    const fresh = candidateByToken.get(key);
    const launch = fresh ? mergeLaunchCopies([fresh, row.launch])[0] : row.launch;
    out.set(key, { launch, balance: row.balance });
  }

  if (balances) {
    for (const [key, balance] of balances) {
      if (balance === 0n) {
        out.delete(key);
        continue;
      }
      const candidate = candidateByToken.get(key);
      const existing = out.get(key);
      if (candidate) {
        out.set(key, {
          launch: existing
            ? mergeLaunchCopies([candidate, existing.launch])[0]
            : candidate,
          balance,
        });
      } else if (existing) {
        out.set(key, { ...existing, balance });
      }
      // A positive balance for a token with no launch metadata at all
      // cannot render a row; candidates always cover checked tokens,
      // so this is unreachable in practice.
    }
  }
  return [...out.values()];
}
