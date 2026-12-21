import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { ensure } from "./cache.js";
import { executable, extras } from "./toolsets.js";

function query(file, args) {
  try {
    return execFileSync(file, args, {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000, windowsHide: true,
    }).trim();
  } catch {
    return "";
  }
}

function registry(key, value) {
  const file = join(process.env.SystemRoot, "System32/reg.exe");
  const result = query(file, ["query", "HKLM\\SOFTWARE\\Microsoft\\" + key, "/v", value, "/reg:32"]);
  return result.match(/REG_SZ\s+(.+)$/i)?.[1];
}

function roots(paths) {
  const found = new Map();
  for (const path of paths) {
    if (!path || !isAbsolute(path) || path.startsWith("\\\\")) continue;
    const root = resolve(path);
    found.set(root.toLowerCase(), root);
  }
  return [...found.values()];
}

// Discovery only reads local metadata. Never execute an unverified cl from PATH.
export function locations(spec, env = process.env) {
  const old = spec.version === "v110";
  const pf = env["ProgramFiles(x86)"] || env.ProgramFiles;
  const vs = [env.VSINSTALLDIR];
  const sdk = [env.WindowsSdkDir];
  if (env.VCINSTALLDIR) vs.push(join(env.VCINSTALLDIR, ".."));
  if (env.VCToolsInstallDir && !old) vs.push(join(env.VCToolsInstallDir, "../../../.."));
  if (old) {
    if (env.VS110COMNTOOLS) vs.push(join(env.VS110COMNTOOLS, "../.."));
    vs.push(registry("VisualStudio\\SxS\\VS7", "11.0"), join(pf, "Microsoft Visual Studio 11.0"));
    sdk.push(registry("Microsoft SDKs\\Windows\\v8.0", "InstallationFolder"));
  } else {
    const where = join(pf, "Microsoft Visual Studio/Installer/vswhere.exe");
    if (existsSync(where)) vs.push(...query(where, ["-all", "-products", "*", "-utf8", "-property", "installationPath"]).split(/\r?\n/));
    for (const folder of [pf, env.ProgramW6432 || env.ProgramFiles].filter(Boolean))
      for (const edition of ["BuildTools", "Community", "Professional", "Enterprise"])
        vs.push(join(folder, "Microsoft Visual Studio/2022", edition));
  }
  for (const entry of (env.PATH || "").split(delimiter)) {
    const path = entry.replace(/^"|"$/g, "").replaceAll("\\", "/").replace(/\/+$/, "");
    for (const [suffix, list] of [[spec.bin, vs], [spec.sdkBin, sdk]]) {
      if (path.toLowerCase().endsWith("/" + suffix.toLowerCase())) list.push(path.slice(0, -suffix.length));
    }
  }
  sdk.push(registry("Windows Kits\\Installed Roots", old ? "KitsRoot" : "KitsRoot10"),
    join(pf, "Windows Kits", old ? "8.0" : "10"));
  return { vs: roots(vs), sdk: roots(sdk) };
}

function present(path) {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size > 0;
}

export function required(spec) {
  const old = spec.version === "v110";
  const vc = [
    ...["c1.dll", "c1xx.dll", "c2.dll"].map(file => join(spec.bin, file)),
    join(old ? "Common7/IDE" : spec.bin, old ? "mspdb110.dll" : "mspdb140.dll"),
    ...["iostream", "vector", "yvals.h", old ? "stdio.h" : "vcruntime.h"].map(file => join(spec.vc, "include", file)),
    ...["libcmt.lib", "libcpmt.lib", "msvcrt.lib", "msvcprt.lib", "oldnames.lib"].map(file => join(spec.lib, file)),
  ];
  const sdk = [
    join(spec.sdkBin, "rcdll.dll"),
    join(spec.headers.find(path => path.endsWith("/um")), "Windows.h"),
    join(spec.headers.find(path => path.endsWith("/shared")), "winapifamily.h"),
    ...["kernel32.lib", "user32.lib"].map(file => join(spec.libraries.at(-1), file)),
  ];
  if (old) {
    const { dia, atlmfc } = extras(spec, "");
    vc.push(dia.dll, join(dia.lib, "diaguids.lib"), join(dia.include, "dia2.h"),
      join(dia.include, "cvconst.h"), join(dia.include, "diacreate.h"), join(dia.root, "idl/dia2.idl"),
      join(atlmfc.include, "atlbase.h"), join(atlmfc.include, "afxwin.h"),
      join(atlmfc.lib, "atls.lib"), join(atlmfc.lib, "uafxcw.lib"));
  } else {
    vc.push(join(spec.lib, "libvcruntime.lib"), join(spec.bin, "vcruntime140.dll"));
    sdk.push(join(spec.headers[0], "stdio.h"), join(spec.libraries[0], "libucrt.lib"), join(spec.libraries[0], "ucrt.lib"));
  }
  for (const [name, kind] of spec.tools)
    (kind === "sdk" ? sdk : vc).push(executable(spec, { root: "", sdkRoot: "" }, name));
  return { vc, sdk };
}

export function system(spec, candidates = locations(spec)) {
  const needed = required(spec);
  function find(roots, files, check = () => true) {
    return roots.find(root => {
      try {
        return files.every(file => present(join(root, file))) && check(root);
      } catch {
        return false;
      }
    });
  }
  const root = find(candidates.vs, needed.vc, root => {
    for (const [name, hash] of Object.entries(spec.hashes)) {
      const data = readFileSync(executable(spec, { root }, name));
      if (createHash("sha256").update(data).digest("hex") !== hash) return false;
    }
    // Locale IDs differ between installed Visual Studio language packs.
    const bin = join(root, spec.bin);
    return readdirSync(bin).some(dir => /^\d+$/.test(dir) &&
      ["clui.dll", "linkui.dll"].every(file => present(join(bin, dir, file))));
  });
  if (!root) return;
  const sdkRoot = find(candidates.sdk, needed.sdk);
  if (sdkRoot) return { source: "system", root, sdkRoot };
}

export async function resolveRuntime({ spec, reinstall, signal }, discover = system, cache = ensure) {
  signal.throwIfAborted();
  if (!reinstall) {
    const local = discover(spec);
    if (local) return local;
  }
  const base = join(tmpdir(), "msvc-runtime", spec.version, spec.arch, "sdk-" + spec.sdk);
  const root = await cache({ base, spec, reinstall, signal });
  return { source: "cache", root, sdkRoot: join(root, "SDK") };
}

export function details(spec, installation) {
  const { version, arch, sdk, compiler } = spec;
  const { root, sdkRoot } = installation;
  const terms = version === "v110"
    ? [join(root, "professional/1033/License.htm"), join(root, "Licenses/sdk_license.rtf")]
    : ["https://visualstudio.microsoft.com/license-terms/vs2022-ga-diagnosticbuildtools/",
      join(sdkRoot, "Licenses", sdk, "sdk_license.rtf")];
  return { version, arch, sdk, compiler, ...installation, ...extras(spec, root), terms: terms.filter(item => item.startsWith("https:") || existsSync(item)),
    tools: Object.fromEntries([...spec.tools.keys()].map(name => [name, executable(spec, installation, name)])) };
}
