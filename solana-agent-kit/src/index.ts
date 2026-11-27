// @fuelcompute/solana-agent-kit-plugin: Fuel for Solana Agent Kit v2.
// `new SolanaAgentKit(wallet, rpc, config).use(FuelPlugin)` gives the agent methods and actions to
// check its compute balance, see prices, run jobs on Fuel and top up from its own wallet.

import type { Action, Plugin, SolanaAgentKit } from "solana-agent-kit";
import { z } from "zod";
import { Fuel, type Signer } from "@fuelcompute/sdk";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL_MINT = "So11111111111111111111111111111111111111112";

type Cfg = { FUEL_BASE_URL?: string; FUEL_API_KEY?: string; FUEL_MAX_TOPUP_USD?: number; FUEL_DEFAULT_MODEL?: string };
const cfg = (agent: SolanaAgentKit) => agent.config as unknown as Cfg;

const clients = new WeakMap<SolanaAgentKit, Fuel>();
function client(agent: SolanaAgentKit): Fuel {
  let c = clients.get(agent);
  if (!c) {
    const signer: Signer = {
      address: agent.wallet.publicKey.toBase58(),
      signMessage: (bytes) => agent.wallet.signMessage(bytes) as Promise<Uint8Array>,
    };
    c = new Fuel({ baseUrl: cfg(agent).FUEL_BASE_URL, apiKey: cfg(agent).FUEL_API_KEY, signer, label: "solana-agent-kit" });
    clients.set(agent, c);
  }
  return c;
}

// ── Methods (agent.methods.*) ────────────────────────────────────────────────
export async function fuelBalance(agent: SolanaAgentKit) {
  const a = await client(agent).account();
  return { available_usd: a.available_usd, spent_today_usd: a.spent_today_usd, jobs_completed: a.jobs_completed, deposit_address: a.deposit.address };
}

export async function fuelPrices(agent: SolanaAgentKit, limit = 10) {
  const { data } = await client(agent).models();
  return data
    .filter((m) => m.type === "chat")
    .sort((a, b) => a.pricing.input_per_mtok_usd * 3 + a.pricing.output_per_mtok_usd - (b.pricing.input_per_mtok_usd * 3 + b.pricing.output_per_mtok_usd))
    .slice(0, limit)
    .map((m) => ({ model: m.id, input_per_mtok_usd: m.pricing.input_per_mtok_usd, output_per_mtok_usd: m.pricing.output_per_mtok_usd }));
}

export async function fuelComplete(agent: SolanaAgentKit, prompt: string, model?: string, maxTokens?: number) {
  return client(agent).complete(prompt, { model: model ?? cfg(agent).FUEL_DEFAULT_MODEL ?? "openai/gpt-oss-120b", maxTokens });
}

/** Send USDC or SOL from the agent's wallet to Fuel and credit it. Spends real funds; capped per call. */
export async function fuelTopUp(agent: SolanaAgentKit, asset: "USDC" | "SOL", amount: number) {
  const max = cfg(agent).FUEL_MAX_TOPUP_USD ?? 20;
  if (asset === "USDC" && amount > max) throw new Error(`Top-up is capped at $${max} per call.`);
  if (asset === "SOL") {
    const p = (await fetch(`https://lite-api.jup.ag/price/v3?ids=${SOL_MINT}`).then((r) => r.json()).catch(() => null)) as Record<string, { usdPrice?: number }> | null;
    const usd = p?.[SOL_MINT]?.usdPrice;
    if (!usd) throw new Error("Couldn't price SOL to check the top-up cap; use USDC or try again.");
    if (amount * usd > max) throw new Error(`Top-up is capped at $${max} per call (${amount} SOL ≈ $${(amount * usd).toFixed(2)}).`);
  }
  const { deposit } = await client(agent).account();
  const web3 = await import("@solana/web3.js");
  const from = agent.wallet.publicKey;
  const to = new web3.PublicKey(deposit.address);
  const tx = new web3.Transaction();
  if (asset === "SOL") {
    tx.add(web3.SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: Math.round(amount * web3.LAMPORTS_PER_SOL) }));
  } else {
    const spl = await import("@solana/spl-token");
    const mint = new web3.PublicKey(USDC_MINT);
    const src = spl.getAssociatedTokenAddressSync(mint, from);
    const dst = spl.getAssociatedTokenAddressSync(mint, to, true);
    tx.add(spl.createAssociatedTokenAccountIdempotentInstruction(from, dst, to, mint));
    tx.add(spl.createTransferCheckedInstruction(src, mint, dst, from, BigInt(Math.round(amount * 1e6)), 6));
  }
  const { blockhash, lastValidBlockHeight } = await agent.connection.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.feePayer = from;
  const { signature } = await agent.wallet.signAndSendTransaction(tx);
  await agent.connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  const credited = await client(agent).confirmTopup(signature).catch((e: Error) => ({ pending: true, note: e.message }));
  return { sent: `${amount} ${asset}`, transaction: signature, credited };
}

// ── Actions (for LLM tool calling) ───────────────────────────────────────────
const balanceAction: Action = {
  name: "FUEL_BALANCE",
  similes: ["check compute balance", "how much compute do I have", "fuel balance"],
  description: "Get this agent's Fuel compute balance (USD) and the deposit address for top-ups.",
  examples: [[{ input: {}, output: { status: "success", available_usd: 1.23 }, explanation: "Check the compute balance" }]],
  schema: z.object({}),
  handler: async (agent) => ({ status: "success", ...(await fuelBalance(agent)) }),
};

const pricesAction: Action = {
  name: "FUEL_PRICES",
  similes: ["cheapest model", "compute prices", "model prices"],
  description: "List the cheapest models on Fuel right now with price per 1M tokens.",
  examples: [[{ input: { limit: 5 }, output: { status: "success", models: [] }, explanation: "Five cheapest models" }]],
  schema: z.object({ limit: z.number().int().min(1).max(50).optional() }),
  handler: async (agent, input) => ({ status: "success", models: await fuelPrices(agent, input.limit) }),
};

const completeAction: Action = {
  name: "FUEL_COMPLETE",
  similes: ["run a prompt on fuel", "ask a model", "use fuel compute"],
  description: "Run a prompt on Fuel (cheapest healthy provider), paid from the agent's balance. Returns the text and a receipt.",
  examples: [[{ input: { prompt: "Summarise this" }, output: { status: "success", text: "…", receipt: {} }, explanation: "Run a prompt" }]],
  schema: z.object({ prompt: z.string(), model: z.string().optional(), max_tokens: z.number().int().min(16).max(8192).optional() }),
  handler: async (agent, input) => ({ status: "success", ...(await fuelComplete(agent, input.prompt, input.model, input.max_tokens)) }),
};

const topUpAction: Action = {
  name: "FUEL_TOP_UP",
  similes: ["top up compute", "add compute balance", "fund fuel"],
  description: "Top up the agent's Fuel balance by sending USDC or SOL from its wallet. Spends real funds; capped per call (FUEL_MAX_TOPUP_USD, default $20).",
  examples: [[{ input: { asset: "USDC", amount: 5 }, output: { status: "success", transaction: "…" }, explanation: "Add $5 of compute" }]],
  schema: z.object({ asset: z.enum(["USDC", "SOL"]), amount: z.number().positive() }),
  handler: async (agent, input) => ({ status: "success", ...(await fuelTopUp(agent, input.asset, input.amount)) }),
};

const FuelPlugin = {
  name: "fuel",
  methods: { fuelBalance, fuelPrices, fuelComplete, fuelTopUp },
  actions: [balanceAction, pricesAction, completeAction, topUpAction],
  initialize(agent: SolanaAgentKit) {
    // Bind methods so `agent.methods.fuelBalance(agent)` works like other plugins' methods.
    void agent;
  },
} satisfies Plugin;

export default FuelPlugin;
export { FuelPlugin };
