# @fuelcompute/plugin-elizaos

Run an ElizaOS agent on [Fuel](https://fuelai.cloud): every model call goes to the cheapest healthy provider, paid from the agent's own Solana wallet. The agent can also check its own balance and today's prices.

```
npm i @fuelcompute/plugin-elizaos
```

```ts
import { fuelPlugin } from "@fuelcompute/plugin-elizaos";

export const character = {
  name: "Researcher",
  plugins: [fuelPlugin],
  settings: { secrets: { FUEL_PRIVATE_KEY: process.env.FUEL_PRIVATE_KEY } },
};
```

| Setting | |
|---|---|
| `FUEL_PRIVATE_KEY` or `SOLANA_PRIVATE_KEY` | The agent's Solana secret key (base58). Only used to sign in to Fuel (no transaction). |
| `FUEL_API_KEY` | Alternatively, an existing Fuel key. |
| `FUEL_SMALL_MODEL` / `FUEL_LARGE_MODEL` | Defaults `Qwen/Qwen3.5-9B` / `openai/gpt-oss-120b`. See `/v1/models`. |
| `FUEL_EMBEDDING_MODEL` | Optional; enables TEXT_EMBEDDING through Fuel. |
| `FUEL_BASE_URL` | Defaults to https://fuelai.cloud |

**Models:** TEXT_SMALL, TEXT_MEDIUM, TEXT_LARGE (+ TEXT_EMBEDDING if configured).
**Actions:** `FUEL_BALANCE` (balance and how to top up), `FUEL_PRICES` (cheapest models now).
**Provider:** `FUEL_ACCOUNT` puts the balance in context and flags when it's low.

Top up by sending USDC or SOL from the agent's wallet to the deposit address `FUEL_BALANCE` reports. Built against @elizaos/core 2.x.
