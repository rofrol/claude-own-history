// bin/claude run for real, with a script standing in for Claude. A terminal is
// needed for the interactive path, so `script` gives the wrapper a pty.
const { test, expect } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");

const wrapper = path.join(__dirname, "..", "bin", "claude");

function run(args, extraEnv = {}, report) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coh-"));
  const out = path.join(dir, "argv.json");
  const fake = path.join(dir, "real");
  fs.writeFileSync(
    fake,
    `#!/bin/sh\njq -n --arg bun "\${BUN_OPTIONS-}" '{argv: $ARGS.positional, bun: $bun, real: env.CLAUDE_OWN_HISTORY_REAL}' --args -- "$@" >'${out}'\n`,
    { mode: 0o755 },
  );
  const env = { ...process.env, XDG_STATE_HOME: dir, CLAUDE_OWN_HISTORY_REAL: fake, ...extraEnv };
  delete env.BUN_OPTIONS;
  delete env.CLAUDE_OWN_HISTORY_MAILBOX;
  const command =
    process.platform === "darwin"
      ? ["script", "-q", "/dev/null", wrapper, ...args]
      : ["script", "-qec", [wrapper, ...args].map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(" "), "/dev/null"];
  Bun.spawnSync(command, { env, stdin: "ignore" });
  const result = JSON.parse(fs.readFileSync(report ?? out, "utf8"));
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

const settingsOf = (argv) => argv.filter((a, i) => argv[i - 1] === "--settings").map((a) => JSON.parse(a));

test("adds its hook and the preload", () => {
  const { argv, bun } = run([]);
  expect(settingsOf(argv)[0].hooks.SessionStart).toHaveLength(1);
  expect(bun).toContain("lib/preload.js");
});

test("merges the caller's --settings into one flag and keeps other arguments", () => {
  const mine = { model: "x", hooks: { Stop: [1], SessionStart: [2] } };
  const prompt = "two words\nand a line";
  const { argv } = run(["--append-system-prompt", prompt, "--settings", JSON.stringify(mine), "--resume"]);
  expect(argv.filter((a) => a.startsWith("--settings"))).toHaveLength(1);
  const [merged] = settingsOf(argv);
  expect(merged.model).toBe("x");
  expect(merged.hooks.Stop).toEqual([1]);
  expect(merged.hooks.SessionStart).toHaveLength(2);
  expect(argv.slice(2)).toEqual(["--append-system-prompt", prompt, "--resume"]);
});

test("runs untouched when the caller's settings cannot be merged", () => {
  const args = ["--settings", "/no/such/file"];
  const { argv, bun } = run(args);
  expect(argv).toEqual(args);
  expect(bun).toBe("");
});

test("print mode is untouched", () => {
  const { argv } = run(["-p", "hi"]);
  expect(argv).toEqual(["-p", "hi"]);
});

test("a second pass through the wrapper wraps once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coh-picker-"));
  const picker = path.join(dir, "picker");
  fs.writeFileSync(
    picker,
    `#!/bin/sh\nreal=$FINAL\nunset FINAL\nCLAUDE_OWN_HISTORY_REAL=$real exec '${wrapper}' "$@"\n`,
    { mode: 0o755 },
  );
  const final = path.join(dir, "final");
  const out = path.join(dir, "argv.json");
  fs.writeFileSync(
    final,
    `#!/bin/sh\njq -n --arg bun "\${BUN_OPTIONS-}" '{argv: $ARGS.positional, bun: $bun, real: env.CLAUDE_OWN_HISTORY_REAL}' --args -- "$@" >'${out}'\n`,
    { mode: 0o755 },
  );
  const { argv, bun } = run([], { CLAUDE_OWN_HISTORY_REAL: picker, FINAL: final }, out);
  fs.rmSync(dir, { recursive: true, force: true });
  expect(settingsOf(argv)).toHaveLength(1);
  expect(settingsOf(argv)[0].hooks.SessionStart).toHaveLength(1);
  expect(bun.match(/--preload/g)).toHaveLength(1);
});

test("does not pass CLAUDE_OWN_HISTORY_REAL on, filtered or not", () => {
  expect(run([]).real).toBeNull();
  expect(run(["-p", "hi"]).real).toBeNull();
  expect(run(["mcp", "list"]).real).toBeNull();
  expect(run(["--settings", "/no/such/file"]).real).toBeNull();
});
