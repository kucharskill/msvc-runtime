import { join, delimiter, sep } from "node:path";
import media from "./v110-x86.json" with { type: "json" };

const x86 = {
  version: "v110", arch: "x86", sdk: "8.0", compiler: "17.00.50727.1",
  vs: "11.0", platform: "Win32",
  terms: ["WDExpress/1033/License.htm", "Licenses/sdk_license.rtf"],
  media, layout: new URL("./v110-x86.txt", import.meta.url),
  binaries: ["VC/bin", "Common7/IDE", "SDK/bin/x86"],
  headers: ["VC/include", "SDK/Include/shared", "SDK/Include/um", "SDK/Include/winrt"],
  libraries: ["VC/lib", "SDK/Lib/win8/um/x86"],
  tools: new Map([
    ...["cl", "link", "lib", "dumpbin", "editbin", "ml", "nmake", "cvtres"].map(name => [name, "VC/bin"]),
    ["rc", "SDK/bin/x86"], ["mt", "SDK/bin/x86"],
  ]),
};
const versions = new Map([["v110", { defaultArch: "x86", variants: new Map([["x86", x86]]) }]]);

export function parse([version, ...args]) {
  const entry = versions.get(version);
  if (!entry) throw Error("Expected a supported toolset (v110). See --help.");
  let arch, reinstall = false;
  while (args.length) {
    const token = args.shift();
    if (token === "--arch") {
      if (arch !== undefined || !args.length) throw Error("Specify --arch x86 once.");
      arch = args.shift();
      continue;
    }
    if (token === "--reinstall") {
      if (reinstall) throw Error("Duplicate --reinstall.");
      reinstall = true;
      continue;
    }
    const spec = entry.variants.get(arch ?? entry.defaultArch);
    if (!spec) throw Error("Unsupported architecture for " + version + ": " + arch);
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

export function environment(spec, root, parent = process.env) {
  const paths = items => items.map(path => join(root, path)).join(delimiter);
  const env = {};
  let path = "";
  for (const [key, value] of Object.entries(parent)) {
    if (key.toUpperCase() === "PATH") path = value;
    else if (!/^(include|lib|libpath|vcinstalldir|vsinstalldir|windowssdkdir|windowssdkversion|visualstudioversion|platform|vctools.*|vscmd_.*|universalcrtsdkdir|ucrtversion|vs110comntools)$/i.test(key))
      env[key] = value;
  }
  return {
    ...env,
    PATH: [paths(spec.binaries), path].filter(Boolean).join(delimiter),
    INCLUDE: paths(spec.headers), LIB: paths(spec.libraries), LIBPATH: paths(spec.libraries),
    VCINSTALLDIR: join(root, "VC") + sep, VSINSTALLDIR: root + sep,
    WindowsSdkDir: join(root, "SDK") + sep, WindowsSDKVersion: spec.sdk + sep,
    VisualStudioVersion: spec.vs, Platform: spec.platform,
  };
}
