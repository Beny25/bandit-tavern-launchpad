# Bandit Tavern Launchpad 🏴‍☠️

![The masked bandit mascot](public/mascot.webp)

A premium, mobile-first token launchpad built on the
[Ammora SDK](https://www.npmjs.com/package/@ammora-protocol/sdk) for the
**GIWA Sepolia testnet** (chain 91342). The mascot is a kind-hearted,
Robin Hood–style bandit: take from the greedy, share with the community —
creators keep the biggest slice of the fees, not the platform.

▶️ **Demo video (51s):** [Watch on YouTube](https://youtu.be/ZRr2NtX-Rn0)
— Discover, graduated-pool trading, Get ETH, create with device image
upload, and Portfolio holdings.

> ⚠️ **Testnet demo.** Everything here runs on GIWA Sepolia with test
> tokens that have no monetary value. Nothing in this project is financial
> advice or a promise of returns.

## Features

- **Discover** — GMGN-style tabs over real chain data, kept short so
  you never scroll forever: **🔥 Hot** (top 10 most traded in 24h,
  $TAVERN pinned first with its real stats, on top of the ten),
  **New Launches** (factory `LaunchCreated` logs, Blockscout fallback,
  search + pagination at 12 tokens per page), **Top Gainers /
  Top Losers** (top 10 each; price change across trades inside 24h,
  extremes capped at >+999% with the trade count shown),
  **🎓 Graduated** (top 10), plus **Top Traders · 24h** by
  on-chain sender volume. Activity comes from curve + graduated-pool
  `Swap` events only (compounding-pool topic is never scanned
  globally — bot flood), bucket-cached in the browser with
  last-known-good stale notes. Prices show WETH plus an ≈$ estimate
  from the public ETH/USD price (CoinGecko, 5-minute cache,
  WETH-only fallback) — testnet tokens have no real monetary value
  and the UI says so. Graduation bars show a big % plus the remaining
  WETH to graduate. No fake tokens, prices, or activity — real data
  or a clearly labeled empty state.
- **Token detail** — bonding-curve state, graduation progress, live quotes
  with slippage / min-out, WETH wrap prompt when your balance is short,
  buy/sell, and a permissionless **Migrate** button once a curve is ready
  to graduate. **Graduated tokens keep trading in-app on the ARL pool**:
  buy/sell right in the same panel (SDK `DammV2Client` quote + plan),
  live quote preview (receive ≈, minimum out, pool fee, price impact),
  slippage setting (0.5/1/3%), ETH auto-wrapped to WETH when your WETH
  balance is short, exact-amount approval, simulate-before-sign — then a
  success overlay with a **View transaction ↗** proof button to the GIWA
  explorer. No dead-end "view pool" page after graduation.
- **Create** — launch your own token (name, symbol, description, image,
  socials) on our qualified Ammora Config, with an honest fee-split
  preview and an optional first buy. Token image can be **uploaded from
  your device** (auto-cropped square and compressed in-browser to a tiny
  thumbnail that fits the SDK's 2048-byte on-chain metadata cap — nothing
  is sent to a server) or given as an https Image URL; the uploaded image
  takes precedence and shows as the logo on cards and the token page.
  Typing a name/symbol that already exists among known launches shows a
  ⚠️ duplicate warning with links to the matching token(s) (warning only —
  duplicates are allowed on-chain but confusing), and the Launch button is
  hard-guarded against double-taps so one tap can't create twin launches.
- **Portfolio / Claims** — your token **holdings** in a compact
  one-row-per-token list (small logo, name/symbol left, balance + status
  badge right), discovered via the GIWA explorer's token-balances index
  for your wallet and filtered to Ammora launch tokens, so older buys
  show up too — balances are verified on-chain; tap a holding to jump
  straight to its trade page. Plus your launches, balances, and FeeVault
  fee claims.
- **Get ETH** — one panel for testnet gas: official GIWA faucet
  (0.005 ETH/24h) plus Nodit/Alchemy alternatives, a Sepolia → GIWA bridge
  through the official `L1StandardBridge`
  (`0x77b2ffc0F57598cAe1DB76cb398059cF5d10A7E7` on Ethereum Sepolia, lands
  as native ETH on GIWA in ~1–3 minutes; withdrawals back take the ~7-day
  challenge period), and a 1:1 ETH ⇄ WETH mini swap. Low-balance prompts
  on Create/Trade/Portfolio open the same panel. See
  [Get testnet ETH](#get-testnet-eth) below.
- **Success popup** — every confirmed flow (curve/pool buy & sell,
  bridge landing, wrap/unwrap) celebrates with an animated gold checkmark
  and particle burst, amount received, a prominent **View transaction ↗**
  button (tx proof on the explorer — GIWA, or Ethereum Sepolia for the
  bridge deposit), a labeled **Close** button, and a big **×** in the
  corner. It's viewport-fixed so the buttons are never below the fold on
  mobile, stays 15 seconds untouched, and hovering/touching it pauses
  the countdown so it never closes while you're reading. Respects
  `prefers-reduced-motion` (static check, no particles).
- **Footer identity** — [GitHub](https://github.com/Beny25/bandit-tavern-launchpad)
  and [X (Twitter)](https://x.com/Alidepok1) links in the app footer,
  next to the testnet disclaimer and the graduated $TAVERN links.
- Every write is **simulate → you sign → receipt**: the app never sends a
  transaction by itself, approvals are exact-amount only, and every step
  links to the explorer.

Design: "Midnight Tavern" — charcoal `#0B0E13`, gold `#E8B84B`, Fraunces
display + Inter body, floating bottom nav on mobile, ≥48px tap targets.

## How it works

- **Chain:** GIWA Sepolia (91342), RPC `https://sepolia-rpc.giwa.io/`
  with the official Flashblocks RPC
  (`https://sepolia-rpc-flashblocks.giwa.io/`) as automatic fallback
  when the primary errors, times out, or rate-limits; explorer
  [sepolia-explorer.giwa.io](https://sepolia-explorer.giwa.io).
  Reads retry with backoff, and launch status / claimable fees keep
  their last-known-good values (marked stale) instead of collapsing
  to "unknown" on an RPC hiccup.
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
- **After graduation** the bonding curve closes and the token's ARL pool
  becomes the market — but you don't leave the tavern: the token page
  panel switches to pool trading (buy/sell against the pool via the
  SDK's `DammV2Client`), with a live quote preview, slippage control,
  auto-wrap, and the same simulate → sign → receipt flow, ending in the
  success popup with its View transaction proof button. Pool price,
  reserves, and fee are read live from the pool; if a size is too big
  for the pool's remaining liquidity, the quote says so honestly instead
  of sending a doomed transaction.

## Get testnet ETH

GIWA Sepolia uses **ETH as its native currency** (the gas token), so you
need a little testnet ETH before you can launch or trade. Everything
below is testnet-only — this ETH has no monetary value, and nobody
legitimate will ever ask you to pay real money for it. In the app, tap
**Get ETH** in the header (low-balance prompts on Create/Trade/Portfolio
open the same panel).

### 1 · Faucets — free GIWA ETH

| Faucet | Amount | Notes |
|---|---|---|
| [GIWA Faucet (official)](https://faucet.giwa.io/) | up to 0.005 ETH / 24h | Browser proof-of-work, no account |
| [Nodit Faucet](https://faucet.lambda256.io/giwa-sepolia) | 0.01 ETH / 24h | Per wallet address |
| [Alchemy Faucet](https://www.alchemy.com/faucets/giwa-sepolia) | 0.1 ETH / 24h | Needs ≥0.001 ETH + activity on Ethereum mainnet and a low testnet balance |

Paste your wallet address (the panel has a copy-address button) and the
ETH lands directly on GIWA Sepolia as native ETH. Gas on GIWA Sepolia is
tiny, so even the smallest drip covers many launches and trades.

### 2 · Bridge from Ethereum Sepolia

Already holding Ethereum Sepolia ETH? The panel's bridge deposits it
through GIWA's **official bridge contracts** on Ethereum Sepolia —
`L1StandardBridge`
[`0x77b2ffc0F57598cAe1DB76cb398059cF5d10A7E7`](https://sepolia.etherscan.io/address/0x77b2ffc0F57598cAe1DB76cb398059cF5d10A7E7)
(with `OptimismPortal` `0x956962C34687A954e611A83619ABaA37Ce6bC78A`
underneath; the official hosted UI is
[sepolia-bridge.giwa.io](https://sepolia-bridge.giwa.io)). We run no
relayer of our own — the app builds the deposit, checks it, and you sign
it in your wallet.

- You sign on **Ethereum Sepolia**; the ETH lands on GIWA as **native
  ETH** (not wrapped) in **~1–3 minutes**. The panel watches your GIWA
  balance and celebrates when it arrives, then offers a one-tap switch
  back to GIWA Sepolia.
- Keep a little Sepolia ETH aside for the L1 gas of the deposit itself
  (the panel's MAX button reserves 0.0005 ETH).
- ⚠️ **One-way street for a while:** withdrawing back GIWA → Ethereum
  Sepolia takes the ~7-day OP Stack challenge period (plus a prove step).
  Only bridge testnet ETH you are happy to leave on GIWA.

### 3 · ETH ⇄ WETH mini swap

Trades on the bonding curve settle in **WETH**
(`0x4200000000000000000000000000000000000006`), while gas is paid in
native ETH. You normally don't have to think about this: **the trade
flow wraps ETH for you automatically** when your WETH balance is short.
The panel's 1:1 mini swap is there for topping up WETH by hand or
unwrapping back to native ETH. Wrap/unwrap confirmations get the same
gold-checkmark success animation as the bridge.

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
