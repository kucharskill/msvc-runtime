#!/usr/bin/env node
import { spawn } from "node:child_process";
import { once } from "node:events";
import pkg from "./package.json" with { type: "json" };
import { parse, environment, executable, usage, toolsetHelp, versions } from "./modules/toolsets.js";
import { resolveRuntime, details } from "./modules/resolve.js";

async function main(argv, signal) {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0])) return console.log(usage());
  if (argv.length === 1 && ["--version", "-v"].includes(argv[0])) return console.log(pkg.version);
  if (argv.length === 1 && argv[0] === "--versions") return console.log(versions());
  const { spec, reinstall, command, tool, args, help } = parse(argv);
  if (help) return console.log(toolsetHelp(spec));
  if (process.platform !== "win32") throw Error("Windows required.");
  const installation = await resolveRuntime({ spec, tool, reinstall, signal });
  signal.throwIfAborted();
  if (!command && !tool) {
    console.log(JSON.stringify(details(spec, installation)));
    return;
  }
  const exe = command ?? executable(spec, installation, tool);
  const child = spawn(exe, args, { stdio: "inherit", shell: false, env: environment(spec, installation) });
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
