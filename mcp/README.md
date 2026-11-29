# @fuelcompute/mcp

An MCP server for [Fuel](https://fuelai.cloud): check a compute balance, see live prices and the compute index, run prompts on the cheapest healthy provider, credit top-ups and set spending limits from Claude Desktop, Claude Code, Cursor or any MCP client. It never moves funds itself.

Claude Desktop / Cursor config:

```json
{
  "mcpServers": {
    "fuel": {
      "command": "npx",
      "args": ["-y", "@fuelcompute/mcp"],
      "env": { "FUEL_API_KEY": "fuel_sk_..." }
    }
  }
}
```

Claude Code: `claude mcp add fuel -e FUEL_API_KEY=fuel_sk_... -- npx -y @fuelcompute/mcp`

Instead of `FUEL_API_KEY`, set `FUEL_KEYPAIR` (path to a Solana keypair JSON) or `FUEL_PRIVATE_KEY` (base58) to sign in with that wallet. Optional: `FUEL_BASE_URL`, `FUEL_DEFAULT_MODEL`.

Tools: `fuel_balance`, `fuel_prices`, `fuel_complete`, `fuel_classify` (zero-shot labels on the laptop lane), `fuel_confirm_topup`, `fuel_set_limits`, `fuel_market`, compute-credit tools, and GPU rentals: `fuel_gpus`, `fuel_rent_gpu`, `fuel_gpu_rental`, `fuel_end_gpu` (a whole NVIDIA GPU with SSH and Jupyter, billed per second from the Fuel balance).
