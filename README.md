# Coding Agent Resources

> ⚠️ This wcodebase was primarily written with generative AI. Please review code accordingly before re-use.

A collection of agents, extensions, prompts, and skills for use with [pi coding agent](https://github.com/Earendil-Works/pi-coding-agent).

## Overview

This repository contains reusable components that can be symlinked into pi's agent directory (`~/.pi/agent/`) to extend its capabilities. The `install_for_pi.sh` script automates this process.

## Structure

```
coding-agent-resources/
├── agents/           # Agent definitions (planner, reviewer, scout, worker)
├── agent-evaluation/  # Evaluation harness (web-agent) with its own README
├── docs/             # Static documentation site (renders eval results live)
├── extensions/       # Pi extensions (auto-recover, followup, hold, provider-health-check, success-tone)
│   └── subagent/     # Subagent extension
├── prompts/          # Pre-defined prompt templates (ralph-loop)
├── references/       # Reference documentation (currently empty)
├── skills/           # Skill packages (currently empty)
├── docker/           # Docker image build (Dockerfile.pi) and sample pi models.json config
├── install_for_pi.sh # Installation script
├── AGENTS.md        # Core principles and project guidelines
└── LICENSE          # MIT License
```

## Installation

Run the installation script to symlink all resources into pi's agent directory:

The script creates `~/.pi/agent` (and each `agents/`, `extensions/`, `prompts/`,
`skills/` category directory) if missing, so it works on a fresh pi install.

```bash
./install_for_pi.sh
```

Use `--dry-run` to preview changes without making them:

```bash
./install_for_pi.sh --dry-run
```

## Components

### Agents

Pre-configured agent definitions with specific roles:

- **planner** - Creates implementation plans from context and requirements
- **reviewer** - Reviews code changes for quality, security, and maintainability  
- **scout** - Performs fast codebase reconnaissance and returns compressed context
- **worker** - Executes implementation tasks with full tool access

### Extensions

Pi extensions that add new functionality:

- **auto-recover.ts** - Detects interrupted turns (unexecuted tool calls or blank completions) and prompts the model to continue
- **followup.ts** - Registers `/followup` command for queuing messages after current turn
- **hold.ts** - Registers `/hold` toggle command: deferred ESC that stops the session at the end of the current agent turn, rejecting mid-run submissions while armed (repeat `/hold` to disarm; pi stays open)
- **provider-health-check.ts** - Monitors LLM provider health
- **success-tone.ts** - Adjusts model tone for successful completions
- **subagent/** - Subagent management extension (includes a default 150-turn limit with stop-and-summarize handoff and per-call override)

### Prompts

Pre-defined prompt templates for common workflows:

- **ralph-loop.md** - Iterative development loop (Reconnaissance-Act-Loop-Plan-Home)

### Skills

Specialized skill packages for specific domains. There are currently no skills in this repository.

## Usage

### Using Agents

Reference agents in your pi configuration or invoke them directly:

```
subagent(agent="scout", task="Investigate the codebase...")
```

### Using Extensions

Place extension files in `~/.pi/agent/extensions/` for global use, or `.pi/extensions/` for project-local use.

### Using Skills

Skills are automatically available when symlinked. Reference them by name in agent tasks.

### Docker

`docker/Dockerfile.pi` builds an image with pi, this repo's resources, and a sample model config pre-installed. Build it from the repository root:

```bash
docker build -f docker/Dockerfile.pi -t pi .
```

The image seeds `~/.pi/agent/models.json` from `docker/models.json.example`, a localhost OpenAI-compatible endpoint (llama.cpp, LM Studio, vLLM, …). Edit that file for your endpoint — the only things that change between servers are the `baseUrl` port, the model `id`s, and the `apiKey`. Inside a container `localhost` is the container itself, so reach a host-run server with `--network=host`, or `http://host.docker.internal:<port>/v1` plus `--add-host=host.docker.internal:host-gateway` (Linux). To use your own config instead of the sample, mount it over the built-in one:

```bash
docker run -v "$HOME/models.json:/root/.pi/agent/models.json:ro" -it pi
```

## Documentation Site

The `docs/` directory contains a static documentation site — plain HTML/CSS/JS with no build step, publishable straight from the `docs/` folder on GitHub Pages. The HTML files are thin shells: every block of written content (paragraphs, notes, machine specs, the index's page blurbs) lives as markdown under `docs/content/`, one file per block. Pages fetch their content files at runtime and render them with `marked` (loaded from a CDN), so a wording change is just an edit to a `.md` file — nothing to build, nothing to redeploy.

How it works:

- A content slot is any element with a `data-content="content/<path>.md"` attribute; `assets/content.js` fetches the file and replaces the slot's contents with the rendered markdown.
- `index.html`'s published-page list is generated from `content/pages.md` (via `data-content-mode="page-index"`), where each page is a `## [Title](page.html)` heading followed by one description paragraph.
- HTML holds only structure and UI chrome — head metadata, nav/footer links, section headings and chips, filter controls. See `docs/AGENTS.md` for the full pattern.
- **Theme** — the site is dark by default (the "carbon sheet"; tokens on `:root` in `assets/styles.css`) with a pale-paper light override on `[data-theme="light"]`. The icon at the top right of the header toggles it: `assets/theme.js` (loaded non-deferred in each page's head, before the stylesheet) applies the saved choice before first paint, `assets/site.js` owns the toggle — persisting to `localStorage` and dispatching `site:themechange` — and the chart page listens for `site:themechange` and re-inks its SVG data colours (inline hex values — they can never track CSS variables — see the `THEMES` map in `assets/visualization.js`).

To change any wording, edit the matching file under `content/`; paths mirror the pages (`content/evaluation-results/specs.md`, `content/visualization/note.md`, …). One exception: `content/overall-findings.md` is a single shared file — the initially collapsed **Overall findings** section on both data pages renders from it, so one edit updates both. To add a page: create the HTML shell with its `data-content` slots, add the content files, add the page to the site nav and footer on every page, and register it in `content/pages.md`.

`docs/data/eval-results-local.md` and `docs/data/eval-results-provider.md` are the **canonical results files**, one per machine class. `agent-evaluation/run-eval.sh` appends each run to the local file by default, or to the provider file with `--provider` — there is no other copy anywhere, and they are generated data, not prose, so they are never edited by hand.

Serve it locally from the `docs/` folder (or the repository root — either works):

```bash
cd docs
npx serve .          # or: npx http-server .   /   python3 -m http.server
```

The chart has end-to-end tests with no dependencies (they run `docs/assets/visualization.js` in a minimal DOM stub — shared harness `docs/tests/viz-harness.mjs` — against the real `docs/data/eval-results-{provider,local}.md` for the wildcard search, and against synthetic fixtures for the min-based axis scaling, model-colour uniqueness, structured notes filters, and successful-median ordering):

```bash
node --test 'docs/tests/*.test.mjs'
```

### GitHub Pages

Publish the site from the `docs/` folder: **Settings → Pages → Source: Deploy from a branch → Branch: `main` → `/docs`**. The results file sits inside the published folder, so the page always reads the latest committed run — `run-eval.sh --commit` stages it.

### Pages

- **Index** — `index.html`; the landing page, listing all published pages.
- **Evaluation Result** — `evaluation-results.html`; fetches `data/eval-results-{provider,local}.md` at runtime and renders them as HTML (live data, no build step). An initially collapsed **Overall findings** section sits above the table — a native `<details>` block fed by the shared `content/overall-findings.md` (also rendered on the chart page). An interactive filter bar (`assets/results.js`) sticks to the top of the viewport while the tables scroll (mirroring the chart page's filter bar; it unpins on small viewports, where the stacked controls would blanket the screen) and sits above the tables: a free-text search matches any run cell, a status segmented control narrows to (All / Passed / Failed / Over limit, where Passed means exit code 0 with zero failed tests), and a sort control orders runs by the default ranking (most tests passed, then least context used, then fewest turns, following the source file's intended order), or by date, context, duration, or turns. The rendered machine sections are reordered at display time to show the local results before the provider ones (the generated files are stitched provider-first — the results files are never edited by hand). The status line always reports how many of the total runs are shown, and Clear restores the full table.
- **Evaluation Chart** — `visualization.html`; fetches `data/eval-results-{provider,local}.md` at runtime and plots successful runs (context used vs turns), coloured by model, with source, multi-select model filters, structured notes key/value filters, and a wildcard search (`*`/`?`, e.g. `*qwen*`, `openrouter/*`) that filters to exactly the runs matching — the pattern is tested against each run's model name and Notes column, and wildcards can span both fields, so `Q4` shows every run whose notes mention Q4, `Q2_K_XL` shows only the runs quantised at Q2_K_XL (not every run of the same model), and `qwen3.8-27b*Q4` shows only the runs of a qwen3.8-27b model quantised at Q4. Selecting a model shows all of its successful in-source runs. Notes key/value filters (for example `thinking: medium`) narrow both charts: different keys combine with AND, while multiple values for the same key combine with OR (such as `thinking: max` OR `thinking: xhigh`). Active pairs appear as removable chips. The model chips offered for filtering always match the selected source (Provider/Local/All) and the wildcard search is scoped to that source too. A shared **point size** control in the filter bar (Small / Medium / Large; *Medium* is the default) scales the marks of **both** charts at the exact same radius — a *Large* mark is the same size on the scatter and in the range chart (both render at a 920-unit scale), and both legends grow with the setting. A chart-specific **Runs** select — "25 with least context" by default — sits in a caption band attached to the scatter figure itself, not in the shared filter bar, so it is visibly specific to the first chart. Scatter points use the same glyph marks as the range chart below (shape = Model quant, outline = KV quant), tinted by model colour — the curated palette inks the first twelve models, then generated hues continue it, so no two models ever share an ink regardless of how many the data contains — and hover/focus opens the same tooltip as the breakdown. The scatter carries a legend decoding the same Model quant/KV channels as the breakdown's legend (Model quant shape, KV quant ring) live from the shown runs, swatched at the active size. Below the scatter, a **Runs by Model** (range) chart groups *every* run — passed or failed — by model: one row per model carries range rails for Context Used and Turns. Rows are sorted by the median of each model's successful runs for the selected metric, lowest first, with an explicit median readout and tick; failed runs stay visible without affecting that median, and failed-only models rank last. A **Context Used / Turns** toggle shows one rail at a time and re-ranks the rows, and the chosen scale is pinned above the rows as they scroll, so the value is never scrolled out of view. Each mark encodes status (carbon = success, red = failed), weight quantisation by shape, and KV quant by its real value (Q4_0, Q8_0, None…, with None dashed); a stacked bar shows each model's pass/fail split. Marks open the same tooltip as the scatter. Both charts share the filters and the point size, but the top-N limit applies to the scatter only. An initially collapsed **Overall findings** section — the same shared `content/overall-findings.md` block as the results page — sits above the sticky filter bar and both charts.

## License

MIT License - Copyright (c) 2026 JustinDC

See [LICENSE](LICENSE) for full license text.
