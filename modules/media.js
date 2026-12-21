import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function cabinet(media, item, signal, request = fetch) {
  const { start, size, sha256 } = item;
  const range = start + "-" + (start + size - 1);
  const response = await request(media.url, {
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
    headers: { Range: "bytes=" + range, "Accept-Encoding": "identity" },
  });
  if (response.status !== 206 || response.headers.get("content-range") !== "bytes " + range + "/" + media.length ||
      response.headers.get("content-length") !== String(size) || response.headers.has("content-encoding")) {
    await response.body?.cancel();
    throw Error("Invalid Microsoft range response for " + item.name + " (HTTP " + response.status + ")");
  }
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length !== size || createHash("sha256").update(data).digest("hex") !== sha256)
    throw Error("Integrity check failed for " + item.name);
  return data;
}

// The file keys and relative destinations come from the signed MSI File,
// Component, Directory and Media tables. No Windows Installer actions run.
export function mapping(text) {
  const groups = new Map();
  let current;
  for (const line of text.trim().split(/\r?\n/)) {
    if (/^\[\d+\]$/.test(line)) {
      current = [];
      groups.set(Number(line.slice(1, -1)), current);
    } else {
      const i = line.indexOf(" ");
      const key = line.slice(0, i), path = line.slice(i + 1);
      if (i <= 0 || /[\/:\\]/.test(key) || [key, ...path.split("/")].some(s =>
        !s || s === "." || s === ".." || /[:\\]/.test(s))) throw Error("Invalid layout entry.");
      current.push([key, path]);
    }
  }
  return groups;
}

async function expand(file, dest, signal) {
  signal.throwIfAborted();
  const proc = spawn(join(process.env.SystemRoot, "System32", "expand.exe"), [file, "-F:*", dest],
    { stdio: "ignore", windowsHide: true, cwd: dest });
  const stop = () => proc.kill();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const [code] = await once(proc, "close");
    signal.throwIfAborted();
    if (code !== 0) throw Error("expand.exe failed with exit code " + code);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function prepare(spec, root, work, signal) {
  const { media } = spec;
  const groups = mapping(await readFile(spec.layout, "utf8"));
  const queue = media.catalog.values();
  const control = new AbortController();
  const combined = AbortSignal.any([signal, control.signal]);
  const dirs = new Map();
  async function worker() {
    for (const item of queue) {
      combined.throwIfAborted();
      const data = await cabinet(media, item, combined);
      const file = join(work, item.start + ".cab");
      const dest = join(work, String(item.start));
      await mkdir(dest);
      await writeFile(file, data, { flag: "wx" });
      await expand(file, dest, combined);
      for (const [key, path] of groups.get(item.start)) {
        combined.throwIfAborted();
        const target = join(root, path);
        const folder = dirname(target);
        if (!dirs.has(folder)) dirs.set(folder, mkdir(folder, { recursive: true }));
        await dirs.get(folder);
        await rename(join(dest, key), target);
      }
      await rm(file);
      await rm(dest, { recursive: true, maxRetries: 3 });
    }
  }
  const jobs = Array.from({ length: 3 }, worker);
  try {
    await Promise.all(jobs);
  } catch (error) {
    control.abort();
    await Promise.allSettled(jobs);
    throw error;
  }
}
