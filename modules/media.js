import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function download(media, item, signal, request = fetch, progress = () => {}) {
  const { start, size, sha256 } = item;
  const range = start === undefined ? null : start + "-" + (start + size - 1);
  const url = item.url ?? media.url;
  const name = item.name ?? url.split("/").pop();
  const headers = { "Accept-Encoding": "identity" };
  if (range) headers.Range = "bytes=" + range;
  const idle = new AbortController();
  const timer = setTimeout(() => idle.abort(Error("No data for 120 seconds: " + name)), 120_000);
  try {
    const response = await request(url, {
      redirect: "error", signal: AbortSignal.any([signal, idle.signal]),
      headers,
    });
    if (response.status !== (range ? 206 : 200) ||
        (range && response.headers.get("content-range") !== "bytes " + range + "/" + media.length) ||
        response.headers.get("content-length") !== String(size) || response.headers.has("content-encoding")) {
      await response.body?.cancel();
      throw Error("Invalid Microsoft " + (range ? "range " : "") + "response for " + name + " (HTTP " + response.status + ")");
    }
    timer.refresh();
    const data = Buffer.allocUnsafe(size);
    let offset = 0;
    for await (const chunk of response.body) {
      timer.refresh();
      if (offset + chunk.length > size) throw Error("Integrity check failed for " + name);
      data.set(chunk, offset);
      offset += chunk.length;
      progress(chunk.length);
    }
    if (offset !== size || createHash("sha256").update(data).digest("hex") !== sha256)
      throw Error("Integrity check failed for " + name);
    return data;
  } catch (error) {
    idle.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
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

async function extract(file, dest, signal, paths = ["Contents/VC"]) {
  signal.throwIfAborted();
  const vsix = file.endsWith(".vsix");
  const tool = vsix ? "tar.exe" : "expand.exe";
  const args = vsix ? ["-xf", file, "--strip-components", "1", "-C", dest, ...paths]
    : ["-R", file, "-F:*", dest];
  const proc = spawn(join(process.env.SystemRoot, "System32", tool), args,
    { stdio: "ignore", windowsHide: true, cwd: dest });
  const stop = () => proc.kill();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const [code] = await once(proc, "close");
    signal.throwIfAborted();
    if (code !== 0) throw Error(tool + " failed with exit code " + code);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function prepare(spec, root, work, signal, progress) {
  const { media } = spec;
  const groups = mapping(await readFile(spec.layout, "utf8"));
  const queue = media.catalog.entries();
  const control = new AbortController();
  const combined = AbortSignal.any([signal, control.signal]);
  const dirs = new Map();
  async function worker() {
    for (const [index, item] of queue) {
      combined.throwIfAborted();
      const data = await download(media, item, combined, fetch, progress);
      const vsix = item.url?.endsWith(".vsix");
      const file = join(work, index + (vsix ? ".vsix" : ".cab"));
      await writeFile(file, data, { flag: "wx" });
      if (vsix) {
        await extract(file, root, combined, item.paths?.[spec.arch]);
        if (item.rename) await rename(join(root, item.rename.from), join(root, item.rename.to));
        await rm(file);
        continue;
      }
      const dest = join(work, String(index));
      await mkdir(dest);
      await extract(file, dest, combined);
      for (const [key, path] of groups.get(item.start ?? item.group)) {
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
