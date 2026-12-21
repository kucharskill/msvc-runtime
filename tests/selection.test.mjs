import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { required, resolveRuntime, system } from "../modules/resolve.js";
import { environment, executable, parse, usage, toolsetHelp } from "../modules/toolsets.js";
import { download, mapping } from "../modules/media.js";

const variants = [["v110", "x86"], ["v110", "x64"], ["v143", "x64"], ["v143", "x86"]];
const hash = data => createHash("sha256").update(data).digest("hex");

test("toolset help describes the selected architecture and preserves native help flags", () => {
  for (const [version, arch] of variants) {
    const args = [version, "--arch", arch];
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
  assert.equal(parse(["v110", "info"]).spec.arch, "x86");
  assert.equal(parse(["v143", "info"]).spec.arch, "x86");
  for (const [version, arch] of variants) {
    const { spec } = parse([version, "--arch", arch, "info"]);
    assert.ok(help.includes(version + " " + arch));
    assert.ok(help.includes(spec.compiler) && help.includes(spec.sdk));
    for (const name of spec.tools.keys()) {
      assert.ok(help.includes(name + ".exe"));
      const args = ["--help", "--arch", "x86", "--reinstall", "/c"];
      const cmd = parse([version, "--arch", arch, name + ".exe", ...args]);
      assert.deepEqual(cmd.args, args);
      assert.equal(cmd.tool, name);
    }
    assert.equal(spec.tools.has("ml64"), arch === "x64");
    assert.equal(spec.tools.has("ml"), arch === "x86");
  }
  assert.throws(() => parse(["v143", "--arch", "arm64", "cl"]));
  assert.throws(() => parse(["v143", "ml64"]));
  assert.throws(() => parse(["v110", "ml64"]));
});

for (const [version, arch] of variants) {
  test(version + " " + arch + " requires matching binaries, resources, libraries and SDK", async t => {
    await mkdir(".tmp", { recursive: true });
    const temp = await mkdtemp(resolve(".tmp", "installed-"));
    t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 5 }));
    const root = join(temp, "VS"), sdkRoot = join(temp, "Kits");
    const spec = { ...parse([version, "--arch", arch, "info"]).spec, hashes: { cl: hash("ok"), link: hash("ok") } };
    const { vc, sdk } = required(spec);
    const setup = { root, sdkRoot, source: "system" };
    const detect = () => system(spec, { vs: [join(temp, "absent"), root], sdk: [sdkRoot] });
    for (const path of [
      ...vc.map(file => join(root, file)), ...sdk.map(file => join(sdkRoot, file)),
      ...["clui.dll", "linkui.dll"].map(file => join(root, spec.bin, "1045", file)),
    ]) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "ok");
    }
    assert.deepEqual(detect(), setup);
    const env = environment(spec, setup, { PATH: "other" });
    assert.equal(env.PATH.split(";")[0], join(root, spec.bin));
    assert.ok(env.LIB.includes(join(root, spec.lib)));
    assert.ok(env.INCLUDE.includes(join(sdkRoot, spec.headers[0])));
    assert.ok(executable(spec, setup, "rc").startsWith(sdkRoot));
    if (version === "v110") {
      const target = arch === "x64" ? "amd64" : "";
      assert.equal(env.DIA_SDK, join(root, "DIA SDK"));
      assert.ok(env.INCLUDE.split(";").includes(join(env.DIA_SDK, "include")));
      assert.ok(env.LIB.split(";").includes(join(env.DIA_SDK, "lib", target)));
      assert.ok(env.LIB.split(";").includes(join(root, "VC/atlmfc/lib", target)));
      assert.equal(executable(spec, setup, "nmake"), join(root, "VC/bin/nmake.exe"));
      const dll = join(env.DIA_SDK, "bin", target, "msdia110.dll");
      await rm(dll);
      assert.equal(detect(), undefined);
      await writeFile(dll, "ok");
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

test("system wins over cache and reinstall bypasses discovery for one call", async () => {
  const request = { ...parse(["v143", "info"]), signal: new AbortController().signal };
  const local = { source: "system", root: "installed", sdkRoot: "kit" };
  const unexpected = () => assert.fail("unexpected lookup");
  assert.deepEqual(await resolveRuntime(request, () => local, unexpected), local);
  for (const reinstall of [true, false]) {
    const result = await resolveRuntime({ ...request, reinstall }, reinstall ? unexpected : () => undefined,
      async options => {
        assert.equal(options.reinstall, reinstall);
        assert.ok(options.base.endsWith(join("msvc-runtime", "v143", "x86", "sdk-10.0.26100.0")));
        return "private";
      });
    assert.deepEqual(result, { source: "cache", root: "private", sdkRoot: join("private", "SDK") });
  }
});

test("v143 uses pinned Microsoft packages for exactly one target", async () => {
  for (const arch of ["x64", "x86"]) {
    const { spec } = parse(["v143", "--arch", arch, "info"]);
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
