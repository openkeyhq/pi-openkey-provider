// OpenKey provider for pi: one OpenKey key, every model the key can reach, on pi's own OpenAI streaming.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const BASE_URL = "https://api.openkey.ai/v1";
// The whole catalog is under 1 MB; a far larger answer is not a model list, so it is not read into memory.
const MAX_CATALOG_BYTES = 8 << 20;
// A row with no output limit gets one every chat model can return, so a request never asks for more.
const FALLBACK_MAX_TOKENS = 4096;
// Startup waits for this factory, so the first catalog read is capped like pi's own (4 s).
const STARTUP_TIMEOUT_MS = 4_000;

type Row = Record<string, any>;

export interface PiChatModel {
	id: string;
	name: string;
	reasoning: boolean;
	input: ("text" | "image")[];
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	contextWindow: number;
	maxTokens: number;
}

const positive = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : undefined);
// OpenKey prices are micro-USD per million tokens; pi wants USD per million tokens.
const usdPerMillion = (v: unknown): number => (typeof v === "number" && v > 0 ? v / 1_000_000 : 0);

// Every pi turn carries tool definitions, so speech, embedding, image and no-tool rows would only fail.
// pi needs a context window, so a row without one is left out.
function servesAgentTurns(row: Row): boolean {
	const outputs = row.output_modalities;
	if (Array.isArray(outputs) && !outputs.includes("text")) return false;
	return row.capabilities?.tools !== false && positive(row.context_window) !== undefined;
}

export function toPiModel(row: Row): PiChatModel {
	const caps = row.capabilities ?? {};
	const price = row.pricing ?? {};
	const contextWindow = positive(row.context_window) as number;
	const vision = caps.vision === true || (Array.isArray(row.input_modalities) && row.input_modalities.includes("image"));
	return {
		id: row.id,
		name: typeof row.name === "string" && row.name ? row.name : row.id,
		reasoning: caps.reasoning === true,
		input: vision ? ["text", "image"] : ["text"],
		cost: {
			input: usdPerMillion(price.prompt_micro_per_mtok),
			output: usdPerMillion(price.completion_micro_per_mtok),
			cacheRead: usdPerMillion(price.cached_micro_per_mtok),
			cacheWrite: usdPerMillion(price.cache_write_micro_per_mtok),
		},
		contextWindow,
		maxTokens: Math.min(positive(row.max_output) ?? FALLBACK_MAX_TOKENS, contextWindow),
	};
}

async function readCapped(res: Response): Promise<string> {
	if (!res.body) return "";
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of res.body) {
		size += chunk.byteLength;
		if (size > MAX_CATALOG_BYTES) throw new Error(`OpenKey models: response is over ${MAX_CATALOG_BYTES} bytes`);
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

export async function fetchModels(baseUrl: string, apiKey: string | undefined, signal?: AbortSignal): Promise<PiChatModel[]> {
	const headers: Record<string, string> = { Accept: "application/json" };
	if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
	const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, { headers, signal });
	if (!res.ok) throw new Error(`OpenKey models: HTTP ${res.status}`);
	const rows = JSON.parse(await readCapped(res))?.data;
	if (!Array.isArray(rows)) throw new Error("OpenKey models: no data list in the response");
	return rows.filter((r) => r && typeof r.id === "string" && servesAgentTurns(r)).map(toPiModel);
}

// pi refreshes catalogs with the network off for --list-models and --print, so the list is read here,
// where startup waits, and refreshModels keeps it current once pi allows the network.
export default async function (pi: ExtensionAPI) {
	// Not OPENKEY_BASE_URL: OpenKey's SDKs read that as the API root, and this needs the /v1 form.
	const baseUrl = process.env.OPENKEY_PI_BASE_URL || BASE_URL;
	let last: PiChatModel[] = [];
	if (process.env.OPENKEY_API_KEY) {
		try {
			last = await fetchModels(baseUrl, process.env.OPENKEY_API_KEY, AbortSignal.timeout(STARTUP_TIMEOUT_MS));
		} catch (err) {
			console.warn(`OpenKey: the model list is unavailable (${(err as Error).message}); /model retries it`);
		}
	}
	pi.registerProvider("openkey", {
		name: "OpenKey",
		baseUrl,
		apiKey: "$OPENKEY_API_KEY",
		api: "openai-completions",
		models: last,
		refreshModels: async (context) => {
			if (!context.allowNetwork || context.signal.aborted) return last;
			// An environment key does not reach context.credential; a key saved with /login does.
			const key = context.credential?.type === "api_key" ? context.credential.key : undefined;
			last = await fetchModels(baseUrl, key ?? process.env.OPENKEY_API_KEY, context.signal);
			return last;
		},
	});
}
