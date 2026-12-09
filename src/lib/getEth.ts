/**
 * Get ETH panel plumbing: a tiny event bus so any page can open the panel
 * (Shell owns it), plus a bridge-mode flag so the wallet auto-switch-to-GIWA
 * logic doesn't fight the user while they are deliberately on Ethereum
 * Sepolia to bridge.
 */
export const GET_ETH_EVENT = 'bandit:get-eth';

/** Section the panel should land on when opened via openGetEth. */
export type GetEthSection = 'wrap';

export function openGetEth(section?: GetEthSection) {
  window.dispatchEvent(
    new CustomEvent<{ section?: GetEthSection }>(GET_ETH_EVENT, {
      detail: section === 'wrap' ? { section } : {},
    }),
  );
}

let bridgeMode = false;

export function setBridgeMode(on: boolean) {
  bridgeMode = on;
}

export function isBridgeMode(): boolean {
  return bridgeMode;
}
