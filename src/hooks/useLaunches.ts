import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';
import {
  enrichLaunches,
  enrichProgress,
  fetchChainHead,
  fetchCreatorLaunches,
  fetchCurveState,
  fetchLaunch,
  fetchLaunchPage,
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
export function useLaunches() {
  const query = useInfiniteQuery({
    queryKey: ['launches', 'discover'],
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
      const seen = new Set(items.map((l) => l.tokenAddress.toLowerCase()));
      const merged = [...own.filter((l) => !seen.has(l.tokenAddress.toLowerCase())), ...items];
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
