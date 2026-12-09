import { useMemo } from 'react';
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
    items,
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
    retry: 1,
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
        if (prev && enriched.status === 'UNKNOWN' && prev.status !== 'UNKNOWN') {
          enriched = {
            ...enriched,
            status: prev.status,
            progressBps: prev.progressBps,
            canonicalPool: enriched.canonicalPool ?? prev.canonicalPool,
            name: enriched.name ?? prev.name,
            symbol: enriched.symbol ?? prev.symbol,
            decimals: enriched.decimals ?? prev.decimals,
          };
        }
        // Direct token-page loads have no metadataUri (factory registry
        // reads don't carry it); ERC-20 name/symbol/decimals now resolve
        // via multicall. Merge any locally saved own-launch metadata
        // (description/image) this browser has for the same token.
        const local = mergeWithOwnLaunches([]).find(
          (l) => l.tokenAddress.toLowerCase() === token!.toLowerCase(),
        );
        if (local) {
          return {
            ...enriched,
            name: enriched.name ?? local.name,
            symbol: enriched.symbol ?? local.symbol,
            imageUrl: enriched.imageUrl ?? local.imageUrl,
          };
        }
        return enriched;
      } catch (err) {
        // Fall back to a locally persisted own launch, if this browser has it.
        const local = mergeWithOwnLaunches([]).find(
          (l) => l.tokenAddress.toLowerCase() === token!.toLowerCase(),
        );
        if (local) return local;
        throw err;
      }
    },
    staleTime: 15_000,
    retry: 1,
  });
}

export function useCurveState(launch: LaunchSummary | undefined) {
  return useQuery({
    queryKey: ['curve-state', launch?.curveAddress],
    enabled: !!launch && launch.protocolVersion === 4,
    queryFn: () => fetchCurveState(launch!.curveAddress),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: 1,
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
 * the Discover scan. If the explorer is unreachable the scan-based
 * candidates still apply. Balances are always verified on-chain via
 * Multicall3 balanceOf. Refresh on mount (staleTime), every 30s, and
 * via the ['holdings'] invalidation TradePanel fires after a trade.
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
      if (!found) return null;
      const launches = await enrichProgress(await enrichLaunches(found.launches));
      return { ...found, launches };
    },
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: 1,
  });

  const candidates = useMemo(() => {
    const seen = new Set<string>();
    const list: LaunchSummary[] = [];
    const push = (l: LaunchSummary | null | undefined) => {
      if (!l) return;
      const key = l.tokenAddress.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push(l);
    };
    push(featuredQ.data);
    for (const l of explorerQ.data?.launches ?? []) push(l);
    for (const l of creatorQ.data ?? []) push(l);
    for (const l of mergeWithOwnLaunches([])) push(l);
    for (const l of discoverQ.items) push(l);
    return list.slice(0, HOLDINGS_SCAN_CAP);
  }, [featuredQ.data, explorerQ.data, creatorQ.data, discoverQ.items]);

  const candidateKey = candidates.map((l) => l.tokenAddress.toLowerCase()).join(',');
  const balancesQ = useQuery({
    queryKey: ['holdings', address, candidateKey],
    enabled: !!address && candidates.length > 0,
    queryFn: () =>
      fetchTokenBalances(address!, candidates.map((l) => l.tokenAddress)),
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: 1,
  });

  const holdings = useMemo<Holding[]>(() => {
    if (!balancesQ.data) return [];
    const featuredKey = TAVERN_TOKEN.address.toLowerCase();
    return candidates
      .map((launch) => ({
        launch,
        balance: balancesQ.data.get(launch.tokenAddress.toLowerCase()) ?? 0n,
      }))
      .filter((h) => h.balance > 0n)
      .sort((a, b) => {
        const aF = a.launch.tokenAddress.toLowerCase() === featuredKey ? 0 : 1;
        const bF = b.launch.tokenAddress.toLowerCase() === featuredKey ? 0 : 1;
        if (aF !== bF) return aF - bF;
        const aAmt = Number(a.balance) / 10 ** (a.launch.decimals ?? 9);
        const bAmt = Number(b.balance) / 10 ** (b.launch.decimals ?? 9);
        return bAmt - aAmt;
      });
  }, [balancesQ.data, candidates]);

  // Still gathering candidates or balances, with nothing to show yet —
  // the UI renders skeletons instead of flashing an empty state.
  const isPending =
    !!address &&
    holdings.length === 0 &&
    (featuredQ.isPending ||
      discoverQ.isPending ||
      creatorQ.isPending ||
      explorerQ.isPending ||
      balancesQ.isPending ||
      balancesQ.isFetching);
  const isError =
    !!address && holdings.length === 0 && balancesQ.isError && !isPending;

  return {
    holdings,
    checkedCount: balancesQ.data?.size ?? 0,
    candidateCount: candidates.length,
    /** Explorer discovery succeeded (complete holdings), vs scan fallback. */
    explorerOk: explorerQ.data != null,
    isPending,
    isError,
    refetch: () => {
      void explorerQ.refetch();
      return balancesQ.refetch();
    },
  };
}
