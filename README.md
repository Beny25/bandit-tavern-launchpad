# Bandit Tavern Launchpad 🏴‍☠️

![The masked bandit mascot](public/mascot.webp)

A premium, mobile-first token launchpad built on the
[Ammora SDK](https://www.npmjs.com/package/@ammora-protocol/sdk) for the
**GIWA Sepolia testnet** (chain 91342). The mascot is a kind-hearted,
Robin Hood–style bandit: take from the greedy, share with the community —
creators keep the biggest slice of the fees, not the platform.

> ⚠️ **Testnet demo.** Everything here runs on GIWA Sepolia with test
> tokens that have no monetary value. Nothing in this project is financial
> advice or a promise of returns.

## Features

- **Discover** — live launches read directly from chain (factory
  `LaunchCreated` event logs, Blockscout fallback), with graduation
  progress bars, search, and honest loading/empty/error states. No fake
  tokens, prices, or activity — real data or a clearly labeled empty state.
- **Token detail** — bonding-curve state, graduation progress, live quotes
  with slippage / min-out, WETH wrap prompt when your balance is short,
  buy/sell, and a permissionless **Migrate** button once a curve is ready
  to graduate.
- **Create** — launch your own token (name, symbol, description, image,
  socials) on our qualified Ammora Config, with an honest fee-split
  preview and an optional first buy.
- **Portfolio / Claims** — your launches, balances, and FeeVault fee
  claims.
- **Get ETH** — one panel for testnet gas: official GIWA faucet
  (0.005 ETH/24h) plus Nodit/Alchemy alternatives, a Sepolia → GIWA bridge
  through the official `L1StandardBridge`
  (`0x77b2ffc0F57598cAe1DB76cb398059cF5d10A7E7` on Ethereum Sepolia, lands
  as native ETH on GIWA in ~1–3 minutes; withdrawals back take the ~7-day
  challenge period), and a 1:1 ETH ⇄ WETH mini swap. Low-balance prompts
  on Create/Trade/Portfolio open the same panel.
- Every write is **simulate → you sign → receipt**: the app never sends a
  transaction by itself, approvals are exact-amount only, and every step
  links to the explorer.

Design: "Midnight Tavern" — charcoal `#0B0E13`, gold `#E8B84B`, Fraunces
display + Inter body, floating bottom nav on mobile, ≥48px tap targets.

## How it works

- **Chain:** GIWA Sepolia (91342), RPC `https://sepolia-rpc.giwa.io/`,
  explorer [sepolia-explorer.giwa.io](https://sepolia-explorer.giwa.io).
- **SDK:** `@ammora-protocol/sdk@0.3.9` (pinned) + wagmi + viem. Buys and
  sells settle in WETH (`0x4200000000000000000000000000000000000006`); the
  app wraps ETH for you when needed.
- **Our Config #178** — authored and verified on-chain:
  [create tx](https://sepolia-explorer.giwa.io/tx/0xab60d7d823693d603b79f35fcb20261dec07c5f8d72a41412e5d4b2c033b74e8).
  40M supply (9 decimals), 0.01 WETH graduation threshold, 1.25% cliff
  fee, fee split **creator 56% / partner 24% / protocol 20%**,
  `poolCreationFee = 0`, permanent LP locks. The app hard-rejects the
  quarantined Config #6 identity everywhere.
- **Demo token — Bandit Tavern Token ($TAVERN)** — launched, traded, and
  graduated end-to-end on testnet:
  - Token: [`0xbc632dfa95715b8e04562D80E7bF941c3e3dd4fA`](https://sepolia-explorer.giwa.io/address/0xbc632dfa95715b8e04562D80E7bF941c3e3dd4fA)
  - Launch tx: [0x4720131e…](https://sepolia-explorer.giwa.io/tx/0x4720131ea80125e7a5634aa880b19a1361e9f577f3f72f3f72a15bba12c1ba40)
  - It was bought through the graduation threshold and migrated to its
    ARL pool ([`0x2147ad4410fc41d209614D04bc0BB2F0BBDC5429`](https://sepolia-explorer.giwa.io/address/0x2147ad4410fc41d209614D04bc0BB2F0BBDC5429))
    within minutes of launch — the full lifecycle, proven on-chain.

## Wallet connect

One **Connect wallet** button opens the **Reown AppKit** modal — the same
one-tap connect UX as GM Ritual. Pick a browser wallet (MetaMask, OKX,
Bitget, Trust, …) or WalletConnect (QR on desktop, deep-link on mobile),
approve, done. Same public Reown project ID as GM Ritual (override with
`VITE_REOWN_PROJECT_ID`; no env vars required on Vercel). The modal is
themed Midnight Tavern: dark charcoal, gold accent.

GIWA Sepolia (chain 91342) is AppKit's default/home network (Ethereum
Sepolia is registered second, only for the Get ETH bridge deposit), and if
a wallet still connects on
another network the app auto-prompts `wallet_switchEthereumChain`, falling
back to `wallet_addEthereumChain` with the GIWA Sepolia RPC
(`https://sepolia-rpc.giwa.io/`), explorer
(`https://sepolia-explorer.giwa.io`) and ETH as native currency — so users
never have to add the network by hand.

> ⚠️ **Reown dashboard:** in [cloud.reown.com](https://cloud.reown.com) →
> project → **Allowed Domains**, add `bandit-tavern-launchpad.vercel.app`
> (and `localhost` for local dev), or AppKit's cloud config fetch / WalletConnect pairing is blocked by
> the origin allowlist.

## Local development

```bash
npm ci
npm run dev        # Vite dev server
npm run build      # typecheck + production build to dist/
npm run typecheck
```

No environment variables are required — not locally, and **not on Vercel**
either. Config #178 and the Reown project ID are baked in as code defaults
(see `src/config/constants.ts` and `src/config/wagmi.ts`), so importing
this repo into Vercel and clicking Deploy works with zero env
configuration. `.env.example` documents the optional overrides
(`VITE_REOWN_PROJECT_ID`, `VITE_QUALIFIED_CONFIG_ID/_HASH`) for if the
Reown project or Config ever rotates. You'll need a wallet with GIWA Sepolia test ETH to
try the write flows (faucet: https://faucet.giwa.io).

## Disclaimer

Testnet software for the Ammora Season 2 Builder Mission. Tokens launched
through this interface are testnet experiments with no monetary value.
Always verify contract addresses on the explorer before signing anything.
