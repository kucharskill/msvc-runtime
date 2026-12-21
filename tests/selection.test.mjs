import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { digest, ensure } from "../modules/cache.js";
import { details, required, resolveRuntime, system } from "../modules/resolve.js";
import { environment, executable, parse, usage, toolsetHelp } from "../modules/toolsets.js";
import { download, mapping } from "../modules/media.js";

const variants = [["v110", "x86"], ["v110", "x64"], ["v143", "x64"], ["v143", "x86"]];
const hash = data => createHash("sha256").update(data).digest("hex");

test("explicit IDs select the exact target and forward everything after the tool", () => {
  const args = ["a b.cpp", "/?", "--reinstall", "--arch", "x64", "--", "", "--help", "info"];
  for (const [version, arch] of variants) {
    const id = version + arch;
    const { spec } = parse([id, "info"]);
    assert.equal(spec.version, version);
    assert.equal(spec.arch, arch);
    for (const action of ["cl", "info", "--help", "--"]) {
      assert.throws(() => parse([version, action]), /supported ID/);
      assert.throws(() => parse([version, "--arch", arch, action]), /supported ID/);
    }
    for (const flags of [[], ["--reinstall"]]) {
      for (const tail of [["info"], ["--", "cmd.exe", ...args], ["--help"],
        ...[...spec.tools.keys()].map(name => [name + ".exe", ...args])]) {
        const result = parse([id, ...flags, ...tail]);
        assert.equal(result.spec, spec);
        if (result.tool) assert.deepEqual(result.args, args);
        if (!result.help) assert.equal(result.reinstall, flags.length > 0);
      }
    }
    for (const tail of [[], ["--"], ["info", "--reinstall"], ["--reinstall", "--reinstall", "cl"],
      ["--arch", arch, "info"], ["--reinstall", "--arch", "x64", "cl"], [arch === "x86" ? "ml64" : "ml"]])
      assert.throws(() => parse([id, ...tail]));
  }
  for (const id of ["v110x32", "v143arm64", "v142x64", "v143x64x86", "x86", "v110x"])
    assert.throws(() => parse([id, "info"]));
});

test("main help preserves the compiler version patterns and lists each tool once", () => {
  const help = usage();
  assert.equal(help.match(/^[ \t]*v110[ \t]+x86\b[^|\r\n]*\|[ \t]*MSVC[ \t]+([0-9]+(?:\.[0-9]+)+)[ \t]*\|/m)?.[1], "17.00.50727.1");
  assert.equal(help.match(/^[ \t]*v143[ \t]+x64\b[^|\r\n]*\|[ \t]*MSVC[ \t]+([0-9]+(?:\.[0-9]+)+)[ \t]*\|/m)?.[1], "19.44.35230");
  const tools = help.match(/\b\w+\.exe\b/g);
  assert.equal(new Set(tools).size, tools.length);
  for (const [version, arch] of variants) {
    const id = version + arch;
    const { spec } = parse([id, "info"]);
    assert.ok(help.includes([version + " " + arch, "MSVC " + spec.compiler, "Windows SDK " + spec.sdk, id].join(" | ")));
  }
});

test("help lists Professional libraries and download commands only for matching targets", () => {
  const main = usage();
  for (const [version, arch] of variants) {
    const id = version + arch;
    const selected = toolsetHelp(parse([id, "--help"]).spec);
    for (const name of ["DIA SDK", "ATL", "MFC"]) {
      assert.ok(main.includes(name));
      assert.equal(selected.includes(name), version === "v110");
    }
    const command = id + " --reinstall info";
    assert.equal(main.includes(command), version === "v110");
    assert.deepEqual(selected.match(/v\d+x\d+ --reinstall info/g) ?? [], version === "v110" ? [command] : []);
  }
});

test("toolset help describes the selected architecture and preserves native help flags", () => {
  for (const [version, arch] of variants) {
    const args = [version + arch];
    const { spec, help } = parse([...args, "--reinstall", "--help"]);
    assert.equal(help, true);
    const output = toolsetHelp(spec);
    assert.ok(output.startsWith(`MSVC ${version} | ${arch} | Windows SDK ${spec.sdk}`));
    assert.deepEqual(output.match(/\w+\.exe/g), [...spec.tools.keys()].map(name => name + ".exe"));
    assert.doesNotMatch(output, /undefined/);
    assert.doesNotMatch(output, /msvc-runtime|chub/);
    const examples = output.split("Example arguments:\n")[1].split("\n").map(line => line.trim());
    assert.deepEqual(examples, ["cl /?", "link /?", "dumpbin /?"]);
    for (const line of examples) {
      const example = parse([...args, ...line.split(" ")]);
      assert.equal(example.spec, spec);
      assert.deepEqual(example.args, ["/?"]);
    }
    assert.deepEqual(parse([...args, "cl", "--help"]).args, ["--help"]);
    assert.deepEqual(parse([...args, "--", "cmd.exe", "/?"]).args, ["/?"]);
  }
  assert.throws(() => parse(["v110", "--arch", "arm64", "--help"]));
});

test("help lists exactly the supported variants and tools without resolving them", () => {
  const help = usage();
  assert.doesNotMatch(help, /Legacy:|--arch|default x86/);
  for (const [version, arch] of variants) {
    const { spec } = parse([version + arch, "info"]);
    assert.ok(help.includes(version + " " + arch));
    assert.ok(help.includes(spec.compiler) && help.includes(spec.sdk));
    for (const name of spec.tools.keys()) {
      assert.ok(help.includes(name + ".exe"));
      const args = ["--help", "--arch", "x86", "--reinstall", "/c"];
      const cmd = parse([version + arch, name + ".exe", ...args]);
      assert.deepEqual(cmd.args, args);
      assert.equal(cmd.tool, name);
    }
    assert.equal(spec.tools.has("ml64"), arch === "x64");
    assert.equal(spec.tools.has("ml"), arch === "x86");
  }
  assert.throws(() => parse(["v143", "--arch", "arm64", "cl"]));
  assert.throws(() => parse(["v143x86", "ml64"]));
  assert.throws(() => parse(["v110x86", "ml64"]));
});

for (const [version, arch] of variants) {
  test(version + " " + arch + " requires matching binaries, resources, libraries and SDK", async t => {
    await mkdir(".tmp", { recursive: true });
    const temp = await mkdtemp(resolve(".tmp", "installed-"));
    t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 5 }));
    const root = join(temp, "VS"), sdkRoot = join(temp, "Kits");
    const spec = { ...parse([version + arch, "info"]).spec, hashes: { cl: hash("ok"), link: hash("ok") } };
    const { vc, sdk } = required(spec, "cl");
    const setup = { root, sdkRoot, source: "system" };
    const detect = (tool = "cl") => system(spec, tool, { vs: [join(temp, "absent"), root], sdk: [sdkRoot] });
    for (const path of [
      executable(spec, setup, "link"), ...vc.map(file => join(root, file)), ...sdk.map(file => join(sdkRoot, file)),
      ...["clui.dll", "linkui.dll"].map(file => join(root, spec.bin, "1045", file)),
    ]) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "ok");
    }
    assert.deepEqual(detect(), setup);
    assert.equal(detect("dumpbin"), undefined);
    assert.equal(detect("rc"), undefined);
    const info = details(spec, setup);
    assert.equal(info.tools.cl, executable(spec, setup, "cl"));
    assert.equal(info.tools.dumpbin, null);
    assert.equal(info.tools.rc, null);
    const dumpbin = executable(spec, setup, "dumpbin");
    await writeFile(dumpbin, "ok");
    assert.deepEqual(detect("dumpbin"), setup);
    assert.equal(details(spec, setup).tools.dumpbin, dumpbin);
    const env = environment(spec, setup, { PATH: "other" });
    assert.equal(env.PATH.split(";")[0], join(root, spec.bin));
    assert.ok(env.LIB.includes(join(root, spec.lib)));
    assert.ok(env.INCLUDE.includes(join(sdkRoot, spec.headers[0])));
    assert.ok(executable(spec, setup, "rc").startsWith(sdkRoot));
    if (version === "v110") {
      const target = arch === "x64" ? "amd64" : "";
      assert.equal(info.dia, null);
      assert.equal(info.atlmfc, null);
      assert.equal(env.DIA_SDK, undefined);
      assert.equal(executable(spec, setup, "nmake"), join(root, "VC/bin/nmake.exe"));
      const dll = join(root, "DIA SDK/bin", target, "msdia110.dll");
      await mkdir(dirname(dll), { recursive: true });
      await writeFile(dll, "ok");
      assert.equal(details(spec, setup).dia.dll, dll);
    }
    for (const file of [executable(spec, setup, "cl"), executable(spec, setup, "link")]) {
      await writeFile(file, "different compiler");
      assert.equal(detect(), undefined);
      await writeFile(file, "ok");
    }
    for (const file of [join(root, spec.bin, "1045/linkui.dll"), join(root, spec.lib, "libcmt.lib"),
      join(sdkRoot, spec.libraries.at(-1), "kernel32.lib"), join(root, spec.vc, "include/iostream")]) {
      await rm(file);
      assert.equal(detect(), undefined);
      await writeFile(file, "ok");
    }
  });
}

test("a missing system tool populates TEMP and subsequent commands prefer it", async t => {
  await mkdir(".tmp", { recursive: true });
  const temp = await mkdtemp(resolve(".tmp", "switch-"));
  const previous = process.env.TEMP;
  process.env.TEMP = temp;
  t.after(() => { process.env.TEMP = previous; return rm(temp, { recursive: true, force: true }); });
  const signal = new AbortController().signal;
  const { spec } = parse(["v110x86", "cl"]);
  const request = { spec: { ...spec, media: { digest: await digest(temp, signal) } }, signal, tool: "cl" };
  const local = { source: "system", root: "installed", sdkRoot: "kit" };
  const discover = (_, tool) => tool === "cl" ? local : undefined;
  const unexpected = () => assert.fail("unexpected lookup");
  const install = options => ensure({ ...options, install: async () => {} });
  assert.deepEqual(await resolveRuntime(request, discover, unexpected), local);
  const pro = await resolveRuntime({ ...request, tool: "dumpbin" }, discover, install);
  assert.equal(pro.source, "cache");
  assert.ok(pro.root.startsWith(join(temp, "msvc-runtime/v110/x86/sdk-8.0")));
  assert.deepEqual(await resolveRuntime(request, unexpected, unexpected), pro);
  const fresh = await resolveRuntime({ ...request, reinstall: true }, unexpected, install);
  assert.notEqual(fresh.root, pro.root);
  assert.deepEqual(await resolveRuntime(request, unexpected, unexpected), fresh);
});

test("v143 uses pinned Microsoft packages for exactly one target", async () => {
  for (const arch of ["x64", "x86"]) {
    const { spec } = parse(["v143" + arch, "info"]);
    const groups = mapping(await readFile(spec.layout, "utf8"));
    const paths = new Set();
    for (const item of spec.media.catalog) {
      assert.ok(item.arch === "all" || item.arch === arch);
      assert.equal(new URL(item.url).origin, "https://download.visualstudio.microsoft.com");
      assert.match(item.sha256, /^[a-f0-9]{64}$/);
      if (item.url.endsWith(".vsix")) continue;
      for (const [, path] of groups.get(item.group)) {
        assert.ok(!paths.has(path.toLowerCase()));
        paths.add(path.toLowerCase());
      }
    }
    for (const file of required(spec).sdk)
      assert.ok(paths.has("sdk/" + file.replaceAll("\\", "/").toLowerCase()), file);
  }
});

test("full downloads reject partial responses and incorrect hashes", async () => {
  const item = { url: "https://example.invalid/tools.vsix", size: 2, sha256: hash("ok") };
  const run = (body, status) => download({}, item, new AbortController().signal, async (url, opts) => {
    assert.equal(url, item.url);
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Range, undefined);
    return new Response(body, { status, headers: { "content-length": "2" } });
  });
  assert.equal((await run("ok", 200)).toString(), "ok");
  await assert.rejects(run("ok", 206), /Invalid/);
  await assert.rejects(run("no", 200), /Integrity/);
});
