import { createConfig, http } from 'wagmi';
import { injected } from 'wagmi/connectors';
import { defineChain } from 'viem';
import { GIWA_EXPLORER_URL, GIWA_RPC_URL } from './constants';

export const giwaSepolia = defineChain({
  id: 91342,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [GIWA_RPC_URL] } },
  blockExplorers: { default: { name: 'GIWA Sepolia Explorer', url: GIWA_EXPLORER_URL } },
  testnet: true,
});

export const wagmiConfig = createConfig({
  chains: [giwaSepolia],
  connectors: [injected({ shimDisconnect: true })],
  transports: { [giwaSepolia.id]: http(GIWA_RPC_URL) },
  ssr: false,
});
