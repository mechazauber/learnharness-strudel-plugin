import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");
try {
  if (fs.lstatSync(output).isSymbolicLink()) throw new Error("Refusing to build into a symlinked dist directory.");
  try { fs.lstatSync(path.join(output, "data")); throw new Error("Refusing to build over misplaced dist/data; preserve it outside dist first."); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
} catch (error) { if (error.code !== "ENOENT") throw error; }
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const common = { absWorkingDir: root, bundle: true, target: "es2022", minify: true, legalComments: "eof", metafile: true };

const browser = await build({
  ...common, entryPoints: ["src/main.ts"], outfile: path.join(output, "main.js"),
  format: "esm", platform: "browser",
});
const backend = await build({
  ...common, entryPoints: ["src/backend.ts"], outfile: path.join(output, "backend.cjs"),
  format: "cjs", platform: "node",
  // Bundle the heavy native-optional deps (puppeteer + its deps) so dist/ is
  // self-contained: the plugin's dist/ has no node_modules to resolve a runtime
  // require against. Chromium itself is NOT bundled (it is the platform binary
  // Puppeteer downloads into ~/.cache/puppeteer); puppeteer resolves it at runtime.
  bundle: true,
});
// A self-contained BROWSER bundle of @strudel/web for the backend's Puppeteer
// playback page. web.mjs is only a re-export of @strudel/core (bare specifiers
// the browser cannot resolve), so we bundle it like the frontend does and inline
// the result into the headless page — no network, no bare-specifier failures.
await build({
  ...common, entryPoints: ["node_modules/@strudel/web/web.mjs"], outfile: path.join(output, "strudel-web.mjs"),
  format: "esm", platform: "browser",
});
// The offline synthesized bank (src/bank.ts). A tiny standalone ESM file with
// no imports: the frontend bundles it into main.js, and the backend inlines
// dist/bank.js into its headless page so strudel_play verifies the SAME
// voices (kick, snare, hats, bass, sub) the learner hears.
const bank = await build({
  ...common, entryPoints: ["src/bank.ts"], outfile: path.join(output, "bank.js"),
  format: "esm", platform: "browser", bundle: false,
});
for (const result of [browser, backend, bank]) {
  for (const input of Object.keys(result.metafile.inputs)) {
    if (!input.startsWith("src/") && !input.startsWith("node_modules/")) throw new Error(`Unexpected runtime input: ${input}`);
  }
}
fs.copyFileSync(path.join(root, "src/styles.css"), path.join(output, "styles.css"));
// The package's own control documentation ships inside @strudel/core:
// controls.mjs carries a JSDoc block (@name + description + usage example)
// for every registered control. Copy it next to backend.cjs so the
// strudel_docs tool can read it and dist/ stays self-contained.
fs.copyFileSync(
  path.join(root, "node_modules", "@strudel", "core", "controls.mjs"),
  path.join(output, "controls.mjs"),
);
for (const file of ["manifest.json", "README.md", "LICENSE"]) {
  try { fs.copyFileSync(path.join(root, file), path.join(output, file)); } catch (error) { if (error.code !== "ENOENT") throw error; }
}
console.log("strudel build ok");
