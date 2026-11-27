// Runtime smoke test for every integration package against a Fuel server.
//   FUEL_BASE_URL=http://localhost:3000 FUEL_TEST_KEYPAIR=/path/keypair.json node integrations/test/smoke.mjs
// Uses a funded TEST wallet. Never calls the top-up tools (they move real funds).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.FUEL_BASE_URL ?? "http://localhost:3000";
const KEYFILE = process.env.FUEL_TEST_KEYPAIR;
const secret = Uint8Array.from(JSON.parse(readFileSync(KEYFILE, "utf8")));
let failures = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + String(extra).slice(0, 110) : ""}`);
  if (!ok) failures++;
};
const pkg = (p) => import(join(root, p, "dist/index.js"));
const req = (p) => createRequire(join(root, p, "package.json"));

// ── SDK ──────────────────────────────────────────────────────────────────────
const { Fuel, keypairSigner } = await pkg("sdk");
const fuel = new Fuel({ baseUrl: BASE, signer: keypairSigner(secret) });
const acct = await fuel.account();
check("SDK: signs in with the wallet and reads the balance", acct.available_usd > 0, `$${acct.available_usd}`);
const c = await fuel.complete("Reply with the word ok.", { maxTokens: 300 });
check("SDK: runs a job with a receipt", c.text.length > 0 && c.receipt?.price_usd > 0, c.text);

// ── ElizaOS ──────────────────────────────────────────────────────────────────
const { fuelPlugin } = await pkg("elizaos");
const bs58m = await import(req("sdk").resolve("bs58")); const bs58 = bs58m.default?.encode ? bs58m.default : bs58m.default?.default ?? bs58m;
const settings = { FUEL_BASE_URL: BASE, FUEL_PRIVATE_KEY: bs58.encode(secret) };
const runtime = { getSetting: (k) => settings[k] ?? null, character: { name: "test-agent" } };
await fuelPlugin.init({}, runtime);
const large = await fuelPlugin.models.TEXT_LARGE(runtime, { prompt: "Reply with the word ok.", maxTokens: 300 });
check("ElizaOS: TEXT_LARGE runs on Fuel", typeof large === "string" && large.length > 0, large);
const small = await fuelPlugin.models.TEXT_SMALL(runtime, { system: "Be brief.", messages: [{ role: "user", content: [{ type: "text", text: "Say hi." }] }] });
check("ElizaOS: TEXT_SMALL with structured messages", typeof small === "string" && small.length > 0, small);
let said = "";
const bal = await fuelPlugin.actions.find((a) => a.name === "FUEL_BALANCE").handler(runtime, { content: { text: "balance?" } }, undefined, undefined, async (r) => ((said = r.text), []));
check("ElizaOS: FUEL_BALANCE action reports balance + deposit address", bal.success && /Compute balance/.test(said) && /send USDC or SOL/.test(said), said.split("\n")[0]);
const prov = await fuelPlugin.providers[0].get(runtime, {}, {});
check("ElizaOS: FUEL_ACCOUNT provider adds balance to context", /Fuel compute balance/.test(prov.text), prov.text);

// ── GOAT ─────────────────────────────────────────────────────────────────────
{
  const { fuel: goatFuel } = await pkg("goat");
  const gReq = req("goat");
  const { Keypair, Connection } = gReq("@solana/web3.js");
  const { SolanaKeypairWalletClient } = gReq("@goat-sdk/wallet-solana");
  const wallet = new SolanaKeypairWalletClient({ keypair: Keypair.fromSecretKey(secret), connection: new Connection("https://api.mainnet-beta.solana.com") });
  const plugin = goatFuel({ baseUrl: BASE });
  check("GOAT: plugin supports Solana only", plugin.supportsChain({ type: "solana" }) && !plugin.supportsChain({ type: "evm" }));
  const tools = Object.fromEntries((await plugin.getTools(wallet)).map((t) => [t.name, t]));
  check("GOAT: exposes 4 tools", ["fuel_get_balance", "fuel_get_prices", "fuel_run_completion", "fuel_top_up"].every((n) => tools[n]));
  const gb = await tools.fuel_get_balance.execute({});
  check("GOAT: balance via wallet sign-in (hex signature converted)", gb.available_usd > 0, JSON.stringify(gb));
  const gp = await tools.fuel_get_prices.execute({ limit: 3 });
  check("GOAT: prices", gp.length === 3, gp[0]?.model);
  const gr = await tools.fuel_run_completion.execute({ prompt: "Reply with the word ok.", max_tokens: 300 });
  check("GOAT: completion with receipt", gr.text.length > 0 && gr.receipt?.price_usd > 0, gr.text);
}

// ── Solana Agent Kit ─────────────────────────────────────────────────────────
{
  const { FuelPlugin } = await pkg("solana-agent-kit");
  const sReq = req("solana-agent-kit");
  const { Keypair } = sReq("@solana/web3.js");
  const sak = await import(sReq.resolve("solana-agent-kit"));
  const { SolanaAgentKit, KeypairWallet } = sak.default?.SolanaAgentKit ? sak.default : sak;
  const agent = new SolanaAgentKit(new KeypairWallet(Keypair.fromSecretKey(secret), "https://api.mainnet-beta.solana.com"), "https://api.mainnet-beta.solana.com", { FUEL_BASE_URL: BASE }).use(FuelPlugin);
  const sb = await agent.methods.fuelBalance(agent);
  check("Solana Agent Kit: balance method", sb.available_usd > 0, JSON.stringify(sb));
  const act = agent.actions.find((a) => a.name === "FUEL_COMPLETE");
  const sr = await act.handler(agent, { prompt: "Reply with the word ok.", max_tokens: 300 });
  check("Solana Agent Kit: FUEL_COMPLETE action", sr.status === "success" && sr.text.length > 0, sr.text);
}

// ── MCP ──────────────────────────────────────────────────────────────────────
{
  const mReq = req("mcp");
  const { Client } = await import(mReq.resolve("@modelcontextprotocol/sdk/client/index.js"));
  const { StdioClientTransport } = await import(mReq.resolve("@modelcontextprotocol/sdk/client/stdio.js"));
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, "mcp/dist/index.js")], env: { ...process.env, FUEL_BASE_URL: BASE, FUEL_KEYPAIR: KEYFILE } });
  const client = new Client({ name: "smoke", version: "0.0.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  check("MCP: lists 6 tools", tools.length === 6, tools.map((t) => t.name).join(","));
  const mb = await client.callTool({ name: "fuel_balance", arguments: {} });
  check("MCP: fuel_balance", !mb.isError && /available_usd/.test(mb.content[0].text));
  const mc = await client.callTool({ name: "fuel_complete", arguments: { prompt: "Reply with the word ok.", max_tokens: 300 } });
  check("MCP: fuel_complete", !mc.isError && /receipt/.test(mc.content[0].text), mc.content[0].text.replace(/\s+/g, " "));
  const mm = await client.callTool({ name: "fuel_market", arguments: {} });
  check("MCP: fuel_market (index + status)", !mm.isError && /index/.test(mm.content[0].text));
  await client.close();
}

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
