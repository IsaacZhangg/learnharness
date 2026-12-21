/**
 * The desktop API secret reaches the packaged backend over Node IPC after
 * spawn, never in its exec-time environment. Real child processes, the real
 * preload and the real main-process handoff helper; no Electron.
 */
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { CHANNEL, deliverDesktopSecret } = require("../electron/desktop-secret.cjs") as {
	CHANNEL: string;
	deliverDesktopSecret: (child: ChildProcess, secret: string, timeoutMs?: number) => Promise<void>;
};
const loader = fileURLToPath(new URL("../electron/server-secret-loader.cjs", import.meta.url));
const directory = mkdtempSync(path.join(tmpdir(), "lh-secret-loader-"));
after(() => rmSync(directory, { recursive: true, force: true }));

// Stands in for server.js: reports what it can see when asked.
const server = path.join(directory, "server.cjs");
writeFileSync(server, `
process.on("message", (message) => {
	if (message?.channel !== "probe") return;
	const environ = process.platform === "linux" ? require("node:fs").readFileSync("/proc/self/environ", "utf8") : null;
	process.send({ channel: "probe", secret: process.env.LH_DESKTOP_API_SECRET ?? null, environ });
});
`);

const secret = "0123456789abcdef".repeat(4);
const children: ChildProcess[] = [];
after(() => { for (const child of children) child.kill("SIGKILL"); });

function start(env: Record<string, string> = { LH_DESKTOP_SERVER: "1" }, preload = true): ChildProcess {
	const child = fork(server, [], { execArgv: preload ? ["--require", loader] : [], env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", ...env }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
	children.push(child);
	return child;
}

function probe(child: ChildProcess): Promise<{ secret: string | null; environ: string | null }> {
	return new Promise((resolve) => {
		const listener = (message: { channel?: string; secret: string | null; environ: string | null }) => {
			if (message?.channel !== "probe") return;
			child.removeListener("message", listener);
			resolve(message);
		};
		child.on("message", listener);
		child.send({ channel: "probe" });
	});
}

function acks(child: ChildProcess): unknown[] {
	const seen: unknown[] = [];
	child.on("message", (message: { channel?: string }) => { if (message?.channel === CHANNEL) seen.push(message); });
	return seen;
}

describe("desktop secret handoff", () => {
	it("delivers the secret to process.env without exposing it in the exec-time environment", async () => {
		const child = start();
		await deliverDesktopSecret(child, secret);
		const seen = await probe(child);
		assert.equal(seen.secret, secret);
		if (process.platform === "linux") {
			assert.ok(seen.environ?.includes("LH_DESKTOP_SERVER=1"), "the probe reads the real exec-time environment");
			assert.ok(!seen.environ?.includes(secret), "/proc/self/environ never contains the secret");
			assert.ok(!seen.environ?.includes("LH_DESKTOP_API_SECRET"));
		}
	});

	it("ignores malformed secrets and foreign channels, and accepts only the first secret", async () => {
		const child = start();
		const seen = acks(child);
		for (const message of <Array<object | string>>[
			{ channel: CHANNEL, secret: "short" },
			{ channel: CHANNEL, secret: secret.toUpperCase() },
			{ channel: CHANNEL, secret: `${secret}0` },
			{ channel: CHANNEL, secret: 42 },
			{ channel: "lh:chatgpt", secret },
			"not an object",
		]) child.send(message);
		assert.equal((await probe(child)).secret, null);
		assert.deepEqual(seen, []);
		await deliverDesktopSecret(child, secret);
		child.send({ channel: CHANNEL, secret: "f".repeat(64) });
		assert.equal((await probe(child)).secret, secret, "a second secret never replaces the first");
		assert.equal(seen.length, 1, "only the first delivery is acknowledged");
	});

	it("does nothing outside the desktop backend", async () => {
		const child = start({});
		child.send({ channel: CHANNEL, secret });
		assert.equal((await probe(child)).secret, null);
	});

	it("fails closed when the backend never acknowledges or exits first", async () => {
		const silent = start({ LH_DESKTOP_SERVER: "1" }, false);
		await assert.rejects(deliverDesktopSecret(silent, secret, 300), /did not acknowledge/);
		const exiting = start();
		exiting.kill("SIGKILL");
		await assert.rejects(deliverDesktopSecret(exiting, secret, 5000), /exited before|could not send/);
	});
});
