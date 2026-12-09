// Offline tests: a loopback server stands in for OpenKey's /v1/models.
// Run: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";

import register, { fetchModels, toPiModel } from "../extensions/openkey.ts";

const ROWS = [
	{
		id: "openai/gpt-5-mini", name: "GPT-5 Mini", output_modalities: ["text"], input_modalities: ["text", "image"],
		context_window: 400000, max_output: 128000,
		capabilities: { tools: true, vision: true, reasoning: true },
		pricing: { prompt_micro_per_mtok: 250000, completion_micro_per_mtok: 2000000, cached_micro_per_mtok: 25000, cache_write_micro_per_mtok: 0 },
	},
	{ id: "meta/no-output-limit", output_modalities: ["text"], context_window: 2000, max_output: 0, capabilities: { tools: true } },
	{ id: "acme/no-context", output_modalities: ["text"], capabilities: { tools: true } },
	{ id: "perplexity/sonar", output_modalities: ["text"], context_window: 128000, max_output: 8000, capabilities: { tools: false } },
	{ id: "google/gemini-2.5-flash-preview-tts", output_modalities: ["audio"], context_window: 8000, max_output: 16000, capabilities: { tools: false } },
	{ id: "openai/text-embedding-3-small", output_modalities: ["embedding"], context_window: 8000, max_output: 0, capabilities: { tools: false } },
];

function serve(status: number, body: unknown, seen: string[]): Promise<{ server: Server; url: string }> {
	return new Promise((resolve) => {
		const server = createServer((req, res) => {
			seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ""}`);
			res.writeHead(status, { "content-type": "application/json" });
			res.end(typeof body === "string" ? body : JSON.stringify(body));
		});
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as { port: number };
			resolve({ server, url: `http://127.0.0.1:${port}/v1` });
		});
	});
}

test("the list holds the text models that take tools and have a context window", async (t) => {
	const seen: string[] = [];
	const { server, url } = await serve(200, { object: "list", data: ROWS }, seen);
	t.after(() => server.close());
	const models = await fetchModels(url, "sk-ok-test");
	assert.deepEqual(models.map((m) => m.id), ["openai/gpt-5-mini", "meta/no-output-limit"]);
	assert.deepEqual(seen, ["GET /v1/models Bearer sk-ok-test"]);
});

test("a row maps to pi's model shape, with prices in USD per million tokens", () => {
	assert.deepEqual(toPiModel(ROWS[0]), {
		id: "openai/gpt-5-mini", name: "GPT-5 Mini", reasoning: true, input: ["text", "image"],
		cost: { input: 0.25, output: 2, cacheRead: 0.025, cacheWrite: 0 },
		contextWindow: 400000, maxTokens: 128000,
	});
});

test("a row without an output limit gets a conservative one inside its context window", () => {
	const m = toPiModel(ROWS[1]);
	assert.equal(m.name, "meta/no-output-limit");
	assert.equal(m.maxTokens, 2000);
	assert.deepEqual(m.input, ["text"]);
});

test("a failed or malformed catalog is an error, not an empty list", async (t) => {
	for (const [status, body] of [[401, { error: { message: "bad key" } }], [200, "not json"], [200, { data: "x" }]] as const) {
		const { server, url } = await serve(status, body, []);
		t.after(() => server.close());
		await assert.rejects(fetchModels(url, "sk-ok-test"));
	}
});

// Runs the extension factory with only the given environment and returns what it registered.
async function registerWith(env: Record<string, string>): Promise<[string, Record<string, any>]> {
	const saved = { ...process.env };
	for (const k of ["OPENKEY_API_KEY", "OPENKEY_PI_BASE_URL", "OPENKEY_BASE_URL"]) delete process.env[k];
	Object.assign(process.env, env);
	const calls: Array<[string, Record<string, any>]> = [];
	try {
		await register({ registerProvider: (name: string, config: Record<string, any>) => calls.push([name, config]) } as never);
	} finally {
		process.env = saved;
	}
	assert.equal(calls.length, 1);
	return calls[0];
}

test("OpenKey registers on the OpenAI wire, and OPENKEY_BASE_URL is not read", async () => {
	const [name, config] = await registerWith({ OPENKEY_BASE_URL: "http://127.0.0.1:9/sdk-root" });
	assert.equal(name, "openkey");
	assert.equal(config.baseUrl, "https://api.openkey.ai/v1");
	assert.equal(config.apiKey, "$OPENKEY_API_KEY");
	assert.equal(config.api, "openai-completions");
	assert.deepEqual(config.models, [], "no key: nothing is fetched");
});

test("with a key, startup registers the models it read, at OPENKEY_PI_BASE_URL", async (t) => {
	const seen: string[] = [];
	const { server, url } = await serve(200, { data: ROWS }, seen);
	t.after(() => server.close());
	const [, config] = await registerWith({ OPENKEY_API_KEY: "sk-ok-test", OPENKEY_PI_BASE_URL: url });
	assert.equal(config.baseUrl, url);
	assert.deepEqual(config.models.map((m: { id: string }) => m.id), ["openai/gpt-5-mini", "meta/no-output-limit"]);
	assert.deepEqual(seen, ["GET /v1/models Bearer sk-ok-test"]);
});

test("a startup catalog failure registers OpenKey with no models instead of stopping pi", async (t) => {
	const { server, url } = await serve(503, { error: { message: "down" } }, []);
	t.after(() => server.close());
	const [, config] = await registerWith({ OPENKEY_API_KEY: "sk-ok-test", OPENKEY_PI_BASE_URL: url });
	assert.deepEqual(config.models, []);
});

test("an offline refresh keeps the last list and sends nothing", async (t) => {
	const seen: string[] = [];
	const { server, url } = await serve(200, { data: ROWS }, seen);
	t.after(() => server.close());
	const [, config] = await registerWith({ OPENKEY_API_KEY: "sk-ok-test", OPENKEY_PI_BASE_URL: url });
	const signal = new AbortController().signal;
	const online = await config.refreshModels({ allowNetwork: true, signal, credential: { type: "api_key", key: "sk-ok-login" } });
	const offline = await config.refreshModels({ allowNetwork: false, signal });
	assert.equal(online.length, 2);
	assert.deepEqual(offline, online);
	assert.deepEqual(seen, ["GET /v1/models Bearer sk-ok-test", "GET /v1/models Bearer sk-ok-login"]);
});
