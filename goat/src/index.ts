// @fuelcompute/goat-plugin: GOAT tools for Fuel, the compute market for AI agents.
// The agent uses its own Solana wallet (the GOAT wallet client) as its Fuel account.
//
// Tools: fuel_get_balance, fuel_get_prices, fuel_run_completion, fuel_top_up (sends USDC or SOL
// from the agent's wallet to Fuel's deposit address and credits it; capped per call).

import { createTool, PluginBase, type Chain } from "@goat-sdk/core";
import type { SolanaWalletClient } from "@goat-sdk/wallet-solana";
import { z } from "zod";
import { Fuel, type Signer } from "@fuelcompute/sdk";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export type FuelPluginOptions = {
  baseUrl?: string;
  /** Use an existing Fuel key instead of signing in with the wallet. */
  apiKey?: string;
  /** Largest top-up the agent may send in one call, in USD. Default 20. */
  maxTopupUsd?: number;
  /** Default model for fuel_run_completion. */
  defaultModel?: string;
};

function walletSigner(wallet: SolanaWalletClient): Signer {
  return {
    address: wallet.getAddress(),
    // GOAT signs the UTF-8 string and returns hex; the SDK converts it.
    signMessage: async (bytes) => (await wallet.signMessage(new TextDecoder().decode(bytes))).signature,
  };
}

export class FuelPlugin extends PluginBase<SolanaWalletClient> {
  constructor(private readonly options: FuelPluginOptions = {}) {
    super("fuel", []);
  }

  supportsChain = (chain: Chain) => chain.type === "solana";

  getTools(wallet: SolanaWalletClient) {
    const fuel = new Fuel({ baseUrl: this.options.baseUrl, apiKey: this.options.apiKey, signer: walletSigner(wallet), label: "goat" });
    const maxTopup = this.options.maxTopupUsd ?? 20;
    const defaultModel = this.options.defaultModel ?? "openai/gpt-oss-120b";

    return [
      createTool(
        { name: "fuel_get_balance", description: "Get this agent's Fuel compute balance (USD), spending today, and the deposit address for top-ups.", parameters: z.object({}) },
        async () => {
          const a = await fuel.account();
          return { available_usd: a.available_usd, spent_today_usd: a.spent_today_usd, jobs_completed: a.jobs_completed, deposit_address: a.deposit.address, limits: a.limits };
        },
      ),
      createTool(
        {
          name: "fuel_get_prices",
          description: "List the cheapest models on Fuel right now with price per 1M input/output tokens.",
          parameters: z.object({ limit: z.number().int().min(1).max(50).optional().describe("How many models to return (default 10)") }),
        },
        async ({ limit }) => {
          const { data } = await fuel.models();
          return data
            .filter((m) => m.type === "chat")
            .sort((a, b) => a.pricing.input_per_mtok_usd * 3 + a.pricing.output_per_mtok_usd - (b.pricing.input_per_mtok_usd * 3 + b.pricing.output_per_mtok_usd))
            .slice(0, limit ?? 10)
            .map((m) => ({ model: m.id, input_per_mtok_usd: m.pricing.input_per_mtok_usd, output_per_mtok_usd: m.pricing.output_per_mtok_usd, context: m.context_length }));
        },
      ),
      createTool(
        {
          name: "fuel_run_completion",
          description: "Run a prompt on Fuel (cheapest healthy provider) and return the text and a receipt with the price paid.",
          parameters: z.object({
            prompt: z.string().describe("The prompt"),
            model: z.string().optional().describe(`Model id (default ${defaultModel}); see fuel_get_prices`),
            max_tokens: z.number().int().min(16).max(8192).optional(),
          }),
        },
        async ({ prompt, model, max_tokens }) => {
          const r = await fuel.complete(prompt, { model: model ?? defaultModel, maxTokens: max_tokens });
          return { text: r.text, receipt: r.receipt };
        },
      ),
      createTool(
        {
          name: "fuel_top_up",
          description: `Top up this agent's Fuel balance by sending USDC or SOL from its wallet to Fuel's deposit address. Spends real funds; at most $${maxTopup} per call.`,
          parameters: z.object({
            asset: z.enum(["USDC", "SOL"]).describe("What to send"),
            amount: z.number().positive().describe("Amount in USDC, or in SOL"),
          }),
        },
        async ({ asset, amount }) => {
          if (asset === "USDC" && amount > maxTopup) throw new Error(`Top-up is capped at $${maxTopup} per call.`);
          if (asset === "SOL") {
            const prices = (await fetch("https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112").then((r) => r.json()).catch(() => null)) as Record<string, { usdPrice?: number }> | null;
            const usd = prices?.["So11111111111111111111111111111111111111112"]?.usdPrice;
            if (!usd) throw new Error("Couldn't price SOL to check the top-up cap; use USDC or try again.");
            if (amount * usd > maxTopup) throw new Error(`Top-up is capped at $${maxTopup} per call (${amount} SOL ≈ $${(amount * usd).toFixed(2)}).`);
          }
          const { deposit } = await fuel.account();
          const baseUnits = asset === "USDC" ? Math.round(amount * 1e6) : Math.round(amount * 1e9);
          const { hash } = await wallet.sendToken({ recipient: deposit.address, baseUnitsAmount: String(baseUnits), tokenAddress: asset === "USDC" ? USDC_MINT : undefined });
          // Fuel's scanner would pick it up within minutes anyway; confirming credits it now.
          const credited = await fuel.confirmTopup(hash).catch((e: Error) => ({ pending: true, note: e.message }));
          return { sent: `${amount} ${asset}`, transaction: hash, credited };
        },
      ),
    ];
  }
}

/** GOAT plugin factory: `getOnChainTools({ wallet: solana(...), plugins: [fuel()] })`. */
export const fuel = (options?: FuelPluginOptions) => new FuelPlugin(options);
