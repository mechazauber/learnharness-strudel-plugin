// Minimal session driver for the strudel lesson. Usage:
//   node drive.mjs <chatId> <jsonInput>
// Sends one turn input to /api/chat and prints the response.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const base = process.env.LH_BASE || "http://localhost:3000";
const chatId = process.argv[2];
const input = JSON.parse(process.argv[3]);
const res = await fetch(`${base}/api/chat`, {
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify({ chatId, input }),
});
console.log(res.status, await res.text());
