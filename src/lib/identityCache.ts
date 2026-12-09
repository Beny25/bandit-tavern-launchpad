import type { LaunchSummary } from '../data/ammora';

/**
 * Persistent token-identity cache (Beny, 9 Dec 2026: holdings count
 * was stable at 4, but GMIG rendered as "Unnamed t…" with address
 * initials — a degraded ERC-20 identity read had overwritten the
 * name/symbol that earlier loads resolved fine).
 *
 * Identity (name/symbol/decimals/description/logo/config) is
 * immutable for a launch token, so once any source resolves a field
 * it must never be replaced by an empty/failed read. Rules mirror
 * the holdings/status stability layers: remember every resolved
 * field per token address in localStorage, fill missing/empty fields
 * from the cache, and let a fresh non-empty read update the cache.
 * Seeded from last-known-good holdings + the logo cache + locally
 * saved own launches, so tokens known before this cache existed
 * (GMIG included) are stable from the first load.
 */

export type CachedIdentity = {
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  description: string | null;
  imageUrl: string | null;
  configId: string | null;
  configHash: string | null;
  curveAddress: string | null;
  creatorAddress: string | null;
  metadataUri: string | null;
  savedAt: number;
};

const IDENTITY_KEY = 'bandit-tavern:token-identity:v1';
const HOLDINGS_KEY = 'bandit-tavern:holdings-lkg:v1';
const LOGO_KEY = 'bandit-tavern:token-logos:v1';
const OWN_KEY = 'bandit-tavern:own-launches:v1';
const MAX_ENTRIES = 500;
/** Don't persist giant inline images; data-URI thumbs are ~2 kB. */
const MAX_IMAGE_CHARS = 262_144;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ZERO_HASH = `0x${'0'.repeat(64)}`;

/** Non-empty trimmed string, or null. Empty reads are "unknown". */
export function cleanStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function cleanConfigId(v: unknown): string | null {
  const s = cleanStr(typeof v === 'number' || typeof v === 'bigint' ? String(v) : v);
  return s && s !== '0' ? s : null;
}

function cleanHash(v: unknown): string | null {
  const s = cleanStr(v);
  return s && s.toLowerCase() !== ZERO_HASH ? s : null;
}

function cleanAddress(v: unknown): string | null {
  const s = cleanStr(v);
  return s && s.toLowerCase() !== ZERO_ADDRESS ? s : null;
}

function cleanDecimals(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 255
    ? v
    : null;
}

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
    /* storage unavailable/full — identity cache simply won't persist */
  }
}

function emptyIdentity(): CachedIdentity {
  return {
    name: null,
    symbol: null,
    decimals: null,
    description: null,
    imageUrl: null,
    configId: null,
    configHash: null,
    curveAddress: null,
    creatorAddress: null,
    metadataUri: null,
    savedAt: 0,
  };
}

/** Merge identity fields into an entry; empty never overwrites known. */
function mergeInto(
  entry: CachedIdentity,
  fields: Partial<CachedIdentity>,
): CachedIdentity {
  const image = cleanStr(fields.imageUrl);
  return {
    name: cleanStr(fields.name) ?? entry.name,
    symbol: cleanStr(fields.symbol) ?? entry.symbol,
    decimals: cleanDecimals(fields.decimals) ?? entry.decimals,
    description: cleanStr(fields.description) ?? entry.description,
    imageUrl:
      image && image.length <= MAX_IMAGE_CHARS ? image : entry.imageUrl,
    configId: cleanConfigId(fields.configId) ?? entry.configId,
    configHash: cleanHash(fields.configHash) ?? entry.configHash,
    curveAddress: cleanAddress(fields.curveAddress) ?? entry.curveAddress,
    creatorAddress:
      cleanAddress(fields.creatorAddress) ?? entry.creatorAddress,
    metadataUri: cleanStr(fields.metadataUri) ?? entry.metadataUri,
    savedAt: Math.max(entry.savedAt, fields.savedAt ?? 0),
  };
}

function identityFromLaunch(l: Partial<LaunchSummary>): Partial<CachedIdentity> {
  return {
    name: l.name ?? null,
    symbol: l.symbol ?? null,
    decimals: l.decimals ?? null,
    description: l.description ?? null,
    imageUrl: l.imageUrl ?? null,
    configId: l.configId ?? null,
    configHash: l.configHash ?? null,
    curveAddress: l.curveAddress ?? null,
    creatorAddress: l.creatorAddress ?? null,
    metadataUri: l.metadataUri ?? null,
  };
}

function hasIdentity(entry: CachedIdentity): boolean {
  return Boolean(
    entry.name ||
      entry.symbol ||
      entry.decimals != null ||
      entry.description ||
      entry.imageUrl ||
      entry.configId ||
      entry.configHash,
  );
}

/**
 * Load the identity cache, seeded (lowest priority first) from the
 * logo cache, locally saved own launches, and last-known-good
 * holdings; the dedicated identity store wins over all seeds.
 */
export function loadIdentityCache(): Record<string, CachedIdentity> {
  const out: Record<string, CachedIdentity> = {};
  const seed = (token: unknown, fields: Partial<CachedIdentity>) => {
    const key = cleanStr(token)?.toLowerCase();
    if (!key) return;
    out[key] = mergeInto(out[key] ?? emptyIdentity(), fields);
  };

  const logos = readJson(LOGO_KEY);
  if (logos && typeof logos === 'object') {
    for (const [token, url] of Object.entries(logos as Record<string, unknown>)) {
      seed(token, { imageUrl: cleanStr(url) });
    }
  }

  const own = readJson(OWN_KEY);
  if (Array.isArray(own)) {
    for (const l of own as Array<Partial<LaunchSummary>>) {
      if (l) seed(l.tokenAddress, identityFromLaunch(l));
    }
  }

  const holdings = readJson(HOLDINGS_KEY);
  if (holdings && typeof holdings === 'object') {
    for (const rows of Object.values(holdings as Record<string, unknown>)) {
      if (!Array.isArray(rows)) continue;
      for (const row of rows as Array<{ launch?: Partial<LaunchSummary> }>) {
        const l = row?.launch;
        if (l) seed(l.tokenAddress, identityFromLaunch(l));
      }
    }
  }

  const parsed = readJson(IDENTITY_KEY);
  if (parsed && typeof parsed === 'object') {
    for (const [token, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v && typeof v === 'object') {
        seed(token, v as Partial<CachedIdentity>);
      }
    }
  }

  for (const key of Object.keys(out)) {
    if (!hasIdentity(out[key])) delete out[key];
  }
  return out;
}

export function cachedIdentity(
  tokenAddress: string,
): CachedIdentity | null {
  return loadIdentityCache()[tokenAddress.toLowerCase()] ?? null;
}

/** Persist every resolved identity field; returns the merged cache. */
export function rememberIdentities(
  launches: Array<Partial<LaunchSummary> & { tokenAddress: string }>,
): Record<string, CachedIdentity> {
  const cache = loadIdentityCache();
  let changed = false;
  for (const l of launches) {
    const key = l.tokenAddress.toLowerCase();
    const before = cache[key] ?? emptyIdentity();
    const after = mergeInto(before, {
      ...identityFromLaunch(l),
      savedAt: Date.now(),
    });
    if (!hasIdentity(after)) continue;
    if (JSON.stringify({ ...after, savedAt: 0 }) !== JSON.stringify({ ...before, savedAt: 0 })) {
      changed = true;
    }
    cache[key] = after;
  }
  if (changed) {
    const entries = Object.entries(cache).slice(-MAX_ENTRIES);
    writeJson(IDENTITY_KEY, Object.fromEntries(entries));
    return Object.fromEntries(entries);
  }
  return cache;
}

/**
 * Fill missing/empty identity fields from the cache. A known cached
 * name/symbol/config is never replaced by an empty fresh read; a
 * fresh non-empty read always wins (and is remembered separately).
 */
export function withCachedIdentity(
  launch: LaunchSummary,
  cache: Record<string, CachedIdentity>,
): LaunchSummary {
  const cached = cache[launch.tokenAddress.toLowerCase()];
  const name = cleanStr(launch.name) ?? cached?.name ?? null;
  const symbol = cleanStr(launch.symbol) ?? cached?.symbol ?? null;
  if (!cached) {
    return name === launch.name && symbol === launch.symbol
      ? launch
      : { ...launch, name, symbol };
  }
  return {
    ...launch,
    name,
    symbol,
    decimals: cleanDecimals(launch.decimals) ?? cached.decimals,
    description: cleanStr(launch.description) ?? cached.description,
    imageUrl: cleanStr(launch.imageUrl) ?? cached.imageUrl,
    configId: cleanConfigId(launch.configId) ?? cached.configId ?? launch.configId,
    configHash:
      cleanHash(launch.configHash) ?? cached.configHash ?? launch.configHash,
    curveAddress:
      (cleanAddress(launch.curveAddress) ??
        cached.curveAddress ??
        launch.curveAddress) as LaunchSummary['curveAddress'],
    creatorAddress:
      (cleanAddress(launch.creatorAddress) ??
        cached.creatorAddress ??
        launch.creatorAddress) as LaunchSummary['creatorAddress'],
    metadataUri: cleanStr(launch.metadataUri) ?? cached.metadataUri ?? '',
  };
}

export function applyCachedIdentities(
  launches: LaunchSummary[],
): LaunchSummary[] {
  const cache = loadIdentityCache();
  return launches.map((l) => withCachedIdentity(l, cache));
}
