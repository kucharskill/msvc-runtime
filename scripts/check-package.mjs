import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };

const npm = process.env.npm_execpath;
const npx = join(dirname(npm), "npx-cli.js");
const tmp = resolve(".tmp");
mkdirSync(tmp, { recursive: true });
const cwd = mkdtempSync(join(tmp, "consumer "));
const env = {
  ...process.env, TEMP: cwd, TMP: cwd, TMPDIR: cwd, npm_config_cache: join(cwd, "npm-cache"),
  npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false",
};
function run(exe, args, options = {}) {
  const result = spawnSync(exe, args, { env, cwd, encoding: "utf8", windowsHide: true, ...options });
  if (result.error) throw result.error;
  return result;
}
function success(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout.trim();
}

try {
  writeFileSync(join(cwd, "package.json"), '{"name":"consumer","private":true}');
  const [pack] = Object.values(JSON.parse(success(run(process.execPath,
    [npm, "pack", "--json", "--ignore-scripts", "--pack-destination", cwd], { cwd: process.cwd() }))));
  const archive = join(cwd, pack.filename);
  assert.equal(pack.integrity, "sha512-" + createHash("sha512").update(readFileSync(archive)).digest("base64"));
  assert.deepEqual(pack.files.map(f => f.path).sort(), [
    "README.md", "cli.js", "modules/cache.js", "modules/media.js", "modules/toolsets.js",
    "modules/v110-x86.json", "modules/v110-x86.txt", "package.json",
  ]);
  const cli = (...args) => run(process.execPath, [
    npx, "-y", "--offline", "--package=./" + pack.filename, "--", pkg.name, ...args,
  ]);
  assert.equal(success(cli("--version")), pkg.version);
  assert.match(success(cli("--help")), /^Usage: msvc-runtime/);
  assert.equal(cli("v110", "--arch", "x64", "cl").status, 1);
  console.log(pack.filename, pack.integrity, pack.files.length, "files");
  // With --live, only run under existing rights to both Microsoft products.
  if (process.argv.includes("--live")) {
    const text = readFileSync("README.md", "utf8").replaceAll("\r", "").split("```cpp\n")[1].split("```")[0];
    writeFileSync(join(cwd, "test.cpp"), text);
    const compile = cli("v110", "cl", "/c", "/EHsc", "test.cpp");
    success(compile);
    assert.match(compile.stderr + compile.stdout, /17\.00\.50727\.1 for x86/);
    const link = cli("v110", "link", "test.obj");
    success(link);
    assert.match(link.stderr + link.stdout, /11\.00\.50727\.1/);
    const program = join(cwd, "test.exe");
    function checkProgram() {
      const image = readFileSync(program);
      assert.equal(image.readUInt16LE(image.readUInt32LE(60) + 4), 0x14c);
      assert.equal(success(run(program, [])), "170050727 4 1");
    }
    checkProgram();
    const info = () => JSON.parse(success(cli("v110", "info")));
    const old = info();
    assert.equal(dirname(old.root), join(cwd, "msvc-runtime/v110/x86/sdk-8.0"));
    const past = new Date(Date.now() - 7 * 86400000);
    utimesSync(join(dirname(old.root), "current"), past, past);
    const block = join(cwd, "offline.cjs");
    writeFileSync(block, `const fail = () => { throw Error("network disabled in test"); };
global.fetch = require("node:net").Socket.prototype.connect = fail;`);
    env.NODE_OPTIONS = '--require="' + block.replaceAll("\\", "/") + '"';
    assert.equal(info().root, old.root);
    const failed = cli("v110", "--reinstall", "info");
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /network disabled in test/);
    assert.equal(info().root, old.root);
    rmSync(program);
    success(cli("v110", "--arch", "x86", "cl", "/EHsc", "test.cpp"));
    checkProgram();
    assert.equal(cli("v110", "cl", "/c", "missing.cpp").status, 2);
    assert.equal(cli("v110", "--", "cmd.exe", "/d", "/c", "exit", "37").status, 37);
    delete env.NODE_OPTIONS;
    rmSync(program);
    success(cli("v110", "--reinstall", "cl", "/EHsc", "test.cpp"));
    checkProgram();
    assert.notEqual(info().root, old.root);
    console.log("Verified x86 cl, link, PE, WinAPI, offline reuse, exit codes, rollback and reinstall.");
  }
} finally {
  rmSync(cwd, { force: true, recursive: true, maxRetries: 5 });
}
