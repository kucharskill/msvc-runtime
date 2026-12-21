# MSVC Runtime

Build a 32-bit Windows program with the Visual Studio 2012 v110 compiler and Windows SDK 8.0. The CLI pins the toolset even when you have a newer Visual Studio on your machine.

You need Windows with x86 application support, Node.js 22.18 or later, npm with npx. To see the available commands before downloading the toolset, run `npx -y --prefer-online msvc-runtime@latest --help`.

## Before using the toolset

Check your rights under the Microsoft Visual Studio Express 2012 for Windows Desktop and Windows SDK 8.0 terms on the [original Microsoft media](https://download.microsoft.com/download/1/F/5/1F519CC5-0B90-4EA3-8159-33BFB97EF4D9/VS2012_WDX_ENU.iso). Use constitutes acceptance. The Express trial lasts 30 days from installation. Continued use requires conversion with a Microsoft product key. Reinstalling the cache does not extend the trial or replace registration. Use the tools only within your existing rights.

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
npx -y --prefer-online msvc-runtime@latest v110 cl /c /EHsc test.cpp
npx -y --prefer-online msvc-runtime@latest v110 link test.obj
.\test.exe
```

The program prints `170050727 4 1` for compiler 17.00.50727, four-byte pointers and a successful Windows API call. The compiler and linker write their outputs in the current directory. The temporary environment applies only to the command and its children.

## Commands

Use these arguments after `msvc-runtime`. Only v110 x86 is available. Put wrapper options before the tool name. Arguments following the tool go directly to that tool.

| Arguments | Result |
| --- | --- |
| `v110 info` | Print JSON with versions, the cache directory and paths to both license documents. |
| `v110 --arch x86 cl /EHsc test.cpp` | Compile and link in one command. |
| `v110 --reinstall cl /EHsc test.cpp` | Download a fresh copy of the same toolset, verify it and build. |
| `v110 -- cmd.exe` | Open a command prompt with the toolset environment. Type `exit` to leave. |
| `--help` | List supported tools without downloading anything. |

## Downloads and reuse

Use `--offline` in place of `--prefer-online` to reuse a cached npm package without contacting npm. The first toolset command, including `info`, needs HTTPS access to download.microsoft.com with HTTP range support. It downloads about 137 MB from the installation image and uses Windows expand.exe. The [MIT license](LICENSE) covers the wrapper. Microsoft components are downloaded separately and retain their own terms.

The runtime checks the files in `%TEMP%\msvc-runtime\v110\x86\sdk-8.0` on every invocation. A verified copy works offline indefinitely, subject to your license. Missing or damaged files trigger a new download. A failed reinstall reports an error and leaves the previous copy selected. Older copies remain available to running processes and take up disk space until you clear the cache. Close all processes using the toolset before clearing it.

This package targets native C and C++ desktop builds. It does not supply a complete Visual Studio installation, MSBuild or the managed C++ libraries.
