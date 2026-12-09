import { http } from 'wagmi';
import { defineChain, fallback } from 'viem';
import { createAppKit } from '@reown/appkit/react';
import { WagmiAdapter } from '@reown/appkit-adapter-wagmi';
import type { AppKitNetwork } from '@reown/appkit/networks';
import {
  ETH_SEPOLIA_EXPLORER_URL,
  ETH_SEPOLIA_RPC_URL,
  GIWA_EXPLORER_URL,
  GIWA_RPC_URLS,
} from './constants';

/**
 * GIWA Sepolia is the app's home/default chain: AppKit connects onto chain
 * 91342, and the wallet button auto-prompts a switch back if a wallet comes
 * up elsewhere — see components/Wallet.tsx. Ethereum Sepolia is registered
 * as a secondary chain ONLY for the Get ETH bridge deposit; while the
 * bridge panel is open, bridge mode suppresses the auto-switch-back.
 */
export const giwaSepolia = defineChain({
  id: 91342,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [...GIWA_RPC_URLS] } },
  blockExplorers: { default: { name: 'GIWA Sepolia Explorer', url: GIWA_EXPLORER_URL } },
  // Multicall3 is deployed on GIWA Sepolia at the canonical address
  // (verified on-chain). Without this, viem multicall throws
  // ChainDoesNotSupportContract and ERC-20 name/symbol enrichment
  // silently fails everywhere (token page showed "Unnamed token").
  contracts: {
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' },
  },
  testnet: true,
});

export const ethereumSepolia = defineChain({
  id: 11155111,
  name: 'Ethereum Sepolia',
  nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [ETH_SEPOLIA_RPC_URL] } },
  blockExplorers: { default: { name: 'Etherscan Sepolia', url: ETH_SEPOLIA_EXPLORER_URL } },
  contracts: {
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' },
  },
  testnet: true,
});

/** AppKit-typed views of the same chains (AppKitNetwork widens `id`). */
const giwaNetwork = giwaSepolia as AppKitNetwork;
const sepoliaNetwork = ethereumSepolia as AppKitNetwork;

/**
 * Reown (WalletConnect) project ID — same public frontend identifier Beny
 * created for GM Ritual (VITE_WC_PROJECT_ID there). Public by design: it
 * ships in every client bundle. Override per-deployment with
 * VITE_REOWN_PROJECT_ID if the project ever rotates. Zero env vars are
 * required on Vercel.
 *
 * ⚠️ Reown dashboard (cloud.reown.com) → project → Allowed Domains must
 * include bandit-tavern-launchpad.vercel.app (and localhost for local dev),
 * or AppKit's cloud config fetch / WalletConnect pairing is blocked by the
 * origin allowlist.
 */
export const REOWN_PROJECT_ID =
  (import.meta.env.VITE_REOWN_PROJECT_ID as string | undefined)?.trim() ||
  '5194488ab401df6dd9c95f1e360d29b4';

/**
 * GIWA read transport: sequential viem fallback across the official
 * endpoints (canonical primary → Flashblocks). A request that errors,
 * times out (12s), or is rate-limited on the primary falls through to
 * the next endpoint; execution reverts and user rejections still throw
 * immediately (viem's default shouldThrow), so simulate-before-sign
 * stays honest. No ranking/pinging — deterministic primary-first keeps
 * reads on the canonical head and adds zero background RPC load.
 * Per-endpoint retryCount 0: retrying a rate-limited endpoint only
 * deepens the limit; fallback + react-query backoff handle transients.
 */
export const giwaTransport = fallback(
  GIWA_RPC_URLS.map((url) => http(url, { timeout: 12_000, retryCount: 0 })),
);

const wagmiAdapter = new WagmiAdapter({
  networks: [giwaNetwork, sepoliaNetwork],
  projectId: REOWN_PROJECT_ID,
  ssr: false,
  transports: {
    [giwaSepolia.id]: giwaTransport,
    [ethereumSepolia.id]: http(ETH_SEPOLIA_RPC_URL),
  },
});

export const wagmiConfig = wagmiAdapter.wagmiConfig;

/**
 * Reown AppKit modal — same one-tap connect UX Beny knows from GM Ritual:
 * tap Connect, pick a wallet (browser wallet, WalletConnect QR/deep-link,
 * …), approve. Themed Midnight Tavern: dark charcoal + gold accent.
 * GIWA Sepolia is the default network; Ethereum Sepolia is listed second
 * for the bridge flow only.
 */
createAppKit({
  adapters: [wagmiAdapter],
  networks: [giwaNetwork, sepoliaNetwork],
  defaultNetwork: giwaNetwork,
  projectId: REOWN_PROJECT_ID,
  metadata: {
    name: 'Bandit Tavern Launchpad',
    description:
      'Premium mobile-first token launchpad on Ammora — GIWA Sepolia testnet. Testnet ETH only, never real funds.',
    url: 'https://bandit-tavern-launchpad.vercel.app',
    icons: ['https://bandit-tavern-launchpad.vercel.app/mascot.webp'],
  },
  themeMode: 'dark',
  themeVariables: {
    '--w3m-accent': '#E8B84B',
    '--w3m-color-mix': '#0B0E13',
    '--w3m-color-mix-strength': 45,
    '--w3m-border-radius-master': '3px',
    '--w3m-font-family': 'Inter, system-ui, sans-serif',
  },
  features: {
    analytics: false,
    email: false,
    socials: false,
    onramp: false,
    swaps: false,
    send: false,
    receive: false,
    history: false,
  },
});
