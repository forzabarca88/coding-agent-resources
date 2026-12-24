# AGENTS.md

## Core Principles

- **DESIGN AND BUILD PRODUCTION GRADE CODE FROM THE START** - i.e. no monolithic files if they should be modularised, no unnecessary duplication of code, no hardcoded values if they can be placed in a centralised config file, etc.
- Keep AGENTS.md minimal - **only** keep information which will be required every time you look at this codebase. `Repository Structure` should **always** be kept up to date, and include a CONCISE single sentence description of each file in the project.  Do not modify `Core Principles`, but review and remove anything else from the document which is not required.
- `agent-evaluation` directory functions as an ephemeral testing location - you should never update the `Project Structure` to include any files in this directory which are not staged or committed in git.
- After completing any task, always review/amend any related README.md file(s) to ensure that they remain correct. 
- Do **not** make assumptions without testing and validating first. Follow the scientific method.
- Write the bare minimum of tests - follow **ARRANGE, ACT, ASSERT**. You must test the end result, NOT the implmentation details.
- Use mocks for testing sparingly - if the code requires excessive mocking, then redesign the implementation to be easier to test.
- **You must assume that your knowledge is outdated** - always research topics and frameworks before making decisions.

## Important Notes

### Project Structure

```
coding-agent-resources/
├── AGENTS.md                 # Core principles and project guidelines
├── LICENSE                   # MIT License
├── README.md                 # Repository overview and usage instructions
├── install_for_pi.sh         # Installation script for symlinking resources to pi
├── .dockerignore             # Excludes agent-evaluation/.git/node_modules from the pi image build context
├── docker/
│   ├── Dockerfile.pi         # Builds a pi container image with this repo's resources and the sample models.json installed
│   └── models.json.example   # Sample localhost OpenAI-compatible endpoint config for pi's models.json (edit for your endpoint)
├── agent-evaluation/
│   ├── README.md             # web-agent evaluation harness documentation
│   └── run-eval.sh           # Eval runner (appends results to docs/data/eval-results-local.md, or -provider.md with --provider)
├── agents/
│   ├── README.md             # Agent definitions overview
│   ├── planner.md            # Creates implementation plans from context and requirements
│   ├── reviewer.md           # Reviews code changes for quality, security, and maintainability
│   ├── scout.md              # Performs fast codebase reconnaissance and returns compressed context
│   └── worker.md             # Executes implementation tasks with full tool access
├── docs/
│   ├── AGENTS.md             # Content-editing pattern for the docs site (markdown content files)
│   ├── index.html            # Docs landing page shell (prose loaded from content/)
│   ├── evaluation-results.html # Eval results page shell (renders data/eval-results-{provider,local}.md live)
│   ├── visualization.html    # Eval chart shell (scatter plus median-ranked Runs by Model breakdown)
│   ├── content/              # Human-edited markdown — every block of written content (see AGENTS.md)
│   │   ├── index.md          # Index page subtitle
│   │   ├── pages.md          # Published-page registry rendered by index.html
│   │   ├── overall-findings.md # Shared "Overall findings" block (one file, collapsed on both data pages)
│   │   ├── evaluation-results/ # Results page content (masthead, intro, note, machine specs)
│   │   └── visualization/    # Chart page content (masthead, reading note, breakdown note)
│   ├── data/
│   │   ├── eval-results-local.md   # Generated local-run results; run-eval.sh appends runs here
│   │   └── eval-results-provider.md # Generated provider-run results; run-eval.sh --provider appends runs here
│   ├── assets/
│   │   ├── styles.css        # Site stylesheet (theme tokens, rendered-markdown rules, slot overrides)
│   │   ├── content.js        # Fetches content/*.md into [data-content] slots and renders with marked
│   │   ├── site.js           # Shared site behaviour (active page in nav, theme toggle)
│   │   ├── theme.js          # Pre-paint theme application (saved choice before first paint)
│   │   ├── results.js        # Fetches data/eval-results-{provider,local}.md, renders local-first with a sticky filter/sort bar
│   │   └── visualization.js  # Renders scatter and median-ranked breakdown with source/model/notes filters
│   └── tests/
│       ├── viz-harness.mjs                 # Shared minimal-DOM/marked harness that boots assets/visualization.js for the viz tests
│       ├── visualization-search.test.mjs  # End-to-end wildcard-search tests (node --test 'docs/tests/*.test.mjs')
│       ├── visualization-filters-order.test.mjs # Notes filters and successful-median ordering tests
│       ├── visualization-axis.test.mjs    # Chart axis min-based scaling tests (node --test 'docs/tests/*.test.mjs')
│       ├── visualization-colors.test.mjs  # End-to-end model-colour uniqueness tests past the curated palette (node --test 'docs/tests/*.test.mjs')
│       ├── results-order.test.mjs         # Local-before-provider section-order tests (node --test 'docs/tests/*.test.mjs')
│       └── findings-slot.test.mjs         # Shared Overall-findings block tests (node --test 'docs/tests/*.test.mjs')
├── extensions/
│   ├── README.md             # Extensions overview
│   ├── auto-recover.ts       # Detects interrupted turns (unexecuted tool call, blank completion, or thinking-only EOS/max-token cut) and prompts model to continue
│   ├── followup.ts           # Registers /followup command for queuing messages after current turn
│   ├── hold.ts               # Registers /hold toggle command: deferred ESC stopping the session at the end of the current agent turn; repeat to disarm
│   ├── provider-health-check.ts # Monitors LLM provider health
│   ├── ralph-loop-prompt.ts  # Pins prompts/ralph-loop.md into the system prompt while a ralph loop is active, so it survives compaction verbatim
│   ├── success-tone.ts       # Adjusts model tone for successful completions
│   ├── eos-guard/
│   │   ├── index.ts          # Extension entry: /eos-guard opt-in toggle (subagents inherit parent state), context sanitization, system-prompt rule
│   │   ├── sanitize.ts       # Pure defusing logic: pattern-based token lookalike rewriting over context messages
│   │   └── tests/
│   │       └── sanitize.test.mjs # End-result tests: context defusing, idempotency, extension contract (node --test extensions/eos-guard/tests/sanitize.test.mjs)
│   ├── subagent/
│   │   ├── README.md         # Subagent extension documentation
│   │   ├── index.ts          # Subagent extension entry point
│   │   ├── agents.ts         # Subagent management utilities
│   │   └── tests/
│   │       ├── render.test.mjs # Result-view rendering tests (node --test extensions/subagent/tests/render.test.mjs)
│   │       └── resilience.test.mjs # End-to-end resilience, turn-limit, and session-log tests; file doubles as a fake `pi` executable (needs node_modules linked to the global pi install)
│   └── tests/
│       ├── auto-recover.test.mjs # Auto-recover contract tests: ignore explicit aborts, recover real blank completions (node --test extensions/tests/*.test.mjs)
│       ├── hold.test.mjs     # Hold contract tests: abort at turn end, reject continuation runs, gate across settlement, toggle disarm (node --test extensions/tests/*.test.mjs)
│       ├── provider-health-check.test.mjs # buildModelsUrl URL-construction tests: /models appended to the base path, preserving provider path prefixes (node --test extensions/tests/*.test.mjs)
│       ├── ralph-loop-prompt.test.mjs # Pin contract tests: invocation arms the pin verbatim and append-only, toggle/missing-template behavior, per-run re-read (node --test extensions/tests/*.test.mjs)
│       └── success-tone.test.mjs # Security test: the WAV lands in a private 0700 dir, never a symlinked shared /tmp path (node --test extensions/tests/*.test.mjs)
├── prompts/
│   ├── README.md             # Prompts overview
│   └── ralph-loop.md         # Iterative development loop prompt template
├── references/
│   └── README.md             # References overview
└── skills/
    └── README.md             # Skills overview
```
