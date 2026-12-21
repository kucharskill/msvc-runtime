#!/usr/bin/env node
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import pkg from "./package.json" with { type: "json" };
import { parse, environment } from "./modules/toolsets.js";
import { ensure } from "./modules/cache.js";

const usage = `Usage: msvc-runtime v110 [--arch x86] [--reinstall] <tool> [args...]
       msvc-runtime v110 [--arch x86] [--reinstall] info
       msvc-runtime v110 [--arch x86] [--reinstall] -- <command> [args...]

Tools: cl link lib dumpbin editbin ml nmake cvtres rc mt
Only options before the tool belong to this wrapper. Use --help or --version
without a toolset for wrapper help or version. Windows and Node.js 22.18+ required.

Use only if authorized under the Microsoft Visual Studio Express 2012 for
Windows Desktop and Windows SDK 8.0 terms. Use constitutes acceptance.
The Express trial lasts 30 days from installation. Reinstalling this cache
does not extend rights or replace registration. No product key is supplied.
The first run downloads Microsoft packages into TEMP. A verified cache is
reused offline until --reinstall or corruption. Run info to locate the terms.`;

async function main(argv, signal) {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0])) return console.log(usage);
  if (argv.length === 1 && ["--version", "-v"].includes(argv[0])) return console.log(pkg.version);
  const { spec, reinstall, command, tool, args } = parse(argv);
  if (process.platform !== "win32") throw Error("Windows required.");
  const base = join(tmpdir(), "msvc-runtime", spec.version, spec.arch, "sdk-" + spec.sdk);
  const root = await ensure({ base, spec, reinstall, signal });
  signal.throwIfAborted();
  if (!command && !tool) {
    const { version, arch, sdk, compiler } = spec;
    console.log(JSON.stringify({ version, arch, sdk, compiler, root,
      terms: spec.terms.map(path => join(root, path)) }));
    return;
  }
  const exe = command ?? join(root, spec.tools.get(tool), tool + ".exe");
  const child = spawn(exe, args, { stdio: "inherit", shell: false, env: environment(spec, root) });
  const stop = () => child.kill();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const [code, cause] = await once(child, "close");
    process.exitCode = code ?? (cause === "SIGINT" ? 130 : 143);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

const control = new AbortController();
for (const name of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"])
  process.on(name, () => control.abort(name));
try {
  await main(process.argv.slice(2), control.signal);
} catch (error) {
  if (!control.signal.aborted) console.error("msvc-runtime: " + error.message);
  process.exitCode = 1;
}
if (control.signal.aborted)
  process.exitCode = { SIGTERM: 143, SIGHUP: 129 }[control.signal.reason] ?? 130;
