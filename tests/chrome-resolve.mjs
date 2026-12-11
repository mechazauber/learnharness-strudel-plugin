// Shared Chrome/Chromium resolution for puppeteer-core test probes.
// Mirrors resolveChromeExecutablePath in src/backend.ts.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";

export function resolveChrome() {
	const candidates = [
		process.env.CHROME_PATH,
		...(process.platform === "win32"
			? [
					path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
					path.join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
				]
			: []),
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/Applications/Chromium.app/Contents/MacOS/Chromium",
		"/usr/bin/google-chrome",
		"/usr/bin/google-chrome-stable",
		"/usr/bin/chromium",
		"/usr/bin/chromium-browser",
	].filter(Boolean);
	for (const c of candidates) {
		try { if (existsSync(c)) return c; } catch { /* skip */ }
	}
	// Last resort: puppeteer download cache
	try {
		const cacheDir = path.join(os.homedir(), ".cache", "puppeteer");
		if (existsSync(cacheDir)) {
			for (const sub of ["chrome", "chrome-headless-shell"]) {
				const subDir = path.join(cacheDir, sub);
				if (!existsSync(subDir)) continue;
				for (const entry of readdirSync(subDir)) {
					for (const nested of ["chrome-linux64", "chrome-linux", "chrome-headless-shell-linux64"]) {
						const bin = path.join(subDir, entry, nested, sub === "chrome" ? "chrome" : "chrome-headless-shell");
						if (existsSync(bin)) return bin;
					}
				}
			}
		}
	} catch { /* skip */ }
	return null;
}

export function launchOpts(extraArgs = []) {
	const exec = resolveChrome();
	return {
		headless: true,
		...(exec ? { executablePath: exec } : { channel: "chrome" }),
		args: ["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required", ...extraArgs],
	};
}