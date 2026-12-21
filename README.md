# MSVC Runtime

Build a native Windows C or C++ program with a specific MSVC compiler and Windows SDK.

```powershell
npx -y --prefer-online msvc-runtime@latest --help
```

The help lists available toolsets, targets and executables even before you install them.

| Toolset | Compiler | Target IDs | Windows SDK |
| --- | --- | --- | --- |
| v110 (Visual Studio 2012 Professional) | 17.00.50727.1 | `v110x86`, `v110x64` | 8.0 |
| v143 (Visual Studio 2022) | 19.44.35230 | `v143x86`, `v143x64` | 10.0.26100.0 |

You need Windows, Node.js 22.18 or later, npm and npx. The v143 tools run on an x64 host for both targets. The v110 tools require x86 application support.

## Before using the toolsets

Check your rights under the terms for your Visual Studio edition and Windows SDK. The [MIT license](LICENSE) covers the wrapper. Microsoft components are obtained separately.

- The v110 download now uses [Visual Studio Professional 2012](https://download.microsoft.com/Documents/UseTerms/Visual%20Studio_2012%20Professional_English_cbbdf686-61b4-47a8-a5e9-c33e8f28f27b.pdf). An Express license does not cover Professional. Use constitutes acceptance. The trial allows internal evaluation for 30 days. The terms provide for 60 more days upon registration. Continued use after the trial requires a commercial license and product key. Reinstalling does not extend the trial.
- For v143, review the [Visual Studio 2022 Build Tools terms](https://visualstudio.microsoft.com/license-terms/vs2022-ga-diagnosticbuildtools/) and the applicable SDK license before use.

## Compile and run

Save this file as `test.cpp` and open PowerShell in the same folder.

```cpp
#include <windows.h>
#include <iostream>
int main() {
    std::cout << _MSC_FULL_VER << " " << sizeof(void*) << " " << (GetCurrentProcessId() != 0) << std::endl;
    return 0;
}
```

```powershell
npx -y --prefer-online msvc-runtime@latest v143x86 cl /c /EHsc test.cpp
npx -y --prefer-online msvc-runtime@latest v143x86 link test.obj
.\test.exe
```

The program prints `194435230 4 1` for v143 x86. The values identify the compiler build, pointer size and a successful Windows API call. With `v110x86`, expect `170050727 4 1`.

Use the same ID for compilation and linking. For 64-bit builds, use `v143x64` or `v110x64` in both commands. The pointer size changes to 8.

Existing scripts can still use `v110` or `v143` with optional `--arch x86` or `--arch x64` (default x86). A combined ID already specifies the target, so omit `--arch`.

## Commands

Put wrapper options before the tool name. The `.exe` suffix is optional. All arguments after the tool name go directly to that tool. The compiler and linker write their outputs in the current directory. The environment applies only to the command and its children.

| Arguments after `msvc-runtime` | Result |
| --- | --- |
| `--help` | List all supported toolsets and executables without checking installations or downloading tools. |
| `v143x64 cl /?` | Show native compiler help. |
| `v143x64 info` | Resolve the toolset and print JSON with the source (`system` or `cache`), versions and paths, including executables. |
| `v143x64 cl /EHsc test.cpp` | Compile and link for x64. |
| `v143x86 dumpbin /headers test.exe` | Inspect the executable. |
| `v110x64 --reinstall cl /EHsc test.cpp` | Download and verify a fresh private copy and use it for this build. |
| `v110x86 -- cmd.exe` | Open a command prompt configured for v110. Type `exit` to leave. |

`info` shows a path for each available executable and `null` for missing ones. For v110, it also reports DIA SDK and ATL/MFC paths. Use `dia.dll` for the target-specific `msdia110.dll`. The CLI sets `DIA_SDK` for the child process and leaves COM registration unchanged.

## Downloads and offline use

The CLI checks `%TEMP%\msvc-runtime` first for the selected toolset and target. If there is no verified copy, it looks for the requested tool in a matching system installation. For example, `v110x86 cl` can use Express without DIA, ATL or MFC. If a supported executable is missing, the CLI downloads the full set for that target from Microsoft. Subsequent commands for the same ID use that cached copy.

A complete cached toolset works offline without periodic checks. If npm has also cached the CLI, replace `--prefer-online` with `--offline` to skip npm network requests.

`--reinstall` downloads a fresh copy and uses it for that command. If the download fails, the previous copy stays available. For example, run `v110x86 --reinstall info` to prepare Professional if your project needs DIA, ATL or MFC. The CLI does not inspect your source or retry failed builds.

The toolsets support native desktop builds. They exclude the Visual Studio IDE and MSBuild.
