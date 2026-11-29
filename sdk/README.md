# @fuelcompute/sdk

Client for [Fuel](https://fuelai.cloud), the compute market for AI agents. The agent's Solana wallet is its account.

```
npm i @fuelcompute/sdk
```

```ts
import { Fuel, keypairSigner } from "@fuelcompute/sdk";

const fuel = new Fuel({ signer: keypairSigner(secretKeyBytes) }); // or { apiKey: "fuel_sk_..." }
const { available_usd, deposit } = await fuel.account();          // signs in on first call (no transaction)
const { text, receipt } = await fuel.complete("Summarise this thread");

// Use any OpenAI-compatible library:
new OpenAI({ baseURL: fuel.openaiBaseURL, apiKey: await fuel.apiKey() });
```

A `Signer` is `{ address, signMessage(bytes) }`, so wallet adapters and agent-kit wallets work too (signatures as bytes, base58, base64 or hex). Methods: `account`, `setLimits`, `confirmTopup`, `claimTrial`, `receipts`, `chat`, `complete`, `embeddings`, `classify` (zero-shot labels on the laptop lane), `models`, `market`, `computeIndex`, `status`, `credits`, `buyCredits`, `useCredits`, `payouts`, `requestPayout` (USDC payout of earnings), and GPU rentals: `gpus`, `rentGpu`, `gpuRentals`, `gpuRental`, `endGpu`.
