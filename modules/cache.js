import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { prepare } from "./media.js";

const remove = path => rm(path, { recursive: true, force: true, maxRetries: 5 });
class InvalidCache extends Error {}

// A Windows named pipe is exclusive and the OS releases it on process death.
// No timestamps, stale file takeover or loopback network listener are needed.
async function lock(base, signal) {
  const id = createHash("sha256").update(base.toLowerCase()).digest("hex");
  const name = "\\\\.\\pipe\\msvc-runtime-" + id;
  for (;;) {
    signal.throwIfAborted();
    const server = createServer(socket => socket.destroy());
    try {
      await once(server.listen(name), "listening");
      return () => server.close();
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
      await sleep(250, undefined, { signal });
    }
  }
}

// Pin the complete tree to the package, including names and file boundaries.
// A cache-local inventory alone could be replaced along with the binaries.
export async function digest(root, signal) {
  const files = [];
  async function walk(prefix) {
    signal.throwIfAborted();
    for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) await walk(path + "/");
      else if (entry.isFile()) files.push(path);
      else throw new InvalidCache("Unexpected cache entry: " + path);
    }
  }
  await walk("");
  const hash = createHash("sha256");
  files.sort();
  for (let i = 0; i < files.length; i += 12) {
    signal.throwIfAborted();
    const batch = files.slice(i, i + 12);
    const data = await Promise.all(batch.map(path => readFile(join(root, path), { signal })));
    batch.forEach((path, n) => hash.update(path + "\0" + data[n].length + "\0").update(data[n]));
  }
  return hash.digest("hex");
}

async function directory(path) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new InvalidCache("Invalid cache directory: " + path);
}

// Read immutable generations without taking the installation lock.
export async function cached({ base, spec, signal }) {
  const pointer = join(base, "current");
  try {
    await directory(base);
    const stat = await lstat(pointer);
    if (!stat.isFile() || stat.size !== 38) return;
    const id = await readFile(pointer, "utf8");
    if (!/^v-[0-9a-f-]{36}$/.test(id)) return;
    const root = join(base, id);
    await directory(root);
    if (await digest(root, signal) === spec.media.digest) return root;
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof InvalidCache) && !["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
  }
}

export async function ensure({ base, spec, reinstall, signal, install = prepare }) {
  await mkdir(base, { recursive: true });
  await directory(base);
  const pointer = join(base, "current");
  const release = await lock(base, signal);
  try {
    signal.throwIfAborted();
    if (!reinstall) {
      const root = await cached({ base, spec, signal });
      if (root) return root;
    }
    const id = "v-" + randomUUID();
    const root = join(base, id);
    const work = join(base, "work-" + id);
    const draft = join(base, id + ".tmp");
    await mkdir(root);
    const total = spec.media.catalog?.reduce((sum, item) => sum + item.size, 0) ?? 0;
    const label = "[msvc " + spec.version + spec.arch + "] ";
    let received = 0, reported = false;
    const timer = setInterval(() => {
      reported = true;
      console.error(label + (received < total
        ? "Downloading " + (received / 1e6).toFixed(1) + " / " + (total / 1e6).toFixed(1) + " MB"
        : "Extracting and verifying files"));
    }, 30_000);
    try {
      await mkdir(work);
      await install(spec, root, work, signal, bytes => { received += bytes; });
      await remove(work);
      if (await digest(root, signal) !== spec.media.digest) throw Error("Installed files failed verification.");
      await writeFile(draft, id, { flag: "wx" });
      signal.throwIfAborted();
      // Existing children can still use the previous generation.
      await rename(draft, pointer);
      if (reported) console.error(label + "Ready");
      return root;
    } catch (error) {
      clearInterval(timer);
      await Promise.all([remove(root), remove(work), remove(draft)]);
      throw error;
    } finally {
      clearInterval(timer);
    }
  } finally {
    release();
  }
}
