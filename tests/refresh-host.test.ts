import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import type { FetchLike } from "../src/client.ts";
import { createOllamaProviderExtension } from "../src/extension.ts";
import type { ConfigFileSystem } from "../src/config.ts";

function fakeFs(contents: string): ConfigFileSystem {
	const bytes = new TextEncoder().encode(contents);
	const entry = (kind: "file" | "directory", mode: number) => ({ kind, uid: 501, mode, size: kind === "file" ? bytes.length : 0, dev: 1, ino: kind === "file" ? 2 : 1 });
	return {
		platform: "darwin",
		currentUid: () => 501,
		realpath: async (path) => path,
		lstat: async (path) => entry(path.endsWith("config.json") ? "file" : "directory", path.endsWith("config.json") ? 0o100600 : path.endsWith("ollama-provider") ? 0o40700 : 0o40755),
		openNoFollow: async () => ({
			stat: async () => entry("file", 0o100600),
			read: async (limit) => bytes.subarray(0, limit),
			close: async () => undefined,
		}),
	};
}

test("the installed host refresh path picks up a tag and cancels a hung catalog", async () => {
	const tags: string[] = [];
	let hold: Promise<void> | undefined;
	const chatBodies: string[] = [];
	const fetch: FetchLike = async (url, init) => {
		if (url.endsWith("/api/tags")) {
			if (hold) await hold;
			if (init.signal.aborted) throw new DOMException("The operation was aborted", "AbortError");
			return new Response(JSON.stringify({ models: tags.map((name) => ({ name })) }));
		}
		if (url.endsWith("/api/chat")) {
			chatBodies.push(init.body ?? "");
			return new Response(`${JSON.stringify({ model: "added:latest", message: { role: "assistant", content: "ok" }, done: true, done_reason: "stop" })}\n`);
		}
		const model = JSON.parse(init.body ?? "{}").model;
		return new Response(JSON.stringify({
			capabilities: ["completion", "tools", "vision"],
			model_info: { "general.context_length": 8192 },
			model,
		}));
	};
	const contents = JSON.stringify({ schemaVersion: 1, baseUrl: "http://127.0.0.1:9", models: {} });
	const dir = mkdtempSync(join(tmpdir(), "ollama-refresh-"));
	writeFileSync(join(dir, "models.json"), "{}\n");
	const { ModelRuntime } = await import(pathToFileURL(join(import.meta.dirname, "../node_modules/@earendil-works/pi-coding-agent/dist/core/model-runtime.js")).href);
	const runtime = await ModelRuntime.create({
		authPath: join(dir, "auth.json"),
		modelsPath: join(dir, "models.json"),
		modelsStorePath: join(dir, "models-store.json"),
		allowModelNetwork: true,
		refreshOnCreate: false,
	});
	const pi = {
		registerProvider(name: string, config: unknown) { runtime.registerProvider(name, config); },
		on() {},
	};
	await createOllamaProviderExtension({
		configDirName: ".pi",
		createEventStream: () => ({ push() {}, end() {} }),
		projectRoot: "/p",
		fetch,
		fileSystem: fakeFs(contents),
	})(pi);
	assert.deepEqual(runtime.getModels("ollama").map((model: { id: string }) => model.id), []);

	const controller = new AbortController();
	let releaseHold = () => {};
	hold = new Promise<void>((resolve) => { releaseHold = resolve; });
	const hung = runtime.refresh({ allowNetwork: true, providers: ["ollama"], signal: controller.signal });
	await new Promise((resolve) => setTimeout(resolve, 20));
	controller.abort();
	releaseHold();
	const cancelled = await hung;
	assert.equal(cancelled.aborted, true);
	assert.deepEqual(runtime.getModels("ollama").map((model: { id: string }) => model.id), []);

	hold = undefined;
	tags.push("added:latest");
	const refreshed = await runtime.refresh({ allowNetwork: true, providers: ["ollama"] });
	assert.equal(refreshed.aborted, false);
	const found = runtime.getModels("ollama").find((model: { id: string }) => model.id === "added:latest");
	assert.equal(found?.input.includes("image"), true);
	const registered = runtime.getRegisteredProviderConfig("ollama");
	const stream = registered.streamSimple({ id: "added:latest", provider: "ollama" }, {
		messages: [{ role: "user", content: [{ type: "text", text: "see" }, { type: "image", data: "QUJD", mimeType: "image/png" }], timestamp: 1 }],
	}, { onPayload: () => undefined });
	await new Promise((resolve) => setTimeout(resolve, 20));
	stream.end?.();
	assert.equal(JSON.parse(chatBodies.at(-1) ?? "{}").messages?.[0]?.images?.[0], "QUJD");
});
