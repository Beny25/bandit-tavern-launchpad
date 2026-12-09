import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';
import { TAVERN_TOKEN } from '../config/constants';
import {
  dedupeLaunches,
  enrichLaunches,
  enrichProgress,
  fetchChainHead,
  fetchCreatorLaunches,
  fetchCurveState,
  fetchExplorerHoldings,
  fetchLaunch,
  fetchLaunchPage,
  fetchTokenBalances,
  mergeWithOwnLaunches,
  type LaunchPage,
  type LaunchSummary,
} from '../data/ammora';
import {
  holdingsSignature,
  loadCachedHoldings,
  loadLogoCache,
  mergeHoldings,
  mergeLaunchCopies,
  rememberLogos,
  saveCachedHoldings,
  withCachedLogo,
  type CachedHolding,
} from '../lib/holdingsCache';
import {
  applyCachedIdentities,
  rememberIdentities,
  withCachedIdentity,
} from '../lib/identityCache';

async function enrichPage(page: LaunchPage): Promise<LaunchPage> {
  const enriched = await enrichLaunches(page.items);
  return { ...page, items: await enrichProgress(enriched) };
}

/**
 * Discover listing: on-chain factory logs, recent-first, paginated by
 * scanning further back. Own launches merge into the first page.
 * Cached by react-query; refetch is manual/slow to respect RPC rate limits.
 */
export function useLaunches(enabled = true) {
  const query = useInfiniteQuery({
    queryKey: ['launches', 'discover'],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const page = await fetchLaunchPage({
        beforeBlock: pageParam ? BigInt(pageParam) : undefined,
      });
      const withOwn = pageParam ? page : { ...page, items: mergeWithOwnLaunches(page.items) };
      return enrichPage(withOwn);
    },
    getNextPageParam: (last) => last.nextBeforeBlock ?? undefined,
    staleTime: 60_000,
    retry: 1,
  });
  const pages = query.data?.pages ?? [];
  const seen = new Set<string>();
  const items: LaunchSummary[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      const key = item.tokenAddress.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
  }
  return {
    ...query,
    // Identity fill from the persistent cache: a degraded refetch
    // must not turn a known token into "Unnamed token" on Discover.
    items: applyCachedIdentities(items),
    headBlock: pages[0] ? BigInt(pages[0].headBlock) : null,
    scannedToBlock: pages.length ? BigInt(pages[pages.length - 1].scannedToBlock) : null,
    source: pages[0]?.source ?? null,
  };
}

export function useCreatorLaunches(creator: Address | undefined) {
  return useQuery<LaunchSummary[]>({
    queryKey: ['launches', 'creator', creator],
    enabled: !!creator,
    queryFn: async () => {
      const items = await fetchCreatorLaunches(creator!);
      const own = mergeWithOwnLaunches([]).filter(
        (l) => l.creatorAddress.toLowerCase() === creator!.toLowerCase(),
      );
      // Dedupe by token; scoring prefers enriched chain data over the
      // locally saved stub of the same token, own-first order kept.
      const merged = dedupeLaunches([...own, ...items]);
      return enrichProgress(await enrichLaunches(merged));
    },
    staleTime: 60_000,
    retry: 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
  });
}

export function useLaunch(token: Address | undefined) {
  const queryClient = useQueryClient();
  return useQuery<LaunchSummary>({
    queryKey: ['launch', token],
    enabled: !!token,
    queryFn: async () => {
      try {
        const launch = await fetchLaunch(token!);
        let [enriched] = await enrichProgress(await enrichLaunches([launch], 1), 1);
        // A degraded refetch (enrichment batch rate-limited) must not
        // overwrite a previously resolved status/progress with
        // UNKNOWN/null — that flip-flop is visible flicker on the token
        // page. Keep the last known-good status fields; identity and
        // other fresh fields still update.
        const prev = queryClient.getQueryData<LaunchSummary>(['launch', token]);
        if (prev) {
          // Identity never downgrades, whatever the status read did.
          enriched = {
            ...enriched,
            name: enriched.name ?? prev.name,
            symbol: enriched.symbol ?? prev.symbol,
            decimals: enriched.decimals ?? prev.decimals,
            description: enriched.description ?? prev.description,
            imageUrl: enriched.imageUrl ?? prev.imageUrl,
          };
          if (enriched.status === 'UNKNOWN' && prev.status !== 'UNKNOWN') {
            enriched = {
              ...enriched,
              status: prev.status,
              progressBps: prev.progressBps,
              canonicalPool: enriched.canonicalPool ?? prev.canonicalPool,
            };
          }
        }
        // Direct token-page loads have no metadataUri (factory registry
        // reads don't carry it); ERC-20 name/symbol/decimals now resolve
        // via multicall. Merge any locally saved own-launch metadata
        // (description/image) this browser has for the same token.
        const local = mergeWithOwnLaunches([]).find(
          (l) => l.tokenAddress.toLowerCase() === token!.toLowerCase(),
        );
        if (local) {
          enriched = {
            ...enriched,
            name: enriched.name ?? local.name,
            symbol: enriched.symbol ?? local.symbol,
            imageUrl: enriched.imageUrl ?? local.imageUrl,
          };
        }
        return withCachedIdentity(enriched, rememberIdentities([enriched]));
      } catch (err) {
        // Fall back to a locally persisted own launch, if this browser has it.
        const local = mergeWithOwnLaunches([]).find(
          (l) => l.tokenAddress.toLowerCase() === token!.toLowerCase(),
        );
        if (local) return applyCachedIdentities([local])[0];
        throw err;
      }
    },
    staleTime: 15_000,
    retry: 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
  });
}

export function useCurveState(launch: LaunchSummary | undefined) {
  return useQuery({
    queryKey: ['curve-state', launch?.curveAddress],
    enabled: !!launch && launch.protocolVersion === 4,
    queryFn: () => fetchCurveState(launch!.curveAddress),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
  });
}

export function useChainHead() {
  return useQuery({
    queryKey: ['chain-head'],
    queryFn: fetchChainHead,
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: 1,
  });
}

export type Holding = { launch: LaunchSummary; balance: bigint };

/** Cap on tokens balance-checked per holdings scan (featured/own first). */
export const HOLDINGS_SCAN_CAP = 250;

/**
 * Portfolio holdings: candidates discovered via the Blockscout
 * token-balances index intersected with the Ammora factory (complete
 * regardless of launch age — scan-back alone pushed older buys like
 * GMIG/GTEST out of Portfolio), merged with the featured $TAVERN, the
 * wallet's own/created launches, and the launches already loaded by
 * the Discover scan. Stability (never downgrade): last-known-good
 * holdings persist per wallet and union-merge with fresh reads; a row
 * leaves only on a verified zero balance, explorer failure keeps the
 * cached list, and logos persist per token. Balances are always
 * verified on-chain via Multicall3 balanceOf. Refresh on mount
 * (staleTime), every 60s, and via the ['holdings'] invalidation
 * TradePanel fires after a trade.
 */
export function useHoldings(address: Address | undefined) {
  const featuredQ = useLaunch(address ? TAVERN_TOKEN.address : undefined);
  const discoverQ = useLaunches(!!address);
  const creatorQ = useCreatorLaunches(address);
  const explorerQ = useQuery({
    queryKey: ['holdings-explorer', address],
    enabled: !!address,
    queryFn: async () => {
      const found = await fetchExplorerHoldings(address!);
      // Throw instead of returning null: react-query keeps the last
      // good discovery on a failed refetch, so holdings never shrink
      // back to the scan-only subset when the explorer hiccups.
      if (!found) throw new Error('Explorer token-balances lookup unavailable.');
      const launches = await enrichProgress(await enrichLaunches(found.launches));
      return { ...found, launches };
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: 1,
  });

  // Last-known-good holdings, persisted per wallet. Shown immediately
  // on load and only ever union-merged with fresh reads — a row is
  // removed solely when balanceOf verifies 0 (see mergeHoldings).
  const [lkg, setLkg] = useState<CachedHolding[]>([]);
  const [lkgOwner, setLkgOwner] = useState<string | null>(null);
  useEffect(() => {
    const owner = address?.toLowerCase() ?? null;
    if (owner !== lkgOwner) {
      setLkgOwner(owner);
      setLkg(address ? loadCachedHoldings(address) : []);
    }
  }, [address, lkgOwner]);
  const cached = lkgOwner === (address?.toLowerCase() ?? null) ? lkg : [];

  const candidates = useMemo(() => {
    const copies: LaunchSummary[] = [];
    if (featuredQ.data) copies.push(featuredQ.data);
    copies.push(...(explorerQ.data?.launches ?? []));
    copies.push(...(creatorQ.data ?? []));
    copies.push(...mergeWithOwnLaunches([]));
    // Cached holdings stay candidates so their balances are re-verified
    // (and a sold-out token is removed on a verified 0, not by omission).
    copies.push(...cached.map((h) => h.launch));
    copies.push(...discoverQ.items);
    // Richest-field merge across sources (logo/name/status from ANY
    // copy), then fill any still-missing logo from the persistent
    // logo cache. Featured/own/explorer order preserved by first-seen.
    const merged = mergeLaunchCopies(copies);
    const logoCache = rememberLogos(merged);
    const identityCache = rememberIdentities(merged);
    return merged
      .map((l) => withCachedIdentity(withCachedLogo(l, logoCache), identityCache))
      .slice(0, HOLDINGS_SCAN_CAP);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featuredQ.data, explorerQ.data, creatorQ.data, discoverQ.items, cached]);

  const candidateKey = candidates.map((l) => l.tokenAddress.toLowerCase()).join(',');
  const balancesQ = useQuery({
    queryKey: ['holdings', address, candidateKey],
    enabled: !!address && candidates.length > 0,
    queryFn: () =>
      fetchTokenBalances(address!, candidates.map((l) => l.tokenAddress)),
    // Keep the previous balance map while an expanded candidate set is
    // being checked, instead of flashing an empty/partial list.
    placeholderData: (prev) => prev,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });

  const holdings = useMemo<Holding[]>(() => {
    const featuredKey = TAVERN_TOKEN.address.toLowerCase();
    const logoCache = loadLogoCache();
    const identityCache = rememberIdentities(candidates);
    return mergeHoldings(cached, candidates, balancesQ.data)
      .map((h) => ({
        ...h,
        launch: withCachedIdentity(withCachedLogo(h.launch, logoCache), identityCache),
      }))
      .sort((a, b) => {
        const aF = a.launch.tokenAddress.toLowerCase() === featuredKey ? 0 : 1;
        const bF = b.launch.tokenAddress.toLowerCase() === featuredKey ? 0 : 1;
        if (aF !== bF) return aF - bF;
        const aAmt = Number(a.balance) / 10 ** (a.launch.decimals ?? 9);
        const bAmt = Number(b.balance) / 10 ** (b.launch.decimals ?? 9);
        return bAmt - aAmt;
      });
  }, [balancesQ.data, candidates, cached]);

  // Persist the union as the new last-known-good once fresh balances
  // have landed. Guarded by signature so this cannot loop.
  useEffect(() => {
    if (!address || !balancesQ.data) return;
    if (holdingsSignature(holdings) === holdingsSignature(cached)) return;
    setLkg(holdings);
    saveCachedHoldings(address, holdings);
    rememberLogos(holdings.map((h) => h.launch));
    rememberIdentities(holdings.map((h) => h.launch));
  }, [address, balancesQ.data, holdings, cached]);

  // Skeleton instead of a partial list: with no cached holdings, wait
  // for explorer discovery + first balances before showing anything,
  // so the count never flips 2 → 4 as queries land at different times.
  const settling =
    !!address &&
    cached.length === 0 &&
    (explorerQ.isPending ||
      (candidates.length > 0 && balancesQ.isPending) ||
      (holdings.length === 0 &&
        (featuredQ.isPending || discoverQ.isPending || creatorQ.isPending)));
  const isPending = settling;
  const isError =
    !!address && holdings.length === 0 && balancesQ.isError && !isPending;

  return {
    holdings,
    checkedCount: balancesQ.data?.size ?? 0,
    candidateCount: candidates.length,
    /** Explorer discovery succeeded (complete holdings), vs scan fallback. */
    explorerOk: explorerQ.data != null,
    /** Explorer failed but last-known holdings are being shown. */
    explorerStale: explorerQ.isError && holdings.length > 0,
    isRefreshing: explorerQ.isFetching || balancesQ.isFetching,
    isPending,
    isError,
    refetch: () => {
      void explorerQ.refetch();
      return balancesQ.refetch();
    },
  };
}
