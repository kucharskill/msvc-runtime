import { existsSync } from "node:fs";
import { dirname, join, delimiter, sep } from "node:path";
import legacy from "./v110.json" with { type: "json" };
import modern from "./v143.json" with { type: "json" };

// Describe each distribution here. The resolver and CLI use the same variant data.
const distributions = [
  {
    version: "v110", manifest: legacy, vs: "11.0", compiler: "17.00.50727.1",
    vc: "VC", sdk: "8.0", sdkBin: "bin/x86", kits: "8.0", kitsKey: "KitsRoot",
    diaDll: "msdia110.dll", commonTools: "VS110COMNTOOLS",
    layout: arch => "./v110-" + arch + ".txt",
    headers: ["Include/shared", "Include/um", "Include/winrt"],
    libraries: arch => ["Lib/win8/um/" + arch],
    targets: {
      x86: { bin: "bin", lib: "lib", support: ["Common7/IDE"] },
      x64: { bin: "bin/x86_amd64", lib: "lib/amd64", host: "VC/bin", support: ["VC/bin", "Common7/IDE"] },
    },
    terms: (root) => [join(root, "professional/1033/License.htm"), join(root, "Licenses/sdk_license.rtf")],
  },
  {
    version: "v143", manifest: modern, vs: "17.0", year: "2022", compiler: "19.44.35230",
    vc: "VC/Tools/MSVC/14.44.35207", sdk: "10.0.26100.0", kits: "10", kitsKey: "KitsRoot10",
    diaDll: "msdia140.dll", ucrt: true, layout: () => "./v143.txt",
    get sdkBin() { return "bin/" + this.sdk + "/x64"; },
    get headers() { return ["ucrt", "shared", "um", "winrt", "cppwinrt"].map(name => "Include/" + this.sdk + "/" + name); },
    libraries(arch) { return ["ucrt", "um"].map(name => "Lib/" + this.sdk + "/" + name + "/" + arch); },
    targets: {
      x86: { bin: "bin/Hostx64/x86", lib: "lib/x86" },
      x64: { bin: "bin/Hostx64/x64", lib: "lib/x64" },
    },
    terms(root, sdkRoot) {
      return ["https://visualstudio.microsoft.com/license-terms/vs2022-ga-diagnosticbuildtools/",
        join(sdkRoot, "Licenses", this.sdk, "sdk_license.rtf")];
    },
  },
];

function variant(distribution, arch) {
  const { manifest, targets, ...settings } = distribution;
  const { bin, lib, host, support = [] } = targets[arch];
  const { vc } = settings;
  const names = ["cl", "link", "lib", "dumpbin", "editbin", arch === "x64" ? "ml64" : "ml", "nmake", "cvtres"];
  return {
    ...settings, arch, host, support, bin: vc + "/" + bin, lib: vc + "/" + lib,
    atlLib: vc + "/atlmfc/" + lib, platform: arch === "x86" ? "Win32" : "x64",
    hashes: manifest.hashes[arch],
    media: {
      url: manifest.url, length: manifest.length, digest: manifest.digests[arch],
      catalog: manifest.catalog.filter(item => item.arch === "all" || item.arch === arch),
    },
    layout: new URL(settings.layout(arch), import.meta.url),
    libraries: settings.libraries(arch),
    tools: new Map([...names.map(name => [name, host && ["nmake", "cvtres"].includes(name) ? "host" : "vc"]), ["rc", "sdk"], ["mt", "sdk"]]),
  };
}

const specs = distributions.flatMap(dist => Object.keys(dist.targets).map(arch => variant(dist, arch)));
const identifiers = new Map(specs.map(spec => [spec.version + spec.arch, spec]));

export function versions() {
  const width = Math.max(...specs.map(spec => spec.compiler.length));
  return [...identifiers].map(([id, { compiler, sdk }]) =>
    id + "  MSVC " + compiler.padEnd(width) + "  Windows SDK " + sdk).join("\n");
}

function libraryHelp(targets) {
  return [
    "Libraries and headers included in each download:",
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
  const common = [...specs[0].tools.keys()].filter(name => specs.every(spec => spec.tools.has(name)));
  return `Usage: <id> [--reinstall] <tool> [args...]
       <id> [--reinstall] info
       <id> [--reinstall] -- <command> [args...]

--version prints the CLI version. --versions lists supported targets without checking installations.

Choose one ID (toolset and target required):
${list.join("\n")}

Tools: ${common.map(name => name + ".exe").join(" ")}
Assembler: ml.exe (x86), ml64.exe (x64). The .exe suffix is optional.
All arguments after the tool name are passed through unchanged.

${libraryHelp(specs)}

Examples:
  v143x64 cl main.cpp
  v110x86 dumpbin /headers app.exe
  v143x86 info
  v110x64 --reinstall cl /EHsc main.cpp
  v143x64 cl /?

Native help: <id> <tool> /?
info reports versions, source and paths as JSON. Selection: TEMP cache, system tool, Microsoft download.
--reinstall forces a fresh download and updates the cache. --help and --version work offline.
Windows, Node.js 22.18+ and applicable Microsoft licenses required. v143 requires an x64 host.
v110 downloads use Visual Studio Professional 2012.`;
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
    "", libraryHelp([spec]),
    "", "Warning: To display native help, replace --help with the tool name followed by /?.",
    "", "Example arguments:",
    "  cl /?", "  link /?", "  dumpbin /?",
  ].join("\n");
}

export function parse([selector, ...args]) {
  const spec = identifiers.get(selector);
  if (!spec) throw Error("Expected a supported ID (" + [...identifiers.keys()].join(", ") + "). See --help.");
  const reinstall = args[0] === "--reinstall";
  if (reinstall) args.shift();
  const token = args.shift();
  if (!token) throw Error("Expected a tool, info or -- <command>.");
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

export function executable(spec, { root, sdkRoot }, tool) {
  const kind = spec.tools.get(tool);
  const bin = kind === "sdk" ? join(sdkRoot, spec.sdkBin) : join(root, kind === "host" ? spec.host : spec.bin);
  return join(bin, tool + ".exe");
}

export function extras(spec, root) {
  const target = spec.arch === "x64" ? "amd64" : "";
  const dia = join(root, "DIA SDK");
  const dll = join(dia, "bin", target, spec.diaDll);
  const include = join(root, spec.vc, "atlmfc/include");
  const lib = join(root, spec.atlLib);
  const atl = existsSync(join(include, "atlbase.h")) && existsSync(join(lib, "atls.lib"));
  const mfc = existsSync(join(include, "afxwin.h")) && existsSync(join(lib, "uafxcw.lib"));
  return {
    dia: existsSync(dll) ? { root: dia, include: join(dia, "include"), lib: join(dia, "lib", target), dll } : null,
    atlmfc: atl || mfc ? { include, lib, atl, mfc } : null,
  };
}

export function environment(spec, { root, sdkRoot }, parent = process.env) {
  const vc = join(root, spec.vc);
  const bins = [spec.bin, ...spec.support].map(path => join(root, path));
  const { dia, atlmfc } = extras(spec, root);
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
    ...(spec.ucrt && {
      VCToolsInstallDir: vc + sep, VCToolsVersion: spec.vc.split("/").at(-1),
      UniversalCRTSdkDir: join(sdkRoot, sep), UCRTVersion: spec.sdk,
      WindowsSdkVerBinPath: join(sdkRoot, "bin", spec.sdk) + sep,
    }),
  };
}
