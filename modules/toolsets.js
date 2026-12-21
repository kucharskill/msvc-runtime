import { existsSync } from "node:fs";
import { dirname, join, delimiter, sep } from "node:path";
import legacy from "./v110.json" with { type: "json" };
import modern from "./v143.json" with { type: "json" };

function variant(version, arch) {
  const old = version === "v110";
  const sdk = old ? "8.0" : "10.0.26100.0";
  const sdkBin = old ? "bin/x86" : "bin/" + sdk + "/x64";
  const vc = old ? "VC" : "VC/Tools/MSVC/14.44.35207";
  const manifest = old ? legacy : modern;
  const cross = old && arch === "x64";
  const bin = old ? (cross ? "VC/bin/x86_amd64" : "VC/bin") : vc + "/bin/Hostx64/" + arch;
  const lib = old ? (cross ? "VC/lib/amd64" : "VC/lib") : vc + "/lib/" + arch;
  const names = ["cl", "link", "lib", "dumpbin", "editbin", arch === "x64" ? "ml64" : "ml", "nmake", "cvtres"];
  return {
    version, arch, sdk, sdkBin, vc, bin, lib,
    vs: old ? "11.0" : "17.0", platform: arch === "x86" ? "Win32" : "x64",
    compiler: old ? "17.00.50727.1" : "19.44.35230",
    hashes: manifest.hashes[arch],
    media: {
      url: manifest.url, length: manifest.length, digest: manifest.digests[arch],
      catalog: manifest.catalog.filter(item => item.arch === "all" || item.arch === arch),
    },
    layout: new URL(old ? "./v110-" + arch + ".txt" : "./v143.txt", import.meta.url),
    headers: old ? ["Include/shared", "Include/um", "Include/winrt"]
      : ["ucrt", "shared", "um", "winrt", "cppwinrt"].map(name => "Include/" + sdk + "/" + name),
    libraries: old ? ["Lib/win8/um/" + arch] : ["ucrt", "um"].map(name => "Lib/" + sdk + "/" + name + "/" + arch),
    tools: new Map([...names.map(name => [name, cross && ["nmake", "cvtres"].includes(name) ? "host" : "vc"]), ["rc", "sdk"], ["mt", "sdk"]]),
  };
}

const versions = new Map(["v110", "v143"].map(version =>
  [version, ["x86", "x64"].map(arch => variant(version, arch))]));

const identifiers = new Map([...versions.values()].flat().map(spec => [spec.version + spec.arch, spec]));

function libraryHelp(targets) {
  return [
    "Libraries and headers included in the v110 Professional download:",
    "  DIA SDK   Read debugging symbols from PDB files",
    "  ATL       Active Template Library",
    "  MFC       Microsoft Foundation Classes",
    "If your installation lacks these libraries, download the set for your target:",
    ...targets.map(spec => "  " + spec.version + spec.arch + " --reinstall info"),
  ].join("\n");
}

export function usage() {
  const list = [...identifiers].map(([id, spec]) =>
    "  " + spec.version + " " + spec.arch + " | MSVC " + spec.compiler +
    " | Windows SDK " + spec.sdk + " | " + id);
  const specs = [...identifiers.values()];
  const common = [...specs[0].tools.keys()].filter(name => specs.every(spec => spec.tools.has(name)));
  return `Usage: <id> [--reinstall] <tool> [args...]
       <id> [--reinstall] info
       <id> [--reinstall] -- <command> [args...]

Choose one ID (toolset and target required):
${list.join("\n")}

Tools: ${common.map(name => name + ".exe").join(" ")}
Assembler: ml.exe (x86), ml64.exe (x64). The .exe suffix is optional.
All arguments after the tool name are passed through unchanged.

${libraryHelp(versions.get("v110"))}

Examples:
  v143x64 cl main.cpp
  v110x86 dumpbin /headers app.exe
  v143x86 info
  v110x64 --reinstall cl /EHsc main.cpp
  v143x64 cl /?

Native help: <id> <tool> /?
info reports versions, source and paths as JSON. Selection: TEMP cache, system tool, Microsoft download.
--reinstall forces a fresh download and updates the cache. --help and --version work offline.
Legacy: v110 or v143 [--arch x86|x64] (default x86).
Windows, Node.js 22.18+ and applicable Microsoft licenses required. v143 requires an x64 host.
v110 downloads use Visual Studio Professional 2012. Reinstalling does not extend a trial.`;
}

const descriptions = {
  cl: "C/C++ compiler", link: "Linker", lib: "Library manager",
  dumpbin: "Binary file inspector", editbin: "Binary file editor",
  ml: "x86 assembler", ml64: "x64 assembler", nmake: "Build automation",
  cvtres: "Resource converter", rc: "Resource compiler", mt: "Manifest tool",
};

export function toolsetHelp(spec) {
  const { version, arch, sdk, tools } = spec;
  return [
    `MSVC ${version} | ${arch} | Windows SDK ${sdk}`, "",
    `Target IDs: ${version}x86, ${version}x64.`, "",
    "Available tools:",
    ...[...tools.keys()].map(name => "  " + (name + ".exe").padEnd(15) + descriptions[name]),
    ...(version === "v110" ? ["", libraryHelp([spec])] : []),
    "", "Warning: To display native help, replace --help with the tool name followed by /?.",
    "", "Example arguments:",
    "  cl /?", "  link /?", "  dumpbin /?",
  ].join("\n");
}

export function parse([selector, ...args]) {
  const selected = identifiers.get(selector);
  const version = selected?.version ?? selector;
  const variants = versions.get(version);
  if (!variants) throw Error("Expected a supported ID (" + [...identifiers.keys()].join(", ") + "). See --help.");
  let arch, reinstall = false;
  while (args.length) {
    const token = args.shift();
    if (token === "--arch") {
      if (selected) throw Error("The ID already specifies the target. Omit --arch.");
      if (arch !== undefined || !args.length) throw Error("Specify --arch once, followed by an architecture.");
      arch = args.shift();
      continue;
    }
    if (token === "--reinstall") {
      if (reinstall) throw Error("Duplicate --reinstall.");
      reinstall = true;
      continue;
    }
    const spec = selected ?? (arch === undefined ? variants[0] : variants.find(item => item.arch === arch));
    if (!spec) throw Error("Unsupported architecture for " + version + ": " + arch);
    if ((token === "--help" || token === "-h") && !args.length) return { spec, help: true };
    if (token === "--") {
      if (!args[0]) throw Error("Expected a command after --.");
      return { spec, reinstall, command: args.shift(), args };
    }
    if (token === "info" && !args.length) return { spec, reinstall };
    const tool = token.toLowerCase().replace(/\.exe$/, "");
    if (!spec.tools.has(tool)) throw Error("Unknown tool or option: " + token);
    return { spec, reinstall, tool, args };
  }
  throw Error("Expected a tool, info or -- <command>.");
}

export function executable(spec, { root, sdkRoot }, tool) {
  const kind = spec.tools.get(tool);
  const bin = kind === "sdk" ? join(sdkRoot, spec.sdkBin) : join(root, kind === "host" ? "VC/bin" : spec.bin);
  return join(bin, tool + ".exe");
}

export function extras(spec, root) {
  if (spec.version !== "v110") return {};
  const target = spec.arch === "x64" ? "amd64" : "";
  const dia = join(root, "DIA SDK");
  const atl = join(root, "VC/atlmfc");
  return {
    dia: existsSync(join(dia, "bin", target, "msdia110.dll")) ? { root: dia, include: join(dia, "include"), lib: join(dia, "lib", target),
      dll: join(dia, "bin", target, "msdia110.dll") } : null,
    atlmfc: existsSync(join(atl, "lib", target)) ? { include: join(atl, "include"), lib: join(atl, "lib", target) } : null,
  };
}

export function environment(spec, { root, sdkRoot }, parent = process.env) {
  const vc = join(root, spec.vc);
  const old = spec.version === "v110";
  const bins = [join(root, spec.bin)];
  const { dia, atlmfc } = extras(spec, root);
  if (old && spec.arch === "x64") bins.push(join(root, "VC/bin"));
  if (old) bins.push(join(root, "Common7/IDE"));
  if (dia) bins.push(dirname(dia.dll));
  bins.push(join(sdkRoot, spec.sdkBin));
  const paths = (first, items) => [...first, ...items.map(path => join(sdkRoot, path))].join(delimiter);
  const env = {};
  let path = "";
  for (const [key, value] of Object.entries(parent)) {
    if (key.toUpperCase() === "PATH") path = value;
    else if (!/^(dia_sdk|include|lib|libpath|vcinstalldir|vsinstalldir|windowssdk.*|visualstudioversion|platform|vctools.*|vscmd_.*|universalcrtsdkdir|ucrtversion|vs110comntools)$/i.test(key))
      env[key] = value;
  }
  const includes = [join(vc, "include")], libraries = [join(root, spec.lib)];
  if (atlmfc) {
    includes.push(atlmfc.include);
    libraries.push(atlmfc.lib);
  }
  if (dia) {
    includes.push(dia.include);
    libraries.push(dia.lib);
    env.DIA_SDK = dia.root;
  }
  const libs = paths(libraries, spec.libraries);
  return {
    ...env,
    PATH: [...bins, path].filter(Boolean).join(delimiter),
    INCLUDE: paths(includes, spec.headers), LIB: libs, LIBPATH: libs,
    VCINSTALLDIR: join(root, "VC") + sep, VSINSTALLDIR: join(root, sep),
    WindowsSdkDir: join(sdkRoot, sep), WindowsSDKVersion: spec.sdk + sep,
    VisualStudioVersion: spec.vs, Platform: spec.platform,
    ...(!old && {
      VCToolsInstallDir: vc + sep, VCToolsVersion: spec.vc.split("/").at(-1),
      UniversalCRTSdkDir: join(sdkRoot, sep), UCRTVersion: spec.sdk,
      WindowsSdkVerBinPath: join(sdkRoot, "bin", spec.sdk) + sep,
    }),
  };
}
