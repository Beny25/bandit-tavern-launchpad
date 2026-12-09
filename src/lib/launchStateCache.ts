import type { Address } from 'viem';
import type { CurveState, LaunchStatus, LaunchSummary } from '../data/ammora';

/**
 * Last-known-good launch state (Beny, 9 Dec 2026: Portfolio showed both
 * BABYTAVERN launches as "Status unknown" + "Claimable-fee read failed"
 * while holdings stayed stable — the single public GIWA RPC hiccuped).
 *
 * Rules mirror the holdings stability layer: a status/claimable value
 * that was once read successfully is never downgraded by a failed or
 * lagging refresh. Graduated (MIGRATED) is terminal and sticky; a
 * refresh that cannot read shows the cached value with a stale note
 * instead of "unknown". Fresh successful reads always win when they
 * are at least as advanced, and update the cache.
 */

const STATUS_KEY = 'bandit-tavern:launch-status:v1';
const CLAIMABLE_KEY = 'bandit-tavern:claimable-lkg:v1';
const HOLDINGS_KEY = 'bandit-tavern:holdings-lkg:v1';
const MAX_ENTRIES = 300;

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
    /* storage unavailable/full — cache simply won't persist */
  }
}

/* ---------------- launch status ---------------- */

export type CachedLaunchStatus = {
  status: LaunchStatus;
  progressBps: number | null;
  canonicalPool: Address | null;
  savedAt: number;
};

/** Lifecycle advancement; higher wins. FLAGGED is handled separately. */
const STATUS_RANK: Record<LaunchStatus, number> = {
  UNKNOWN: 0,
  PENDING: 1,
  ACTIVE: 2,
  MIGRATION_READY: 3,
  MIGRATED: 4,
  FLAGGED: 5,
};

function isStatus(v: unknown): v is LaunchStatus {
  return typeof v === 'string' && v in STATUS_RANK;
}

export function loadStatusCache(): Record<string, CachedLaunchStatus> {
  const out: Record<string, CachedLaunchStatus> = {};
  // Seed from last-known-good holdings: their launches already carry a
  // resolved status, so Portfolio is stable even before this cache has
  // been populated by a successful progress read.
  const holdings = readJson(HOLDINGS_KEY);
  if (holdings && typeof holdings === 'object') {
    for (const rows of Object.values(holdings as Record<string, unknown>)) {
      if (!Array.isArray(rows)) continue;
      for (const row of rows as Array<{ launch?: LaunchSummary }>) {
        const l = row?.launch;
        if (!l || typeof l.tokenAddress !== 'string' || !isStatus(l.status)) continue;
        if (l.status === 'UNKNOWN') continue;
        out[l.tokenAddress.toLowerCase()] = {
          status: l.status,
          progressBps: l.progressBps ?? null,
          canonicalPool: l.canonicalPool ?? null,
          savedAt: 0,
        };
      }
    }
  }
  const parsed = readJson(STATUS_KEY);
  if (parsed && typeof parsed === 'object') {
    for (const [token, v] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = v as Partial<CachedLaunchStatus> | null;
      if (!entry || !isStatus(entry.status) || entry.status === 'UNKNOWN') continue;
      const key = token.toLowerCase();
      const prev = out[key];
      if (!prev || STATUS_RANK[entry.status] >= STATUS_RANK[prev.status]) {
        out[key] = {
          status: entry.status,
          progressBps: entry.progressBps ?? null,
          canonicalPool: entry.canonicalPool ?? null,
          savedAt: entry.savedAt ?? 0,
        };
      }
    }
  }
  return out;
}

/** Persist resolved statuses (never UNKNOWN, never a downgrade). */
export function rememberLaunchStatuses(launches: LaunchSummary[]): void {
  const resolved = launches.filter((l) => l.status !== 'UNKNOWN' && !l.statusStale);
  if (resolved.length === 0) return;
  const parsed = readJson(STATUS_KEY);
  const record: Record<string, CachedLaunchStatus> =
    parsed && typeof parsed === 'object' ? (parsed as Record<string, CachedLaunchStatus>) : {};
  let changed = false;
  for (const l of resolved) {
    const key = l.tokenAddress.toLowerCase();
    const prev = record[key];
    if (prev && isStatus(prev.status) && STATUS_RANK[prev.status] > STATUS_RANK[l.status]) {
      continue; // never downgrade, e.g. MIGRATED → ACTIVE from a lagging RPC
    }
    record[key] = {
      status: l.status,
      progressBps: l.progressBps,
      canonicalPool: l.canonicalPool,
      savedAt: Date.now(),
    };
    changed = true;
  }
  if (!changed) return;
  const entries = Object.entries(record).slice(-MAX_ENTRIES);
  writeJson(STATUS_KEY, Object.fromEntries(entries));
}

/**
 * Fill/upgrade statuses from the last-known-good cache. A fresh read
 * that is UNKNOWN (batch failed) or less advanced than the cache
 * (lagging fallback RPC) is replaced by the cached value and marked
 * statusStale so the UI can say so honestly. A fresh FLAGGED always
 * wins (safety signal). Fresh equal/more-advanced reads pass through.
 */
export function applyCachedStatuses(launches: LaunchSummary[]): LaunchSummary[] {
  const cache = loadStatusCache();
  return launches.map((l) => {
    const cached = cache[l.tokenAddress.toLowerCase()];
    if (!cached) return l;
    if (l.status === 'FLAGGED') return l;
    if (STATUS_RANK[l.status] >= STATUS_RANK[cached.status]) return l;
    return {
      ...l,
      status: cached.status,
      progressBps: l.progressBps ?? cached.progressBps,
      canonicalPool: l.canonicalPool ?? cached.canonicalPool,
      statusStale: true,
    };
  });
}

/* ---------------- claimable fees ---------------- */

export type ClaimableSnapshot = {
  curve: CurveState;
  fees: Array<{ token: Address; amount: bigint }>;
  savedAt: number;
};

type StoredClaimable = {
  curve: Omit<CurveState, 'configId' | 'sqrtPrice' | 'baseReserve' | 'quoteReserve' | 'migrationQuoteThreshold' | 'migrationBaseThreshold' | 'asOfBlock'> & {
    configId: string;
    sqrtPrice: string;
    baseReserve: string;
    quoteReserve: string;
    migrationQuoteThreshold: string;
    migrationBaseThreshold: string;
    asOfBlock: string;
  };
  fees: Array<{ token: Address; amount: string }>;
  savedAt: number;
};

function claimableKey(curve: string, beneficiary: string): string {
  return `${curve.toLowerCase()}:${beneficiary.toLowerCase()}`;
}

export function loadCachedClaimable(
  curve: string,
  beneficiary: string,
): ClaimableSnapshot | null {
  const parsed = readJson(CLAIMABLE_KEY);
  if (!parsed || typeof parsed !== 'object') return null;
  const stored = (parsed as Record<string, StoredClaimable>)[
    claimableKey(curve, beneficiary)
  ];
  if (!stored?.curve || !Array.isArray(stored.fees)) return null;
  try {
    return {
      curve: {
        ...stored.curve,
        configId: BigInt(stored.curve.configId),
        sqrtPrice: BigInt(stored.curve.sqrtPrice),
        baseReserve: BigInt(stored.curve.baseReserve),
        quoteReserve: BigInt(stored.curve.quoteReserve),
        migrationQuoteThreshold: BigInt(stored.curve.migrationQuoteThreshold),
        migrationBaseThreshold: BigInt(stored.curve.migrationBaseThreshold),
        asOfBlock: BigInt(stored.curve.asOfBlock),
      },
      fees: stored.fees.map((f) => ({ token: f.token, amount: BigInt(f.amount) })),
      savedAt: stored.savedAt ?? 0,
    };
  } catch {
    return null;
  }
}

export function saveCachedClaimable(
  curveAddress: string,
  beneficiary: string,
  snapshot: { curve: CurveState; fees: Array<{ token: Address; amount: bigint }> },
): void {
  const parsed = readJson(CLAIMABLE_KEY);
  const record: Record<string, StoredClaimable> =
    parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredClaimable>) : {};
  const c = snapshot.curve;
  record[claimableKey(curveAddress, beneficiary)] = {
    curve: {
      ...c,
      configId: c.configId.toString(),
      sqrtPrice: c.sqrtPrice.toString(),
      baseReserve: c.baseReserve.toString(),
      quoteReserve: c.quoteReserve.toString(),
      migrationQuoteThreshold: c.migrationQuoteThreshold.toString(),
      migrationBaseThreshold: c.migrationBaseThreshold.toString(),
      asOfBlock: c.asOfBlock.toString(),
    },
    fees: snapshot.fees.map((f) => ({ token: f.token, amount: f.amount.toString() })),
    savedAt: Date.now(),
  };
  const entries = Object.entries(record).slice(-MAX_ENTRIES);
  writeJson(CLAIMABLE_KEY, Object.fromEntries(entries));
}
