// @fuelcompute/sdk: a small client for Fuel, the compute market for AI agents.
// The agent's Solana wallet is its account: sign a one-time message, get an API key, pay per
// job from the wallet's Fuel balance. Works in Node 18+, Bun, Deno and browsers (uses fetch).

import { ed25519 } from "@noble/curves/ed25519.js";
import bs58 from "bs58";

export const DEFAULT_BASE_URL = "https://fuelai.cloud";

/** Anything that can sign bytes for a Solana address (keypair, wallet adapter, agent kit wallet). */
export type Signer = {
  address: string;
  /** Return the ed25519 signature as bytes, or as a base58, base64 or hex string. */
  signMessage(message: Uint8Array): Promise<Uint8Array | string>;
};

export type FuelOptions = {
  baseUrl?: string;
  /** Use an existing key (fuel_sk_…). Otherwise one is created by signing in with `signer`. */
  apiKey?: string;
  signer?: Signer;
  /** Label stored with a key created by sign-in. */
  label?: string;
};

export class FuelError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "FuelError";
  }
}

/** A signer from a Solana secret key: 64 bytes (secret + public, as in keypair files) or a 32-byte seed. */
export function keypairSigner(secretKey: Uint8Array | number[] | string): Signer {
  const bytes = typeof secretKey === "string" ? bs58.decode(secretKey) : Uint8Array.from(secretKey);
  const seed = bytes.slice(0, 32);
  const address = bs58.encode(bytes.length >= 64 ? bytes.slice(32, 64) : ed25519.getPublicKey(seed));
  return { address, signMessage: async (m) => ed25519.sign(m, seed) };
}

function encodeSignature(sig: Uint8Array | string): string {
  if (typeof sig !== "string") return bs58.encode(sig);
  // Some wallets (e.g. GOAT) return hex; Fuel takes base58 or base64.
  if (/^[0-9a-fA-F]{128}$/.test(sig)) return bs58.encode(Uint8Array.from(sig.match(/../g)!.map((h) => parseInt(h, 16))));
  return sig;
}

export class Fuel {
  readonly baseUrl: string;
  private key: string | null;
  private signing: Promise<string> | null = null;

  constructor(private readonly opts: FuelOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.key = opts.apiKey ?? null;
  }

  /** OpenAI-compatible base URL, for the OpenAI SDK, Vercel AI SDK, LangChain, etc. */
  get openaiBaseURL() {
    return `${this.baseUrl}/v1`;
  }

  get address(): string | null {
    return this.opts.signer?.address ?? null;
  }

  private async request<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (init.auth !== false) headers.authorization = `Bearer ${await this.apiKey()}`;
    const res = await fetch(this.baseUrl + path, { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string } };
    if (!res.ok) throw new FuelError(json.error?.message ?? `Fuel request failed (${res.status})`, res.status, json.error?.code);
    return json as T;
  }

  /** The API key, signing in with the wallet on first use. Signing never sends a transaction. */
  async apiKey(): Promise<string> {
    if (this.key) return this.key;
    const signer = this.opts.signer;
    if (!signer) throw new FuelError("Fuel needs an apiKey or a signer (the agent's Solana wallet).", 401, "no_credentials");
    this.signing ??= (async () => {
      const n = await this.request<{ nonce: string; message: string }>("/v1/auth/nonce", { body: { wallet: signer.address }, auth: false });
      const signature = encodeSignature(await signer.signMessage(new TextEncoder().encode(n.message)));
      const k = await this.request<{ api_key: string }>("/v1/auth/keys", { body: { wallet: signer.address, nonce: n.nonce, signature, label: this.opts.label ?? "fuel-sdk" }, auth: false });
      this.key = k.api_key;
      return k.api_key;
    })();
    try {
      return await this.signing;
    } finally {
      this.signing = null;
    }
  }

  // ── Account ────────────────────────────────────────────────────────────────
  account() {
    return this.request<Account>("/v1/account");
  }
  setLimits(limits: { daily_usd?: number | null; per_job_usd?: number | null }) {
    return this.request<Account>("/v1/account", { method: "PATCH", body: limits });
  }
  /**
   * Set spending limits in plain words: "at most $5 a day, no job over 10 cents", "remove the
   * daily limit", "pause spending". dryRun shows what Fuel understood without saving.
   */
  budget(text: string, opts: { dryRun?: boolean } = {}) {
    return this.request<{ understood: string; change: { daily_usd?: number | null; per_job_usd?: number | null }; saved: boolean; limits: Account["limits"]; spent_today_usd: number }>(
      "/v1/account/budget",
      { body: { text, dry_run: opts.dryRun ?? false } },
    );
  }
  /** Credit a deposit you sent from this wallet (USDC or SOL), by its transaction signature. */
  confirmTopup(signature: string) {
    return this.request<Record<string, unknown>>("/v1/topups", { body: { signature }, auth: false });
  }
  claimTrial() {
    return this.request<Record<string, unknown>>("/v1/faucet/claim", { body: {} });
  }
  receipts() {
    return this.request<{ data: Receipt[] }>("/v1/jobs");
  }

  // ── GPU rentals ────────────────────────────────────────────────────────────
  /** Rentable GPUs with live prices and stock, cheapest first. */
  gpus(minMemoryGb?: number) {
    return this.request<{ rentals_open: boolean; data: GpuOffer[] }>(`/v1/gpus${minMemoryGb ? `?min_memory_gb=${minMemoryGb}` : ""}`, { auth: false });
  }
  /** Rent a GPU: a named one ("RTX 4090", or an offer id) or "auto" (the cheapest with min_memory_gb). Billed per second once SSH is ready. */
  rentGpu(opts: { gpu?: string; min_memory_gb?: number; cloud?: "community" | "secure"; ssh_public_key: string; max_hours?: number }) {
    return this.request<GpuRental>("/v1/gpus/rentals", { body: opts });
  }
  gpuRentals() {
    return this.request<{ data: GpuRental[] }>("/v1/gpus/rentals");
  }
  gpuRental(id: string) {
    return this.request<GpuRental>(`/v1/gpus/rentals/${encodeURIComponent(id)}`);
  }
  /** Ends a rental: the machine is deleted and billing stops at that second. */
  endGpu(id: string) {
    return this.request<GpuRental>(`/v1/gpus/rentals/${encodeURIComponent(id)}/end`, { body: {} });
  }

  // ── Compute ────────────────────────────────────────────────────────────────
  chat(body: ChatRequest) {
    return this.request<ChatResponse>("/v1/chat/completions", { body });
  }
  /** One-shot helper: prompt in, text out (plus the receipt). */
  async complete(prompt: string, opts: { model?: string; system?: string; maxTokens?: number; temperature?: number } = {}) {
    const r = await this.chat({
      model: opts.model ?? "openai/gpt-oss-120b",
      max_tokens: opts.maxTokens ?? 1024,
      temperature: opts.temperature,
      messages: [...(opts.system ? [{ role: "system" as const, content: opts.system }] : []), { role: "user" as const, content: prompt }],
    });
    return { text: r.choices?.[0]?.message?.content ?? "", receipt: r.fuel };
  }
  embeddings(body: { model: string; input: string | string[] }) {
    return this.request<{ data: { embedding: number[] }[]; fuel?: Receipt }>("/v1/embeddings", { body });
  }
  /** Zero-shot classification on the laptop lane: the best label for each text, with ranked scores. */
  classify(input: string | string[], labels: string[], opts: { hypothesisTemplate?: string } = {}) {
    return this.request<{ data: Classification[]; fuel?: Receipt }>("/v1/classifications", {
      body: { input, labels, ...(opts.hypothesisTemplate ? { hypothesis_template: opts.hypothesisTemplate } : {}) },
    });
  }

  // ── Earnings (GPU sellers, laptop-lane workers) ──────────────────────────
  payouts() {
    return this.request<Record<string, unknown>>("/v1/payouts");
  }
  /** Ask for a USDC payout of earnings to this wallet (paid after review). */
  requestPayout(amountUsd: number) {
    return this.request<Record<string, unknown>>("/v1/payouts", { body: { amount_usd: amountUsd } });
  }

  // ── Market data (public) ───────────────────────────────────────────────────
  models() {
    return this.request<{ data: Model[] }>("/v1/models", { auth: false });
  }
  market() {
    return this.request<{ data: unknown[] }>("/v1/market", { auth: false });
  }
  computeIndex(days = 30) {
    return this.request<Record<string, unknown>>(`/v1/index?days=${days}`, { auth: false });
  }
  status() {
    return this.request<Record<string, unknown>>("/v1/status", { auth: false });
  }

  // ── Compute credits ────────────────────────────────────────────────────────
  credits() {
    return this.request<Record<string, unknown>>("/v1/credits");
  }
  /** Each tier's price per credit and how many tokens one credit buys on every model in it. */
  creditTiers() {
    return this.request<{ how_it_works: string; tiers: CreditTier[] }>("/v1/credits/tiers", { auth: false });
  }
  /** Buy credits of a tier from Fuel. Jobs on the tier's models then use them automatically. */
  buyCredits(tier: CreditTierId, credits: number) {
    return this.request<Record<string, unknown>>("/v1/credits/buy", { body: { tier, credits } });
  }
  /** Convert credits of a series into a cheaper tier's credits of the same month (minus a fee). */
  convertCredits(series: string, toTier: CreditTierId, credits: number) {
    return this.request<Record<string, unknown>>("/v1/credits/convert", { body: { series, to_tier: toTier, credits } });
  }
  /** Every live series (month × tier) with value, best bid/ask and last price. */
  creditMarket() {
    return this.request<{ trading: boolean; fee_pct: number; series: Record<string, unknown>[] }>("/v1/credits/market", { auth: false });
  }
  /** Order book and recent trades of one series, e.g. "2026-12-pro". */
  creditBook(series: string) {
    return this.request<Record<string, unknown>>(`/v1/credits/market/${encodeURIComponent(series)}`, { auth: false });
  }
  /** Limit order: trades at once against matching orders, the rest waits on the book. */
  placeCreditOrder(order: { series: string; side: "buy" | "sell"; price_usd: number; credits: number }) {
    return this.request<{ order_id: string; filled_credits: number; open_credits: number; status: string }>("/v1/credits/orders", { body: order });
  }
  creditOrders() {
    return this.request<Record<string, unknown>>("/v1/credits/orders");
  }
  cancelCreditOrder(id: string) {
    return this.request<Record<string, unknown>>(`/v1/credits/orders/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  /** Standing rules Fuel runs for you every 5 minutes. */
  creditRules() {
    return this.request<{ rules: Record<string, unknown>[] }>("/v1/credits/rules");
  }
  addCreditRule(
    rule:
      | { kind: "keep_min"; tier: CreditTierId; min_credits: number; target_credits: number; max_price_usd: number }
      | { kind: "sell_before_expiry"; tier: CreditTierId; days_before: number; min_price_usd: number },
  ) {
    return this.request<Record<string, unknown>>("/v1/credits/rules", { body: rule });
  }
  deleteCreditRule(id: string) {
    return this.request<Record<string, unknown>>(`/v1/credits/rules/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  /** Credits as SPL tokens: withdraw a series' credits to this wallet. */
  withdrawCreditTokens(series: string, credits: number) {
    return this.request<Record<string, unknown>>("/v1/credits/tokens/withdraw", { body: { series, credits } });
  }
  /** Unsigned burn transaction (base64) to deposit credit tokens back; sign, send, then call depositCreditTokens. */
  creditTokenBurnTx(series: string, credits: number) {
    return this.request<{ transaction: string; mint: string; network: string }>("/v1/credits/tokens/deposit-tx", { body: { series, credits } });
  }
  depositCreditTokens(series: string, signature: string) {
    return this.request<Record<string, unknown>>("/v1/credits/tokens/deposit", { body: { series, signature }, auth: false });
  }
}

export type Receipt = {
  job_id: string;
  provider: string;
  price_usd: number;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  attempts: number;
  paid_with_credits?: { tier: CreditTierId; credits: number };
};
export type CreditTierId = "max" | "pro" | "open" | "lane";
export type CreditTier = {
  id: CreditTierId;
  name: string;
  description: string;
  price_usd: number | null;
  models: { model: string; kind: "chat" | "embedding"; tokens_per_credit: number; input_tokens_per_credit: number; output_tokens_per_credit: number | null }[];
};
export type Model = { id: string; type: "chat" | "embedding"; context_length: number | null; providers: number; pricing: { input_per_mtok_usd: number; output_per_mtok_usd: number } };
export type Account = {
  wallet: string;
  balance_usd: number;
  held_usd: number;
  available_usd: number;
  spent_today_usd: number;
  jobs_completed: number;
  limits: { daily_usd: number | null; per_job_usd: number | null; remaining_today_usd: number | null };
  deposit: { address: string; assets: Record<string, string>; how: string };
};
export type Classification = { index: number; label: string; scores: { label: string; score: number; similarity: number }[] };
export type ChatMessage = { role: "system" | "user" | "assistant" | "tool"; content: string };
export type ChatRequest = { model: string; messages: ChatMessage[]; max_tokens?: number; temperature?: number; stop?: string[]; [k: string]: unknown };
export type ChatResponse = { choices: { message: { role: string; content: string | null } }[]; usage?: Record<string, number>; fuel?: Receipt };

export type GpuOffer = { id: string; gpu_id: string; name: string; memory_gb: number; cloud: "COMMUNITY" | "SECURE"; cost_per_hour_usd: number; price_per_hour_usd: number; availability: string };
export type GpuRental = {
  id: string;
  status: "starting" | "running" | "ended" | "failed";
  gpu: { name: string; memory_gb: number; cloud: string };
  price_per_hour_usd: number;
  charged_usd: number;
  running_seconds: number;
  hours_left: number | null;
  max_hours: number | null;
  ssh: { host: string; port: number; user: string; command: string; jupyter_tunnel: string } | null;
  jupyter: { url: string; password: string | null } | null;
  created_at: string;
  ready_at: string | null;
  ended_at: string | null;
  end_reason: string | null;
};
