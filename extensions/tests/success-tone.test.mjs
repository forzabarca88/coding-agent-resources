/**
 * Security test for the success-tone extension's temp file.
 *
 * The extension writes a precomputed WAV to disk for players that need a
 * file path instead of stdin. That write must never land on a predictable
 * path in a world-writable directory: /tmp is shared, so anyone with a local
 * account can pre-create a fixed path there as a symlink to any file this
 * user can write (~/.bashrc, ~/.ssh/authorized_keys, ...) and the extension
 * would follow the link and clobber that file.
 *
 * This drives the real extension with a fake pi and a fake player, planting
 * exactly that symlink, and asserts the target survives untouched while the
 * WAV is written into a private, owner-only directory that is removed again
 * at session shutdown.
 *
 * Run: node --test extensions/tests/success-tone.test.mjs
 * (Node >= 23.6 runs the .ts extension natively via type stripping)
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import successToneExtension from "../success-tone.ts";

/** Wait until `fn()` returns a truthy value, or fail after ~5s. */
async function waitFor(fn) {
	const deadline = Date.now() + 5000;
	for (;;) {
		const value = fn();
		if (value) return value;
		if (Date.now() > deadline) throw new Error("timed out waiting for condition");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

test("the WAV is written to a private directory, never to a symlinked shared path", async () => {
	// ARRANGE
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "success-tone-test-"));
	const fakeBin = path.join(root, "bin");
	const marker = path.join(root, "played.txt");
	const victim = path.join(root, "victim.txt");
	const legacyPath = path.join(os.tmpdir(), "pi-success-tone.wav");

	fs.mkdirSync(fakeBin);
	fs.writeFileSync(victim, "ORIGINAL");
	// "aplay" is the first player that takes a file path rather than stdin, so
	// it drives the on-disk branch. It records the path it was handed.
	fs.writeFileSync(
		path.join(fakeBin, "aplay"),
		`#!/bin/sh\nprintf '%s' "$1" > '${marker}'\n`,
		{ mode: 0o755 },
	);
	// Plant the attack: the pre-fix fixed path, redirected at a writable file.
	fs.rmSync(legacyPath, { force: true });
	fs.symlinkSync(victim, legacyPath);

	const handlers = new Map();
	successToneExtension({
		on: (type, handler) => handlers.set(type, handler),
		registerCommand: () => {},
	});

	const ctx = { hasUI: true, ui: { notify: () => {} } };
	const savedPath = process.env.PATH;
	process.env.PATH = fakeBin;

	try {
		// ACT
		await handlers.get("agent_end")({}, ctx);
		const played = await waitFor(() => {
			try {
				return fs.readFileSync(marker, "utf8");
			} catch {
				return "";
			}
		});

		// ASSERT: the symlink target was not clobbered, and the link survived.
		assert.equal(fs.readFileSync(victim, "utf8"), "ORIGINAL");
		assert.equal(fs.readlinkSync(legacyPath), victim);

		// The WAV went somewhere private instead: an unpredictable directory
		// readable only by its owner, holding an owner-only file.
		assert.notEqual(played, legacyPath);
		const dir = path.dirname(played);
		assert.match(dir, /pi-success-tone-/);
		assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
		assert.equal(fs.statSync(played).mode & 0o777, 0o600);

		// ACT + ASSERT: shutdown does not leave the private directory behind.
		await handlers.get("session_shutdown")({}, ctx);
		assert.equal(fs.existsSync(dir), false);
	} finally {
		process.env.PATH = savedPath;
		fs.rmSync(legacyPath, { force: true });
		fs.rmSync(root, { recursive: true, force: true });
	}
});