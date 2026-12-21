import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parse, environment } from "../modules/toolsets.js";
import { ensure, digest } from "../modules/cache.js";
import { download, mapping } from "../modules/media.js";

const { spec } = parse(["v110x86", "info"]);
test("select exactly one variant and stop parsing at the command", () => {
  const args = ["/c", "a b.cpp", "--arch", "arm", "--reinstall", "--", ""];
  assert.deepEqual(parse(["v110x86", "CL.exe", ...args]),
    { spec, reinstall: false, tool: "cl", args });
  assert.deepEqual(parse(["v110x86", "--reinstall", "--", "cmd.exe", ...args]),
    { spec, reinstall: true, command: "cmd.exe", args });
  for (const invalid of ["", "cl", "v110", "v111 cl", "v110 --arch arm64 cl", "v110 --arch",
    "v110 --arch x86 --arch x86 cl", "v110x86 --", "v110x86 info foo", "v110x86 ../cl", "v110x86 --unknown link"])
    assert.throws(() => parse(invalid.split(" ")));
});

test("replace inherited build paths without touching the caller", () => {
  const env = Object.freeze({ Path: "other", Lib: "old", Include: "old", libpath: "old", X: "keep",
    VCToolsInstallDir: "other", WindowsSDKVersion: "10" });
  const child = environment(spec, { root: "C:\\test dir", sdkRoot: "C:\\kit" }, env);
  assert.match(child.PATH, /^C:\\test dir\\VC\\bin;.*;other$/);
  assert.equal(child.X, "keep");
  assert.equal(child.WindowsSDKVersion, "8.0\\");
  assert.equal(child.VCToolsInstallDir, undefined);
  assert.ok(!Object.values(child).includes("old"));
  assert.equal(child.LIB, child.LIBPATH);
  assert.equal(child.Path, undefined);
});

for (const arch of ["x86", "x64"]) test("v110 " + arch + " maps unique files from the Professional ISO", async () => {
  const { spec } = parse(["v110" + arch, "info"]);
  assert.ok(spec.media.url.endsWith("/VS2012_PRO_enu.iso"));
  const groups = mapping(await readFile(spec.layout, "utf8"));
  const paths = new Set();
  assert.equal(groups.size, spec.media.catalog.length);
  assert.equal(new URL(spec.media.url).origin, "https://download.microsoft.com");
  for (const item of spec.media.catalog) {
    assert.ok(item.start > 0 && item.start + item.size <= spec.media.length);
    assert.match(item.sha256, /^[a-f0-9]{64}$/);
    for (const [, path] of groups.get(item.start)) {
      assert.ok(!paths.has(path.toLowerCase()));
      paths.add(path.toLowerCase());
    }
  }
  const target = arch === "x64" ? "amd64/" : "";
  for (const path of [spec.bin + "/cl.exe", spec.bin + "/link.exe", "VC/include/iostream",
    "VC/lib/" + target + "libcmt.lib", "VC/atlmfc/lib/" + target + "atls.lib",
    "DIA SDK/bin/" + target + "msdia110.dll", "DIA SDK/lib/" + target + "diaguids.lib",
    "SDK/include/um/windows.h", "SDK/lib/win8/um/" + arch + "/kernel32.lib"])
    assert.ok(paths.has(path.toLowerCase()), path);
  assert.throws(() => mapping("[1]\nk ../escape"));
});

test("reject wrong ranges, missing bytes, redirects and altered content", async () => {
  const signal = new AbortController().signal;
  const item = { start: 1, size: 3, sha256: createHash("sha256").update("xyz").digest("hex") };
  const media = { url: "https://example.invalid", length: 9 };
  function run(data, status = 206, range = "bytes 1-3/9") {
    return download(media, item, signal, async (url, options) => {
      assert.equal(url, media.url);
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Range, "bytes=1-3");
      return new Response(data, { status, headers: { "content-length": 3, "content-range": range } });
    });
  }
  assert.equal((await run("xyz")).toString(), "xyz");
  await assert.rejects(run("abc"), /Integrity/);
  await assert.rejects(run("xy"), /Integrity/);
  await assert.rejects(run("xyz", 206, "bytes 0-2/9"), /range/);
  for (const code of [200, 302, 416]) await assert.rejects(run("xyz", code), /range/);
});

test("download timeout resets on data and identifies a stalled request", async t => {
  const signal = new AbortController().signal;
  const item = { url: "https://example.invalid/test.cab", size: 2,
    sha256: createHash("sha256").update("ab").digest("hex") };
  let now = 0, deadline, expire;
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    assert.equal(delay, 120_000);
    expire = callback;
    deadline = now + delay;
    return { refresh() { deadline = now + delay; } };
  });
  const request = async (_, { signal }) => ({
    status: 200, headers: new Headers({ "content-length": "2" }),
    body: (async function* () {
      for (const byte of ["a", "b"]) {
        now += 90_000;
        if (now >= deadline) expire();
        signal.throwIfAborted();
        yield Buffer.from(byte);
      }
    })(),
  });
  const sizes = [];
  assert.equal((await download({}, item, signal, request, n => sizes.push(n))).toString(), "ab");
  assert.deepEqual(sizes, [1, 1]);
  await assert.rejects(download({}, item, signal, async (_, { signal }) => {
    expire();
    signal.throwIfAborted();
  }), /No data for 120 seconds: test.cab/);
});

async function fixture(t) {
  await mkdir(".tmp", { recursive: true });
  const temp = await mkdtemp(resolve(".tmp", "fixture-"));
  t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 5 }));
  const base = join(temp, "cache");
  const install = async (_, root) => writeFile(join(root, "tool"), "ok");
  await install(null, temp);
  const signal = new AbortController().signal;
  return { base, spec: { media: { digest: await digest(temp, signal) } }, install, signal };
}

test("installation is silent for 30 seconds and reports progress only on stderr", async t => {
  const cfg = await fixture(t);
  const lines = [];
  const stderr = console.error;
  t.mock.method(console, "error", (line, ...args) => {
    if (String(line).startsWith("[msvc ")) lines.push(line);
    else stderr(line, ...args);
  });
  t.mock.timers.enable({ apis: ["setInterval"] });
  Object.assign(cfg.spec, { version: "v143", arch: "x64" });
  cfg.spec.media.catalog = [{ size: 2000000 }, { size: 1000000 }];
  await ensure({ ...cfg, install: async (spec, root, work, signal, progress) => {
    progress(1000000);
    t.mock.timers.tick(29999);
    assert.equal(lines.length, 0);
    t.mock.timers.tick(1);
    progress(2000000);
    t.mock.timers.tick(30000);
    await cfg.install(spec, root);
  } });
  t.mock.timers.tick(30000);
  assert.deepEqual(lines, ["[msvc v143x64] Downloading 1.0 / 3.0 MB",
    "[msvc v143x64] Extracting and verifying files", "[msvc v143x64] Ready"]);
});

test("simultaneous cold starts install once and a week-old cache stays offline", async t => {
  const cfg = await fixture(t);
  let calls = 0;
  const start = () => ensure({ ...cfg, install: async (...args) => {
    calls++;
    await sleep(50);
    await cfg.install(...args);
  } });
  const roots = await Promise.all([start(), start(), start()]);
  assert.equal(new Set(roots).size, 1);
  const old = new Date(Date.now() - 7 * 86400000);
  await utimes(join(cfg.base, "current"), old, old);
  await utimes(join(roots[0], "tool"), old, old);
  assert.equal(await start(), roots[0]);
  assert.equal(calls, 1);
});

test("recover missing, modified and injected files, then force a new generation", async t => {
  const cfg = await fixture(t);
  let root = await ensure(cfg);
  for (const mutate of [file => rm(file), file => writeFile(file, "no"), file => writeFile(file + ".dll", "no")]) {
    await mutate(join(root, "tool"));
    const next = await ensure(cfg);
    assert.notEqual(next, root);
    root = next;
  }
  const next = await ensure({ ...cfg, reinstall: true });
  assert.notEqual(next, root);
  assert.equal(await readFile(join(root, "tool"), "utf8"), "ok");
  assert.equal(await ensure(cfg), next);
});

test("failed, corrupt and cancelled reinstall leave the working copy intact", async t => {
  const cfg = await fixture(t);
  const root = await ensure(cfg);
  const controller = new AbortController();
  for (const install of [
    async () => { throw Error("network down"); },
    async () => {},
    async (...args) => { await cfg.install(...args); controller.abort(); },
  ]) {
    await assert.rejects(ensure({ ...cfg, reinstall: true, signal: controller.signal, install }));
    assert.equal(await ensure(cfg), root);
    assert.equal((await readdir(cfg.base)).length, 2);
  }
});
