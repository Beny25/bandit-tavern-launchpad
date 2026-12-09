import { createConfig, http } from 'wagmi';
import { injected, walletConnect } from 'wagmi/connectors';
import { defineChain } from 'viem';
import { GIWA_EXPLORER_URL, GIWA_RPC_URL } from './constants';

/**
 * GIWA Sepolia is the ONLY chain this app supports. It is the default chain
 * for every connector, connect() calls pass its chainId explicitly, and the
 * wallet modal auto-prompts a switch (with add-chain fallback) if a wallet
 * connects on any other network — see components/Wallet.tsx.
 */
export const giwaSepolia = defineChain({
  id: 91342,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [GIWA_RPC_URL] } },
  blockExplorers: { default: { name: 'GIWA Sepolia Explorer', url: GIWA_EXPLORER_URL } },
  testnet: true,
});

/**
 * Reown (WalletConnect) project ID — same public frontend identifier Beny
 * created for GM Ritual (VITE_WC_PROJECT_ID there). Public by design: it
 * ships in every client bundle. Override per-deployment with
 * VITE_REOWN_PROJECT_ID if the project ever rotates.
 *
 * ⚠️ Reown dashboard (cloud.reown.com) → project → Allowed Domains must
 * include bandit-tavern-launchpad.vercel.app (and localhost for local dev),
 * or WalletConnect pairing is blocked by the origin allowlist.
 */
export const REOWN_PROJECT_ID =
  (import.meta.env.VITE_REOWN_PROJECT_ID as string | undefined)?.trim() ||
  '5194488ab401df6dd9c95f1e360d29b4';

export const wagmiConfig = createConfig({
  chains: [giwaSepolia],
  connectors: [
    // Browser / in-app DApp browsers (MetaMask, OKX, Bitget, Trust, …)
    injected({ shimDisconnect: true }),

    // WalletConnect (Reown) — QR on desktop, deep-link on mobile.
    // Declares only GIWA Sepolia (91342) via the config chains above.
    // showQrModal is OFF on purpose: ethereum-provider 2.21 loads the
    // Reown AppKit modal dynamically, which can fail silently (origin
    // allowlist / CDN config fetch) and leave the user with no popup at
    // all — exactly what happened on first deploy. Instead the wallet
    // modal listens for the provider's `display_uri` event and renders
    // its own QR + "Open wallet app" deep-link (components/Wallet.tsx),
    // which works regardless of AppKit modal health.
    walletConnect({
      projectId: REOWN_PROJECT_ID,
      metadata: {
        name: 'Bandit Tavern Launchpad',
        description:
          'Premium mobile-first token launchpad on Ammora — GIWA Sepolia testnet. Testnet ETH only, never real funds.',
        url: 'https://bandit-tavern-launchpad.vercel.app',
        icons: ['https://bandit-tavern-launchpad.vercel.app/mascot.webp'],
      },
      showQrModal: false,
    }),
  ],
  transports: { [giwaSepolia.id]: http(GIWA_RPC_URL) },
  ssr: false,
});
