// @fuelcompute/plugin-elizaos: run an ElizaOS agent on Fuel and let it manage its own compute.
//
// - Models: TEXT_SMALL / TEXT_MEDIUM / TEXT_LARGE (and TEXT_EMBEDDING if FUEL_EMBEDDING_MODEL is
//   set) go to Fuel's OpenAI-compatible API: the cheapest healthy provider, paid from the agent's
//   own wallet balance.
// - Actions: FUEL_BALANCE (balance + how to top up), FUEL_PRICES (cheapest models now).
// - Provider: FUEL_ACCOUNT puts the agent's balance in context so it knows when to ask for a top-up.
//
// Settings: FUEL_API_KEY, or FUEL_PRIVATE_KEY / SOLANA_PRIVATE_KEY (base58) to sign in with the
// agent's own wallet. Optional: FUEL_BASE_URL, FUEL_SMALL_MODEL, FUEL_LARGE_MODEL, FUEL_EMBEDDING_MODEL.

import { ModelType, type Action, type ChatMessage, type GenerateTextParams, type IAgentRuntime, type Plugin, type Provider, type TextEmbeddingParams } from "@elizaos/core";
import { Fuel, keypairSigner, type ChatMessage as FuelMessage } from "@fuelcompute/sdk";

const DEFAULTS = { small: "Qwen/Qwen3.5-9B", large: "openai/gpt-oss-120b" };

const clients = new WeakMap<IAgentRuntime, Fuel>();
function fuel(runtime: IAgentRuntime): Fuel {
  const hit = clients.get(runtime);
  if (hit) return hit;
  const str = (k: string) => {
    const v = runtime.getSetting(k);
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  const apiKey = str("FUEL_API_KEY");
  const secret = str("FUEL_PRIVATE_KEY") ?? str("SOLANA_PRIVATE_KEY");
  if (!apiKey && !secret) throw new Error("Fuel plugin: set FUEL_API_KEY, or FUEL_PRIVATE_KEY / SOLANA_PRIVATE_KEY (the agent's Solana wallet).");
  const client = new Fuel({ baseUrl: str("FUEL_BASE_URL"), apiKey, signer: apiKey ? undefined : keypairSigner(secret!), label: `elizaos:${runtime.character?.name ?? "agent"}` });
  clients.set(runtime, client);
  return client;
}
const setting = (runtime: IAgentRuntime, k: string, fallback: string) => {
  const v = runtime.getSetting(k);
  return typeof v === "string" && v.trim() ? v.trim() : fallback;
};

function toFuelMessages(params: GenerateTextParams): FuelMessage[] {
  const out: FuelMessage[] = [];
  if (params.system) out.push({ role: "system", content: params.system });
  const text = (m: ChatMessage) =>
    typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p) => ("text" in p && typeof p.text === "string" ? p.text : "")).join("") : "";
  if (params.messages?.length) {
    for (const m of params.messages) {
      const role = m.role === "developer" ? "system" : m.role;
      out.push({ role, content: text(m) });
    }
  } else {
    out.push({ role: "user", content: params.prompt ?? "" });
  }
  return out;
}

function textModel(size: "small" | "large") {
  return async (runtime: IAgentRuntime, params: GenerateTextParams): Promise<string> => {
    const model = setting(runtime, size === "small" ? "FUEL_SMALL_MODEL" : "FUEL_LARGE_MODEL", DEFAULTS[size]);
    const r = await fuel(runtime).chat({
      model,
      messages: toFuelMessages(params),
      // Reasoning models spend tokens thinking first: don't starve them.
      ...(params.omitMaxTokens ? {} : { max_tokens: Math.max(params.maxTokens ?? 2048, 512) }),
      ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
      ...(params.stopSequences?.length ? { stop: params.stopSequences } : {}),
    });
    return r.choices?.[0]?.message?.content ?? "";
  };
}

const balanceAction: Action = {
  name: "FUEL_BALANCE",
  similes: ["CHECK_COMPUTE_BALANCE", "FUEL_TOPUP", "COMPUTE_CREDIT", "HOW_MUCH_COMPUTE"],
  description: "Check this agent's Fuel compute balance and how to top it up (send USDC or SOL from the agent's wallet to the deposit address).",
  validate: async (runtime) => !!(runtime.getSetting("FUEL_API_KEY") || runtime.getSetting("FUEL_PRIVATE_KEY") || runtime.getSetting("SOLANA_PRIVATE_KEY")),
  handler: async (runtime, _message, _state, _options, callback) => {
    try {
      const a = await fuel(runtime).account();
      const text =
        `Compute balance: $${a.available_usd.toFixed(4)} available (${a.jobs_completed} jobs run, $${a.spent_today_usd.toFixed(4)} spent today).\n` +
        `To top up, send USDC or SOL from ${a.wallet} to ${a.deposit.address}. It's credited within minutes.`;
      await callback?.({ text, actions: ["FUEL_BALANCE"] });
      return { success: true, text, values: { fuelBalanceUsd: a.available_usd }, data: { account: a } };
    } catch (e) {
      const text = `Couldn't read the Fuel balance: ${(e as Error).message}`;
      await callback?.({ text });
      return { success: false, text, error: e as Error };
    }
  },
  examples: [
    [
      { name: "{{user}}", content: { text: "How much compute do you have left?" } },
      { name: "{{agent}}", content: { text: "Let me check my Fuel balance.", actions: ["FUEL_BALANCE"] } },
    ],
  ],
};

const pricesAction: Action = {
  name: "FUEL_PRICES",
  similes: ["COMPUTE_PRICES", "CHEAPEST_MODEL", "MODEL_PRICES"],
  description: "List the cheapest models on Fuel right now, with price per 1M tokens.",
  validate: async () => true,
  handler: async (runtime, _message, _state, _options, callback) => {
    const { data } = await fuel(runtime).models();
    const rows = data
      .filter((m) => m.type === "chat")
      .sort((a, b) => a.pricing.input_per_mtok_usd * 3 + a.pricing.output_per_mtok_usd - (b.pricing.input_per_mtok_usd * 3 + b.pricing.output_per_mtok_usd))
      .slice(0, 6)
      .map((m) => `${m.id}: $${m.pricing.input_per_mtok_usd} in / $${m.pricing.output_per_mtok_usd} out per 1M`);
    const text = `Cheapest models on Fuel now:\n${rows.join("\n")}`;
    await callback?.({ text, actions: ["FUEL_PRICES"] });
    return { success: true, text, data: { models: data.slice(0, 20) } };
  },
  examples: [
    [
      { name: "{{user}}", content: { text: "What's the cheapest model you can run?" } },
      { name: "{{agent}}", content: { text: "Here are today's cheapest models on Fuel.", actions: ["FUEL_PRICES"] } },
    ],
  ],
};

const accountProvider: Provider = {
  name: "FUEL_ACCOUNT",
  description: "The agent's Fuel compute balance, so it knows when it needs a top-up.",
  dynamic: true,
  get: async (runtime) => {
    try {
      const a = await fuel(runtime).account();
      const low = a.available_usd < 0.05;
      return {
        text: `Fuel compute balance: $${a.available_usd.toFixed(4)}${low ? " (low: ask for a top-up in USDC or SOL to " + a.deposit.address + ")" : ""}.`,
        values: { fuelBalanceUsd: a.available_usd, fuelBalanceLow: low },
        data: { wallet: a.wallet, depositAddress: a.deposit.address },
      };
    } catch {
      return { text: "", values: {}, data: {} };
    }
  },
};

export const fuelPlugin: Plugin = {
  name: "fuel",
  description: "Fuel: the compute market for AI agents. Cheapest healthy provider for every model call, paid from the agent's own Solana wallet.",
  config: {
    FUEL_BASE_URL: process.env.FUEL_BASE_URL ?? null,
    FUEL_SMALL_MODEL: process.env.FUEL_SMALL_MODEL ?? null,
    FUEL_LARGE_MODEL: process.env.FUEL_LARGE_MODEL ?? null,
  },
  init: async (_config, runtime) => {
    // Fail early with a clear message if credentials are missing.
    fuel(runtime);
  },
  models: {
    [ModelType.TEXT_SMALL]: textModel("small"),
    [ModelType.TEXT_MEDIUM]: textModel("small"),
    [ModelType.TEXT_LARGE]: textModel("large"),
    [ModelType.TEXT_EMBEDDING]: async (runtime: IAgentRuntime, params: TextEmbeddingParams | string | null): Promise<number[]> => {
      const model = setting(runtime, "FUEL_EMBEDDING_MODEL", "");
      if (!model) throw new Error("Fuel plugin: set FUEL_EMBEDDING_MODEL to use Fuel for embeddings.");
      const text = params === null ? "" : typeof params === "string" ? params : params.text;
      const r = await fuel(runtime).embeddings({ model, input: text || " " });
      return r.data[0]?.embedding ?? [];
    },
  },
  actions: [balanceAction, pricesAction],
  providers: [accountProvider],
};

export default fuelPlugin;
export { Fuel } from "@fuelcompute/sdk";
