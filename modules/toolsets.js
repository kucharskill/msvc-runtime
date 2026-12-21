import { join, delimiter, sep } from "node:path";
import legacy from "./v110-x86.json" with { type: "json" };
import modern from "./v143.json" with { type: "json" };

function variant(version, arch) {
  const old = version === "v110";
  const sdk = old ? "8.0" : "10.0.26100.0";
  const sdkBin = old ? "bin/x86" : "bin/" + sdk + "/x64";
  const vc = old ? "VC" : "VC/Tools/MSVC/14.44.35207";
  const bin = old ? "VC/bin" : vc + "/bin/Hostx64/" + arch;
  const lib = old ? "VC/lib" : vc + "/lib/" + arch;
  const names = ["cl", "link", "lib", "dumpbin", "editbin", arch === "x64" ? "ml64" : "ml", "nmake", "cvtres"];
  return {
    version, arch, sdk, sdkBin, vc, bin, lib,
    vs: old ? "11.0" : "17.0", platform: arch === "x86" ? "Win32" : "x64",
    compiler: old ? "17.00.50727.1" : "19.44.35230",
    hashes: old ? legacy.hashes : modern.hashes[arch],
    media: old ? legacy : {
      digest: modern.digests[arch],
      catalog: modern.catalog.filter(item => item.arch === "all" || item.arch === arch),
    },
    layout: new URL(old ? "./v110-x86.txt" : "./v143.txt", import.meta.url),
    headers: old ? ["Include/shared", "Include/um", "Include/winrt"]
      : ["ucrt", "shared", "um", "winrt", "cppwinrt"].map(name => "Include/" + sdk + "/" + name),
    libraries: old ? ["Lib/win8/um/x86"] : ["ucrt", "um"].map(name => "Lib/" + sdk + "/" + name + "/" + arch),
    tools: new Map([...names.map(name => [name, "vc"]), ["rc", "sdk"], ["mt", "sdk"]]),
  };
}

const versions = new Map([
  ["v110", [variant("v110", "x86")]],
  ["v143", [variant("v143", "x64"), variant("v143", "x86")]],
]);

export function usage() {
  const list = [...versions.values()].flatMap(variants => variants.map((spec, index) =>
    "  " + spec.version + " " + spec.arch + (index ? "" : " (default)") +
    " | MSVC " + spec.compiler + " | Windows SDK " + spec.sdk + "\n    " +
    [...spec.tools.keys()].map(name => name + ".exe").join(" ")));
  return `Usage: msvc-runtime <version> [--arch x86|x64] [--reinstall] <tool> [args...]
       msvc-runtime <version> [--arch x86|x64] [--reinstall] info
       msvc-runtime <version> [--arch x86|x64] [--reinstall] -- <command> [args...]

Supported versions and executables (independent of local installations):
${list.join("\n")}

Examples:
  msvc-runtime v110 cl /c test.cpp
  msvc-runtime v110 link test.obj
  msvc-runtime v143 --arch x86 cl.exe /EHsc test.cpp
  msvc-runtime v143 --arch x64 dumpbin /headers test.exe
  msvc-runtime v143 info
  msvc-runtime v143 -- cmd.exe

The .exe suffix is optional. All arguments after the tool are forwarded.
info resolves the toolset and reports its source and paths as JSON.
Selection: matching system installation, verified TEMP cache, Microsoft download.
--reinstall always downloads and uses a fresh private copy for this run.
--help and --version work without detecting or downloading tools.
Windows with x64 host support for v143 and Node.js 22.18+ required.
Use only under applicable Microsoft Visual Studio and Windows SDK terms.
The Express 2012 trial lasts 30 days. Reinstalling does not extend it.`;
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
    "Available tools:",
    ...[...tools.keys()].map(name => "  " + (name + ".exe").padEnd(15) + descriptions[name]),
    "", "Warning: To display native help, replace --help with the tool name followed by /?.",
    "", "Example arguments:",
    "  cl /?", "  link /?", "  dumpbin /?",
  ].join("\n");
}

export function parse([version, ...args]) {
  const variants = versions.get(version);
  if (!variants) throw Error("Expected a supported toolset (" + [...versions.keys()].join(", ") + "). See --help.");
  let arch, reinstall = false;
  while (args.length) {
    const token = args.shift();
    if (token === "--arch") {
      if (arch !== undefined || !args.length) throw Error("Specify --arch once, followed by an architecture.");
      arch = args.shift();
      continue;
    }
    if (token === "--reinstall") {
      if (reinstall) throw Error("Duplicate --reinstall.");
      reinstall = true;
      continue;
    }
    const spec = arch === undefined ? variants[0] : variants.find(item => item.arch === arch);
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
  const bin = spec.tools.get(tool) === "sdk" ? join(sdkRoot, spec.sdkBin) : join(root, spec.bin);
  return join(bin, tool + ".exe");
}

export function environment(spec, { root, sdkRoot }, parent = process.env) {
  const vc = join(root, spec.vc);
  const old = spec.version === "v110";
  const bins = [join(root, spec.bin)];
  if (old) bins.push(join(root, "Common7/IDE"));
  bins.push(join(sdkRoot, spec.sdkBin));
  const paths = (first, items) => [first, ...items.map(path => join(sdkRoot, path))].join(delimiter);
  const env = {};
  let path = "";
  for (const [key, value] of Object.entries(parent)) {
    if (key.toUpperCase() === "PATH") path = value;
    else if (!/^(include|lib|libpath|vcinstalldir|vsinstalldir|windowssdk.*|visualstudioversion|platform|vctools.*|vscmd_.*|universalcrtsdkdir|ucrtversion|vs110comntools)$/i.test(key))
      env[key] = value;
  }
  const libs = paths(join(root, spec.lib), spec.libraries);
  return {
    ...env,
    PATH: [...bins, path].filter(Boolean).join(delimiter),
    INCLUDE: paths(join(vc, "include"), spec.headers), LIB: libs, LIBPATH: libs,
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
