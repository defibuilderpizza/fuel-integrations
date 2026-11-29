#!/usr/bin/env node
// @fuelcompute/mcp: an MCP server for Fuel, the compute market for AI agents.
// Lets any MCP client (Claude Desktop, Claude Code, Cursor, agent frameworks) check a Fuel
// balance, see live prices and the compute index, run prompts on the cheapest healthy provider,
// credit top-ups, and buy, trade and set rules for compute credits (inside the Fuel balance).
// It never moves funds out of the wallet: top-ups are sent from the wallet by its owner.
//
// Env: FUEL_API_KEY, or FUEL_KEYPAIR (path to a Solana keypair JSON) / FUEL_PRIVATE_KEY (base58)
// to sign in with that wallet. Optional FUEL_BASE_URL, FUEL_DEFAULT_MODEL.

import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Fuel, keypairSigner } from "@fuelcompute/sdk";

const env = (k: string) => (process.env[k]?.trim() ? process.env[k]!.trim() : undefined);
const secret = env("FUEL_PRIVATE_KEY") ?? (env("FUEL_KEYPAIR") ? (JSON.parse(readFileSync(env("FUEL_KEYPAIR")!, "utf8")) as number[]) : undefined);
const fuel = new Fuel({ baseUrl: env("FUEL_BASE_URL"), apiKey: env("FUEL_API_KEY"), signer: secret ? keypairSigner(secret) : undefined, label: "mcp" });
const defaultModel = env("FUEL_DEFAULT_MODEL") ?? "openai/gpt-oss-120b";

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const safe =
  <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) =>
  async (...a: A) => {
    try {
      return text(await fn(...a));
    } catch (e) {
      return { ...text(`Error: ${(e as Error).message}`), isError: true };
    }
  };

const server = new McpServer({ name: "fuel", version: "0.1.3" });

server.registerTool(
  "fuel_balance",
  { title: "Fuel balance", description: "Fuel compute balance (USD), spending today, limits and the deposit address for top-ups." },
  safe(async () => {
    const a = await fuel.account();
    return { wallet: a.wallet, available_usd: a.available_usd, spent_today_usd: a.spent_today_usd, jobs_completed: a.jobs_completed, limits: a.limits, deposit: a.deposit };
  }),
);

server.registerTool(
  "fuel_prices",
  {
    title: "Cheapest models",
    description: "The cheapest chat models on Fuel right now, with price per 1M input/output tokens.",
    inputSchema: { limit: z.number().int().min(1).max(50).optional().describe("How many (default 10)") },
  },
  safe(async ({ limit }: { limit?: number }) => {
    const { data } = await fuel.models();
    return data
      .filter((m) => m.type === "chat")
      .sort((a, b) => a.pricing.input_per_mtok_usd * 3 + a.pricing.output_per_mtok_usd - (b.pricing.input_per_mtok_usd * 3 + b.pricing.output_per_mtok_usd))
      .slice(0, limit ?? 10)
      .map((m) => ({ model: m.id, input_per_mtok_usd: m.pricing.input_per_mtok_usd, output_per_mtok_usd: m.pricing.output_per_mtok_usd, context: m.context_length }));
  }),
);

server.registerTool(
  "fuel_complete",
  {
    title: "Run a prompt on Fuel",
    description: "Run a prompt on the cheapest healthy provider for the model, paid from the Fuel balance. Returns the text and a receipt (provider, price, tokens).",
    inputSchema: {
      prompt: z.string().describe("The prompt"),
      model: z.string().optional().describe(`Model id (default ${defaultModel}); see fuel_prices`),
      system: z.string().optional().describe("Optional system prompt"),
      max_tokens: z.number().int().min(16).max(8192).optional(),
    },
  },
  safe(async ({ prompt, model, system, max_tokens }: { prompt: string; model?: string; system?: string; max_tokens?: number }) =>
    fuel.complete(prompt, { model: model ?? defaultModel, system, maxTokens: max_tokens }),
  ),
);

server.registerTool(
  "fuel_classify",
  {
    title: "Classify texts",
    description: "Zero-shot classification on Fuel's laptop lane (cheap; two laptops cross-check every result). Give texts and 2–20 candidate labels; returns the best label per text with ranked scores and a receipt. Laptops see the texts.",
    inputSchema: {
      texts: z.array(z.string()).min(1).max(30).describe("Texts to classify"),
      labels: z.array(z.string()).min(2).max(20).describe("Candidate labels"),
    },
  },
  safe(async ({ texts, labels }: { texts: string[]; labels: string[] }) => {
    const r = await fuel.classify(texts, labels);
    return { results: r.data.map((d) => ({ text: texts[d.index], label: d.label, scores: d.scores.slice(0, 3) })), receipt: r.fuel };
  }),
);

server.registerTool(
  "fuel_confirm_topup",
  {
    title: "Credit a top-up",
    description: "Credit a USDC or SOL deposit sent from the wallet to Fuel's deposit address, by its Solana transaction signature. (Fuel also spots deposits on its own within minutes.)",
    inputSchema: { signature: z.string().describe("Solana transaction signature") },
  },
  safe(async ({ signature }: { signature: string }) => fuel.confirmTopup(signature)),
);

server.registerTool(
  "fuel_set_limits",
  {
    title: "Set spending limits",
    description: "Set the daily and per-job spending limits in USD (null removes a limit).",
    inputSchema: { daily_usd: z.number().min(0).nullable().optional(), per_job_usd: z.number().min(0).nullable().optional() },
  },
  safe(async (limits: { daily_usd?: number | null; per_job_usd?: number | null }) => (await fuel.setLimits(limits)).limits),
);

server.registerTool(
  "fuel_budget",
  {
    title: "Budget in plain words",
    description:
      "Set this agent's spending limits from a plain-English instruction, e.g. \"spend at most $2 today\", \"no job over 5 cents\", \"remove the daily limit\", \"pause spending\". Limits are per UTC day and per job. Returns what Fuel understood, the new limits and what's left today. Use dry_run to check first.",
    inputSchema: { instruction: z.string().min(1).max(300), dry_run: z.boolean().optional() },
  },
  safe(async ({ instruction, dry_run }: { instruction: string; dry_run?: boolean }) => fuel.budget(instruction, { dryRun: dry_run })),
);

server.registerTool(
  "fuel_market",
  { title: "Compute price index and status", description: "The Fuel Compute Index (what compute costs, base 100) and live system status." },
  safe(async () => {
    const [index, status] = await Promise.all([fuel.computeIndex(30), fuel.status()]);
    const { series: _series, ...idx } = index as Record<string, unknown>;
    void _series;
    return { index: idx, status: { level: (status as { level?: string }).level } };
  }),
);

const tier = z.enum(["max", "pro", "open", "lane"]);

server.registerTool(
  "fuel_credit_tiers",
  {
    title: "Credit tiers",
    description: "Compute credit tiers (max, pro, open, lane): price per credit and how many tokens one credit buys on each model (1 credit = at least 1M tokens at 3:1 input:output on its tier). Also the credits you hold.",
  },
  safe(async () => {
    const [t, mine] = await Promise.all([fuel.creditTiers(), fuel.credits().catch(() => null)]);
    return {
      tiers: t.tiers.map((x) => ({ tier: x.id, price_usd: x.price_usd, models: x.models.slice(0, 8).map((m) => ({ model: m.model, tokens_per_credit: m.tokens_per_credit })) })),
      yours: (mine as { yours?: unknown } | null)?.yours ?? null,
    };
  }),
);

server.registerTool(
  "fuel_buy_credits",
  {
    title: "Buy compute credits",
    description: "Buy credits of a tier from Fuel, paid from the Fuel balance. Credits open after the Fuel token launch; until then this returns an error. Jobs on that tier's models then use them automatically. Check fuel_credit_tiers first.",
    inputSchema: { tier, credits: z.number().min(0.01).max(100000) },
  },
  safe(async ({ tier, credits }: { tier: "max" | "pro" | "open" | "lane"; credits: number }) => fuel.buyCredits(tier, credits)),
);

server.registerTool(
  "fuel_credit_market",
  {
    title: "Credit market",
    description: "Every credit series (month × tier, e.g. 2026-12-pro) with its value, best bid/ask and last price; with a series, its order book.",
    inputSchema: { series: z.string().optional().describe("e.g. 2026-12-pro") },
  },
  safe(async ({ series }: { series?: string }) => (series ? fuel.creditBook(series) : fuel.creditMarket())),
);

server.registerTool(
  "fuel_credit_order",
  {
    title: "Trade credits",
    description: "Place a limit order to buy or sell credits of a series. It trades at once against matching orders (at their price); the rest waits on the book. Buys hold price × credits + fee from the balance.",
    inputSchema: { series: z.string(), side: z.enum(["buy", "sell"]), price_usd: z.number().positive().describe("Per credit"), credits: z.number().min(0.01) },
  },
  safe(async (o: { series: string; side: "buy" | "sell"; price_usd: number; credits: number }) => fuel.placeCreditOrder(o)),
);

server.registerTool(
  "fuel_credit_orders",
  {
    title: "Your credit orders",
    description: "Your credit orders and trades; with order_id, cancels that order (held credits or money come back).",
    inputSchema: { cancel_order_id: z.string().optional() },
  },
  safe(async ({ cancel_order_id }: { cancel_order_id?: string }) => (cancel_order_id ? fuel.cancelCreditOrder(cancel_order_id) : fuel.creditOrders())),
);

server.registerTool(
  "fuel_credit_rule",
  {
    title: "Standing credit rules",
    description:
      "Rules Fuel runs every 5 minutes. keep_min: below min_credits of a tier, buy up to target_credits at no more than max_price_usd per credit (book first, then Fuel). sell_before_expiry: days_before a series of the tier expires, list what you hold at min_price_usd. With no kind, lists your rules; with delete_id, deletes one.",
    inputSchema: {
      kind: z.enum(["keep_min", "sell_before_expiry"]).optional(),
      tier: tier.optional(),
      min_credits: z.number().optional(),
      target_credits: z.number().optional(),
      max_price_usd: z.number().optional(),
      days_before: z.number().int().optional(),
      min_price_usd: z.number().optional(),
      delete_id: z.string().optional(),
    },
  },
  safe(async (a: { kind?: "keep_min" | "sell_before_expiry"; tier?: "max" | "pro" | "open" | "lane"; min_credits?: number; target_credits?: number; max_price_usd?: number; days_before?: number; min_price_usd?: number; delete_id?: string }) => {
    if (a.delete_id) return fuel.deleteCreditRule(a.delete_id);
    if (!a.kind) return fuel.creditRules();
    if (!a.tier) throw new Error("'tier' is required.");
    return a.kind === "keep_min"
      ? fuel.addCreditRule({ kind: "keep_min", tier: a.tier, min_credits: a.min_credits ?? NaN, target_credits: a.target_credits ?? NaN, max_price_usd: a.max_price_usd ?? NaN })
      : fuel.addCreditRule({ kind: "sell_before_expiry", tier: a.tier, days_before: a.days_before ?? NaN, min_price_usd: a.min_price_usd ?? NaN });
  }),
);

server.registerTool(
  "fuel_gpus",
  {
    title: "Rentable GPUs",
    description: "NVIDIA GPUs you can rent by the second (SSH + Jupyter, PyTorch/CUDA installed), cheapest first, with price per hour and stock.",
    inputSchema: { min_memory_gb: z.number().int().min(0).optional().describe("Only GPUs with at least this much memory"), limit: z.number().int().min(1).max(60).optional() },
  },
  safe(async ({ min_memory_gb, limit }: { min_memory_gb?: number; limit?: number }) => {
    const r = await fuel.gpus(min_memory_gb);
    return { rentals_open: r.rentals_open, gpus: r.data.slice(0, limit ?? 15) };
  }),
);

server.registerTool(
  "fuel_rent_gpu",
  {
    title: "Rent a GPU",
    description:
      "Starts a whole GPU, paid per second from the Fuel balance once SSH is ready (15 minutes are held while it runs). gpu: a name like 'RTX 4090', an offer id from fuel_gpus, or 'auto' for the cheapest with min_memory_gb. Needs an SSH public key. One GPU at a time; set max_hours to cap it. Check it with fuel_gpu_rental and always end it with fuel_end_gpu.",
    inputSchema: {
      ssh_public_key: z.string().describe("One public key line, e.g. 'ssh-ed25519 AAAA… agent'"),
      gpu: z.string().optional().describe("Default 'auto'"),
      min_memory_gb: z.number().int().optional(),
      cloud: z.enum(["community", "secure"]).optional(),
      max_hours: z.number().positive().max(720).optional(),
    },
  },
  safe(async (a: { ssh_public_key: string; gpu?: string; min_memory_gb?: number; cloud?: "community" | "secure"; max_hours?: number }) => fuel.rentGpu(a)),
);

server.registerTool(
  "fuel_gpu_rental",
  {
    title: "GPU rental status",
    description: "With rental_id: that rental's status, SSH command, Jupyter link and cost so far. Without: your rentals, newest first.",
    inputSchema: { rental_id: z.string().optional() },
  },
  safe(async ({ rental_id }: { rental_id?: string }) => (rental_id ? fuel.gpuRental(rental_id) : fuel.gpuRentals())),
);

server.registerTool(
  "fuel_end_gpu",
  {
    title: "End a GPU rental",
    description: "Ends the rental: deletes the machine and its disk, and stops billing at that second.",
    inputSchema: { rental_id: z.string() },
  },
  safe(async ({ rental_id }: { rental_id: string }) => fuel.endGpu(rental_id)),
);

await server.connect(new StdioServerTransport());
