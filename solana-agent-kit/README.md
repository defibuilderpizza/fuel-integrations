# @fuelcompute/solana-agent-kit-plugin

[Fuel](https://fuelai.cloud) for Solana Agent Kit v2: the agent checks its compute balance, sees prices, runs jobs and tops up from its own wallet.

```
npm i @fuelcompute/solana-agent-kit-plugin
```

```ts
import { SolanaAgentKit, KeypairWallet, createVercelAITools } from "solana-agent-kit";
import FuelPlugin from "@fuelcompute/solana-agent-kit-plugin";

const agent = new SolanaAgentKit(new KeypairWallet(keypair, RPC_URL), RPC_URL, { FUEL_MAX_TOPUP_USD: 10 } as any).use(FuelPlugin);

await agent.methods.fuelBalance(agent);              // { available_usd, deposit_address, … }
await agent.methods.fuelComplete(agent, "Summarise this thread");
const tools = createVercelAITools(agent, agent.actions); // FUEL_BALANCE, FUEL_PRICES, FUEL_COMPLETE, FUEL_TOP_UP
```

`FUEL_TOP_UP` / `fuelTopUp` send USDC or SOL from the agent's wallet to Fuel. **They spend real funds** and are capped per call (`FUEL_MAX_TOPUP_USD` in the agent config, default $20). Other config keys: `FUEL_BASE_URL`, `FUEL_API_KEY`, `FUEL_DEFAULT_MODEL`.
