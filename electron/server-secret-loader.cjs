"use strict";
/**
 * Preloaded into the packaged backend (every platform) before Next starts.
 *
 * The desktop API secret used to ride in the server's spawn environment,
 * where the process's own exec-time environment (/proc/<pid>/environ on
 * Linux, and similar views elsewhere) exposes it for the process lifetime.
 * Instead the main process sends it once over the existing Node IPC
 * channel; runtime changes to process.env are not reflected there.
 *
 * Accepts exactly one well-formed secret, never replaces one already set,
 * and acknowledges so the main process can wait before loading any window.
 * Until then every desktop API request is refused (desktop-access.ts).
 */
const CHANNEL = "lh:desktop-secret";
const SECRET = /^[0-9a-f]{64}$/;

if (process.env.LH_DESKTOP_SERVER === "1" && typeof process.send === "function") {
	const receive = (message) => {
		if (!message || typeof message !== "object" || message.channel !== CHANNEL) return;
		if (process.env.LH_DESKTOP_API_SECRET || typeof message.secret !== "string" || !SECRET.test(message.secret)) return;
		process.removeListener("message", receive);
		process.env.LH_DESKTOP_API_SECRET = message.secret;
		process.send({ channel: CHANNEL, ok: true }, () => {});
	};
	process.on("message", receive);
}
