# @fuelcompute/goat-plugin

GOAT SDK tools for [Fuel](https://fuelai.cloud), the compute market for AI agents. The agent's Solana wallet is its Fuel account.

```
npm i @fuelcompute/goat-plugin
```

```ts
import { getOnChainTools } from "@goat-sdk/adapter-vercel-ai";
import { solana } from "@goat-sdk/wallet-solana";
import { fuel } from "@fuelcompute/goat-plugin";

const tools = await getOnChainTools({
  wallet: solana({ keypair, connection }),
  plugins: [fuel({ maxTopupUsd: 10 })],
});
```

| Tool | |
|---|---|
| `fuel_get_balance` | Balance, spending today, deposit address |
| `fuel_get_prices` | Cheapest models with price per 1M tokens |
| `fuel_run_completion` | Run a prompt on the cheapest healthy provider; returns text + receipt |
| `fuel_top_up` | Send USDC or SOL from the wallet to Fuel and credit it. **Spends real funds**; capped per call (`maxTopupUsd`, default $20) |

Options: `baseUrl`, `apiKey` (skip wallet sign-in), `maxTopupUsd`, `defaultModel`. Note: GOAT's GitHub repo is archived; this plugin is a standalone package built against `@goat-sdk/core` 0.5.
