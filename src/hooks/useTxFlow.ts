import { useCallback, useRef, useState } from 'react';
import { useAccount, useSendTransaction } from 'wagmi';
import type { Address, Hex, TransactionReceipt } from 'viem';
import { getPublicClient, simulateTx, type UnsignedTx } from '../data/ammora';
import { GIWA_SEPOLIA_CHAIN_ID } from '../config/constants';

/**
 * User-signed transaction flow. Each step is built fresh, simulated with
 * eth_call, then sent to the user's wallet for signature, then awaited.
 * The app never auto-sends: every step needs the user's wallet approval.
 */
export type TxStep = {
  label: string;
  /** Build the unsigned tx; receives receipts of previous steps. */
  build: (receipts: TransactionReceipt[]) => Promise<UnsignedTx>;
  /** Skip simulation only when the step cannot simulate pre-state (rare). */
  skipSimulate?: boolean;
};

export type TxFlowState =
  | { phase: 'idle' }
  | { phase: 'building'; stepLabel: string }
  | { phase: 'simulating'; stepLabel: string }
  | { phase: 'awaiting-signature'; stepLabel: string }
  | { phase: 'pending'; stepLabel: string; hash: Hex }
  | { phase: 'success'; hashes: Hex[]; receipts: TransactionReceipt[] }
  | {
      phase: 'error';
      stepLabel: string;
      message: string;
      hashes: Hex[];
      /** Steps that already landed on-chain before the failure (e.g. approval). */
      completedSteps: number;
    };

function readableError(err: unknown): string {
  const e = err as { shortMessage?: string; message?: string; name?: string };
  if (e?.name === 'UserRejectedRequestError' || /user rejected/i.test(e?.message ?? '')) {
    return 'Rejected in wallet — nothing was sent.';
  }
  return e?.shortMessage ?? e?.message ?? 'Transaction failed.';
}

export function useTxFlow() {
  const { address, isConnected, chainId } = useAccount();
  const { sendTransactionAsync } = useSendTransaction();
  const [state, setState] = useState<TxFlowState>({ phase: 'idle' });
  const running = useRef(false);

  const reset = useCallback(() => setState({ phase: 'idle' }), []);
  const busy =
    state.phase === 'building' ||
    state.phase === 'simulating' ||
    state.phase === 'awaiting-signature' ||
    state.phase === 'pending';

  const run = useCallback(
    async (steps: TxStep[]): Promise<TransactionReceipt[] | null> => {
      if (running.current) return null;
      if (!isConnected || !address) {
        setState({ phase: 'error', stepLabel: steps[0]?.label ?? 'Transaction', message: 'Connect a wallet first.', hashes: [], completedSteps: 0 });
        return null;
      }
      if (chainId !== GIWA_SEPOLIA_CHAIN_ID) {
        setState({
          phase: 'error',
          stepLabel: steps[0]?.label ?? 'Transaction',
          message: 'Switch your wallet to GIWA Sepolia (chain 91342) first.',
          hashes: [],
          completedSteps: 0,
        });
        return null;
      }
      running.current = true;
      const hashes: Hex[] = [];
      const receipts: TransactionReceipt[] = [];
      let currentLabel = steps[0]?.label ?? 'Transaction';
      try {
        for (const step of steps) {
          currentLabel = step.label;
          // After a previous step landed (wrap/approve), RPC reads can lag
          // a block or two behind the receipt: the swap re-plan (SDK reads
          // allowance/balance) and its eth_call simulate can both fail on
          // state that is actually in place. That is how Beny's pool buy
          // died on 9 Dec 2026 — approval landed, flow reset to start,
          // swap signature never presented. Retry build+simulate together
          // for a few seconds before surfacing an error; the user stays on
          // the panel with the step indicator throughout.
          let tx: UnsignedTx | null = null;
          let buildError: unknown = null;
          const attempts = receipts.length > 0 ? 5 : 1;
          for (let attempt = 0; attempt < attempts; attempt++) {
            try {
              setState({ phase: 'building', stepLabel: step.label });
              tx = await step.build(receipts);
              if (!step.skipSimulate) {
                setState({ phase: 'simulating', stepLabel: step.label });
                await simulateTx({ account: address as Address, tx });
              }
              buildError = null;
              break;
            } catch (e) {
              buildError = e;
              tx = null;
              if (attempt < attempts - 1) await new Promise((r) => setTimeout(r, 1500));
            }
          }
          if (!tx) throw buildError ?? new Error(`${step.label} could not be prepared.`);
          setState({ phase: 'awaiting-signature', stepLabel: step.label });
          const hash = await sendTransactionAsync({
            to: tx.to,
            data: tx.data,
            value: tx.value ?? 0n,
            chainId: GIWA_SEPOLIA_CHAIN_ID,
          });
          hashes.push(hash);
          setState({ phase: 'pending', stepLabel: step.label, hash });
          const receipt = await getPublicClient().waitForTransactionReceipt({ hash });
          if (receipt.status !== 'success') {
            throw new Error(`${step.label} reverted on-chain.`);
          }
          receipts.push(receipt);
        }
        setState({ phase: 'success', hashes, receipts });
        return receipts;
      } catch (err) {
        setState({
          phase: 'error',
          stepLabel: currentLabel,
          message: readableError(err),
          hashes,
          completedSteps: receipts.length,
        });
        return null;
      } finally {
        running.current = false;
      }
    },
    [address, chainId, isConnected, sendTransactionAsync],
  );

  return { state, run, reset, busy };
}
