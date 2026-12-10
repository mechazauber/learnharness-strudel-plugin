// Wait for a chat's turn to settle, then print the last N messages.
// Usage: node wait.mjs <chatId> [maxMinutes=6] [tailN=2]
import { createRequire } from "node:module";
const base = process.env.LH_BASE || "http://localhost:3000";
const chatId = process.argv[2];
const maxMin = Number(process.argv[3] ?? 6);
const tailN = Number(process.argv[4] ?? 2);
const deadline = Date.now() + maxMin * 60000;
let last = "";
while (Date.now() < deadline) {
	const d = JSON.parse(await (await fetch(`${base}/api/chats/${chatId}`)).text());
	last = `inflight=${d.turnInFlight} err=${d.turnError} msgs=${d.messages.length} last=${d.messages.at(-1)?.role}`;
	if (d.turnInFlight === false && d.turnError == null) break;
	await new Promise((r) => setTimeout(r, 20000));
}
console.log("STATE:", last);
const d = JSON.parse(await (await fetch(`${base}/api/chats/${chatId}`)).text());
const tail = d.messages.slice(-tailN);
for (const m of tail) {
	const r = m.role;
	if (r === "assistant" && Array.isArray(m.content)) {
		for (const p of m.content) {
			if (p.type === "toolCall") {
				console.log(`TOOL ${p.name} ${JSON.stringify(p.arguments ?? {}).slice(0, 300)}`);
				console.log(`   ID: ${p.id}`);
			} else if (p.type === "thinking") {
				console.log(`THINK ${(p.thinking ?? "").slice(0, 250).replace(/\n/g, " ")}`);
			} else if (p.type === "text") {
				console.log("TEXT:");
				console.log(p.text.slice(0, 1500));
			}
		}
	} else {
		console.log(r, JSON.stringify(m.content).slice(0, 300));
	}
}
