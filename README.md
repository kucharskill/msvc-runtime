# MSVC Runtime

Build a native Windows C or C++ program with a specific MSVC compiler and Windows SDK.

```powershell
npx -y --prefer-online msvc-runtime@latest --help
```

The help lists available toolsets, targets and executables even before you install them.

| Toolset | Compiler | Target | Windows SDK |
| --- | --- | --- | --- |
| v110 (Visual Studio 2012 Professional) | 17.00.50727.1 | x86 by default, or x64 | 8.0 |
| v143 (Visual Studio 2022) | 19.44.35230 | x86 by default, or x64 | 10.0.26100.0 |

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
npx -y --prefer-online msvc-runtime@latest v143 cl /c /EHsc test.cpp
npx -y --prefer-online msvc-runtime@latest v143 link test.obj
.\test.exe
```

The program prints `194435230 4 1` for v143 x86. The values identify the compiler build, pointer size and a successful Windows API call. With `v110`, expect `170050727 4 1`.

**Both versions now default to x86.** For a 64-bit program, add `--arch x64` before both `cl` and `link`. The pointer size changes to 8.

## Commands

Put wrapper options before the tool name. The `.exe` suffix is optional. All arguments after the tool name go directly to that tool. The compiler and linker write their outputs in the current directory. The environment applies only to the command and its children.

| Arguments after `msvc-runtime` | Result |
| --- | --- |
| `--help` | List all supported toolsets and executables without checking installations or downloading tools. |
| `v143 info` | Resolve the toolset and print JSON with the source (`system` or `cache`), versions and paths, including executables. |
| `v143 --arch x64 cl /EHsc test.cpp` | Compile and link for x64. |
| `v143 dumpbin /headers test.exe` | Inspect the executable. |
| `v110 --reinstall cl /EHsc test.cpp` | Download and verify a fresh private copy and use it for this build. |
| `v110 -- cmd.exe` | Open a command prompt configured for v110. Type `exit` to leave. |

For v110, `info` also reports DIA SDK and ATL/MFC paths. Use `dia.dll` for the target-specific `msdia110.dll`. The CLI sets `DIA_SDK` for the child process and leaves COM registration unchanged.

## Downloads and offline use

Each command that uses a toolset, including `info`, looks for the exact compiler and SDK on your system, then in `%TEMP%\msvc-runtime` for the selected target. If neither copy is usable, the CLI downloads the required components from Microsoft. It never selects a newer compiler.

A complete cached toolset works offline without periodic checks. If npm has also cached the CLI, replace `--prefer-online` with `--offline` to skip npm network requests.

`--reinstall` downloads a fresh copy and uses it for that command. If the download fails, the previous copy stays available. The next command checks the system first again.

The toolsets support native desktop builds. They exclude the Visual Studio IDE and MSBuild.
