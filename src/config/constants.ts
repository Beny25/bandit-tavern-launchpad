import type { Address, Hex } from 'viem';

/**
 * Bandit Tavern Launchpad — Stage 4 (deployed; Config #178 live).
 *
 * Deployment identity: Ammora SDK 0.3.9 `giwaSepoliaAutoRouteDeployment`
 * (slot "v4-auto-route-20260917", protocolVersion 4) on GIWA Sepolia.
 * Addresses below are copied from that SDK catalog entry; the data layer
 * re-reads them from the SDK at runtime and cross-checks (see data/ammora.ts).
 */
export const GIWA_SEPOLIA_CHAIN_ID = 91342;
export const GIWA_RPC_URL = 'https://sepolia-rpc.giwa.io/';
/**
 * GIWA Sepolia RPC endpoints, primary first. Both are official GIWA
 * endpoints (docs.giwa.io "Connect to GIWA") and were verified live
 * 2026-12-09: eth_chainId → 0x164ce (91342), eth_blockNumber advancing,
 * CORS open. The Flashblocks RPC can lag the canonical head by a few
 * blocks, so it is a fallback only — reads fall through to it when the
 * primary errors/times out/rate-limits (viem fallback transport), and
 * last-known-good caches keep a lagging read from downgrading status.
 * No third-party public RPC for 91342 answered (publicnode/drpc/
 * thirdweb/ankr/blockpi/tenderly/onfinality/omniatech all checked
 * 2026-12-09 — dead, key-gated, or wrong chain).
 */
export const GIWA_RPC_URLS = [
  GIWA_RPC_URL,
  'https://sepolia-rpc-flashblocks.giwa.io/',
] as const;
export const GIWA_EXPLORER_URL = 'https://sepolia-explorer.giwa.io';

/**
 * Ethereum Sepolia — secondary chain, used ONLY by the Get ETH bridge
 * (deposit Sepolia ETH → native ETH on GIWA Sepolia). GIWA Sepolia stays
 * the app's home/default chain everywhere else.
 */
export const ETH_SEPOLIA_CHAIN_ID = 11155111;
export const ETH_SEPOLIA_RPC_URL = 'https://ethereum-sepolia-rpc.publicnode.com';
export const ETH_SEPOLIA_EXPLORER_URL = 'https://sepolia.etherscan.io';

/**
 * Official GIWA bridge contracts on Ethereum Sepolia, verified 2026-12-09
 * against official docs (docs.giwa.io/network-information/contracts.md +
 * get-started/bridging/eth.md) and cross-checked on-chain: both have code,
 * neither is paused, L1StandardBridge.otherBridge() = L2 predeploy
 * 0x4200…0010 and .messenger() matches the docs' L1CrossDomainMessenger.
 * Deposits land on GIWA in ~1–3 minutes (docs); withdrawals back to
 * Ethereum Sepolia take the ~7-day OP Stack challenge period.
 */
export const GIWA_BRIDGE = {
  l1StandardBridge: '0x77b2ffc0F57598cAe1DB76cb398059cF5d10A7E7' as Address,
  optimismPortal: '0x956962C34687A954e611A83619ABaA37Ce6bC78A' as Address,
  officialBridgeUi: 'https://sepolia-bridge.giwa.io/',
} as const;

/** Testnet faucets (amounts verified in OPEN-ITEMS.md §d, 2026-12-09). */
export const FAUCETS = [
  {
    name: 'GIWA Faucet (official)',
    url: 'https://faucet.giwa.io/',
    amount: 'up to 0.005 ETH / 24h',
    note: 'Browser proof-of-work, no account.',
  },
  {
    name: 'Nodit Faucet',
    url: 'https://faucet.lambda256.io/giwa-sepolia',
    amount: '0.01 ETH / 24h',
    note: 'Per wallet address.',
  },
  {
    name: 'Alchemy Faucet',
    url: 'https://www.alchemy.com/faucets/giwa-sepolia',
    amount: '0.1 ETH / 24h',
    note: 'Needs ≥0.001 ETH + activity on Ethereum mainnet and a low testnet balance.',
  },
] as const;

/** The hosted Ammora data API (ammora-giwa-sepolia-data.fly.dev) was verified
 *  unreachable in Stage 2 (OPEN-ITEMS.md §a), so listing is on-chain first:
 *  factory LaunchCreated logs via RPC (10k-block chunks), Blockscout API as
 *  fallback. Factory deployment/start block from the SDK catalog slot. */
export const FACTORY_START_BLOCK = 36_220_000n;
export const LOG_CHUNK_BLOCKS = 9_999n; // RPC caps eth_getLogs at 10,000-block ranges

export const AUTO_ROUTE = {
  slot: 'v4-auto-route-20260917',
  launchFactory: '0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA' as Address,
  feePolicy: '0x17B44C14F640fD429740FA3220f47a567c62725C' as Address,
  configRegistry: '0x6d043014972b87406C4757a5f2d655A24e0b0aF9' as Address,
  graduationAdapter: '0xF1A0f23036Aae88EEcecd1D9205Dd78c388fe263' as Address,
  wrappedNative: '0x4200000000000000000000000000000000000006' as Address,
} as const;

/**
 * ⛔ QUARANTINED CONFIG — HARD REJECT (Ammora graduation-readiness notice).
 * Chain 91342 / Registry 0x6d0430…a0F9 / Config #6 / hash below can sell all
 * base inventory and fail migration, leaving curves stuck with no public
 * top-up/refund path. This identity must NEVER be used for a new launch,
 * a trade, or a default anywhere in this app — even if it reads "enabled".
 * The guard below is enforced in the listing, token page, quote path and
 * the (future) create path. Do not remove or weaken it.
 */
export const QUARANTINED_CONFIG = {
  chainId: 91342,
  registry: '0x6d043014972b87406C4757a5f2d655A24e0b0aF9' as Address,
  configId: 6n,
  configHash:
    '0x6048908774397e0691bb0e19f72dabb790eb0d892d6081d3622b39e7f738e667' as Hex,
} as const;

export function isQuarantinedConfig(input: {
  configId?: string | bigint | number | null;
  configHash?: string | null;
  registry?: string | null;
}): boolean {
  const hashMatch =
    typeof input.configHash === 'string' &&
    input.configHash.toLowerCase() === QUARANTINED_CONFIG.configHash.toLowerCase();
  if (hashMatch) return true;
  // Config #6 only has meaning inside the quarantined Registry. When the
  // registry is unknown we still reject id 6 on this deployment, because
  // this app only ever reads the auto-route Registry above.
  const registryMatches =
    !input.registry ||
    input.registry.toLowerCase() === QUARANTINED_CONFIG.registry.toLowerCase();
  if (!registryMatches) return false;
  try {
    return input.configId != null && BigInt(input.configId) === QUARANTINED_CONFIG.configId;
  } catch {
    return false;
  }
}

/** Throws if a launch/config identity is the quarantined Config #6. */
export function assertNotQuarantinedConfig(input: {
  configId?: string | bigint | number | null;
  configHash?: string | null;
  registry?: string | null;
}): void {
  if (isQuarantinedConfig(input)) {
    throw new Error(
      'Blocked: this launch uses quarantined Ammora Config #6, which can fail graduation. Trading/launching against it is disabled in Bandit Tavern.',
    );
  }
}

/**
 * Stage 3a: execution is wired for USER-SIGNED transactions only. Every write
 * is previewed/simulated, then signed in the user's own wallet — the app
 * never auto-sends. Create additionally refuses until QUALIFIED_CONFIG is set.
 */
export const EXECUTION_ENABLED = true as const;

/**
 * Bandit Tavern Config economics — LIVE in Config #178 (created Stage 3b,
 * read back + verified on-chain). Protocol takes 20% of trading fees; the
 * remaining 80% splits by creatorShareOfNonProtocolBps=7000 → creator 56%,
 * tavern/partner 24% of total fees.
 */
export const PLANNED_ECONOMICS = {
  protocolFeeShareBps: 2000,
  creatorShareOfNonProtocolBps: 7000,
  get creatorFeeShareBps() {
    return Math.round(((10000 - this.protocolFeeShareBps) * this.creatorShareOfNonProtocolBps) / 10000);
  },
  get partnerFeeShareBps() {
    return 10000 - this.protocolFeeShareBps - this.creatorFeeShareBps;
  },
} as const;

/**
 * Qualified Config identity — Bandit Tavern's own graduation-safe Config
 * #178, created + enabled in Stage 3b (tx 0xab60d7d8…4e8; parameters proven
 * in OPEN-ITEMS.md §c, $TAVERN graduated + migrated on it). Env vars
 * VITE_QUALIFIED_CONFIG_ID/_HASH may override for testing. The create flow
 * re-reads the Config on-chain and verifies id + hash + enabled +
 * poolCreationFee before building any transaction.
 */
const DEFAULT_QUALIFIED_CONFIG = {
  configId: 178n,
  configHash:
    '0x96b6f5763bd2fa95df6d483b64e9fc0deba52c332ab9a8fcccdadd6b1935ab09' as Hex,
} as const;
function qualifiedConfigFromEnv(): { configId: bigint; configHash: Hex } | null {
  const id = (import.meta.env.VITE_QUALIFIED_CONFIG_ID as string | undefined)?.trim();
  const hash = (import.meta.env.VITE_QUALIFIED_CONFIG_HASH as string | undefined)?.trim();
  if (!id || !hash || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return null;
  try {
    const configId = BigInt(id);
    if (isQuarantinedConfig({ configId, configHash: hash })) return null;
    return { configId, configHash: hash as Hex };
  } catch {
    return null;
  }
}
export const QUALIFIED_CONFIG: { configId: bigint; configHash: Hex } =
  qualifiedConfigFromEnv() ?? { ...DEFAULT_QUALIFIED_CONFIG };

/** First Bandit Tavern launch — graduated + migrated (Stage 3b). */
export const TAVERN_TOKEN = {
  name: 'Bandit Tavern Token',
  symbol: 'TAVERN',
  address: '0xbc632dfa95715b8e04562D80E7bF941c3e3dd4fA' as Address,
  curve: '0x8fB849341f8662ca735C4057cEbDe73bD745565B' as Address,
  pool: '0x2147ad4410fc41d209614D04bc0BB2F0BBDC5429' as Address,
} as const;
