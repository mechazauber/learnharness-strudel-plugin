# Strudel plugin for LearnHarness

Live Strudel music players in questions and answers, a `strudel_play`
verification tool for the agent, and lossless Strudel authoring in learner
submissions.

- Fenced ```strudel code blocks in chat messages render as players with
  Play/Stop and the source visible.
- The agent can verify a pattern is non-silent via the `strudel_play` tool.
  It plays headless server-side through bundled `@strudel/web`; the learner
  hears nothing, so it is verification, not playback.
- ```strudel blocks the learner types into the composer are captured
  losslessly (byte-exact, whitespace preserved) and submitted with the
  message. All blocks in a page share one Strudel context: playing one block
  supersedes the others.

## Layout

| Path | Purpose |
| --- | --- |
| `manifest.json` | Plugin manifest (id, entry points, min app version) |
| `src/main.ts` | Browser entry: player UI, WebAudio tap, probe/capture hooks |
| `src/backend.ts` | Node entry: agent INSTRUCTIONS + `strudel_play` tool |
| `src/submission.ts` | Lossless composer capture/interception for strudel blocks |
| `src/styles.css` | Player styling |
| `scripts/build.mjs` | esbuild: `main.js` (esm), `backend.cjs` (cjs, bundles puppeteer), `strudel-web.mjs` (self-contained `@strudel/web` browser bundle) |
| `.sdk/` | Generated plugin API types (`npm run sdk`); not committed |
| `tests/` | Unit + puppeteer proofs (below) |

## Requirements

- Node 22+
- A LearnHarness checkout one directory up (`../`), which the `sdk` script
  uses to regenerate `.sdk/` from the host's public source contracts
- Chromium for the puppeteer tests (auto-downloaded to `~/.cache/puppeteer`)

## Commands

    npm install
    npm run sdk        # regenerate .sdk/ types from the host (optional)
    npm run build      # writes dist/: main.js, backend.cjs, strudel-web.mjs, styles.css, manifest.json, README.md, LICENSE
    npm run typecheck
    npm test           # unit tests (tsx --test tests/*.test.ts)

Standalone proofs (headless Chromium, no host required):

    npm run test:browser              # G2 player render + play peak, R4 error fallback
    node tests/backend-play.mjs       # strudel_play tool: patterns are non-silent
    node tests/voice-probe.mjs        # measure which voices/operators actually sound
    node tests/api-enum.mjs           # enumerate the bundled @strudel/web exports

Full host E2E (requires a running LearnHarness at `$LH_BASE`, default
`http://localhost:3000`, with this plugin installed and enabled):

    node tests/e2e-lesson.mjs <chatId> load                # G1: probe installed, zero console/page errors
    node tests/e2e-lesson.mjs <chatId> turn '{"text":"..."}'
    node tests/e2e-lesson.mjs <chatId> quiz                # answer the latest native quiz via the real question-dock UI (picks the correct option, submits)
    node tests/e2e-lesson.mjs <chatId> play                # per-block peaks + statuses
    node tests/e2e-lesson.mjs <chatId> submit '{"text":"  play (\"bass [c2 g2 e d]\" * 2)   \n\n\tline2  "}'  # G3: captured text is byte-identical to what was typed
    node tests/e2e-lesson.mjs <chatId> summary             # fences + strudel_play calls recorded in the transcript
    node tests/r3-lifecycle.mjs                            # disable -> reload -> enable -> reload

## Installing into LearnHarness

    npm run build
    mkdir -p ../data/plugins/strudel/dist
    cp dist/main.js dist/backend.cjs dist/strudel-web.mjs dist/styles.css dist/manifest.json ../data/plugins/strudel/dist/

Then enable the plugin in the UI, or `PUT /api/plugins/strudel` with
`{"enabled":true}`.

## What actually sounds in @strudel/web 1.3.0

Verified by executing the built bundle in headless Chromium
(`tests/voice-probe.mjs`), not from the docs.

Works:

- `note("c4 e4 g4" * 2).play()`
- `s("<voice> <pattern>")` with voice in `saw`, `sine`, `square`, `sub`,
  `triangle`, `kick`, `snare`, `hats`, `bass` (e.g. `s("saw [c4 e4 g4 c5]")`,
  `s("kick 1 0 0 0")`, `s("bass c2 d2" * 4)`)
- Lists and chords inside strings: `note("c4 [e4 g4] c5")`, `s("kick [1 0] [0 1]")`
- Operators: `* n` repeat, `.slow(n)`, `.fast(n)`, `.chord([12, -12])`,
  `.gain(n)`, `.transpose(12)`, `.rev()`, `.cut(2)`, `.hold(1/2)`, `.jux(rev)`
- Multi-line sources (every line plays)

Does not work (never teach these):

- `play(...)` as a voice (undefined)
- `saw("...")`, `sine("...")`, `square("...")`, `sub("...")`, `tri("...")`
  as functions (they are constants, not functions)
- `noise("...")`, `s("pluck ...")`, `s("bell ...")`, `s("noise ...")` (silent)
- `+` overlay (parses but is silent), `~` alternate (parse error),
  `.split()` (not a function), bare `[a b]` lists in JS context (parse error)
