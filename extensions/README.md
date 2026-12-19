# Extensions

Pi coding agent extensions that add new functionality and behaviors.

## Overview

Extensions are TypeScript modules that hook into pi's event system to provide additional capabilities. They can register commands, modify agent behavior, or add UI notifications.

## Available Extensions

### [auto-recover.ts](./auto-recover.ts)
- **Purpose**: Detects when an agent run ends with an interrupted attempt (an unexecuted trailing tool call, an empty completion after a tool result, or a thinking-only turn cut by a special-token stop)
- **Behavior**: Automatically queues a user message prompting the model to continue
- **Trigger**: `agent_end` (primary) — the recovery follow-up is queued before pi decides whether to continue, so the agent loop keeps going and the recovery runs inside the same prompt call (essential for single-shot `--mode json`/`--mode print`, where pi exits as soon as a run settles). `agent_settled` (fallback) catches the case where an `input`-handling extension made the queueing asynchronous.
- **Features**:
  - Strict trigger: only fires when the END of the final assistant message is an interrupted attempt — either a structured, unexecuted `toolCall` part, final text/thinking that literally ends with a leaked tool-call tag (e.g. Gemma's `<|tool_call|>call:...<tool_call|>`), an EMPTY assistant message that directly follows a tool result whose own toolCall is present in the branch (a mid-task blank completion), or a message containing ONLY thinking (no text, no tool call) that ended with stopReason `"stop"`/`"length"` — the signature of a server-side EOS cut (a llama.cpp/LM Studio server consumed a chat-template special token the model emitted as literal text, stripped it, and returned finish_reason `"stop"`) or of a max-token cut of a long thinking block
  - Never fires on messages that merely mention tool-call syntax and end in normal prose
  - stopReason-aware: user-aborted frames (`"aborted"`) never trigger nor reset — and abort-shaped errorMessages (e.g. `"This operation was aborted"` from an ESC or `/hold`, which pi's provider setup phase classifies as an `"error"` stop) count as user aborts too, except timeouts (`"The operation was aborted due to timeout"`), which are real failures and still recover; provider-error frames (`"error"`) never reset the guard, are deferred to pi's own auto-retry at `agent_end`, and are only recovered by the `agent_settled` fallback if retries leave the run interrupted
  - Gives up after 3 consecutive interrupted runs without a normal completion (at most 2 recovery attempts, then a latch until a normal run; error/aborted runs neither count nor reset the latch)
  - Tolerates pi's shutdown/replacement race: a run aborted during shutdown still emits `agent_end`/`agent_settled` after the extension runtime is invalidated, and the handler then bails quietly instead of throwing a stale-ctx error
  - Known limitation: the `agent_settled` fallback starts a fresh run, which never executes in single-shot `--mode json`/`--mode print` (the process exits at settlement) — so an error-interrupted run in those modes (retries disabled / non-retryable provider error) is not recovered; non-error interruptions are recovered in-process via the `agent_end` path. An EOS cut that lands mid-TEXT (after visible prose was already emitted) is indistinguishable from a legitimate final sentence and is not recovered — the eos-guard extension prevents that case upstream
  - Provides UI notifications for recovery status

### [eos-guard/](./eos-guard/)
- **Purpose**: Prevents llama.cpp/LM Studio servers from cutting turns mid-generation when the model emits a chat-template special token as literal text (e.g. while discussing GGUF tokenizer internals)
- **Opt-in**: OFF by default — both hooks below only apply after `/eos-guard` (toggle), `/eos-guard on`/`off`, or `PI_EOS_GUARD=1` (per-session default). The system-prompt rule and context rewriting change model behavior for every turn, so they must never apply uninvited; the footer shows a persistent `eos-guard on` indicator while active, and state resets to the default on /new, /resume, and /reload
- **Behavior while enabled**:
  - `context` hook — before every LLM call, defuses special-token spellings (`<|...|>` pipe tokens, `</s>`, `[INST]`, `<<SYS>>`) anywhere in the outgoing payload — tool results, assistant thinking/text, tool-call arguments, user text — by swapping ASCII delimiters for lookalike Unicode (guillemets/mathematical brackets). Non-destructive: the session record keeps originals; only the request payload changes. The exact byte sequence that tokenizes to the special token never reaches the model, so it cannot echo it back by copy; sanitization is idempotent
  - `before_agent_start` hook — appends a system-prompt rule telling the model to refer to special tokens by name/id instead of writing them verbatim (covers tokens the model knows from pretraining, which context sanitization cannot remove)
- **Scope**: covers the main session and, via directive inheritance, every subagent session spawned from it — the workers doing the special-token-heavy work are exactly the sessions that need the guard. The top-level session publishes its resolved state to `PI_EOS_GUARD_INHERIT` ("1"/"0") at `session_start` and on every toggle; subagent processes (which carry spawn-set `PI_SUBAGENT_DEPTH`, the same channel pattern as the subagent extension uses) read that directive as their default instead of the shell env. Top-level sessions never read the directive, so a toggle stays session-scoped and cannot leak into the next session on /new or /resume. Recovery from cuts that still happen is auto-recover's job — the two are designed as prevention + recovery layers
- **Debug**: set `PI_EOS_GUARD_DEBUG=1` to log defuse counts to stderr

### [followup.ts](./followup.ts)
- **Purpose**: Registers `/followup` command for queuing messages
- **Behavior**: 
  - If agent is idle: sends message immediately (triggers new turn)
  - If agent is streaming: queues message for delivery after current turn ends
- **Command**: `/followup <message>`
- **Features**:
  - Prevents message loss during active processing
  - Provides feedback via UI notifications

### [hold.ts](./hold.ts)
- **Purpose**: Registers `/hold` command (a toggle — repeat `/hold` while armed to disarm it) — the automated, deferred equivalent of pressing ESC: stops the session's processing at the END of the current agent turn
- **Behavior**:
  - If agent is busy: arms the hold; the current turn (its LLM call plus every tool call in it) completes normally, then the session stops; pi stays open for the next prompt. A second `/hold` while armed disarms it: submissions flow again, no aborts happen, and (if before the current turn's `turn_end`) the stop is cancelled entirely
  - If agent is idle: no turn in progress — notifies that the session is already stopped
- **Command**: `/hold`
- **Implementation**: pi fires `turn_end` after EVERY assistant message and the agent loop keeps going while tool calls are pending, so merely reporting the stop at `turn_end` would not stop the session (the loop starts the next LLM call right after). The hold therefore: (1) rejects EVERY submission while armed at the `input` gate — mid-run `steer`/`followUp` offers AND idle submissions, which is the shape recovery messages from extensions (e.g. auto-recover) arrive in while the session settles — interactive submissions are put back into the editor (like ESC), extension/RPC submissions are dropped with a notification; (2) on the first `turn_end` after arming, calls `ctx.abort()` (the same operation ESC performs) so the loop's next LLM call fails before any provider work and the run ends — pi never auto-retries an abort, and auto-recover ignores abort-shaped stops (including the one pi classifies as `"error"` with the abort reason as errorMessage); (3) stays armed until `agent_settled`, aborting any continuation run (pi auto-retry, compaction, or queued-message continuation) that starts meanwhile at its `agent_start` before it does work, and disarms one macrotask after `agent_settled` so messages other extensions queue from their own `agent_settled` handlers are dropped regardless of extension load order; shows a persistent footer status while armed. The `turn_end` listener itself is registered only while the hold is armed and released on disarm: since pi 1.1.0, `turn_end` is dispatched as an actionable boundary (a per-turn session projection), so a load-time listener would tax every turn of every session — pi 1.1.0's `pi.on()` returns an unsubscribe function, and on older pi (which returns nothing) the listener simply lingers after the first arm, a no-op while disarmed. Covers the TUI's mid-stream Enter (steer) and Alt+Enter (follow-up) submissions, extension `sendUserMessage(..., { deliverAs })`, and raw RPC `steer`/`follow_up` commands; note only custom messages (`pi.sendMessage()`) bypass the input gate entirely
- **Features**:
  - Never cuts a turn short (unlike ESC/abort) and never exits pi (unlike shutdown)
  - Nothing queued after `/hold` continues the session (only custom messages via `pi.sendMessage()` bypass the input gate and are not covered); messages already queued before it are restored to the editor by the abort in the TUI (like ESC), and in other modes are either recorded at the stop point without being processed or left queued for the next prompt
  - Repeat `/hold` while armed is a toggle: it disarms the hold (clearing the status and cancelling an unfired stop); the armed state otherwise survives until just after the session settles (cleared on `/reload`/`/new`, which recreate the extension)

### [provider-health-check.ts](./provider-health-check.ts)
- **Purpose**: Monitors the health/availability of all configured LLM providers
- **Behavior**:
  - Fetches the models endpoint of every provider with a configured `baseUrl` and renders a `✅/❌` status widget; unconfigured providers are listed without a network check
  - Widget refreshes on `session_start`, after every agent turn (`agent_end`), and every 30s while the session is idle (timer stops while the agent is working, via `before_agent_start`); a `Providers: X/Y up` notification is shown on session start
  - `/check-providers` command runs the same check on demand
  - A provider whose models endpoint answers HTTP 401/403 is still reported Ready — connectability is what's checked, and some providers (e.g. Google Gemini) restrict that endpoint while chat works normally
  - Health checks use a dedicated AbortController (a user abort of the agent turn doesn't cancel them) and failures are swallowed silently rather than disrupting the session
  - The models URL is built version-aware from the provider's base URL: if the base already ends in a version segment (Google `.../v1beta`, LM Studio `.../v1`) it appends `/models`; otherwise it appends `/v1/models` (Mistral `https://api.mistral.ai`, OpenRouter `https://openrouter.ai/api` — their version segment belongs to the API layer, not the base URL). Both overwriting the path (`/v1/models`) and naive appending (`/models`) left one provider or the other reporting HTTP 404 despite chat working
- **Test**: `node --test extensions/tests/provider-health-check.test.mjs`

### [ralph-loop-prompt.ts](./ralph-loop-prompt.ts)
- **Purpose**: Keeps the ralph-loop orchestrator protocol alive across compaction — verbatim, not as a summary
- **Problem**: A prompt template expands into a user message, and compaction summarizes user messages away. A mid-loop compaction would leave only a lossy summary of the ralph loop's phases, delegation rules, and model-assignment contract
- **Behavior while active**: Appends the contents of `prompts/ralph-loop.md` (minus YAML frontmatter) as a dedicated system-prompt section (`<ralph_loop_prompt>`). pi rebuilds the system prompt fresh for every request and never compacts it, so the protocol survives any number of compactions verbatim. Append-only by construction: the section is added via `event.systemPromptOptions.sections` — never a returned `systemPrompt`, which pi implements as `forceSystemPrompt` (a whole-prompt replacement)
- **Activation**: Arms automatically when `/ralph-loop <REQ>` is invoked (the `input` event sees the raw text before template expansion, so the loop's first run is already protected); `/ralph-loop-prompt` toggles it, `on`/`off` set it explicitly
- **Scope**: Session-scoped — resets on `/new` and `/reload` (fresh extension instance); after `/resume`, re-arm with `/ralph-loop-prompt on`. Subagent sessions don't need it: the protocol governs the orchestrator, which frames each subagent's task itself
- **Template source**: `PI_RALPH_LOOP_PROMPT` overrides the path; otherwise `~/.pi/agent/prompts/ralph-loop.md` (the install_for_pi.sh symlink layout) and then the repository-relative path are tried. The file is re-read on every pinned run, so template edits apply on the next turn; a missing template warns instead of arming
- **Test**: `node --test extensions/tests/ralph-loop-prompt.test.mjs`

### [success-tone.ts](./success-tone.ts)
- **Purpose**: Plays a short success tone when the agent finishes a run and is ready for the next input
- **Behavior**:
  - At `agent_end`, plays a precomputed ~0.8s WAV arpeggio and shows a `Ready!` notification; with no UI or no player available it falls back to a terminal bell
  - Picks the first available player from `PATH` (`pw-play`, `paplay`, `aplay`, `play`, `mpv`, `ffplay`, or macOS `afplay`), cached for the process; players that read stdin get the WAV piped in with no disk I/O
- **Security**: players that need a file path get the WAV in a private `mkdtemp` directory (unpredictable name, mode `0700`, file `0600`) rather than a fixed path under `os.tmpdir()`. A fixed name in world-writable `/tmp` can be pre-created as a symlink to any file the user can write, and the write would follow it and clobber that file. The directory is removed at `session_shutdown`, and the player that is spawned is the exact path that was probed executable, not a bare name `PATH` could resolve elsewhere
- **Test**: `node --test extensions/tests/success-tone.test.mjs` (plants the symlink and asserts the target survives)

### [subagent/](./subagent/)
- **Purpose**: Subagent management and coordination
- **Components**:
  - [agents.ts](./subagent/agents.ts) - Subagent definitions
  - [index.ts](./subagent/index.ts) - Main subagent extension
  - [tests/resilience.test.mjs](./subagent/tests/resilience.test.mjs) - End-to-end network-resilience, turn-limit, and session-log tests (doubles as a fake `pi` executable)
  - [tests/render.test.mjs](./subagent/tests/render.test.mjs) - Result-view rendering tests (expanded shows full steps, collapsed keeps previews)
- **Features**:
  - Manages subagent lifecycle
  - Handles context passing between agents
  - Provides subagent coordination utilities
  - Shows the compaction count of each completed subagent session next to its duration in the result panel
  - Turn limits: subagents default to 150 turns (overridable via `maxTurns`; 0 = unlimited), are told the limit before starting and that it is an operational cutoff rather than a target (so they are not pressured to cut corners), display it alongside the current turn count while running (`4 turns (limit 150)`), and when the limit expires are stopped and sent a user prompt to return completed/outstanding work and any limiting factors or blockers for continuation or redistribution
  - Expanded result view (Ctrl+O) shows every step in full — complete commands and tool arguments, never truncated — while the collapsed view keeps one-line previews
  - Network resilience: transient provider/network failures are survived by resuming the invocation's private session after exponential backoff (default up to 5 resumptions, raise `PI_SUBAGENT_RETRY_MAX_RESUMES` for longer outages); permanent errors fail immediately
  - Session logging: each invocation's session is written live (pi JSONL session format) and archived under the agent dir's `subagent-sessions/`; every result reports its log path so the calling agent can read the full session of a failed, crashed, or aborted subagent

## Installation

### Global Installation

Place extension files in `~/.pi/agent/extensions/` to make them available to all projects.

### Project-Local Installation

Place extension files in `.pi/extensions/` within your project directory.

### Using the Install Script

Run the repository's install script to symlink all extensions:

```bash
./install_for_pi.sh
```

## Extension API

Extensions receive an `ExtensionAPI` object with the following methods:

```typescript
interface ExtensionAPI {
  on(event: string, handler: Function): () => void // returns an unsubscribe function (pi >= 1.1.0)
  registerCommand(name: string, options: CommandOptions): void
  sendUserMessage(message: string, options?: MessageOptions): void
  // ... and more
}
```

## Creating Extensions

To create a new extension:

1. Create a `.ts` file in this directory
2. Export a default function that receives the `ExtensionAPI`
3. Register event handlers or commands in the function

Example structure:

```typescript
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("agent_start", (event, ctx) => {
    // Handle agent start
  });
  
  pi.registerCommand("mycommand", {
    description: "My command description",
    handler: async (args, ctx) => {
      // Handle command
    }
  });
}
```

## Available Events

Common events to hook into:

- `agent_start` - Fired when an agent starts processing
- `agent_end` - Fired when an agent finishes processing
- `message` - Fired when a message is sent or received
- `tool_call` - Fired when a tool is called
- `tool_result` - Fired when a tool returns a result

## Best Practices

- **Minimal impact**: Extensions should have minimal performance impact
- **Clear feedback**: Use UI notifications to inform users of extension actions
- **Error handling**: Handle errors gracefully and provide useful error messages
- **Configuration**: Consider making extension behavior configurable

## See Also

- [Pi Extension Documentation](https://github.com/Earendil-Works/pi-coding-agent/docs/extensions.md)
- [Main README](../README.md) - Repository overview
