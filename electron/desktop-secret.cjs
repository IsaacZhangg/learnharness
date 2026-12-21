"use strict";
/** Main-process half of the desktop API secret handoff; the backend half is
 *  server-secret-loader.cjs, preloaded with --require. */
const CHANNEL = "lh:desktop-secret";
const ACK_TIMEOUT_MS = 10_000;

/** Send the secret once over the child's IPC channel and wait for its
 *  acknowledgement. Rejects (fail closed: no window) on timeout, exit or a
 *  send error. Never logs the secret. */
function deliverDesktopSecret(child, secret, timeoutMs = ACK_TIMEOUT_MS) {
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.removeListener("message", onMessage);
			child.removeListener("exit", onExit);
			if (error) reject(error); else resolve();
		};
		const onMessage = (message) => {
			if (message && message.channel === CHANNEL && message.ok === true) finish();
		};
		const onExit = () => finish(new Error("server exited before it received the desktop API secret"));
		const timer = setTimeout(() => finish(new Error("server did not acknowledge the desktop API secret")), timeoutMs);
		child.on("message", onMessage);
		child.once("exit", onExit);
		try {
			child.send({ channel: CHANNEL, secret }, (error) => { if (error) finish(new Error(`could not send the desktop API secret: ${error.message}`)); });
		} catch (error) {
			finish(new Error(`could not send the desktop API secret: ${error instanceof Error ? error.message : String(error)}`));
		}
	});
}

module.exports = { CHANNEL, deliverDesktopSecret };
