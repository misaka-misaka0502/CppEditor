# CppEditor 项目状态文档（v1.2）

> 用途：在新对话/上下文压缩后快速恢复项目上下文。代码是唯一权威来源，本文档描述架构、功能、踩坑记录与测试方法。

## 一、项目概述

**CppEditor**：面向算法竞赛选手的 C++ 桌面代码编辑器（Electron + Monaco Editor），当前包含对拍与 clangd 语义功能。

- 位置：`C:\Users\cl727\Documents\Codex\2026-07-31\new-chat\outputs\CppEditor`
- 启动：双击桌面 `CppEditor` 快捷方式 / `run.bat` / `npm start`
- 编译器：`D:\mingw64\bin\g++.exe`（MinGW-Builds 15.2.0，x86_64-mcf-seh-ucrt）
- 技术栈：Electron（devDependency）+ monaco-editor 0.56（AMD 方式加载，无打包器）

## 二、目录结构

| 文件 | 职责 |
| --- | --- |
| `main.js` | Electron 主进程：窗口、菜单、本地静态服务器、背景路径解析/资源路由、companion 监听、编译/测试/提交/语法检查 IPC、PCH 生成、测试分支 |
| `clangd-manager.js` | clangd 生命周期与 LSP framing：GCC 环境查询、内部 compilation database、文档同步、请求超时/取消、诊断事件、崩溃重启 |
| `gdb-debugger.js` | GDB/MI 控制器：协议解析、断点/执行控制、栈帧与作用域变量、var-object 容器展开、信号异常分类 |
| `preload.js` | contextBridge 暴露 `window.editorAPI`（全部 IPC） |
| `src/index.html` | 界面骨架（标题栏、活动栏、侧边栏视图、编辑区、底部面板、弹窗容器） |
| `src/styles.css` | 深色主题全部样式 |
| `src/renderer.js` | 渲染逻辑：标签页、文件树、测试系统、终端、补全初始化、CF 提交、companion 导入绑定 |
| `src/background.js` | 原生背景控制器：五区域背景层、即时预览、设置弹窗、轮播/随机/暂停/下一张 |
| `src/completions.js` | C++ 补全提供器（关键字/头文件/STL 表/用户符号/片段） |
| `src/clangd-client.js` | Monaco ↔ clangd 客户端：completion/signature/hover/definition/references、文档版本同步、markers 与 URI 映射 |
| `cf-utils.js` | Codeforces 纯函数（Cookie/语言/CSRF/URL 解析），可独立 node 测试 |
| `codeforces-browser.js` | Codeforces Chromium 持久会话、Cloudflare 验证、原生表单提交与 API 请求 |
| `runner-helper.c` | 迷你评测器（C 程序，g++ 编译）：抑制崩溃弹窗、超时强杀、Job Object 峰值内存、stderr 重定向 |
| `samples/main.cpp` | 示例文件 |
| `icon.ico` | 应用图标（桌面快捷方式与窗口使用） |
| `run.bat` | 启动脚本（见踩坑记录） |
| `tools/clangd/` | 离线 clangd 22.1.0 运行时、版本说明及 Apache-2.0 WITH LLVM-exception 许可证 |

## 三、核心架构

- **静态服务器**：主进程起 http server（127.0.0.1 随机端口），`/vs/*` 映射到 `node_modules/monaco-editor/min/vs`，页面用 AMD `require(['vs/editor/editor.main'])` 加载 Monaco。**`/vs/*` 映射目标是 `min/vs` 目录（含 vs 层），不是 min 本身**。
- **语义语言服务**：渲染层 `src/clangd-client.js` 注册 Monaco completion/signature/hover/definition/reference provider，通过 preload IPC 请求主进程 `ClangdManager`；主进程以标准 LSP `Content-Length` 帧直连 clangd stdin/stdout。未引入 WebSocket、`monaco-languageclient` 或打包器。
- **GCC/clangd 分工**：GCC 是唯一正式编译器与「问题」面板权威诊断；clangd 负责编辑期语义能力与即时 markers。GCC 完成某个模型版本的检查后，同版本 clangd 诊断会被版本闸门挡住，避免波浪线重复；继续编辑产生新版本后，clangd 即时诊断重新生效。clangd ready 前/不可用时 `src/completions.js` 提供完整兜底，ready 后仍保留竞赛片段。
- **编译环境同步**：启动时运行当前 `g++.exe -dumpmachine` 与 `g++.exe -E -x c++ -v -`，动态取得 target 和全部系统 include；在 `%APPDATA%\CppEditor\clangd\compile-db\compile_commands.json` 生成内部编译数据库，不污染题目目录，也不写 `.clangd`/`compile_flags.txt`。
- **背景资源**：`background:getSettings/setSettings/previewSettings` 统一归一化配置并展开文件夹、`~`、环境变量和 `file://`；本地背景通过随机端口静态服务器的 `/background-asset/<base64url-path>/<name>` 只读路由加载，渲染层不直接访问文件系统。
- **评测器协议**：`runner-helper.exe <timeout_ms> <memory_limit_bytes|0> <stdin_file> <stdout_file> <stderr_file> <exe>`；stdout 协议行：`TIMEOUT`、`MEMORY_LIMIT`、`PEAK_MEMORY <bytes>`；退出码 = 子进程退出码。评测器按源码 mtime 自动重编译（`-lpsapi`），使用 Job Object 统计并限制整个进程树的峰值内存。
- **companion 监听**：启动时绑定 competitive-companion 全部默认端口：1327/4244/6174/10042/10043/10045/27121；POST JSON（name/url/group/timeLimit/memoryLimit/tests）→ `companion:problem` 事件 → 渲染层导入。
- **调试协议**：主进程以 MI2 启动当前编译器同目录的 `gdb.exe`，专用调试编译固定为 `-O0 -g3 -fno-omit-frame-pointer`；GDB Python 符号行信息用于过滤尚未开始生命周期的局部变量，libstdc++ pretty-printer + var-object 用于展开 STL 容器。
- **持久化**（`%APPDATA%\CppEditor\`）：
  - `cppeditor-settings.json`：`codeforces`（jsessionid/workspace/problems 绑定表）、`compile`（编译选项）、`runMode`、`background`（原生背景）
  - `test-cases.json`：按**文件绝对路径**键存 `{ cases:[{name,input,expected}], problem:{name,group,url,timeLimitMs,memoryLimit} }`
  - `runner-helper.exe`：评测器缓存
  - `clangd/compile-db/compile_commands.json`：按当前已打开文档与 g++ 设置生成的内部 clangd 编译数据库

## 四、功能清单

### 编辑器核心
- C++ 语法高亮、括号自动闭合/彩虹配对、智能缩进
- 补全：关键字、类型、`#include <...>` 头文件、已包含头文件的 STL API 表、所有打开文件的函数/类型/变量、片段（main/class/lambda/include/all）
- STL 成员补全会从变量声明推断容器类型，首次输入 `vector<int> values; values.pu` 即可提示 `push_back`；`bits/stdc++.h` 会启用完整 STL API 表
- `all` 片段 → `${1:vec}.begin(), ${1:vec}.end()`（联动占位符，Tab 改名；占位符编辑期间不弹补全，见踩坑记录）
- 实时语法检查：防抖 800ms → `g++ -fsyntax-only`（写入临时文件，带 `-I 源目录`），错误红/警告黄细波浪线 + 底部「问题」面板（点击跳转，标签带数量）
- 自动保存：每 30s 静默保存所有已修改且有磁盘路径的标签页（不弹提示）；关闭整个编辑器前同样静默保存全部脏文件，无需确认弹窗；未命名（untitled-N）标签页无磁盘路径，不参与自动保存
- clangd：离线捆绑 22.1.0；语义补全、signature help、hover、definition、references、rename、diagnostics；函数补全只插入函数名，不强塞参数模板，随后由 signature help 接手
- clangd 文档生命周期与 Monaco model 同步：open/change（75ms 防抖）/save/close；未保存 model 映射到系统临时目录下的虚拟 file URI，但不创建实体临时源码
- 跨文件定义跳转通过 Monaco editor opener 自动读取目标源码/头文件并打开新标签页；Windows file URI 按盘符大小写与斜杠归一化匹配

### 测试系统（左侧「测试」视图，F6）
- 用例：添加（弹窗）、**编辑（✎）**、删除、单跑、批量跑；测试后仅 AC 收起，WA / TLE / RE 自动展开
- 判定：输出一致且 **stderr 为空** → AC；不一致或 **stderr 非空 → WA**（附说明）；非零退出码 → RE（退出码 + stderr 分类：数组越界/vector 越界（at 与 operator[] 断言）/栈溢出/未捕获异常（含 what）/断言失败/内存分配失败等）；超时 → TLE
- 每次运行显示耗时与**峰值内存**（Job Object `PeakJobMemoryUsed`）
- 输入源：全部用例 / 手动输入 / 文件输入（.in）
- 导入样例文件夹（.in/.out 或 .ans 配对）
- 用例持久化键为文件路径；**未命名标签页（untitled-N）用例仅会话内保留，不落盘**

### 对拍系统（左侧「对拍」视图）
- 对拍以本题源文件路径为身份；同一题的源程序、`题名.gen.cpp` 和 `题名.brute.cpp` 共用一份会话状态，关闭本题源文件后停止运行、清除结果并返回资源管理器
- 「新增数据生成器」与「新增标准答案」在源文件同目录创建空文件；已有文件只打开、不覆盖
- 开始后按当前统一编译选项依次编译三份程序；每轮执行生成器，将其 stdout 同时输入本题程序与标准答案，再按测试模块的输出归一化规则比较
- 可配置轮数、单程序时限与内存限制；`Test N` 实时更新当前轮次和进度
- 状态：全部一致 AC；输出不同 WA；异常退出 RE；超时 TLE；超内存 MLE；编译失败 CE；手动或题目关闭停止 STOPPED
- 失败卡片保存触发输入、双方 stdout/stderr、首次不同行、耗时、峰值内存和编译器输出；停止操作通过独立 runId 终止当前 helper 与整个子进程树

### 编译（F5 运行 / F6 测试共用）
- 编译选项弹窗（齿轮 → 编译选项…）：优化级别 O0~O3、标准 C++17/20/23/GNU++20、警告级别、`-g`、错误检测（越界断言 `-D_GLIBCXX_ASSERTIONS`；本机无 libubsan/libasan，sanitizer 选项自动隐藏）、自定义参数
- **PCH**：启动/设置变更时后台预编译 `bits/stdc++.h` 为 `.gch`（镜像 std+O+`-g` 三个有效性因素），bits 程序编译 1.35s→0.5s
- **首用例预热**：编译成功后空跑一次（空输入、≤1s）吸收新 exe 首次运行的系统扫描开销
- 编译缓存：`state.lastCompiled` 按文件 versionId 复用；编译选项变更时清空

### 运行
- F5 默认在 PowerShell 终端中启动程序。菜单或齿轮可切换为独立控制台。
- terminal-host.js 通过 node-pty 管理每个 PowerShell 和 ConPTY，src/terminal.js 与 terminal.css 负责 xterm.js、多会话、键盘和面板大小。先加载终端脚本，再加载 Monaco 的 AMD loader。
- PowerShell 通过 ProcessStartInfo 启动当前程序并继承控制台。程序退出或 Ctrl+C 中断后，首次提示符发回带随机标识的 OSC 633 完成通知。F6 与对拍仍走独立评测进程。
- npm run test:terminal 在隔离的 Electron 窗口中测试交互、F5 和 F6。

### GDB 断点调试（F7）
- Monaco 行号槽/F9 切换断点；F7 开始或继续、Shift+F7 暂停、F10 跳过、F11 进入、Shift+F11 跳出、Shift+F5 停止
- 暂停时显示当前所选栈帧中仍在生命周期内的局部变量；普通变量与容器分组，指针/结构和容器均可树形展开
- `vector/map/string/deque/set/unordered_*` 等 STL 类型通过 pretty-printer 展示摘要和内部元素；源码悬浮变量时显示相同容器预览
- 调用栈可切换栈帧，变量面板和执行行同步刷新；断点列表可点击返回源码
- `SIGSEGV/SIGABRT/SIGFPE/SIGILL/SIGBUS` 等异常停在实际源码行，红色行标、侧栏提示和代码内异常气泡同时显示信号与中文原因
- 需要标准输入的程序由 GDB 打开独立控制台，避免 stdin 与 MI 控制通道冲突

### Competitive Companion 导入
- 支持 **Codeforces / 洛谷（luogu.com.cn/problem/{id}）/ POJ（poj.org/problem?id={id}）/ HDU（acm.hdu.edu.cn/showproblem.php?pid={id} 与新版 contest/problem?cid=&pid=）/ 牛客（ac.nowcoder.com/acm/problem/{id} 与 acm/contest/{cid}/{index}）/ AtCoder（atcoder.jp/contests/{cid}/tasks/{task}）**
- **QOJ（qoj.ac）**：官方 competitive companion 不支持，测试面板 🔗「从链接导入」→ 隐藏 BrowserWindow 加载题目页（可过 Cloudflare）→ 页面内脚本解析标题/时限/内存/样例 → 走同一套 companion 导入流程
- 目录结构：CF `codeforces/{contestId}/{index}.cpp`；洛谷/POJ/HDU `{oj}/{problemId}/{problemId}.cpp`（每题独立文件夹）；杭电多校新版 `hdu/{cid}/{pid}/{pid}.cpp`；牛客题库题 `nowcoder/{id}/{id}.cpp`、比赛题 `nowcoder/contest{cid}/{index}.cpp`；AtCoder `atcoder/{contestId}/{taskId}.cpp`；QOJ 题库题 `qoj/{id}/{id}.cpp`、比赛题 `qoj/contest{cid}/{pid}.cpp`
- 强绑定：`settings.codeforces.problems[url] = {path}`；导入时先查绑定/已开标签页（按 URL 或路径后缀），存在则打开复用，否则创建文件（写入题目名/链接注释 + 模板）并建绑定
- 工作区：优先侧边栏已打开文件夹，否则首次询问并记住；导入后自动在资源管理区打开工作区
- 时限/内存限制自动写入测试面板

### Codeforces 一键提交（F8）
- 需要 JSESSIONID（设置弹窗，F12→Application→Cookies 获取；兼容旧格式自动提取）
- `codeforces-browser.js` 使用 `persist:cppeditor-codeforces` Chromium 会话，写入 JSESSIONID 后加载并提交 Codeforces 原生表单；浏览器 TLS / JS / CSRF / ftaa / bfaa 均由网站正常处理，避免 Node `fetch` 被 Cloudflare 挑战
- Cloudflare 验证结果持久保存；通常隐藏运行，只有验证无法自动完成时才临时显示验证窗口，完成后自动隐藏并继续
- 支持普通 contest、gym 与 group contest 路径；语言按当前编译标准匹配 GNU G++17/20/23
- 点击提交前通过 Chromium DevTools Network 监听真实 POST 与 HTTP 响应；页面同址返回时先识别明确表单错误，无错误且服务端已响应则直接进入提交记录确认，不再依赖页面跳转或等待 90 秒超时
- 提交后通过公开 `contest.status` API 按 contestId + problem.index + 时间定位提交，取得 submissionId 后固定跟踪；UI 实时显示 IN_QUEUE / TESTING / 最终 verdict、测试点、耗时和内存
- 保存 JSESSIONID 时合并原有 `settings.codeforces`，不会清空 workspace 与 problems 绑定

### 资源管理器
- 多视图活动栏：资源管理器 / 测试 / 运行与调试；底部面板：输出 / 终端 / 问题
- 文件树：新建文件/文件夹、重命名（同步迁移标签页/用例/绑定）、删除（**进回收站**）、悬停按钮 + 右键菜单、展开状态保持

### 原生背景
- 五个独立挂载区：`editor/fullscreen/sidebar/auxiliarybar/panel`；设置入口为齿轮菜单、视图菜单和状态栏 Background 快捷命令
- 来源：本地图片、本地目录递归、file URL、HTTPS/HTTP、Data URL；本地路径展开 `~`、`${ENV}`、`$ENV`、`%ENV%`
- 编辑器：`useFront`、通用 `style`、逐图 `styles`、图片列表、轮播间隔、随机顺序；背景启用时 Monaco 背景强制透明，禁用后恢复主题
- 其他区域：images/opacity/size/position/repeat/blur/styles/interval/random；逐图 CSS 禁止覆盖 `pointer-events` 与 `z-index`
- 设置弹窗以系统多选图片窗口和缩略图库为主流程，支持删除/排序；文件夹、URL/路径与 JSON 样式保留在次要入口和折叠的高级设置中
- 快捷控制：全局启用/禁用、所有区域下一张、暂停/继续轮播；设置弹窗修改即时预览，取消恢复，保存与其他设置字段合并
- 与 `vscode-background` v3 对应的全窗口、编辑器、侧栏、辅助栏、面板、目录图片、轮播、随机、逐图样式和前后层能力均为原生实现，不做 VS Code HTML patch，也无需重载

## 五、踩坑记录（重要）

1. **run.bat**：必须 CRLF + 纯 ASCII（cmd 用 GBK 解析 UTF-8 会吞换行）；启动 electron 用 `powershell Start-Process`（`start` 在本环境子进程会死）；**不能传带尾反斜杠的路径参数**（`"C:\dir\"` 会被 CommandLineToArgvW 转义引号导致崩溃）
2. **Monaco 0.56**：`wordBasedSuggestions` 是字符串枚举，传 `'off'` 而非 `false`；`>` 后误弹补全 = 触发字符 + 词建议双重来源（已修：移除 `>` 触发、provider 对 `>`/`<`/`:` 非 include/std 语境返回空、`wordBasedSuggestions:'off'`）
3. **波浪线双横线**：`editorError.border` 等会渲染 4px double 边框，必须设 `#00000000`；波浪线颜色由 CSS 覆盖的 SVG stroke 决定
4. **片段占位符补全干扰**：Monaco 0.56 无 `snippetsPreventQuickSuggestions` 选项，占位符内打字会弹补全、Tab 被吞。修复：轮询 `editor.getContribution('snippetController2').isInSnippet()`，片段期间 `updateOptions({quickSuggestions:{other:false}})` 关闭自动补全（不创建会话），结束后恢复并调用 `getContribution('editor.contrib.suggestController').cancelSuggestWidget()` 清理残留会话；`tabCompletion:'off'`。注意：程序化 `ed.trigger('type')` 不会触发 quickSuggestions（测试时须用 triggerSuggest 验证）；显式 triggerSuggest 若在片段内会留下空会话导致后续触发不再查询 provider。
4. **PCH 有效性**：本 GCC 校验 `-g` 与 `-O2` 隐含的 `-munroll-only-small-loops`，PCH 必须镜像 std+O+debug；用 `-Winvalid-pch` 诊断；`bits/stdc++.h` 在 `include/c++/x86_64-w64-mingw32/bits/`（目标平台子目录），用 `g++ -H -E` 解析实际路径
5. **untitled 用例键**：`untitled-N` 计数器每次启动重置，历史遗留会串样例；已改为不持久化 + 启动清除
6. **崩溃分类**：0xC0000409 同时是断言陷阱/未捕获异常/安全检查，必须结合 stderr（`stl_vector.h Assertion`、`terminate called... what(): vector::_M_range_check` 等）区分
7. **测试 flag 注入脚本**：main.js 中测试分支用字符串拼接注入 JS，`${}` 插值必须用反引号模板字符串；`\n` 要写成 `\\n`；Monaco 光标列是 1-based（行尾后一字符 = length+1）
8. **CF 登录检测**：首页 `/profile/{handle}` 链接会出现在排行榜，必须限制在 `lang-chooser` 区块内匹配
9. **自动化启动日志管道**：Electron 启动器可能先于 GUI 子进程退出，后续 `console.log` 会遇到 `EPIPE`；主进程初始化时必须监听 stdout/stderr 的 `error` 事件并仅忽略 `EPIPE`，否则会弹出主进程 JavaScript 错误窗口
10. **GDB 动态容器**：GDB 16 的 pretty-printer 可能对 `vector/map` 返回 `numchild=0, has_more=1`；容器是否可展开不能只看 `numchild`，必须同时处理 `has_more`。变量声明行来自 GDB Python `Symbol.line`，用来过滤停在声明语句之前尚未开始生命周期的变量。
11. **Windows GDB 主动暂停**：`-exec-interrupt` 会通过 `ntdll!DbgBreakPoint` 辅助线程产生 `SIGTRAP`，不是普通的 `SIGINT`。收到用户暂停请求后必须把该停止识别为 `user-request`，再从 `-thread-info` 选择仍有用户源码帧的线程，否则会把暂停误报成 RE，且变量面板只看到系统线程。
12. **Monaco 背景透明**：背景层不能放进 Monaco 内部 DOM；编辑器背景启用时用独立 `#background-editor` 层，并通过 `body.cpp-bg-editor-active` 把 `.monaco-editor/.monaco-editor-background/.margin` 设为透明。禁用时必须移除 body 状态类，不能永久改 `THEME`，否则无背景时也会透出窗口底色。
13. **CF 提交确认**：Codeforces 提交后可能保持原 `/submit` 地址，不能只用 pathname / `performance.timeOrigin` 判断成功。必须在点击前启用 CDP `Network`，跟踪对应 POST 的 response；HTTP 已响应但没有明确表单错误时转入 `contest.status` 轮询，并优先用响应 `Date` 头校准提交时间。
14. **欢迎页点击层级**：编辑器宿主为保证背景层叠放顺序使用明确的 `z-index`；欢迎页必须保持更高层级，否则 Monaco 容器会覆盖“打开文件/打开文件夹”按钮并拦截点击。
15. **clangd 参数兼容**：捆绑的 clangd 22.1.0 不支持 `--config-file`；completion 数量参数是 `--limit-results`，不是 `--completion-limit`。不要凭旧文章拼启动参数，修改后必须直接运行捆绑二进制验证。
16. **MinGW 标准库发现**：只传 `--query-driver` 或 fallback flags 不能稳定找到 `bits/stdc++.h` 与 GCC builtin headers；当前实现从实际 `g++.exe -v` 提取全部 include 并写入内部 compilation database。`--query-driver` 与显式 target 的组合在此 MinGW 上还会产生驱动查询噪声，因此不使用。
17. **clangd 文档就绪**：LSP initialize 完成不代表 AST 已解析；首次 `bits/stdc++.h` 文件约需 2~6 秒。内置补全必须保持到当前模型对应版本的 diagnostics 到达，不能只看全局 ready。diagnostics 的 URI 在 Windows 可能改变盘符大小写，匹配前必须按 fsPath 归一化。
18. **未保存文件**：clangd 只接受 `file:` URI，直接发送 Monaco 的 `inmemory:`/`untitled:` 会被拒绝。客户端将其映射到系统临时目录下的虚拟 file URI（不创建源码）；内容变化后必须等待同版本 diagnostics，避免空文档旧回执冒充新版本就绪。
19. **GCC 扩展差异**：MinGW GCC 默认接受 VLA，而 clangd/Clang 会发 `-Wvla-cxx-extension` 并连带两条 note；语言服务固定加入 `-Wno-vla-cxx-extension`，正式警告仍由 GCC `-Wall/-Wextra` 决定。
20. **函数补全体验**：clangd detailed completion 默认返回 `name(${1:args})` snippet。CppEditor 的既定行为是只补函数名，因此 Function/Method/Constructor 候选在 Monaco 映射层剥掉调用模板，再由 `signatureHelp` 在用户输入 `(`、`,` 时显示参数。

## 六、测试体系（main.js 命令行 flag，electron 启动即自动执行并退出）

| Flag | 验证内容 |
| --- | --- |
| `--smoke-test` | 应用加载就绪 |
| `--ui-test` + `--ui-test-file` | 终端交互、补全（include/std/用户符号/`#incl`/`>` 后无建议/all 片段/片段期间无补全）、lint 标记、面板布局 |
| `--tests-test`（+ sum/tle/re/vec/stack/vecop/throw/assert/strat 文件参数） | 测试判定全场景 |
| `--stderr-test` + `--stderr-file` | stderr 判 WA、编辑用例 |
| `--bind-test` + `--bind-ws` | companion 绑定（CF/洛谷/POJ/HDU/牛客/AtCoder/QOJ/杭电新版 创建/复用/重开） |
| `--tree-test` + `--tree-folder` | 文件树渲染/展开/视图切换（含布局坐标断言） |
| `--treeops-test` + `--treeops-ws` | 新建/重命名/删除 |
| `--cf-test` | CF 设置存取/登录检测/错误路径/题目识别 |
| `--flags-test` + `--flags-test-file` | 编译参数组装、PCH 无关、弹窗 UI |
| `--companion-test` | 外部 POST → 导入链路（需外部 POST 到 10045） |
| `--companion-ui-test` | 多 OJ 导入 UI 行为 |
| `--untitled-test` + `--untitled-real` | untitled 用例隔离 |
| `--autosave-test` + `--autosave-test-file` | 自动保存（saveAllDirty）与关闭窗口时静默保存 |
| `--lint-dom-test` + `--lint-dom-file` | 波浪线 DOM（border 透明检查） |
| `--debug-test` + `--debug-test-file`（可加 `--debug-test-shot`） | 真实 GDB 断点、作用域生命周期、step/finish/next、STL 展开/悬浮、SIGSEGV 行号与异常 UI |
| `--background-test`（可加 `--background-test-shot`） | 隔离配置下验证五区域、本地目录递归、环境变量/file/Data URL、轮播/下一张/暂停、逐图样式、设置弹窗、持久化合并与禁用恢复；截图同时生成主界面和 `-modal` 设置页 |
| `--stress-test=<结果文件>` | 隔离临时题目验证辅助文件创建、AC/WA/CE/RE/TLE/MLE、手动停止与关闭本题后清空 |
| `--clangd-test=<结果文件>`（可选 `--clangd-test-file=<固定测试源>`） | 真实 Electron + 捆绑 clangd：状态徽章、零误诊断、bits/PBDS/GCC 扩展、大数组、completion/signature/hover/definition/references、跨头文件打开、未保存文件，以及强制终止 clangd 后的新进程自动恢复 |
| `--screenshot` + `--sample` | 截图（像素验证用） |

## 七、快捷键

F5 编译运行 · F6 运行全部测试 · F7/Shift+F7 开始继续/暂停调试 · F9 断点 · F10/F11/Shift+F11 跳过/进入/跳出 · Shift+F5 停止调试 · F8 提交到 CF · Ctrl+Shift+B 仅编译 · Ctrl+J 输出面板 · Ctrl+Space 补全 · Ctrl+B 侧边栏 · Ctrl+N/O/S/W 文件操作 · Ctrl+Tab 切换标签

## 八、已知限制与待办

- 模板一键插入
- 打包分发（electron-builder）
- 洛谷等 OJ 提交
- 自定义宏（如 `-DLOCAL`）会使 PCH 失效（自动回退，功能正确）
- 本机 g++ 无 libubsan/libasan，sanitizer 不可用
- POJ 与 HDU 同题号时标签页同名（`1000.cpp`），文件在不同文件夹互不影响

## 九、使用数据位置

- 设置/绑定/编译选项/背景：`%APPDATA%\CppEditor\cppeditor-settings.json`
- 测试用例：`%APPDATA%\CppEditor\test-cases.json`
- 评测器：`%APPDATA%\CppEditor\runner-helper.exe`

## 十、v1.0 功能规划（原始列表原文）

> 以下为项目初期"改造为竞赛用代码编辑器"咨询时提出的完整功能规划原文，按当时的三档结构原样保留；各项的实际实现状态见第四节「功能清单」。

**第一档：竞赛工作流的核心（强烈建议）**

1. **样例/自定义测试系统**——最重要的功能。每个测试用例包含「输入 + 期望输出」，一键运行后自动 diff，逐个显示 AC / WA / 答案不符（第几行开始不同，期望 vs 实际）。支持为同一程序挂多组样例。
2. **计时**——每次运行显示耗时（毫秒），能设时限标记 TLE。这是竞赛里区分"能跑"和"会超时"的第一道关卡。
3. **文件输入重定向**——用 `.in` 文件作为 stdin（大样例没法手敲），并且方便在「手动输入 / 文件输入 / 用例输入」三种模式间切换。
4. **对拍（stress test）**——竞赛的灵魂功能：正解 `main.cpp` + 暴力 `brute.cpp` + 数据生成器 `gen.cpp`，一键跑 N 组随机数据，遇到输出不一致立刻停并展示"卡住"的输入。没对拍的程序不敢交。
5. **编译选项配置**——`-O2`、`-std=c++17/20`、`-DLOCAL`、调试模式（`-fsanitize=address,undefined`，抓 RE/UB 神器）、快速模式。目前编译参数是写死的。
6. **模板一键插入**——个人代码模板（头文件、`ios::sync_with_stdio(false)`、快读快写、常用宏），以及常用算法片段库（快速幂、gcd、二分、树状数组等，走现有补全系统）。

**第二档：竞赛体验**

7. **竞赛/专注模式**——一键隐藏侧边栏、面板、状态栏，全屏沉浸，`Ctrl+B` 类快捷键快速切换。
8. **测试面板升级**——当前「问题」面板并列一个「测试」标签：用例列表、每组状态色块（绿 AC / 红 WA / 黄 TLE）、耗时、实际输出与期望输出的差异高亮。
9. **比赛倒计时**——顶部小计时器（比赛时长、剩余时间）。
10. **一键复制提交代码**——Ctrl+Shift+C 复制当前文件全文（无行号无干扰），有些选手还想要"作者信息头"模板。
11. **每题目一个文件夹的项目结构**——`main.cpp / brute.cpp / gen.cpp / 测试用例` 自动识别，打开文件夹即进入"题目工作区"。

**第三档：进阶（可选，工作量较大）**

12. **GDB 调试**——断点、单步、变量查看（Electron 里做终端型调试器可行但工程量不小）。
13. **内存测量**——除了耗时再报峰值内存。
14. **OJ 集成**——一键提交到洛谷/Codeforces 等（涉及登录和网站 API，容易脆，建议最后考虑）。
15. **报错信息本地化提示**——把常见 g++ 报错（`expected ';'`、`no matching function`）附一条中文解释，降低新手门槛。

**当时的建议实施顺序**：1→2→3 先做（样例测试+计时+文件输入，这三件是一套），然后 5 和 6（编译选项+模板，很轻量），再上 4 对拍（最有竞赛味、也最复杂）。二档里优先 7 专注模式和 8 测试面板升级。

## 十一、v1.1 开发记录

### 已完成的 1.1 功能
- 牛客网测试模块样例获取（题库题 + 比赛题目录规则）
- `all()` 片段：Tab 修改容器名期间/退出时不弹出自动补全
- 自动保存：每 30 秒静默保存已修改且有磁盘路径的标签页；关闭窗口前静默保存全部未保存文件
- 应用函数自动补全不再插入左括号（`std::`、已包含头文件 STL 函数、用户函数三处 `insertText` 统一只补函数名）
- AtCoder / QOJ / 杭电多校新版（`acm.hdu.edu.cn/contest/problem?cid=&pid=`）样例与题目信息导入
- QOJ「从链接导入」：测试面板 🔗 按钮 → 隐藏 BrowserWindow 加载 → 页面内解析（标题/时限/内存/样例，兼容 UOJ 风格与直接 heading 风格）→ 复用 companion 导入/绑定/持久化流程
- 目录规则：AtCoder `atcoder/{contestId}/{taskId}.cpp`；QOJ 题库 `qoj/{id}/{id}.cpp`、比赛 `qoj/contest{cid}/{pid}.cpp`；杭电新版 `hdu/{cid}/{pid}/{pid}.cpp`

### 回归测试
- `--ui-test`：新增断言 `myfunc`（用户函数）与 `std::sort` 接受后不插入 `(`
- `--bind-test`：新增 AtCoder / QOJ 题库 / QOJ 比赛 / 杭电新版 companion 导入、文件落盘与重复导入复用断言（建议用 `--user-data-dir=<临时目录>` 隔离持久化设置）
- `--clangd-test`：2026-09-11 实测捆绑 clangd 22.1.0 + MinGW GCC 15.2.0；`bits/stdc++.h`、PBDS、`__int128`、`__builtin_popcount`、`#pragma GCC optimize`、VLA、`int[200005]`、`vector<int>[200005]` 均可解析，初始 diagnostics 为 0；工作集约 86 MB。

### 启动与导入体验优化（v1.1）
- **冷启动不“假死”**：UI 事件绑定提前到 Monaco 加载完成之前（`wireUi` / `initApp` 拆分），加载期间点击按钮会提示“编辑器正在加载”，不再点了没反应；`__appReady` 只在编辑器真正就绪后置真
- **companion 数据不再丢失**：主进程在渲染器就绪前缓存收到的题目数据，就绪后自动补发
- **导入提示只弹一条**：competitive companion 会把同一份数据同时发到全部默认端口（7 个），主进程按 payload 去重（5 秒窗口），渲染器再兜底去重，toast 同文案去重
- **首屏提速**：Monaco 静态资源改为可长期缓存（immutable），后续启动复用磁盘缓存；启动时评测器改为后台异步编译（原为 `spawnSync` 会阻塞主进程）；窗口 2.5 秒兜底显示
- **最大化布局**：窗口 resize 后强制 `editor.layout()`，避免最大化后比例失调
- 新增启动加载提示遮罩（loading-overlay），就绪后自动隐藏

### 对拍功能（v1.1）
- 新增独立对拍活动栏与题目级会话状态
- 自动创建 `.gen.cpp` 数据生成器和 `.brute.cpp` 标准答案，安全保留已存在文件
- 三程序统一编译、逐轮随机数据管线、实时 `Test N` 进度
- 完整支持 AC/WA/CE/RE/TLE/MLE/STOPPED 彩色结果与失败现场
- `runner-helper.c` 增加 Job Object 内存限额监控；停止对拍、关闭题目或关闭窗口时会终止当前进程树
