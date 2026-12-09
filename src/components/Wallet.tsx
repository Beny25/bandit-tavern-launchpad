import { useEffect, useRef } from 'react';
import { useAccount, useBalance, useSwitchChain } from 'wagmi';
import { useAppKit } from '@reown/appkit/react';
import { formatUnits } from 'viem';
import { giwaSepolia } from '../config/wagmi';
import {
  ETH_SEPOLIA_CHAIN_ID,
  GIWA_EXPLORER_URL,
  GIWA_RPC_URL,
  GIWA_SEPOLIA_CHAIN_ID,
} from '../config/constants';
import { isBridgeMode } from '../lib/getEth';
import { shortAddress } from '../lib/format';

/**
 * Land every connected wallet on GIWA Sepolia. AppKit already connects on
 * chain 91342 (its only/default network); if a wallet still comes up on
 * another network, prompt wallet_switchEthereumChain once per connection,
 * with wallet_addEthereumChain parameters so wallets that don't know GIWA
 * Sepolia yet can add it (RPC + explorer + ETH) in the same prompt.
 */
function useAutoSwitchToGiwa() {
  const { isConnected, chainId } = useAccount();
  const { switchChain } = useSwitchChain();
  const promptedFor = useRef<string | null>(null);
  useEffect(() => {
    // Deliberately on Ethereum Sepolia inside the Get ETH bridge panel:
    // don't fight the user with a switch-back prompt.
    if (isBridgeMode()) return;
    if (!isConnected || chainId === GIWA_SEPOLIA_CHAIN_ID) {
      if (!isConnected) promptedFor.current = null;
      return;
    }
    const key = `${chainId}`;
    if (promptedFor.current === key) return;
    promptedFor.current = key;
    switchChain({
      chainId: giwaSepolia.id,
      addEthereumChainParameter: {
        chainName: 'GIWA Sepolia',
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: [GIWA_RPC_URL],
        blockExplorerUrls: [GIWA_EXPLORER_URL],
      },
    });
  }, [isConnected, chainId, switchChain]);
}

/**
 * One Connect button, GM Ritual style: tap → Reown AppKit modal (browser
 * wallet, WalletConnect QR/deep-link, …). Connected → address + testnet
 * balance; tap opens the AppKit account modal (disconnect, explorer, …).
 */
export function WalletButton() {
  useAutoSwitchToGiwa();
  const { open } = useAppKit();
  const { address, isConnected, chainId } = useAccount();
  const onBridgeChain = isConnected && chainId === ETH_SEPOLIA_CHAIN_ID;
  const wrongChain = isConnected && chainId !== GIWA_SEPOLIA_CHAIN_ID && !onBridgeChain;
  const { data: balance } = useBalance({
    address,
    chainId: GIWA_SEPOLIA_CHAIN_ID,
    query: { enabled: !!address && !wrongChain && !onBridgeChain },
  });

  if (onBridgeChain) {
    return (
      <button
        type="button"
        className="btn wallet-btn btn-outline-gold"
        onClick={() => void open({ view: 'Networks' })}
        title="On Ethereum Sepolia for bridging — tap to switch networks"
      >
        Ethereum Sepolia
      </button>
    );
  }

  if (wrongChain) {
    return (
      <button
        type="button"
        className="btn wallet-btn btn-danger"
        onClick={() => void open({ view: 'Networks' })}
      >
        Wrong network
      </button>
    );
  }

  if (isConnected && address) {
    return (
      <button
        type="button"
        className="btn wallet-btn btn-outline-gold"
        onClick={() => void open({ view: 'Account' })}
        title={`${address} — GIWA Sepolia testnet`}
      >
        {shortAddress(address)}
        {balance
          ? ` · ${Number(formatUnits(balance.value, balance.decimals)).toFixed(4)} ${balance.symbol}`
          : ''}
      </button>
    );
  }

  return (
    <button
      type="button"
      className="btn wallet-btn btn-gold"
      onClick={() => void open()}
    >
      Connect wallet
    </button>
  );
}
