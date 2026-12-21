import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { checkArchive } from "./package-files.mjs";
import { copyFileSync, existsSync } from "node:fs";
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

function machine(path) {
  const image = readFileSync(path);
  return image.readUInt16LE(image.readUInt32LE(60) + 4);
}

function checkLibraries(info) {
  assert.equal(machine(info.dia.dll), info.arch === "x64" ? 0x8664 : 0x14c);
  assert.ok(info.atlmfc.atl && info.atlmfc.mfc);
  for (const file of [join(info.dia.include, "dia2.h"), join(info.dia.lib, "diaguids.lib"),
    join(info.atlmfc.include, "afxwin.h"), join(info.atlmfc.lib, "atls.lib"),
    join(info.atlmfc.lib, "uafxcw.lib"), ...Object.values(info.tools)])
    assert.ok(existsSync(file), file);
}

try {
  writeFileSync(join(cwd, "package.json"), '{"name":"consumer","private":true}');
  const [pack] = Object.values(JSON.parse(success(run(process.execPath,
    [npm, "pack", "--json", "--ignore-scripts", "--pack-destination", cwd], { cwd: process.cwd() }))));
  const archive = join(cwd, pack.filename);
  assert.equal(pack.integrity, checkArchive(process.cwd(), archive));
  const cli = (...args) => run(process.execPath, [
    npx, "-y", "--offline", "--package=./" + pack.filename, "--", pkg.name, ...args,
  ]);
  assert.equal(success(cli("--version")), pkg.version);
  const help = success(cli("--help"));
  assert.ok(help.startsWith("Usage: <id>"));
  assert.ok(help.includes("--versions"));
  const versions = success(cli("--versions")).split(/\r?\n/);
  const targets = [...help.matchAll(/\| MSVC ([\d.]+) \| Windows SDK ([\d.]+) \| (\w+)/g)];
  assert.ok(targets.length > 0);
  assert.deepEqual(versions.map(line => line.split(/\s+/)), targets.map(([, compiler, sdk, id]) =>
    [id, "MSVC", compiler, "Windows", "SDK", sdk]));
  assert.equal(cli("--versions", "info").status, 1);
  for (const entry of ["v110 x86", "v110 x64", "v143 x64", "v143 x86", "ml64.exe", "dumpbin.exe"])
    assert.ok(help.includes(entry));
  assert.doesNotMatch(help, /Legacy:|--arch|default x86/);
  for (const version of ["v110", "v143"]) {
    assert.equal(cli(version, "info").status, 1);
    assert.equal(cli(version, "--arch", "x64", "cl").status, 1);
  }
  for (const id of ["v110x86", "v110x64", "v143x86", "v143x64"]) {
    assert.ok(help.includes(id));
    const selected = success(cli(id, "--help"));
    assert.ok(selected.includes("Warning:"));
    assert.ok(selected.includes("  cl /?"));
    assert.doesNotMatch(selected, /msvc-runtime|chub/);
  }
  assert.equal(existsSync(join(cwd, "msvc-runtime")), false);
  console.log(pack.filename, pack.integrity, pack.files.length, "files");
  // Only run live builds under existing rights to the selected Microsoft products.
  if (process.argv.includes("--live") || process.argv.includes("--live-v143")) {
    const text = readFileSync("README.md", "utf8").replaceAll("\r", "").split("```cpp\n")[1].split("```")[0];
    writeFileSync(join(cwd, "test.cpp"), text);
  }
  if (process.argv.includes("--live-v143")) {
    const program = join(cwd, "test.exe");
    for (const arch of ["x64", "x86"]) {
      const args = ["v143" + arch];
      const info = () => JSON.parse(success(cli(...args, "info")));
      const native = info();
      assert.equal(native.arch, arch);
      assert.equal(native.sdk, "10.0.26100.0");
      const check = () => {
        const image = readFileSync(program);
        assert.equal(image.readUInt16LE(image.readUInt32LE(60) + 4), arch === "x64" ? 0x8664 : 0x14c);
        assert.equal(success(run(program, [])), arch === "x64" ? "194435230 8 1" : "194435230 4 1");
        rmSync(program);
      };
      success(cli(...args, "cl", "/c", "/EHsc", "test.cpp"));
      success(cli(...args, "link", "test.obj"));
      check();
      // Hide installed VS instances only from the packed wrapper, keeping the real SDK and OS intact.
      const preload = join(cwd, "no-vs.cjs");
      writeFileSync(preload, `if (require("node:path").basename(process.argv[1] || "") === "cli.js" && process.argv[2] === "${args[0]}") {
        for (const key of ["ProgramFiles(x86)", "ProgramFiles", "ProgramW6432", "VSINSTALLDIR", "VCINSTALLDIR", "VCToolsInstallDir"])
          process.env[key] = process.cwd();
        process.env.PATH = process.env.SystemRoot + "/System32";
        if (process.env.BLOCK_DOWNLOADS) global.fetch = () => { throw Error("unexpected download"); };
      }`);
      env.NODE_OPTIONS = '--require="' + preload.replaceAll("\\", "/") + '"';
      const cached = info();
      assert.equal(cached.source, "cache");
      checkLibraries(cached);
      assert.equal(dirname(cached.root), join(cwd, "msvc-runtime/v143", arch, "sdk-10.0.26100.0"));
      env.BLOCK_DOWNLOADS = "1";
      success(cli(...args, "cl", "/EHsc", "test.cpp"));
      success(cli(...args, "dumpbin", "/headers", "test.exe"));
      check();
      delete env.BLOCK_DOWNLOADS;
      delete env.NODE_OPTIONS;
      assert.equal(info().root, cached.root);
      console.log("Verified v143", arch, native.source, "and offline cache.");
    }
  }
  if (process.argv.includes("--live")) {
    const x64 = ["v110x64"];
    const target = JSON.parse(success(cli(...x64, "info")));
    assert.equal(target.arch, "x64");
    success(cli(...x64, "cl", "/c", "/EHsc", "test.cpp"));
    success(cli(...x64, "link", "test.obj"));
    const exe = join(cwd, "test.exe");
    assert.equal(machine(exe), 0x8664);
    assert.equal(success(run(exe, [])), "170050727 8 1");
    rmSync(exe);
    console.log("Verified v110 x64 compiler, linker, PE and WinAPI.");
    const compile = cli("v110x86", "cl", "/c", "/EHsc", "test.cpp");
    success(compile);
    assert.match(compile.stderr + compile.stdout, /17\.00\.50727\.1/);
    const link = cli("v110x86", "link", "test.obj");
    success(link);
    assert.match(link.stderr + link.stdout, /11\.00\.50727\.1/);
    const program = join(cwd, "test.exe");
    function checkProgram() {
      const image = readFileSync(program);
      assert.equal(image.readUInt16LE(image.readUInt32LE(60) + 4), 0x14c);
      assert.equal(success(run(program, [])), "170050727 4 1");
    }
    checkProgram();
    const info = () => JSON.parse(success(cli("v110x86", "info")));
    const old = info();
    assert.equal(old.arch, "x86");
    for (const info of [old, target]) if (info.source === "cache") checkLibraries(info);
    if (old.source === "cache") {
      assert.equal(dirname(old.root), join(cwd, "msvc-runtime/v110/x86/sdk-8.0"));
      const past = new Date(Date.now() - 7 * 86400000);
      utimesSync(join(dirname(old.root), "current"), past, past);
    }
    const block = join(cwd, "offline.cjs");
    writeFileSync(block, `const fail = () => { throw Error("network disabled in test"); };
global.fetch = require("node:net").Socket.prototype.connect = fail;`);
    env.NODE_OPTIONS = '--require="' + block.replaceAll("\\", "/") + '"';
    assert.equal(info().root, old.root);
    assert.equal(JSON.parse(success(cli(...x64, "info"))).root, target.root);
    const failed = cli("v110x86", "--reinstall", "info");
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /network disabled in test/);
    assert.equal(info().root, old.root);
    rmSync(program);
    success(cli("v110x86", "cl", "/EHsc", "test.cpp"));
    checkProgram();
    assert.equal(cli("v110x86", "cl", "/c", "missing.cpp").status, 2);
    assert.equal(cli("v110x86", "--", "cmd.exe", "/d", "/c", "exit", "37").status, 37);
    delete env.NODE_OPTIONS;
    rmSync(program);
    success(cli("v110x86", "--reinstall", "cl", "/EHsc", "test.cpp"));
    checkProgram();
    assert.notEqual(info().root, old.root);
    assert.equal(info().source, "cache");
    checkLibraries(info());
    console.log("Verified x86 cl, link, PE, WinAPI, offline reuse, exit codes, rollback and reinstall.");
  }
  copyFileSync(archive, join(tmp, pack.filename));
} finally {
  rmSync(cwd, { force: true, recursive: true, maxRetries: 5 });
}
