import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { ensure, digest } from "../modules/cache.js";

// Give the CLI a tiny verified fixture in a separate process. The production
// entry point has no environment switch to change the trusted manifest.
async function fixture(t) {
  await mkdir(".tmp", { recursive: true });
  const cwd = await mkdtemp(resolve(".tmp", "child test "));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const signal = new AbortController().signal;
  const hash = await digest(cwd, signal);
  const base = join(cwd, "msvc-runtime/v110/x86/sdk-8.0");
  await ensure({ base, signal, spec: { media: { digest: hash } }, install: async () => {} });
  const preload = join(cwd, "fixture.mjs");
  const module = new URL("../modules/toolsets.js", import.meta.url);
  await writeFile(preload, `
    import { parse } from "${module.href}";
    import { existsSync } from "node:fs";
    parse(["v110x86", "info"]).spec.media.digest = "${hash}";
    global.fetch = () => { throw Error("unexpected request"); };
    if (process.argv.includes("interrupt")) {
      const timer = setInterval(() => {
        if (!existsSync("ready")) return;
        clearInterval(timer);
        process.emit("SIGINT");
      }, 10);
      timer.unref();
    }`);
  function run(code, ...args) {
    const result = spawnSync(process.execPath, [
      "--import", "./fixture.mjs", resolve("cli.js"), "v110x86", "--", process.execPath, "-e", code, "--", ...args,
    ], { cwd, env: { ...process.env, TEMP: cwd, TMP: cwd, TMPDIR: cwd },
      input: "input", encoding: "utf8", timeout: 15000, windowsHide: true });
    if (result.error) throw result.error;
    return result;
  }
  return { cwd, run };
}

test("pass through the current directory, arguments, streams and exit code", async t => {
  const { cwd, run } = await fixture(t);
  const args = ["--reinstall", "a b", "--", "", "x&y", 'with"quote', "--arch"];
  const result = run(`
    const input = require("node:fs").readFileSync(0, "utf8");
    console.log(JSON.stringify([process.cwd(), process.argv.slice(1), input, process.env.Platform]));
    process.stderr.write("diagnostic");
    process.exitCode = 42;`, ...args);
  assert.equal(result.status, 42, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [cwd, args, "input", "Win32"]);
  assert.equal(result.stderr, "diagnostic");
});

test("an interrupt during execution stops the child and returns 130", async t => {
  const { run } = await fixture(t);
  const result = run(`
    require("node:fs").writeFileSync("ready", "yes");
    setTimeout(() => process.exit(9), 5000);`, "interrupt");
  assert.equal(result.status, 130, result.stderr);
});
