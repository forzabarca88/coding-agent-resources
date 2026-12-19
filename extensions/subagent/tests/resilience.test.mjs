/**
 * End-to-end network-resilience, turn-limit, and session-log tests for the subagent extension.
 *
 * This file doubles as a fake `pi` executable: the extension spawns child pi
 * processes by re-running process.argv[1] with `--mode json -p ...`, so when
 * this file is launched that way it emulates pi's JSON-mode behaviour —
 * session persistence (a JSONL file that accumulates user messages across
 * runs, like real pi), transient provider failures ("fetch failed"), and
 * permanent failures ("Invalid API key provided"). The child exits 0 even on
 * provider errors, matching real pi's JSON-mode exit semantics.
 *
 * Child behaviour is steered via env (inherited from the test process):
 *   FAKE_PI_RUN_COUNTER               file; one line appended per child run
 *   FAKE_PI_TRANSIENT_FAILURES        number of runs to fail with a transient error frame
 *   FAKE_PI_PERMANENT_FAILURE=1       fail every run with a non-retryable error frame
 *   FAKE_PI_CRASH_AFTER_RUNS=N        runs > N die with no frames/output (exit 1,
 *                                     stderr "boom: ...") — a crash *during* resumption
 *   FAKE_PI_DIE_BEFORE_PERSIST_RUNS=N runs <= N die with a transient stderr signature
 *                                     before persisting anything (no session file)
 *   FAKE_PI_RUN_DELAY_MS              artificial per-run latency (default 20)
 *   FAKE_PI_TURNS_PER_RUN             assistant turns emitted in one run (default 1)
 *   FAKE_PI_SUMMARY_TURNS_PER_RUN     assistant turns emitted for a turn-limit summary run (default 1)
 *   FAKE_PI_SUMMARY_TRANSIENT_FAILURES number of summary runs to fail with a transient error
 *   FAKE_PI_TURN_DELAY_MS             delay between turns in a multi-turn run (default 0)
 *   FAKE_PI_CAPTURE_FILE              file; one JSON record per run with args/prompt/systemPrompt
 *
 * Run: node --test extensions/subagent/tests/resilience.test.mjs
 * (requires a repo node_modules/ linked to the global pi install's node_modules)
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";

// ---------------------------------------------------------------------------
// Fake pi child process — only active when this file is spawned with --mode
// ---------------------------------------------------------------------------

const childArgs = process.argv.slice(2);
if (childArgs[0] === "--mode") {
        process.exitCode = await runFakePi(childArgs);
        // Flush pending output before exiting: process.exit would otherwise
        // truncate async pipe writes (risking the final JSON frames).
        await new Promise((resolve) => process.stdout.write("", resolve));
        await new Promise((resolve) => process.stderr.write("", resolve));
        process.exit(process.exitCode);
}

// Fake pi exit code: 0 normally (real pi's JSON mode exits 0 even on provider
// errors), 1 when emulating a child crash.

async function runFakePi(args) {
        const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
        const sessionPath = args[args.indexOf("--session") + 1];
        const prompt = args[args.length - 1];
        const cwd = process.cwd();

        const captureFile = process.env.FAKE_PI_CAPTURE_FILE;
        if (captureFile) {
                const sysIdx = args.indexOf("--append-system-prompt");
                const sysPath = sysIdx !== -1 ? args[sysIdx + 1] : undefined;
                let systemPrompt;
                try {
                        systemPrompt = sysPath ? fs.readFileSync(sysPath, "utf8") : undefined;
                } catch {
                        systemPrompt = undefined;
                }
                fs.appendFileSync(
                        captureFile,
                        `${JSON.stringify({ args, prompt, systemPrompt, noTools: args.includes("--no-tools") })}\n`,
                );
        }

        const counterFile = process.env.FAKE_PI_RUN_COUNTER;
        if (counterFile) fs.appendFileSync(counterFile, "1\n");
        const runCount = counterFile ? fs.readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean).length : 1;

        // Crash modes: die with no frames and no session persistence, like a
        // killed process (OOM) or pi failing to start the (resumed) session.
        const crashAfterRuns = Number.parseInt(process.env.FAKE_PI_CRASH_AFTER_RUNS ?? "0", 10);
        const dieBeforePersistRuns = Number.parseInt(process.env.FAKE_PI_DIE_BEFORE_PERSIST_RUNS ?? "0", 10);
        if (crashAfterRuns > 0 && runCount > crashAfterRuns) {
                process.stderr.write("boom: simulated crash during resumption\n");
                return 1;
        }
        if (dieBeforePersistRuns > 0 && runCount <= dieBeforePersistRuns) {
                process.stderr.write("fetch failed (process killed before persisting the session)\n");
                return 1;
        }

        const sessionId = "00000000-0000-0000-0000-fakesession001";
        const isNewSession = !fs.existsSync(sessionPath);
        let userMessageCount = 1; // this run's prompt
        let existingTurnLimitMessages = 0;
        if (!isNewSession) {
                for (const line of fs.readFileSync(sessionPath, "utf8").split("\n")) {
                        if (!line.trim()) continue;
                        const entry = JSON.parse(line);
                        if (entry.type === "message" && entry.message?.role === "user") {
                                userMessageCount++;
                                const content = entry.message.content;
                                const text = typeof content === "string"
                                        ? content
                                        : Array.isArray(content)
                                                ? content.map((part) => part.text ?? "").join("")
                                                : "";
                                if (text.includes("[TURN LIMIT REACHED]")) existingTurnLimitMessages++;
                        }
                }
        }

        if (isNewSession) {
                fs.writeFileSync(sessionPath, `${JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd })}\n`);
        }
        const userMessage = { role: "user", content: [{ type: "text", text: prompt }] };
        fs.appendFileSync(sessionPath, `${JSON.stringify({ type: "message", message: userMessage })}\n`);

        out({ type: "session", version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd });

        const transientFailures = Number.parseInt(process.env.FAKE_PI_TRANSIENT_FAILURES ?? "0", 10);
        const summaryTransientFailures = Number.parseInt(process.env.FAKE_PI_SUMMARY_TRANSIENT_FAILURES ?? "0", 10);
        const permanentFailure = process.env.FAKE_PI_PERMANENT_FAILURE === "1";
        const isTurnLimitPrompt = prompt.startsWith("[TURN LIMIT REACHED]");
        const summaryRunNumber = isTurnLimitPrompt ? existingTurnLimitMessages + 1 : 0;
        const fail =
                permanentFailure ||
                runCount <= transientFailures ||
                (isTurnLimitPrompt && summaryRunNumber <= summaryTransientFailures);
        const errorMessage = permanentFailure ? "Invalid API key provided" : "fetch failed";
        const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0.001 } };
        const turnsPerRun = Math.max(1, Number.parseInt(process.env.FAKE_PI_TURNS_PER_RUN ?? "1", 10) || 1);
        const summaryTurnsPerRun = Math.max(1, Number.parseInt(process.env.FAKE_PI_SUMMARY_TURNS_PER_RUN ?? "1", 10) || 1);
        const turnDelayMs = Math.max(0, Number.parseInt(process.env.FAKE_PI_TURN_DELAY_MS ?? "0", 10) || 0);

        const runDelayMs = Number.parseInt(process.env.FAKE_PI_RUN_DELAY_MS ?? "20", 10);
        await new Promise((resolve) => setTimeout(resolve, runDelayMs));

        out({ type: "agent_start" });
        out({ type: "turn_start" });
        out({ type: "message_start", message: userMessage });
        out({ type: "message_end", message: userMessage });

        const assistantMessages = [];
        const childTurnLimit = args.includes("--extension")
                ? Number.parseInt(process.env.PI_SUBAGENT_TURN_LIMIT ?? "0", 10) || 0
                : 0;
        const cappedTurnsPerRun = childTurnLimit > 0 ? Math.min(turnsPerRun, childTurnLimit) : turnsPerRun;
        const totalTurns = fail ? 1 : isTurnLimitPrompt ? summaryTurnsPerRun : cappedTurnsPerRun;
        for (let turn = 1; turn <= totalTurns; turn++) {
                const assistantMessage = fail
                        ? { role: "assistant", content: [], api: "openai-completions", provider: "fake", model: "fake-model", usage, stopReason: "error", errorMessage }
                        : {
                                        role: "assistant",
                                        content: [
                                                {
                                                        type: "text",
                                                        text: isTurnLimitPrompt
                                                                ? `turn-limit summary: stopped at limit; saw ${userMessageCount} user message(s) in the session`
                                                                : totalTurns === 1
                                                                        ? `done: saw ${userMessageCount} user message(s) in the session`
                                                                        : `work turn ${turn}: saw ${userMessageCount} user message(s) in the session`,
                                                },
                                        ],
                                        api: "openai-completions",
                                        provider: "fake",
                                        model: "fake-model",
                                        usage,
                                        stopReason: "stop",
                                };

                if (turn > 1) out({ type: "turn_start" });
                // Real pi persists the assistant message to the session file as it is
                // finalised; mirror that so the archived session log holds the full session.
                fs.appendFileSync(sessionPath, `${JSON.stringify({ type: "message", message: assistantMessage })}\n`);
                out({ type: "message_start", message: assistantMessage });
                out({ type: "message_end", message: assistantMessage });
                out({ type: "turn_end", message: assistantMessage, toolResults: [] });
                assistantMessages.push(assistantMessage);

                // Leave a window for the parent to kill the child at the turn limit
                // before the next turn starts (real pi waits on the provider/tools).
                if (turn < totalTurns && turnDelayMs > 0) {
                        await new Promise((resolve) => setTimeout(resolve, turnDelayMs));
                }
        }
        out({ type: "agent_end", messages: [userMessage, ...assistantMessages] });
        return 0;
}

// ---------------------------------------------------------------------------
// Test harness
// ---------------------------------------------------------------------------

const { default: subagentExtension } = await import("../index.ts");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-resilience-test-"));
let agentDir;
let workDir;
let counterFile;
const savedEnv = [];

function setEnv(key, value) {
        savedEnv.push([key, process.env[key]]);
        process.env[key] = value;
}

function restoreEnv() {
        while (savedEnv.length) {
                const [key, prev] = savedEnv.pop();
                if (prev === undefined) delete process.env[key];
                else process.env[key] = prev;
        }
}

function countRuns() {
        return fs.readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean).length;
}

async function invokeTool({ signal, updates, params } = {}) {
        const tool = await new Promise((resolve) => {
                subagentExtension({ registerTool: (t) => resolve(t) });
        });
        return tool.execute(
                "test-call",
                { agent: "fake-worker", task: "Do the fake task", ...params },
                signal,
                (partial) => updates?.push(partial),
                { cwd: workDir, model: { provider: "fake", id: "fake-model" }, hasUI: false },
        );
}

before(() => {
        agentDir = fs.mkdtempSync(path.join(tmpRoot, "agents-"));
        fs.mkdirSync(path.join(agentDir, "agents"));
        fs.writeFileSync(
                path.join(agentDir, "agents", "fake-worker.md"),
                "---\nname: fake-worker\ndescription: Fake agent used by the resilience tests\n---\nYou are a fake worker agent.\n",
        );
        workDir = fs.mkdtempSync(path.join(tmpRoot, "cwd-"));
});

after(() => {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test("archives the session as a debug log and exposes its path to the caller", async () => {
        counterFile = path.join(tmpRoot, "counter-log");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        try {
                const result = await invokeTool();
                const r = result.details.results[0];
                // The calling agent is told where the log lives, in the result text...
                assert.ok(r.logPath, "expected a session log path on the result");
                assert.ok(result.content[0].text.includes(`Session log: ${r.logPath}`));
                // ...and the log follows pi's session-file naming convention
                // (<timestamp>_<sessionId>.jsonl) under the agent dir, outside
                // pi's sessions/ store.
                const logDir = path.join(agentDir, "subagent-sessions");
                assert.equal(path.dirname(r.logPath), logDir);
                assert.match(path.basename(r.logPath), /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_00000000-0000-0000-0000-fakesession001\.jsonl$/);
                // The log is pi's session JSONL, written live by the child: after
                // the run it holds the full session (task prompt + final answer).
                const logContent = fs.readFileSync(r.logPath, "utf8");
                assert.match(logContent, /"text":"Task: Do the fake task"/);
                assert.match(logContent, /done: saw 1 user message\(s\) in the session/);
        } finally {
                restoreEnv();
        }
});

test("completes a normal run through the persistent-session path", async () => {
        counterFile = path.join(tmpRoot, "counter-normal");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        try {
                const result = await invokeTool();
                assert.equal(result.isError, undefined);
                assert.match(result.content[0].text, /done: saw 1 user message\(s\)/);
                assert.equal(result.details.results[0].stopReason, "stop");
                assert.equal(result.details.results[0].networkResumes, 0);
                assert.equal(countRuns(), 1);
        } finally {
                restoreEnv();
        }
});

test("survives transient network failures by resuming the session", async () => {
        counterFile = path.join(tmpRoot, "counter-transient");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        setEnv("FAKE_PI_TRANSIENT_FAILURES", "2");
        setEnv("PI_SUBAGENT_RETRY_BASE_MS", "50");
        setEnv("PI_SUBAGENT_RETRY_MAX_DELAY_MS", "150");
        setEnv("PI_SUBAGENT_RETRY_MAX_RESUMES", "5");
        const updates = [];
        try {
                const result = await invokeTool({ updates });
                // The invocation as a whole succeeded, and the final answer came
                // from a run that could see the original task plus both
                // continuation prompts — i.e. the session was actually resumed.
                assert.equal(result.isError, undefined);
                assert.match(result.content[0].text, /done: saw 3 user message\(s\)/);
                const r = result.details.results[0];
                assert.equal(r.stopReason, "stop");
                assert.equal(r.networkResumes, 2);
                const assistant = r.messages.filter((m) => m.role === "assistant");
                assert.deepEqual(assistant.map((m) => m.stopReason), ["error", "error", "stop"]);
                assert.equal(countRuns(), 3);
                // A live status update was surfaced while waiting for the provider.
                assert.ok(updates.some((u) => (u.content[0]?.text ?? "").includes("before resuming")));
        } finally {
                restoreEnv();
        }
});

test("does not resume on permanent (non-retryable) errors", async () => {
        counterFile = path.join(tmpRoot, "counter-permanent");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        setEnv("FAKE_PI_PERMANENT_FAILURE", "1");
        try {
                const result = await invokeTool();
                assert.equal(result.isError, true);
                assert.match(result.content[0].text, /Invalid API key/);
                assert.equal(countRuns(), 1);
        } finally {
                restoreEnv();
        }
});

test("does not resume again when a resumed run crashes without frames", async () => {
        counterFile = path.join(tmpRoot, "counter-crash");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        setEnv("FAKE_PI_TRANSIENT_FAILURES", "1");
        setEnv("FAKE_PI_CRASH_AFTER_RUNS", "1");
        setEnv("PI_SUBAGENT_RETRY_BASE_MS", "50");
        try {
                const result = await invokeTool();
                // Run 1 fails transiently (error frame), run 2 crashes without
                // emitting frames. The stale first-run error frame must not
                // trigger another resume, and the surfaced error must be the
                // crash itself, not the stale frame error.
                assert.equal(result.isError, true);
                assert.match(result.content[0].text, /boom: simulated crash/);
                const r = result.details.results[0];
                assert.equal(r.networkResumes, 1);
                assert.equal(countRuns(), 2);
        } finally {
                restoreEnv();
        }
});

test("reruns the original task when the session was never persisted", async () => {
        counterFile = path.join(tmpRoot, "counter-nopersist");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        setEnv("FAKE_PI_DIE_BEFORE_PERSIST_RUNS", "1");
        setEnv("PI_SUBAGENT_RETRY_BASE_MS", "50");
        try {
                const result = await invokeTool();
                assert.equal(result.isError, undefined);
                // Run 1 died before creating the session file, so the resume
                // reruns the original task in a fresh session (1 user message)
                // instead of a continuation prompt (which would see 2).
                assert.match(result.content[0].text, /done: saw 1 user message\(s\)/);
                const r = result.details.results[0];
                assert.equal(r.stopReason, "stop");
                assert.equal(r.networkResumes, 1);
                assert.equal(countRuns(), 2);
        } finally {
                restoreEnv();
        }
});

test("aborts while waiting out a transient failure", async () => {
        counterFile = path.join(tmpRoot, "counter-abort");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        setEnv("FAKE_PI_TRANSIENT_FAILURES", "99");
        setEnv("PI_SUBAGENT_RETRY_BASE_MS", "800");
        setEnv("FAKE_PI_RUN_DELAY_MS", "50");
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 300);
        const logDir = path.join(agentDir, "subagent-sessions");
        const logsBefore = new Set(fs.existsSync(logDir) ? fs.readdirSync(logDir) : []);
        try {
                await assert.rejects(invokeTool({ signal: ac.signal }), /Subagent was aborted/);
                // No second run was started after the abort.
                assert.equal(countRuns(), 1);
                // Even though the invocation was aborted (and its result lost),
                // the partial session was archived live as a debug log.
                const newLogs = fs.readdirSync(logDir).filter((f) => !logsBefore.has(f));
                assert.equal(newLogs.length, 1);
                assert.match(fs.readFileSync(path.join(logDir, newLogs[0]), "utf8"), /"text":"Task: Do the fake task"/);
        } finally {
                clearTimeout(timer);
                restoreEnv();
        }
});

test("stops at the turn limit, injects a summary user prompt, and returns the summary", async () => {
        counterFile = path.join(tmpRoot, "counter-turn-limit");
        const captureFile = path.join(tmpRoot, "capture-turn-limit");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        setEnv("FAKE_PI_CAPTURE_FILE", captureFile);
        setEnv("FAKE_PI_TURNS_PER_RUN", "10");
        setEnv("FAKE_PI_SUMMARY_TURNS_PER_RUN", "5");
        setEnv("FAKE_PI_TURN_DELAY_MS", "200");
        try {
                const result = await invokeTool({ params: { maxTurns: 3 } });
                assert.equal(result.isError, undefined);
                const r = result.details.results[0];
                assert.equal(r.turnLimitReached, true);
                assert.equal(r.maxTurns, 3);
                assert.match(result.content[0].text, /turn-limit summary/);
                assert.match(result.content[0].text, /\[Turn limit reached \(3 turns\)/);
                assert.equal(countRuns(), 2, "one work run stopped at the limit plus one summary run");

                // The resumed session contains 3 work turns then the injected limit
                // prompt (as a user message) and 1 summary response.
                const log = fs.readFileSync(r.logPath, "utf8");
                const entries = log
                        .trim()
                        .split("\n")
                        .filter(Boolean)
                        .map((line) => JSON.parse(line));
                const messages = entries.filter((e) => e.type === "message").map((e) => e.message);
                const assistant = messages.filter((m) => m.role === "assistant");
                const user = messages.filter((m) => m.role === "user");
                assert.equal(assistant.length, 4, "3 work turns followed by 1 summary turn");
                assert.equal(user.length, 2, "original task plus injected turn-limit prompt");
                assert.match(JSON.stringify(user[1]), /\[TURN LIMIT REACHED\]/);
                assert.match(JSON.stringify(user[1]), /work completed/);
                assert.match(JSON.stringify(user[1]), /work outstanding/);
                assert.match(JSON.stringify(user[1]), /limited or blocked progress/);
                assert.match(JSON.stringify(user[1]), /requires more turns than the limit allows/);
                assert.match(JSON.stringify(user[1]), /Reaching the limit is not a failure/);

                const runs = fs
                        .readFileSync(captureFile, "utf8")
                        .trim()
                        .split("\n")
                        .map((line) => JSON.parse(line));
                assert.equal(runs.length, 2);
                assert.match(runs[0].systemPrompt, /turn limit of 3 turns/);
                assert.match(runs[0].systemPrompt, /operational cutoff, not a target/);
                assert.match(runs[0].systemPrompt, /cut corners, or skip verification/);
                assert.equal(runs[0].noTools, false);
                assert.equal(runs[0].args.includes("--extension"), true, "work run enforces the limit in the child");
                assert.equal(runs[1].noTools, true, "summary turn must run without tools");
                assert.match(runs[1].prompt, /\[TURN LIMIT REACHED\]/);
        } finally {
                restoreEnv();
        }
});

test("re-injects the turn-limit prompt after a transient failure during the summary turn", async () => {
        counterFile = path.join(tmpRoot, "counter-summary-transient");
        const captureFile = path.join(tmpRoot, "capture-summary-transient");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        setEnv("FAKE_PI_CAPTURE_FILE", captureFile);
        setEnv("FAKE_PI_TURNS_PER_RUN", "10");
        setEnv("FAKE_PI_TURN_DELAY_MS", "30");
        setEnv("FAKE_PI_SUMMARY_TRANSIENT_FAILURES", "1");
        setEnv("PI_SUBAGENT_RETRY_BASE_MS", "20");
        setEnv("PI_SUBAGENT_RETRY_MAX_DELAY_MS", "50");
        setEnv("PI_SUBAGENT_RETRY_MAX_RESUMES", "3");
        try {
                const result = await invokeTool({ params: { maxTurns: 2 } });
                assert.equal(result.isError, undefined);
                assert.match(result.content[0].text, /turn-limit summary/);
                assert.equal(countRuns(), 3, "work run + failed summary run + successful summary run");
                const r = result.details.results[0];
                assert.equal(r.turnLimitReached, true);
                assert.equal(r.networkResumes, 1);

                const runs = fs
                        .readFileSync(captureFile, "utf8")
                        .trim()
                        .split("\n")
                        .map((line) => JSON.parse(line));
                assert.equal(runs.length, 3);
                assert.match(runs[2].prompt, /\[TURN LIMIT REACHED\]/);
                assert.doesNotMatch(runs[2].prompt, /previous assistant turn failed/);
                assert.equal(runs[2].noTools, true);
        } finally {
                restoreEnv();
        }
});

test("maxTurns: 0 disables the turn limit", async () => {
        counterFile = path.join(tmpRoot, "counter-unlimited");
        const captureFile = path.join(tmpRoot, "capture-unlimited");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", counterFile);
        setEnv("FAKE_PI_CAPTURE_FILE", captureFile);
        setEnv("FAKE_PI_TURNS_PER_RUN", "3");
        setEnv("FAKE_PI_TURN_DELAY_MS", "10");
        try {
                const result = await invokeTool({ params: { maxTurns: 0 } });
                assert.equal(result.isError, undefined);
                assert.match(result.content[0].text, /work turn 3/);
                const r = result.details.results[0];
                assert.equal(r.maxTurns, 0);
                assert.equal(r.turnLimitReached, false);
                assert.equal(countRuns(), 1);
                const run = JSON.parse(fs.readFileSync(captureFile, "utf8").trim().split("\n")[0]);
                assert.doesNotMatch(run.systemPrompt, /Turn limit/);
                assert.equal(run.args.includes("--extension"), false);
        } finally {
                restoreEnv();
        }
});

test("makes the subagent aware of its default 150-turn limit and honours a maxTurns override", async () => {
        const defaultCounter = path.join(tmpRoot, "counter-default-limit");
        const defaultCapture = path.join(tmpRoot, "capture-default-limit");
        setEnv("PI_CODING_AGENT_DIR", agentDir);
        setEnv("FAKE_PI_RUN_COUNTER", defaultCounter);
        setEnv("FAKE_PI_CAPTURE_FILE", defaultCapture);
        try {
                counterFile = defaultCounter;
                const defaultResult = await invokeTool();
                assert.equal(defaultResult.isError, undefined);
                const defaultRun = JSON.parse(fs.readFileSync(defaultCapture, "utf8").trim().split("\n")[0]);
                assert.match(defaultRun.systemPrompt, /turn limit of 150 turns/);

                const overrideCounter = path.join(tmpRoot, "counter-override-limit");
                const overrideCapture = path.join(tmpRoot, "capture-override-limit");
                setEnv("FAKE_PI_RUN_COUNTER", overrideCounter);
                setEnv("FAKE_PI_CAPTURE_FILE", overrideCapture);
                counterFile = overrideCounter;
                const overrideResult = await invokeTool({ params: { maxTurns: 7 } });
                assert.equal(overrideResult.isError, undefined);
                const overrideRun = JSON.parse(fs.readFileSync(overrideCapture, "utf8").trim().split("\n")[0]);
                assert.match(overrideRun.systemPrompt, /turn limit of 7 turns/);
                assert.doesNotMatch(overrideRun.systemPrompt, /150 turns/);
                assert.equal(overrideResult.details.results[0].maxTurns, 7);
        } finally {
                restoreEnv();
        }
});
