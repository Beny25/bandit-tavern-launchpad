/**
 * Get ETH panel plumbing: a tiny event bus so any page can open the panel
 * (Shell owns it), plus a bridge-mode flag so the wallet auto-switch-to-GIWA
 * logic doesn't fight the user while they are deliberately on Ethereum
 * Sepolia to bridge.
 */
export const GET_ETH_EVENT = 'bandit:get-eth';

export function openGetEth() {
  window.dispatchEvent(new CustomEvent(GET_ETH_EVENT));
}

let bridgeMode = false;

export function setBridgeMode(on: boolean) {
  bridgeMode = on;
}

export function isBridgeMode(): boolean {
  return bridgeMode;
}
