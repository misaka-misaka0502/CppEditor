# Bundled clangd runtime

CppEditor bundles this executable so semantic C++ features work offline without requiring a separate LLVM installation.

- Component: clangd / LLVM
- Version: 22.1.0
- LLVM commit: `4434dabb69916856b824f68a64b029c67175e532`
- Platform: `x86_64-pc-windows-msvc`
- Executable: `bin/clangd.exe`
- SHA-256: `C89AC15A782DE21E182D5A7ACDDCE31F2FC8984B1C7F4218CD84BA67FF698D96`
- License: Apache License 2.0 with LLVM Exceptions
- License text: `LICENSE.TXT`
- Upstream project: LLVM Project (`llvm/llvm-project`)

The binary was copied from an existing LLVM distribution on the development machine. It is not modified by CppEditor. Users can select another compatible `clangd.exe` from the application menu; the selected path is stored in the local CppEditor settings.

CppEditor does not bundle or replace the user's C++ compiler. GCC/MinGW remains the build and final-diagnostics tool. At runtime CppEditor queries the selected `g++.exe` for its target and system include paths, then supplies that information to clangd through an internal compilation database under `%APPDATA%\CppEditor\clangd\compile-db`.
