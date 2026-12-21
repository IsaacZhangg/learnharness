/**
 * Desktop-mode handoff smoke: start the standalone server the way the
 * Electron shell does (LH_DESKTOP_SERVER=1, the secret loader preloaded,
 * an IPC channel, no secret in the environment) and prove that the API
 * refuses every request before the secret arrives, serves the trusted
 * header after it, still refuses a foreign Host, and that the secret never
 * appears in the process's exec-time environment (Linux).
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "..");
const LOADER = path.join(ROOT, "electron", "server-secret-loader.cjs");
const { deliverDesktopSecret } = require("../electron/desktop-secret.cjs");
const HEADER = "x-learnharness-desktop";

function request(port, route, headers = {}) {
	return new Promise((resolve) => {
		const req = http.get({ host: "127.0.0.1", port, path: route, headers }, (res) => {
			res.resume();
			resolve(res.statusCode ?? 0);
		});
		req.on("error", () => resolve(0));
		req.setTimeout(5000, () => { req.destroy(); resolve(0); });
	});
}

export async function verifyDesktopSecretHandoff({ standalone, runtime, electron, port, env }) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-smoke-desktop-"));
	fs.writeFileSync(path.join(home, "auth.json"), "{}\n", "utf-8");
	const secret = randomBytes(32).toString("hex");
	const child = spawn(runtime, ["--require", LOADER, path.join(standalone, "server.js")], {
		cwd: standalone,
		env: {
			...env,
			...(electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
			NODE_ENV: "production",
			PORT: String(port),
			HOSTNAME: "127.0.0.1",
			LH_DATA_DIR: path.join(home, "data"),
			LH_AUTH_FILE: path.join(home, "auth.json"),
			LH_DESKTOP_SERVER: "1",
			LH_DESKTOP_API_SECRET: undefined,
		},
		stdio: ["ignore", "ignore", "ignore", "ipc"],
	});
	let exited = false;
	child.on("exit", () => { exited = true; });
	try {
		const deadline = Date.now() + 30_000;
		while ((await request(port, "/")) !== 200) {
			if (exited) throw new Error("desktop-mode server exited before answering");
			if (Date.now() > deadline) throw new Error("desktop-mode server never answered 200 on /");
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
		const trusted = { [HEADER]: secret };
		let status = await request(port, "/api/settings", trusted);
		if (status !== 403) throw new Error(`desktop GET /api/settings before the secret → ${status} (expected 403)`);
		console.log("[smoke-server] desktop: before the secret → 403");
		await deliverDesktopSecret(child, secret);
		status = await request(port, "/api/settings", trusted);
		if (status !== 200) throw new Error(`desktop GET /api/settings with the secret → ${status} (expected 200)`);
		console.log("[smoke-server] desktop: trusted header after the secret → 200");
		status = await request(port, "/api/settings", { ...trusted, host: `rebind.attacker.example:${port}` });
		if (status !== 403) throw new Error(`desktop GET /api/settings with a foreign Host → ${status} (expected 403)`);
		console.log("[smoke-server] desktop: foreign Host with the secret → 403");
		if (process.platform === "linux") {
			const environ = fs.readFileSync(`/proc/${child.pid}/environ`, "utf8");
			if (environ.includes(secret) || environ.includes("LH_DESKTOP_API_SECRET")) throw new Error("the desktop secret is visible in the server's exec-time environment");
			console.log("[smoke-server] desktop: secret absent from /proc/<pid>/environ");
		}
	} finally {
		if (!exited) {
			const gone = new Promise((resolve) => child.once("exit", resolve));
			child.kill("SIGTERM");
			const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 3000);
			await gone;
			clearTimeout(timer);
		}
		fs.rmSync(home, { recursive: true, force: true });
	}
}
