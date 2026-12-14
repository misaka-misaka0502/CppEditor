'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { fileURLToPath, pathToFileURL } = require('url');
const child_process = require('child_process');
const cfUtils = require('./cf-utils');
const { CodeforcesBrowserClient } = require('./codeforces-browser');
const { GdbDebugger, debuggerPathForCompiler } = require('./gdb-debugger');
const { ClangdManager, executableVersion } = require('./clangd-manager');

// Electron 由 GUI 启动器或自动化工具拉起时，父进程可能先关闭日志管道。
// stdout/stderr 的 EPIPE 只表示日志接收端已离开，不应让主进程弹出异常窗口。
function ignoreBrokenPipe(stream) {
  if (!stream || typeof stream.on !== 'function') return;
  stream.on('error', (err) => {
    if (!err || err.code !== 'EPIPE') throw err;
  });
}

ignoreBrokenPipe(process.stdout);
ignoreBrokenPipe(process.stderr);

const CF_BASE = 'https://codeforces.com';
const CF_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const {TerminalHost, dependencies: terminalAssets} = require('./terminal-host');
const TERMINAL_TEST = process.argv.includes('--terminal-test') && !!process.env.EDITOR_TERMINAL_TEST_ROOT;
const ROOT = __dirname;
const SRC_DIR = path.join(ROOT, 'src');
const MONACO_DIR = path.join(ROOT, 'node_modules', 'monaco-editor', 'min', 'vs');

// ---------- 命令行辅助（开发/截图用） ----------
function argValue(flag) {
  const arg = process.argv.find((x) => x.startsWith('--' + flag + '='));
  return arg ? arg.slice(flag.length + 3) : null;
}
const SMOKE_TEST = process.argv.includes('--smoke-test');
const SCREENSHOT_PATH = argValue('screenshot');
const SAMPLE_PATH = argValue('sample');
const FOLDER_PATH = argValue('folder');
const BUILD_TEST_FILE = argValue('build-test');
const RUN_TEST_EXE = argValue('run-test');
const RUN_TEST_CWD = argValue('run-cwd');
const UI_TEST_PATH = argValue('ui-test');
const TREE_TEST_PATH = argValue('tree-test');
const TREE_FOLDER = argValue('tree-folder');
const TESTS_TEST_PATH = argValue('tests-test');
const FLAGS_TEST_PATH = argValue('flags-test');
const FLAGS_TEST_FILE = argValue('flags-test-file');
const COMPANION_TEST_PATH = argValue('companion-test');
const COMPANION_UI_TEST_PATH = argValue('companion-ui-test');
const CF_TEST_PATH = argValue('cf-test');
const CF_TEST_SHOT = argValue('cf-test-shot');
const BIND_TEST_PATH = argValue('bind-test');
const TREEOPS_TEST_PATH = argValue('treeops-test');
const LINT_DOM_TEST_PATH = argValue('lint-dom-test');
const STDERR_TEST_PATH = argValue('stderr-test');
const UNTITLED_TEST_PATH = argValue('untitled-test');
const AUTOSAVE_TEST_PATH = argValue('autosave-test');
const AUTOSAVE_TEST_FILE = argValue('autosave-test-file');
const DEBUG_TEST_PATH = argValue('debug-test');
const DEBUG_TEST_FILE = argValue('debug-test-file');
const DEBUG_TEST_SHOT = argValue('debug-test-shot');
const CLOSE_TAB_TEST_PATH = argValue('close-tab-test');
const STRESS_TEST_PATH = argValue('stress-test');
const BACKGROUND_TEST_PATH = argValue('background-test');
const BACKGROUND_TEST_SHOT = argValue('background-test-shot');
const CLANGD_TEST_PATH = argValue('clangd-test');
const CLANGD_TEST_FILE = argValue('clangd-test-file');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'out', 'build',
  '.cache', '__pycache__', '.idea', '.vscode'
]);

const COMPILER_CANDIDATES = [
  'D:\\mingw64\\bin\\g++.exe',
  'D:\\MinGW\\bin\\g++.exe',
  'D:\\msys64\\mingw64\\bin\\g++.exe',
  'D:\\msys64\\ucrt64\\bin\\g++.exe',
  'D:\\msys64\\clang64\\bin\\g++.exe',
  'D:\\TDM-GCC-64\\bin\\g++.exe',
  'D:\\CodeBlocks\\MinGW\\bin\\g++.exe',
  'C:\\msys64\\mingw64\\bin\\g++.exe',
  'C:\\MinGW\\bin\\g++.exe',
  'C:\\TDM-GCC-64\\bin\\g++.exe',
  'C:\\Program Files\\LLVM\\bin\\g++.exe'
];

const DEFAULT_COMPILE_SETTINGS = {
  opt: 'O2',
  std: 'c++17',
  warnings: 'default',
  debug: true,
  sanitize: 'none', // none | glibcxx | ubsan | asan
  extra: ''
};

const DEFAULT_LANGUAGE_SETTINGS = {
  enabled: true,
  clangdPath: ''
};

const BACKGROUND_AREAS = ['editor', 'fullscreen', 'sidebar', 'auxiliarybar', 'panel'];
const BACKGROUND_IMAGE_EXTENSIONS = new Set([
  '.svg', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.avif', '.ico', '.mp4', '.otf', '.ttf'
]);
const DEFAULT_BACKGROUND_SECTION = {
  enabled: true,
  images: [],
  opacity: 0.1,
  size: 'cover',
  position: 'center',
  repeat: 'no-repeat',
  blur: 0,
  styles: [],
  interval: 0,
  random: false
};
const DEFAULT_BACKGROUND_SETTINGS = {
  enabled: true,
  editor: {
    enabled: true,
    useFront: true,
    style: {
      'background-position': '100% 100%',
      'background-size': 'auto',
      'background-repeat': 'no-repeat',
      opacity: 0.6
    },
    styles: [],
    images: [],
    interval: 0,
    random: false
  },
  fullscreen: { ...DEFAULT_BACKGROUND_SECTION },
  sidebar: { ...DEFAULT_BACKGROUND_SECTION },
  auxiliarybar: { ...DEFAULT_BACKGROUND_SECTION },
  panel: { ...DEFAULT_BACKGROUND_SECTION }
};

let sanitizerSupportCache = null;

function sanitizerSupport() {
  if (sanitizerSupportCache) return sanitizerSupportCache;
  const compiler = detectCompiler();
  const probe = (flag) => {
    if (!compiler) return false;
    const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
    const src = path.join(app.getPath('temp'), 'cppeditor-santest-' + stamp + '.cpp');
    const exe = path.join(app.getPath('temp'), 'cppeditor-santest-' + stamp + '.exe');
    try {
      fs.writeFileSync(src, 'int main(){return 0;}');
      const r = child_process.spawnSync(
        compiler,
        ['-O0', flag, src, '-o', exe],
        { encoding: 'utf8', timeout: 30000, windowsHide: true }
      );
      return r.status === 0;
    } catch {
      return false;
    } finally {
      try { fs.unlinkSync(src); } catch { /* 忽略 */ }
      try { fs.unlinkSync(exe); } catch { /* 忽略 */ }
    }
  };
  sanitizerSupportCache = {
    ubsan: probe('-fsanitize=undefined'),
    asan: probe('-fsanitize=address,undefined')
  };
  return sanitizerSupportCache;
}

function getCompileSettings() {
  return { ...DEFAULT_COMPILE_SETTINGS, ...(readSettings().compile || {}) };
}

function getLanguageSettings() {
  return { ...DEFAULT_LANGUAGE_SETTINGS, ...(readSettings().languageService || {}) };
}

function warningFlags(mode) {
  if (mode === 'strict') return ['-Wall', '-Wextra', '-Werror'];
  if (mode === 'none') return ['-w'];
  return ['-Wall', '-Wextra'];
}

function buildCompileArgs(file, exe) {
  const s = getCompileSettings();
  const args = ['-std=' + (s.std || 'c++17')];
  const opt = s.opt || 'O2';
  args.push('-' + opt);
  args.push(...warningFlags(s.warnings));
  if (s.debug) args.push('-g');
  if (s.sanitize === 'glibcxx') args.push('-D_GLIBCXX_ASSERTIONS');
  else if (s.sanitize === 'ubsan' && sanitizerSupport().ubsan) args.push('-fsanitize=undefined');
  else if (s.sanitize === 'asan' && sanitizerSupport().asan) args.push('-fsanitize=address,undefined');
  if (typeof s.extra === 'string' && s.extra.trim()) {
    for (const p of s.extra.split(/\s+/)) {
      if (p.trim()) args.push(p.trim());
    }
  }
  args.push(file, '-o', exe);
  return args;
}

function buildLintArgs(tmpFile, file) {
  const s = getCompileSettings();
  const args = ['-std=' + (s.std || 'c++17'), '-fsyntax-only', '-x', 'c++'];
  args.push(...warningFlags(s.warnings));
  if (file) args.push('-I', path.dirname(file));
  args.push(tmpFile);
  return args;
}

let runMode = 'panel'; // 'panel' = 集成终端面板, 'console' = 独立控制台窗口
const terminals = new TerminalHost(() => mainWindow, TERMINAL_TEST);
let activeLintProc = null;
const activeLintTempFiles = new Set();
const activeCaseProcesses = new Map();
const debugSession = new GdbDebugger();
let companionServer = null;
let companionPort = null;
let companionTestData = null;
let pchBusy = false;
let backgroundPickerDirectory = null;
let languageManager = null;

function sendLanguageMessage(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function getLanguageManager() {
  if (languageManager) return languageManager;
  languageManager = new ClangdManager({
    projectRoot: ROOT,
    storageDir: path.join(app.getPath('userData'), 'clangd'),
    getCompiler: detectCompiler,
    getCompileSettings,
    getLanguageSettings
  });
  languageManager.on('status', (status) => sendLanguageMessage('language:status', status));
  languageManager.on('diagnostics', (payload) => sendLanguageMessage('language:diagnostics', payload));
  languageManager.on('log', (text) => console.log('[clangd] ' + text));
  return languageManager;
}

// ---------- 编译器与设置 ----------
function settingsPath() {
  return path.join(app.getPath('userData'), 'cppeditor-settings.json');
}

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(settings) {
  fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8');
}

function cleanBackgroundStyle(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, styleValue] of Object.entries(value)) {
    if (!key || ['pointer-events', 'z-index'].includes(String(key).toLowerCase())) continue;
    if (['string', 'number'].includes(typeof styleValue)) out[String(key)] = styleValue;
  }
  return out;
}

function normalizeBackgroundSection(value, area) {
  const input = value && typeof value === 'object' ? value : {};
  const base = area === 'editor' ? DEFAULT_BACKGROUND_SETTINGS.editor : DEFAULT_BACKGROUND_SECTION;
  const section = {
    ...base,
    ...input,
    enabled: input.enabled !== false,
    images: Array.isArray(input.images)
      ? input.images.filter((item) => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
      : [],
    styles: Array.isArray(input.styles) ? input.styles.map(cleanBackgroundStyle) : [],
    interval: Math.max(0, Number(input.interval) || 0),
    random: input.random === true
  };
  if (area === 'editor') {
    section.useFront = input.useFront !== false;
    section.style = cleanBackgroundStyle({ ...base.style, ...(input.style || {}) });
  } else {
    const opacity = Number(input.opacity);
    section.opacity = Number.isFinite(opacity) && opacity >= 0 && opacity <= 1 ? opacity : base.opacity;
    section.size = typeof input.size === 'string' && input.size.trim() ? input.size.trim() : base.size;
    section.position = typeof input.position === 'string' && input.position.trim()
      ? input.position.trim()
      : base.position;
    section.repeat = typeof input.repeat === 'string' && input.repeat.trim()
      ? input.repeat.trim()
      : base.repeat;
    const blur = Number(input.blur);
    section.blur = Number.isFinite(blur) ? Math.max(0, Math.min(80, blur)) : 0;
  }
  return section;
}

function normalizeBackgroundSettings(value) {
  const input = value && typeof value === 'object' ? value : {};
  const out = { enabled: input.enabled !== false };
  for (const area of BACKGROUND_AREAS) out[area] = normalizeBackgroundSection(input[area], area);
  return out;
}

function expandBackgroundPathVariables(value) {
  let expanded = String(value || '').trim();
  if (/^~[\\/]/.test(expanded)) expanded = app.getPath('home') + expanded.slice(1);
  expanded = expanded.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name) =>
    process.env[name] !== undefined ? process.env[name] : match
  );
  expanded = expanded.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, name) =>
    process.env[name] !== undefined ? process.env[name] : match
  );
  expanded = expanded.replace(/%([^%]+)%/g, (match, name) =>
    process.env[name] !== undefined ? process.env[name] : match
  );
  if (/^file:\/\//i.test(expanded)) {
    try {
      expanded = fileURLToPath(expanded);
    } catch {
      return '';
    }
  }
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(ROOT, expanded);
}

function collectBackgroundImages(folder, out, seen) {
  let real;
  try {
    real = fs.realpathSync(folder);
  } catch {
    return;
  }
  if (seen.has(real)) return;
  seen.add(real);
  let entries;
  try {
    entries = fs.readdirSync(real, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  for (const entry of entries) {
    const full = path.join(real, entry.name);
    if (entry.isDirectory()) collectBackgroundImages(full, out, seen);
    else if (entry.isFile() && BACKGROUND_IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) out.push(full);
    else if (entry.isSymbolicLink()) {
      try {
        const target = fs.statSync(full);
        if (target.isDirectory()) collectBackgroundImages(full, out, seen);
        else if (target.isFile() && BACKGROUND_IMAGE_EXTENSIONS.has(path.extname(full).toLowerCase())) out.push(full);
      } catch {
        /* 忽略失效的符号链接 */
      }
    }
  }
}

function backgroundAssetUrl(filePath) {
  return '/background-asset/' + Buffer.from(filePath, 'utf8').toString('base64url') + '/' +
    encodeURIComponent(path.basename(filePath));
}

function resolveBackgroundSources(settings) {
  const resolved = {};
  const errors = [];
  for (const area of BACKGROUND_AREAS) {
    const images = [];
    for (const source of settings[area].images) {
      if (/^https?:\/\//i.test(source) || /^data:/i.test(source)) {
        images.push({ source, name: source, url: source, local: false });
        continue;
      }
      const localPath = expandBackgroundPathVariables(source);
      if (!localPath) {
        errors.push({ area, source, message: '无法解析路径' });
        continue;
      }
      let stat;
      try {
        stat = fs.statSync(localPath);
      } catch {
        errors.push({ area, source, message: '文件或文件夹不存在' });
        continue;
      }
      let files = [];
      if (stat.isDirectory()) collectBackgroundImages(localPath, files, new Set());
      else if (stat.isFile() && BACKGROUND_IMAGE_EXTENSIONS.has(path.extname(localPath).toLowerCase())) files = [localPath];
      else {
        errors.push({ area, source, message: '不支持的图片格式' });
        continue;
      }
      if (!files.length) {
        errors.push({ area, source, message: '未找到支持的图片' });
        continue;
      }
      for (const file of files) {
        images.push({ source, path: file, name: path.basename(file), url: backgroundAssetUrl(file), local: true });
      }
    }
    resolved[area] = images;
  }
  return { settings, resolved, errors };
}

function getBackgroundPayload(value) {
  const settings = normalizeBackgroundSettings(
    value === undefined ? readSettings().background : value
  );
  return resolveBackgroundSources(settings);
}

function detectCompiler() {
  const saved = readSettings().compilerPath;
  if (saved && fs.existsSync(saved)) return saved;
  for (const c of COMPILER_CANDIDATES) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const r = child_process.spawnSync('where.exe', ['g++.exe'], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout) {
      const first = r.stdout.split(/\r?\n/)[0].trim();
      if (first && fs.existsSync(first)) return first;
    }
  } catch {
    /* 忽略 */
  }
  return null;
}

function compilerVersion(compiler) {
  try {
    const r = child_process.spawnSync(compiler, ['--version'], { encoding: 'utf8', timeout: 10000 });
    if (r.status === 0 && r.stdout) {
      const m = r.stdout.match(/(\d+(?:\.\d+)+)/);
      return m ? m[1] : '';
    }
  } catch {
    /* 忽略 */
  }
  return '';
}

function detectDebugger() {
  const compiler = detectCompiler();
  const debuggerPath = debuggerPathForCompiler(compiler);
  return debuggerPath && fs.existsSync(debuggerPath) ? debuggerPath : null;
}

function prettyPrinterRoot(compiler) {
  const version = compilerVersion(compiler);
  if (!compiler || !version) return null;
  const root = path.join(path.dirname(path.dirname(compiler)), 'share', 'gcc-' + version, 'python');
  return fs.existsSync(root) ? root : null;
}

function compileDebugFile(file) {
  return new Promise((resolve) => {
    const compiler = detectCompiler();
    if (!compiler) {
      resolve({ ok: false, error: 'compiler-not-found', output: '', exePath: null });
      return;
    }
    const debuggerPath = detectDebugger();
    if (!debuggerPath) {
      resolve({ ok: false, error: 'debugger-not-found', output: '', exePath: null, compiler });
      return;
    }
    const dir = path.dirname(file);
    const exe = path.join(dir, path.basename(file, path.extname(file)) + '.debug.exe');
    const settings = getCompileSettings();
    const args = [
      '-std=' + (settings.std || 'c++17'),
      '-O0', '-g3', '-fno-omit-frame-pointer',
      ...warningFlags(settings.warnings),
      file, '-o', exe
    ];
    const command = [compiler, ...args];
    let output = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve({ ...result, compiler, debuggerPath, exePath: exe, command });
    };
    const proc = child_process.spawn(compiler, args, { cwd: dir, windowsHide: true });
    proc.stdout.on('data', (data) => { output += decodeOutput(data); });
    proc.stderr.on('data', (data) => { output += decodeOutput(data); });
    const timer = setTimeout(() => {
      try { proc.kill(); } catch { /* ignore */ }
      finish({ ok: false, code: null, output: output.trim() + '\n[调试编译超时，已终止]' });
    }, 120000);
    proc.on('error', (error) => {
      clearTimeout(timer);
      finish({ ok: false, code: null, output: '无法启动编译器：' + error.message });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      finish({ ok: code === 0, code, output: output.trim() });
    });
  });
}

async function startDebugSession(options) {
  await debugSession.stop();
  if (terminals.task) terminals.close(terminals.task.id);
  const file = options && options.file ? path.resolve(options.file) : '';
  if (!file || !fs.existsSync(file)) {
    return { ok: false, error: 'source-not-found', output: '找不到要调试的源文件。' };
  }
  const compile = await compileDebugFile(file);
  if (!compile.ok) return compile;
  try {
    await debugSession.start({
      gdbPath: compile.debuggerPath,
      prettyPrinterRoot: prettyPrinterRoot(compile.compiler),
      exePath: compile.exePath,
      cwd: path.dirname(file),
      breakpoints: Array.isArray(options.breakpoints)
        ? options.breakpoints.map((item) => ({ ...item, file: path.resolve(item.file) }))
        : []
    });
    return { ...compile, ok: true };
  } catch (error) {
    await debugSession.stop();
    return { ...compile, ok: false, error: 'debugger-start-failed', output: error.message };
  }
}

function compileFile(file) {
  return new Promise((resolve) => {
    const compiler = detectCompiler();
    if (!compiler) {
      resolve({ error: 'compiler-not-found', ok: false, output: '', exePath: null, code: null });
      return;
    }
    const dir = path.dirname(file);
    const exe = path.join(dir, path.basename(file, path.extname(file)) + '.exe');
    const compileArgs = buildCompileArgs(file, exe);
    const command = [compiler, ...compileArgs];
    let out = '';
    let err = '';
    const proc = child_process.spawn(compiler, compileArgs, {
      cwd: dir,
      windowsHide: true
    });
    proc.stdout.on('data', (d) => { out += d.toString(); });
    proc.stderr.on('data', (d) => { err += d.toString(); });
    const timer = setTimeout(() => {
      proc.kill();
      resolve({
        ok: false,
        code: null,
        output: (out + err).trim() + '\n[编译超时，已终止]',
        exePath: exe,
        compiler,
        command
      });
    }, 120000);
    proc.on('error', (e) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        code: null,
        output: '无法启动编译器：' + e.message,
        exePath: exe,
        compiler,
        command
      });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        code,
        output: (out + err).trim(),
        exePath: exe,
        compiler,
        command
      });
    });
  });
}

function launchExe(exePath, cwd) {
  if (!exePath || !fs.existsSync(exePath)) {
    return { error: 'exe-not-found', message: '找不到可执行文件：' + exePath };
  }
  const bat = path.join(app.getPath('temp'), 'cppeditor-run-' + Date.now() + '.bat');
  const content = [
    '@echo off',
    'cd /d "' + cwd + '"',
    '"' + exePath + '"',
    'echo.',
    'echo Program finished. Press any key to close this window...',
    'pause > nul'
  ].join('\r\n');
  fs.writeFileSync(bat, content, 'ascii');
  const cp = child_process.spawn('cmd.exe', ['/d', '/c', bat], {
    detached: true,
    stdio: 'ignore',
    cwd
  });
  cp.unref();
  return { ok: true, bat };
}

// ---------- 解析编译、检查与离线评测输出 ----------
function decodeOutput(buf) {
  const utf8 = buf.toString('utf8');
  if (utf8.includes('\uFFFD')) {
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

function startProcess(exePath, cwd, dimensions) {
  if (terminals.task || debugSession.active) return {ok:false,error:'请先停止当前程序或调试会话。'};
  if (!exePath || !fs.existsSync(exePath)) return {ok:false,error:'找不到文件：' + exePath};
  try {
    return terminals.open({...dimensions, cwd}, {command:[path.resolve(exePath)]});
  } catch (error) {
    return {ok:false, error:error.message};
  }
}

// ---------- 测试运行器（用例/手动/文件输入 + 计时 + 超时） ----------
function runnerHelperPath() {
  return path.join(app.getPath('userData'), 'runner-helper.exe');
}

let runnerHelperAsyncPromise = null;
function ensureRunnerHelperAsync() {
  if (runnerHelperAsyncPromise) return runnerHelperAsyncPromise;
  const exe = runnerHelperPath();
  const src = path.join(ROOT, 'runner-helper.c');
  const srcMtime = fs.existsSync(src) ? fs.statSync(src).mtimeMs : 0;
  const exeMtime = fs.existsSync(exe) ? fs.statSync(exe).mtimeMs : 0;
  if (fs.existsSync(exe) && exeMtime >= srcMtime) {
    runnerHelperAsyncPromise = Promise.resolve(exe);
    return runnerHelperAsyncPromise;
  }
  const compiler = detectCompiler();
  if (!compiler || !fs.existsSync(src)) {
    runnerHelperAsyncPromise = Promise.resolve(null);
    return runnerHelperAsyncPromise;
  }
  runnerHelperAsyncPromise = new Promise((resolve) => {
    const proc = child_process.spawn(compiler, [src, '-O2', '-s', '-lpsapi', '-o', exe], { windowsHide: true });
    proc.on('error', () => resolve(null));
    proc.on('close', (code) => resolve(code === 0 && fs.existsSync(exe) ? exe : null));
  });
  return runnerHelperAsyncPromise;
}

function ensureRunnerHelper() {
  const exe = runnerHelperPath();
  const src = path.join(ROOT, 'runner-helper.c');
  const srcMtime = fs.existsSync(src) ? fs.statSync(src).mtimeMs : 0;
  const exeMtime = fs.existsSync(exe) ? fs.statSync(exe).mtimeMs : 0;
  if (fs.existsSync(exe) && exeMtime >= srcMtime) return exe;
  const compiler = detectCompiler();
  if (!compiler) return null;
  if (!fs.existsSync(src)) return null;
  try {
    const r = child_process.spawnSync(
      compiler,
      [src, '-O2', '-s', '-lpsapi', '-o', exe],
      { encoding: 'utf8', timeout: 60000, windowsHide: true }
    );
    if (r.status === 0 && fs.existsSync(exe)) return exe;
  } catch {
    /* 忽略 */
  }
  return null;
}

function trackCaseProcess(runId, proc) {
  if (runId) activeCaseProcesses.set(String(runId), proc);
}

function untrackCaseProcess(runId, proc) {
  const key = runId ? String(runId) : '';
  if (key && activeCaseProcesses.get(key) === proc) activeCaseProcesses.delete(key);
}

function killProcessTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    child_process.spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 5000
    });
  } catch {
    try {
      proc.kill();
    } catch {
      /* 进程可能已经结束。 */
    }
  }
}

function cancelTestCase(runId) {
  const key = String(runId || '');
  const proc = activeCaseProcesses.get(key);
  if (!proc) return { ok: false, error: 'not-running' };
  activeCaseProcesses.delete(key);
  killProcessTree(proc);
  return { ok: true };
}

function cancelAllTestCases() {
  for (const proc of activeCaseProcesses.values()) killProcessTree(proc);
  activeCaseProcesses.clear();
}

function runTestCaseDirect({ exePath, cwd, input, timeLimitMs, runId }) {
  return new Promise((resolve) => {
    if (!exePath || !fs.existsSync(exePath)) {
      resolve({ error: 'exe-not-found', message: '找不到可执行文件：' + exePath });
      return;
    }
    const start = Date.now();
    let settled = false;
    const finish = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    const proc = child_process.spawn(exePath, [], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    trackCaseProcess(runId, proc);
    let out = '';
    let errOut = '';
    proc.stdout.on('data', (d) => { out += decodeOutput(d); });
    proc.stderr.on('data', (d) => { errOut += decodeOutput(d); });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      finish({ output: out, stderr: errOut, exitCode: null, timedOut: true, elapsedMs: Date.now() - start });
      killProcessTree(proc);
    }, Math.max(1, timeLimitMs || 1000));
    proc.on('error', (e) => {
      clearTimeout(timer);
      untrackCaseProcess(runId, proc);
      finish({ error: e.message, elapsedMs: Date.now() - start });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      untrackCaseProcess(runId, proc);
      finish({ output: out, stderr: errOut, exitCode: code, timedOut, elapsedMs: Date.now() - start });
    });
    try {
      if (input) proc.stdin.write(input);
      proc.stdin.end();
    } catch {
      /* 忽略 stdin 错误 */
    }
  });
}

function runTestCase({ exePath, cwd, input, timeLimitMs, memoryLimitMB, runId }) {
  return new Promise((resolve) => {
    if (!exePath || !fs.existsSync(exePath)) {
      resolve({ error: 'exe-not-found', message: '找不到可执行文件：' + exePath });
      return;
    }
    const helper = ensureRunnerHelper();
    if (!helper) {
      if (Number(memoryLimitMB) > 0) {
        resolve({
          error: 'memory-monitor-unavailable',
          message: '内存监控运行器不可用，无法安全执行带内存限制的程序。'
        });
        return;
      }
      resolve(runTestCaseDirect({ exePath, cwd, input, timeLimitMs, runId }));
      return;
    }
    const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
    const tmpIn = path.join(app.getPath('temp'), 'cppeditor-in-' + stamp + '.txt');
    const tmpOut = path.join(app.getPath('temp'), 'cppeditor-out-' + stamp + '.txt');
    const tmpErr = path.join(app.getPath('temp'), 'cppeditor-err-' + stamp + '.txt');
    try {
      fs.writeFileSync(tmpIn, input || '');
    } catch (e) {
      resolve({ error: e.message });
      return;
    }
    const cleanup = () => {
      for (const f of [tmpIn, tmpOut, tmpErr]) {
        try {
          fs.unlinkSync(f);
        } catch {
          /* 忽略 */
        }
      }
    };
    const start = Date.now();
    const memoryLimitBytes = Math.max(0, Number(memoryLimitMB) || 0) * 1024 * 1024;
    const proc = child_process.spawn(
      helper,
      [
        String(Math.max(1, timeLimitMs || 1000)),
        String(Math.round(memoryLimitBytes)),
        tmpIn,
        tmpOut,
        tmpErr,
        exePath
      ],
      { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    trackCaseProcess(runId, proc);
    let proto = '';
    proc.stdout.on('data', (d) => { proto += d.toString(); });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        /* 忽略 */
      }
    }, (timeLimitMs || 1000) + 15000);
    proc.on('error', (e) => {
      clearTimeout(timer);
      untrackCaseProcess(runId, proc);
      cleanup();
      resolve(runTestCaseDirect({ exePath, cwd, input, timeLimitMs, runId }));
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      untrackCaseProcess(runId, proc);
      const timedOut = /TIMEOUT/.test(proto);
      const memoryExceeded = /MEMORY_LIMIT/.test(proto);
      const memMatch = /PEAK_MEMORY (\d+)/.exec(proto);
      const peakMemoryKB = memMatch ? Math.round(parseInt(memMatch[1], 10) / 1024) : null;
      let output = '';
      let errOut = '';
      try {
        output = decodeOutput(fs.readFileSync(tmpOut));
      } catch {
        /* 忽略 */
      }
      try {
        errOut = decodeOutput(fs.readFileSync(tmpErr));
      } catch {
        /* 忽略 */
      }
      cleanup();
      if (timedOut) {
        resolve({
          output, stderr: errOut, exitCode: null, timedOut: true,
          memoryExceeded: false, elapsedMs: Date.now() - start, peakMemoryKB
        });
      } else if (memoryExceeded) {
        resolve({
          output, stderr: errOut, exitCode: null, timedOut: false,
          memoryExceeded: true, elapsedMs: Date.now() - start, peakMemoryKB
        });
      } else {
        resolve({
          output, stderr: errOut, exitCode: code, timedOut: false,
          memoryExceeded: false, elapsedMs: Date.now() - start, peakMemoryKB
        });
      }
    });
  });
}

function testsFilePath() {
  return path.join(app.getPath('userData'), 'test-cases.json');
}

function readTestsFile() {
  try {
    return JSON.parse(fs.readFileSync(testsFilePath(), 'utf8'));
  } catch {
    return {};
  }
}

function writeTestsFile(data) {
  try {
    fs.writeFileSync(testsFilePath(), JSON.stringify(data, null, 2), 'utf8');
  } catch {
    /* 忽略 */
  }
}

// ---------- Codeforces 一键提交 ----------
function getCfSettings() {
  const s = readSettings().codeforces || {};
  let jsessionid = s.jsessionid || '';
  const extracted = cfUtils.extractJsessionid(jsessionid);
  if (extracted) jsessionid = extracted;
  if (!jsessionid) jsessionid = cfUtils.extractJsessionid(s.cookies || '');
  return { jsessionid };
}

function getCfBindings() {
  const s = readSettings().codeforces || {};
  return { workspace: s.workspace || '', problems: s.problems || {} };
}

function cfTemplate(name, url) {
  const lines = [];
  if (name) lines.push('// ' + name);
  if (url) lines.push('// ' + url);
  lines.push('');
  lines.push('#include <bits/stdc++.h>');
  lines.push('using namespace std;');
  lines.push('');
  lines.push('int main() {');
  lines.push('    ios::sync_with_stdio(false);');
  lines.push('    cin.tie(nullptr);');
  lines.push('');
  lines.push('    return 0;');
  lines.push('}');
  return lines.join('\n') + '\n';
}

// ---------- bits/stdc++.h 预编译头（PCH） ----------
function resolveBitsHeader(compiler) {
  try {
    const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
    const tmp = path.join(app.getPath('temp'), 'cppeditor-pch-probe-' + stamp + '.cpp');
    fs.writeFileSync(tmp, '#include <bits/stdc++.h>\n', 'utf8');
    const r = child_process.spawnSync(
      compiler,
      ['-std=c++17', '-H', '-E', tmp, '-o', 'NUL'],
      { encoding: 'utf8', timeout: 30000, windowsHide: true }
    );
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 忽略 */
    }
    const line = (r.stderr || '').split(/\r?\n/).find((l) => l.includes('stdc++.h'));
    if (line) {
      const m = /([A-Za-z]:[^\s]*stdc\.h)/.exec(line);
      if (m) return m[1];
    }
  } catch {
    /* 忽略 */
  }
  return null;
}

function generateBitsPch() {
  if (pchBusy) return;
  const compiler = detectCompiler();
  if (!compiler) return;
  const header = resolveBitsHeader(compiler);
  if (!header || !fs.existsSync(header)) return;
  const s = getCompileSettings();
  const args = ['-std=' + (s.std || 'c++17'), '-' + (s.opt || 'O2')];
  if (s.debug !== false) args.push('-g');
  args.push('-x', 'c++-header', header, '-o', header + '.gch');
  pchBusy = true;
  const proc = child_process.spawn(compiler, args, { windowsHide: true });
  proc.on('error', () => {
    pchBusy = false;
  });
  proc.on('close', (code) => {
    pchBusy = false;
    console.log(
      code === 0
        ? 'BITS_PCH_READY ' + (s.std || 'c++17') + '/' + (s.opt || 'O2') + (s.debug !== false ? '/-g' : '')
        : 'BITS_PCH_FAILED ' + (s.std || 'c++17')
    );
  });
}

let cfBrowserClient = null;

function sendCfStatus(payload) {
  if (CF_TEST_PATH) console.log('CF_STATUS ' + JSON.stringify(payload));
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('cf:status', payload);
  }
  if (CF_TEST_PATH && CF_TEST_SHOT && payload && payload.stage === 'verification') {
    setTimeout(async () => {
      const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
      for (let i = 0; i < windows.length; i++) {
        try {
          const image = await windows[i].webContents.capturePage();
          const file = CF_TEST_SHOT.replace(/\.png$/i, '') + '-verification-' + i + '.png';
          fs.writeFileSync(file, image.toPNG());
        } catch {
          /* 仅用于自动化截图。 */
        }
      }
    }, 800);
  }
}

function getCfBrowserClient() {
  if (!cfBrowserClient) {
    cfBrowserClient = new CodeforcesBrowserClient({
      baseUrl: CF_BASE,
      icon: path.join(ROOT, 'icon.ico'),
      getParentWindow: () => mainWindow,
      onStatus: sendCfStatus,
      onDebug: (payload) => {
        if (CF_TEST_PATH) console.log('CF_BROWSER ' + JSON.stringify(payload));
      }
    });
  }
  return cfBrowserClient;
}

async function cfTestLogin() {
  const settings = getCfSettings();
  if (!settings.jsessionid) return { ok: false, error: '尚未填写 JSESSIONID' };
  return getCfBrowserClient().testLogin(settings.jsessionid);
}

async function cfSubmit({ contestId, index, code, stdHint, routePrefix, dryRun = false }) {
  const settings = getCfSettings();
  if (!settings.jsessionid) {
    return { ok: false, error: '未配置 JSESSIONID（齿轮菜单 → Codeforces 提交设置…）' };
  }
  return getCfBrowserClient().submit({
    jsessionid: settings.jsessionid,
    contestId,
    index,
    code,
    stdHint,
    routePrefix,
    dryRun
  });
}

async function cfPollVerdict({ contestId, index, handle, afterSeconds, submissionId }) {
  if (!contestId || !handle) return { ok: false, error: '缺少评测查询信息' };
  try {
    const settings = getCfSettings();
    const url = CF_BASE + '/api/contest.status?contestId=' + encodeURIComponent(contestId) +
      '&handle=' + encodeURIComponent(handle) + '&from=1&count=50';
    const data = await getCfBrowserClient().fetchJson(settings.jsessionid, url);
    if (data.status !== 'OK' || !Array.isArray(data.result)) {
      return { ok: false, error: data.comment || 'Codeforces API 查询失败' };
    }

    const targetId = Number(submissionId) || 0;
    // submittedAt 优先采用提交响应的 Codeforces Date 头；保留 30 秒余量，
    // 兼容服务端生成记录与返回页面之间的延迟。
    const threshold = Math.max(0, Number(afterSeconds) || 0) - 30;
    const expectedIndex = String(index || '').toUpperCase();
    const candidates = data.result.filter((submission) => {
      if (targetId) return Number(submission.id) === targetId;
      const problemIndex = String(submission.problem && submission.problem.index || '').toUpperCase();
      return Number(submission.contestId) === Number(contestId) &&
        (!expectedIndex || problemIndex === expectedIndex) &&
        Number(submission.creationTimeSeconds || 0) >= threshold;
    }).sort((a, b) => Number(b.id || 0) - Number(a.id || 0));

    if (candidates.length === 0) return { ok: true, found: false, pending: true };
    const submission = candidates[0];
    const rawVerdict = String(submission.verdict || '');
    const pending = !rawVerdict || rawVerdict === 'TESTING' || rawVerdict === 'IN_QUEUE';
    const verdict = rawVerdict || (Number(submission.passedTestCount || 0) > 0 ? 'TESTING' : 'IN_QUEUE');
    return {
      ok: true,
      found: true,
      pending,
      terminal: !pending,
      submissionId: submission.id,
      verdict,
      passedTestCount: Number(submission.passedTestCount || 0),
      timeUsedMs: Number(submission.timeConsumedMillis || 0),
      memoryUsedKB: Math.round(Number(submission.memoryConsumedBytes || 0) / 1024),
      programmingLanguage: submission.programmingLanguage || ''
    };
  } catch (err) {
    const message = err && err.name === 'AbortError'
      ? '查询评测状态超时'
      : (err.message || String(err));
    return { ok: false, error: message };
  }
}

// ---------- Companion 本地监听（接收 competitive-companion 发送的题目数据） ----------
// competitive-companion 会同时向以下默认端口发送题目 JSON
const COMPANION_PORTS = [1327, 4244, 6174, 10042, 10043, 10045, 27121];
const COMPANION_DEDUPE_MS = 5000;
let rendererAppReady = false;
const companionQueue = [];
const recentCompanion = new Map();

function companionDedupeKey(data) {
  const tests = (data.tests || [])
    .slice(0, 3)
    .map((t) => (t && t.input || '') + '|' + (t && t.output || ''))
    .join('#');
  return (data.url || '') + '|' + (data.name || '') + '|' + tests;
}

function queueOrSendCompanionProblem(data) {
  const key = companionDedupeKey(data);
  const now = Date.now();
  if (key) {
    const last = recentCompanion.get(key) || 0;
    // 同一份数据会被发送到全部默认端口（7 次），只处理一次
    if (now - last < COMPANION_DEDUPE_MS) return;
    recentCompanion.set(key, now);
    if (recentCompanion.size > 200) {
      const stale = [...recentCompanion.entries()]
        .sort((a, b) => a[1] - b[1])
        .slice(0, 100);
      for (const [k] of stale) recentCompanion.delete(k);
    }
  }
  if (mainWindow && !mainWindow.isDestroyed() && rendererAppReady) {
    mainWindow.webContents.send('companion:problem', data);
  } else {
    companionQueue.push(data);
  }
}

async function flushCompanionQueue(win) {
  if (companionQueue.length === 0) return;
  const ready = await waitForAppReady(win, 20000);
  if (!ready || win.isDestroyed()) return;
  rendererAppReady = true;
  const pending = companionQueue.splice(0);
  for (const data of pending) {
    if (win.isDestroyed()) break;
    win.webContents.send('companion:problem', data);
  }
}

function createCompanionServers() {
  return new Promise((resolve) => {
    const servers = [];
    let pending = COMPANION_PORTS.length;
    let done = false;
    const finish = () => {
      if (!done && pending === 0) {
        done = true;
        resolve(servers);
      }
    };
    const handler = (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'method not allowed' }));
        return;
      }
      let body = '';
      req.on('data', (d) => {
        body += d;
        if (body.length > 10 * 1024 * 1024) req.destroy();
      });
      req.on('end', () => {
        let data = null;
        try {
          data = JSON.parse(body);
        } catch {
          /* 忽略 */
        }
        if (!data || !Array.isArray(data.tests) || data.tests.length === 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'invalid payload' }));
          return;
        }
        queueOrSendCompanionProblem(data);
        if (COMPANION_TEST_PATH) companionTestData = data;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, received: true }));
      });
    };
    for (const port of COMPANION_PORTS) {
      const server = http.createServer(handler);
      server.once('error', (err) => {
        pending -= 1;
        finish();
      });
      server.listen(port, '127.0.0.1', () => {
        companionPort = port;
        servers.push(server);
        pending -= 1;
        finish();
      });
    }
  });
}

// ---------- 实时语法检查（g++ -fsyntax-only） ----------
// ---------- QOJ 题目抓取（从链接导入） ----------
const QOJ_EXTRACT_JS = `
(function () {
  'use strict';
  const clean = (s) => (s || '').replace(/\\r\\n/g, '\\n').replace(/\\u00a0/g, ' ').trim();
  const out = { title: '', timeLimit: null, memoryLimit: null, tests: [] };
  const h1 = document.querySelector('h1');
  out.title = clean(h1 ? h1.innerText : document.title).replace(/^#\\s*/, '');
  const bodyText = document.body ? document.body.innerText : '';
  let tm = /(?:time\\s*limit|时限|时间限制)\\s*[:：]?\\s*([0-9.]+)\\s*(?:s|sec)/i.exec(bodyText);
  if (!tm) tm = /([0-9.]+)\\s*(?:s|sec)\\s+(?:memory\\s*limit|空间限制|内存限制)/i.exec(bodyText);
  if (tm) out.timeLimit = Math.round(parseFloat(tm[1]) * 1000);
  let mm = /(?:memory\\s*limit|空间限制|内存限制)\\s*[:：]?\\s*([0-9.]+)\\s*(mb|mib|gb|gib)/i.exec(bodyText);
  if (mm) {
    const v = parseFloat(mm[1]);
    out.memoryLimit = /gb|gib/i.test(mm[2]) ? Math.round(v * 1024) : Math.round(v);
  }
  const scope = document.querySelectorAll(
    '#tab-statement h1, #tab-statement h2, #tab-statement h3, #tab-statement h4, #tab-statement h5, #tab-statement h6, #tab-statement pre, ' +
    '.uoj-content h1, .uoj-content h2, .uoj-content h3, .uoj-content h4, .uoj-content h5, .uoj-content h6, .uoj-content pre, ' +
    'article.uoj-article h1, article.uoj-article h2, article.uoj-article h3, article.uoj-article h4, article.uoj-article h5, article.uoj-article h6, article.uoj-article pre'
  );
  const els = scope.length > 0 ? scope : document.querySelectorAll('h1, h2, h3, h4, h5, h6, pre');
  const pairs = [];
  let cur = null;
  let curType = null;
  for (const el of els) {
    if (/^H[1-6]$/.test(el.tagName)) {
      const t = clean(el.innerText).toLowerCase();
      if (
        /(样例|sample|example).*(输入|输出|input|output)|(输入|输出).*(样例|sample|example)|^input\\b|^output\\b|^输入$|^输出$/.test(t)
      ) {
        curType = /(输出|output)/.test(t) ? 'output' : 'input';
        continue;
      }
      if (/^(样例|sample|example)/.test(t)) {
        curType = 'section';
        continue;
      }
      curType = null;
    } else if (el.tagName === 'PRE') {
      if (curType === 'input' && !cur) {
        cur = { input: clean(el.innerText), output: null };
      } else if (curType === 'output' && cur && !cur.output) {
        cur.output = clean(el.innerText);
        if (cur.input) pairs.push(cur);
        cur = null;
        curType = null;
      }
    }
  }
  if (pairs.length === 0) {
    const pres = Array.from(document.querySelectorAll('#tab-statement pre, .uoj-content pre, article.uoj-article pre, pre'));
    for (let i = 0; i + 1 < pres.length; i += 2) {
      const input = clean(pres[i].innerText);
      const output = clean(pres[i + 1].innerText);
      if (input || output) pairs.push({ input, output });
    }
  }
  out.tests = pairs;
  return out;
})();
`;

async function loadQojPageAndExtract(win, url) {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('页面加载超时')), 30000);
    win.webContents.on('did-fail-load', (_e, code, desc) => {
      clearTimeout(timer);
      reject(new Error('页面加载失败：' + (desc || code)));
    });
    win.webContents.once('did-finish-load', () => {
      clearTimeout(timer);
      resolve();
    });
    win.loadURL(url).catch((err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const started = Date.now();
  while (Date.now() - started < 25000) {
    try {
      if (win.isDestroyed()) throw new Error('窗口已销毁');
      const title = await win.webContents.executeJavaScript('document.title || ""');
      const text = await win.webContents.executeJavaScript(
        '(document.body && document.body.innerText || "").slice(0, 3000)'
      );
      const blocked = /just a moment|enable javascript and cookies|cf-chl|attention required|verify you are human/i.test(
        title + ' ' + text
      );
      if (!blocked && text.trim().length > 120) {
        return await win.webContents.executeJavaScript(QOJ_EXTRACT_JS);
      }
    } catch (_) {
      /* 页面可能在跳转中，继续等待 */
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  throw new Error('页面加载超时，可能被反爬验证拦截，请稍后重试');
}

async function fetchProblemFromUrl(url) {
  const m = /(?:https?:\/\/)?(?:www\.)?qoj\.ac\/(?:contest\/(\d+)\/)?problem\/(\d+)/i.exec(url || '');
  if (!m) {
    throw new Error('仅支持 QOJ 题目链接：qoj.ac/problem/{id} 或 qoj.ac/contest/{cid}/problem/{pid}');
  }
  const contestId = m[1];
  const problemId = m[2];
  const normalized = contestId
    ? 'https://qoj.ac/contest/' + contestId + '/problem/' + problemId
    : 'https://qoj.ac/problem/' + problemId;

  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  win.webContents.setUserAgent(CF_USER_AGENT);
  try {
    const parsed = await loadQojPageAndExtract(win, normalized);
    if (!parsed || !Array.isArray(parsed.tests) || parsed.tests.length === 0) {
      throw new Error('未能从页面解析出样例数据（题目可能需要登录，或页面结构已变化）');
    }
    return {
      name: parsed.title || 'QOJ Problem ' + problemId,
      group: contestId ? 'QOJ - Contest ' + contestId : 'QOJ',
      url: normalized,
      timeLimit: parsed.timeLimit || undefined,
      memoryLimit: parsed.memoryLimit || undefined,
      tests: parsed.tests
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function parseDiagnostics(output) {
  const diags = [];
  const re = /^.+?:(\d+):(\d+):\s*(fatal error|error|warning|note):\s*(.*)$/i;
  let current = null;
  for (const raw of output.split(/\r?\n/)) {
    const m = re.exec(raw);
    if (m) {
      const severity = m[3].toLowerCase();
      current = {
        line: parseInt(m[1], 10),
        column: parseInt(m[2], 10),
        severity: severity === 'fatal error' ? 'error' : severity,
        message: m[4]
      };
      diags.push(current);
    } else if (current && raw.trim() !== '') {
      current.message += '\n' + raw.trim();
    }
  }
  return diags;
}

function checkSyntax(file, content) {
  return new Promise((resolve) => {
    const compiler = detectCompiler();
    if (!compiler) {
      resolve({ error: 'compiler-not-found' });
      return;
    }
    const tmpFile = path.join(
      app.getPath('temp'),
      'cppeditor-lint-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '.cpp'
    );
    try {
      fs.writeFileSync(tmpFile, content, 'utf8');
      activeLintTempFiles.add(tmpFile);
    } catch (e) {
      resolve({ error: e.message });
      return;
    }
    const args = buildLintArgs(tmpFile, file);
    let out = '';
    if (activeLintProc) {
      try {
        activeLintProc.kill();
      } catch {
        /* 忽略 */
      }
    }
    const proc = child_process.spawn(compiler, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    activeLintProc = proc;
    proc.stdout.on('data', (d) => { out += decodeOutput(d); });
    proc.stderr.on('data', (d) => { out += decodeOutput(d); });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        /* 忽略 */
      }
    }, 20000);
    const finish = (result) => {
      clearTimeout(timer);
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        /* 忽略 */
      }
      activeLintTempFiles.delete(tmpFile);
      if (activeLintProc === proc) activeLintProc = null;
      resolve(result);
    };
    proc.on('error', (err) => finish({ error: err.message }));
    proc.on('close', (code) => finish({ diagnostics: parseDiagnostics(out), code }));
  });
}

function cleanupActiveLint() {
  if (activeLintProc) {
    try {
      activeLintProc.kill();
    } catch {
      /* 进程可能已经退出。 */
    }
    activeLintProc = null;
  }
  for (const tmpFile of activeLintTempFiles) {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      /* 子进程仍在释放文件时，原 finish 回调还会再次尝试。 */
    }
  }
  activeLintTempFiles.clear();
}

function setRunMode(mode, win) {
  runMode = mode === 'console' ? 'console' : 'panel';
  writeSettings({ ...readSettings(), runMode });
  if (win && !win.isDestroyed()) buildMenu(win);
}

function contentType(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

// ---------- 本地静态服务器（服务 Monaco 与页面资源） ----------
function createStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath.startsWith('/background-asset/')) {
        const token = urlPath.split('/')[2] || '';
        let assetPath = '';
        try {
          assetPath = Buffer.from(token, 'base64url').toString('utf8');
        } catch {
          assetPath = '';
        }
        if (!path.isAbsolute(assetPath) || !BACKGROUND_IMAGE_EXTENSIONS.has(path.extname(assetPath).toLowerCase())) {
          res.writeHead(403, { 'Cache-Control': 'no-store' });
          res.end('Forbidden');
          return;
        }
        fs.readFile(assetPath, (err, data) => {
          if (err) {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end('Not Found');
            return;
          }
          res.writeHead(200, {
            'Content-Type': contentType(assetPath),
            'Cache-Control': 'private, max-age=60'
          });
          res.end(data);
        });
        return;
      }
      let base;
      let relative;
      if (urlPath === '/' || urlPath === '/index.html') {
        base = SRC_DIR;
        relative = 'index.html';
      } else if (terminalAssets.has(urlPath)) {
        base = path.join(ROOT,'node_modules');
        relative = terminalAssets.get(urlPath);
      } else if (urlPath.startsWith('/vs/')) {
        base = MONACO_DIR;
        relative = urlPath.slice('/vs/'.length);
      } else if (urlPath.startsWith('/src/')) {
        base = SRC_DIR;
        relative = urlPath.slice('/src/'.length);
      } else {
        base = SRC_DIR;
        relative = urlPath.replace(/^\/+/, '');
      }
      const filePath = path.resolve(base, relative);
      if (filePath !== base && !filePath.startsWith(base + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        // Monaco 体积大，允许浏览器磁盘缓存以加速后续启动；应用自身资源始终新鲜
        const cacheControl = urlPath.startsWith('/vs/')
          ? 'public, max-age=31536000, immutable'
          : 'no-store';
        res.writeHead(200, {
          'Content-Type': contentType(filePath),
          'Cache-Control': cacheControl
        });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// ---------- 文件系统 ----------
function listTree(dir, depth) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    const isDir = ent.isDirectory();
    const node = { name: ent.name, path: full, isDir };
    if (isDir) {
      if (depth > 0 && !SKIP_DIRS.has(ent.name)) {
        node.children = listTree(full, depth - 1);
      } else {
        node.children = null; // 懒加载
      }
    }
    out.push(node);
  }
  out.sort((a, b) =>
    (b.isDir ? 1 : 0) - (a.isDir ? 1 : 0) || a.name.localeCompare(b.name, 'zh-CN')
  );
  return out;
}

function listChildren(dir) {
  const out = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      const isDir = ent.isDirectory();
      out.push({ name: ent.name, path: full, isDir, children: isDir ? null : undefined });
    }
    out.sort((a, b) =>
      (b.isDir ? 1 : 0) - (a.isDir ? 1 : 0) || a.name.localeCompare(b.name, 'zh-CN')
    );
  } catch {
    /* 目录不可读则返回空 */
  }
  return out;
}

function registerIpc() {
  terminals.register(ipcMain);
  ipcMain.handle('fs:readFile', (_e, p) => {
    try {
      return { path: p, name: path.basename(p), content: fs.readFileSync(p, 'utf8') };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('fs:saveFile', (_e, p, content) => {
    try {
      fs.writeFileSync(p, content, 'utf8');
      return { ok: true, path: p };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('fs:saveFileAs', async (_e, defaultPath, content) => {
    const initial = path.isAbsolute(defaultPath)
      ? defaultPath
      : path.join(app.getPath('documents'), defaultPath);
    const r = await dialog.showSaveDialog({
      defaultPath: initial,
      filters: [
        { name: 'C++ Source', extensions: ['cpp', 'cc', 'cxx', 'h', 'hpp', 'hh', 'c', 'hxx', 'cu', 'cuh'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    try {
      fs.writeFileSync(r.filePath, content, 'utf8');
      return { ok: true, path: r.filePath, name: path.basename(r.filePath) };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('fs:listDir', (_e, dir, depth) => ({
    root: dir,
    name: path.basename(dir) || dir,
    children: listTree(dir, depth ?? 3)
  }));

  ipcMain.handle('fs:listChildren', (_e, dir) => listChildren(dir));

  ipcMain.handle('fs:stat', (_e, p) => {
    try {
      const s = fs.statSync(p);
      return { isDir: s.isDirectory() };
    } catch {
      return { error: 'not found' };
    }
  });

  ipcMain.handle('dialog:openFile', async () => {
    const r = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        { name: 'C++ Source', extensions: ['cpp', 'cc', 'cxx', 'h', 'hpp', 'hh', 'c', 'hxx', 'inl', 'inc', 'cu', 'cuh'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    const p = r.filePaths[0];
    try {
      return { path: p, name: path.basename(p), content: fs.readFileSync(p, 'utf8') };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('dialog:openFolder', async () => {
    const r = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    return { path: r.filePaths[0] };
  });

  ipcMain.handle('background:getSettings', () => getBackgroundPayload());

  ipcMain.handle('background:previewSettings', (_e, background) => getBackgroundPayload(background));

  ipcMain.handle('background:setSettings', (_e, background) => {
    const normalized = normalizeBackgroundSettings(background);
    writeSettings({ ...readSettings(), background: normalized });
    return getBackgroundPayload(normalized);
  });

  ipcMain.handle('background:pickImages', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择背景图片',
      defaultPath: backgroundPickerDirectory || app.getPath('pictures'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '背景资源',
          extensions: ['svg', 'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'avif', 'ico', 'mp4', 'otf', 'ttf']
        },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePaths.length) return [];
    backgroundPickerDirectory = path.dirname(r.filePaths[0]);
    return r.filePaths;
  });

  ipcMain.handle('background:pickFolder', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择背景图片文件夹',
      defaultPath: backgroundPickerDirectory || app.getPath('pictures'),
      properties: ['openDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    backgroundPickerDirectory = r.filePaths[0];
    return r.filePaths[0];
  });

  ipcMain.handle('compiler:detect', () => {
    const compiler = detectCompiler();
    return compiler
      ? { path: compiler, version: compilerVersion(compiler) }
      : { error: 'compiler-not-found' };
  });

  ipcMain.handle('compiler:select', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择 C++ 编译器（g++.exe）',
      properties: ['openFile'],
      filters: [
        { name: 'Compiler', extensions: ['exe'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    const compiler = r.filePaths[0];
    writeSettings({ ...readSettings(), compilerPath: compiler });
    if (languageManager) languageManager.restart();
    return { path: compiler, version: compilerVersion(compiler) };
  });

  ipcMain.handle('build:compile', (_e, file) => compileFile(file));

  ipcMain.handle('language:getStatus', () => getLanguageManager().currentStatus());
  ipcMain.handle('language:getScratchDirectory', () => app.getPath('temp'));

  ipcMain.handle('language:selectClangd', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择 clangd 语言服务器',
      properties: ['openFile'],
      filters: [
        { name: 'clangd', extensions: ['exe'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    const clangdPath = r.filePaths[0];
    const version = executableVersion(clangdPath);
    if (!version) return { error: '所选文件不是可用的 clangd。' };
    const current = readSettings();
    const languageService = {
      ...DEFAULT_LANGUAGE_SETTINGS,
      ...(current.languageService || {}),
      enabled: true,
      clangdPath
    };
    writeSettings({ ...current, languageService });
    await getLanguageManager().restart();
    return { ok: true, path: clangdPath, version };
  });

  ipcMain.handle('language:setEnabled', async (_e, enabled) => {
    const current = readSettings();
    const languageService = {
      ...DEFAULT_LANGUAGE_SETTINGS,
      ...(current.languageService || {}),
      enabled: !!enabled
    };
    writeSettings({ ...current, languageService });
    if (languageService.enabled) await getLanguageManager().restart();
    else await getLanguageManager().stop(true);
    return getLanguageManager().currentStatus();
  });

  ipcMain.handle('language:restart', () => getLanguageManager().restart());

  ipcMain.handle('language:openDocument', (_e, document) => {
    getLanguageManager().openDocument(document);
    return { ok: true };
  });

  ipcMain.handle('language:changeDocument', (_e, document) => {
    getLanguageManager().changeDocument(document);
    return { ok: true };
  });

  ipcMain.handle('language:saveDocument', (_e, document) => {
    getLanguageManager().saveDocument(document);
    return { ok: true };
  });

  ipcMain.handle('language:closeDocument', (_e, uri) => {
    getLanguageManager().closeDocument(uri);
    return { ok: true };
  });

  const languageMethods = new Set([
    'textDocument/completion',
    'textDocument/signatureHelp',
    'textDocument/hover',
    'textDocument/definition',
    'textDocument/references',
    'textDocument/prepareRename',
    'textDocument/rename'
  ]);
  ipcMain.handle('language:request', (_e, method, params, timeoutMs) => {
    if (!languageMethods.has(method)) throw new Error('Unsupported language request: ' + method);
    return getLanguageManager().request(method, params, timeoutMs);
  });

  ipcMain.handle('debug:available', () => {
    const debuggerPath = detectDebugger();
    return debuggerPath ? { ok: true, path: debuggerPath } : { ok: false, error: 'debugger-not-found' };
  });

  ipcMain.handle('debug:start', (_e, options) => startDebugSession(options || {}));

  ipcMain.handle('debug:setBreakpoints', (_e, breakpoints) =>
    debugSession.setBreakpoints(Array.isArray(breakpoints) ? breakpoints : [])
  );

  ipcMain.handle('debug:action', (_e, action) => debugSession.execute(action));

  ipcMain.handle('debug:stop', () => debugSession.stop());

  ipcMain.handle('debug:selectFrame', (_e, level) => debugSession.selectFrame(level));

  ipcMain.handle('debug:evaluate', (_e, expression) => debugSession.evaluate(expression));

  ipcMain.handle('debug:expand', (_e, varObject, from, to) =>
    debugSession.expandVariable(varObject, from, to)
  );

  ipcMain.handle('run:launch', (_e, exePath, cwd) => launchExe(exePath, cwd));

  ipcMain.handle('run:start', (event, file, cwd, dimensions) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)
      return {ok:false};
    return startProcess(file, cwd, dimensions);
  });

  ipcMain.handle('run:stop', () => terminals.stop());

  ipcMain.handle('app:getRunMode', () => runMode);

  ipcMain.handle('settings:setRunMode', (_e, mode) => {
    setRunMode(mode, mainWindow);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:command', 'set-run-mode', runMode);
    }
    return { ok: true, runMode };
  });

  ipcMain.handle('lint:check', (_e, { file, content }) => checkSyntax(file, content));

  ipcMain.handle('run:testCase', (_e, opts) => runTestCase(opts));

  ipcMain.handle('run:cancelTestCase', (_e, runId) => cancelTestCase(runId));

  ipcMain.handle('tests:load', () => readTestsFile());

  ipcMain.handle('tests:save', (_e, data) => {
    writeTestsFile(data);
    return { ok: true };
  });

  ipcMain.handle('dialog:pickInputFile', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择输入文件',
      properties: ['openFile'],
      filters: [
        { name: 'Input Files', extensions: ['in', 'txt', 'input'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    const p = r.filePaths[0];
    try {
      return { path: p, name: path.basename(p), content: fs.readFileSync(p, 'utf8') };
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle('fs:createFile', (_e, p) => {
    try {
      fs.writeFileSync(p, '', 'utf8');
      return { ok: true, path: p };
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle('fs:ensureEmptyFile', (_e, p) => {
    try {
      const exists = fs.existsSync(p);
      if (!exists) fs.writeFileSync(p, '', { encoding: 'utf8', flag: 'wx' });
      return { ok: true, path: p, created: !exists };
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle('fs:createDir', (_e, p) => {
    try {
      fs.mkdirSync(p, { recursive: false });
      return { ok: true, path: p };
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle('fs:delete', async (_e, p) => {
    try {
      // 优先移入回收站，避免误删无法恢复
      await shell.trashItem(p);
      return { ok: true, trashed: true };
    } catch {
      try {
        const s = fs.statSync(p);
        if (s.isDirectory()) fs.rmdirSync(p, { recursive: true });
        else fs.unlinkSync(p);
        return { ok: true, trashed: false };
      } catch (e2) {
        return { error: e2.message };
      }
    }
  });

  ipcMain.handle('fs:rename', (_e, oldPath, newPath) => {
    try {
      fs.renameSync(oldPath, newPath);
      return { ok: true, path: newPath };
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle('tests:importFolder', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择样例文件夹（自动识别 .in/.out 或 .ans 对）',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    const dir = r.filePaths[0];
    let entries = [];
    try {
      entries = fs.readdirSync(dir);
    } catch (e) {
      return { error: e.message };
    }
    const cases = [];
    for (const f of entries) {
      if (!/\.in$/i.test(f)) continue;
      const base = f.replace(/\.in$/i, '');
      const outFile =
        entries.find((c) => c.toLowerCase() === (base + '.out').toLowerCase()) ||
        entries.find((c) => c.toLowerCase() === (base + '.ans').toLowerCase());
      if (!outFile) continue;
      try {
        cases.push({
          name: base,
          input: fs.readFileSync(path.join(dir, f), 'utf8'),
          expected: fs.readFileSync(path.join(dir, outFile), 'utf8')
        });
      } catch {
        /* 忽略单个坏文件 */
      }
    }
    cases.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { cases, dir };
  });

  ipcMain.handle('settings:getCompile', () => ({
    settings: getCompileSettings(),
    sanitizerAvailable: sanitizerSupport()
  }));

  ipcMain.handle('settings:setCompile', (_e, compile) => {
    const before = getCompileSettings();
    const merged = { ...DEFAULT_COMPILE_SETTINGS, ...(compile || {}) };
    writeSettings({ ...readSettings(), compile: merged });
    if (
      before.std !== merged.std ||
      before.opt !== merged.opt ||
      !!before.debug !== !!merged.debug
    ) {
      setTimeout(generateBitsPch, 300);
    }
    if (languageManager) languageManager.restart();
    return { ok: true };
  });

  ipcMain.handle('companion:ack', (_e, result) => {
    if (COMPANION_TEST_PATH && companionTestData) {
      try {
        fs.writeFileSync(
          COMPANION_TEST_PATH,
          JSON.stringify({ received: companionTestData, imported: result }, null, 2),
          'utf8'
        );
        console.log('COMPANION_TEST_DONE');
      } catch (err) {
        console.log('COMPANION_TEST_ERROR ' + err.message);
      }
      setTimeout(() => app.exit(0), 300);
    }
    return { ok: true };
  });

  ipcMain.handle('problem:fetchFromUrl', async (_e, url) => {
    try {
      const data = await fetchProblemFromUrl(url);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('shell:openExternal', (_e, url) => {
    if (url && /^https?:\/\//.test(url)) shell.openExternal(url);
    return { ok: true };
  });

  ipcMain.handle('cf:getSettings', () => getCfSettings());

  ipcMain.handle('cf:saveSettings', (_e, { jsessionid }) => {
    const current = readSettings();
    const codeforces = current.codeforces || {};
    const raw = String(jsessionid || '').trim();
    const normalized = cfUtils.extractJsessionid(raw) || raw;
    writeSettings({
      ...current,
      codeforces: { ...codeforces, jsessionid: normalized }
    });
    return { ok: true };
  });

  ipcMain.handle('cf:testLogin', () => cfTestLogin());

  ipcMain.handle('cf:submit', (_e, opts) => cfSubmit(opts));

  ipcMain.handle('cf:pollVerdict', (_e, opts) => cfPollVerdict(opts));

  ipcMain.handle('cf:getBindings', () => getCfBindings());

  ipcMain.handle('cf:setWorkspace', (_e, workspace) => {
    const cf = readSettings().codeforces || {};
    cf.workspace = String(workspace || '');
    writeSettings({ ...readSettings(), codeforces: cf });
    return { ok: true };
  });

  ipcMain.handle('cf:setBinding', (_e, { url, path: bindPath }) => {
    const cf = readSettings().codeforces || {};
    cf.problems = cf.problems || {};
    if (url) cf.problems[url] = { path: bindPath };
    writeSettings({ ...readSettings(), codeforces: cf });
    return { ok: true };
  });

  ipcMain.handle('fs:ensureProblemFile', (_e, { filePath, name, url }) => {
    try {
      const dir = path.dirname(String(filePath));
      fs.mkdirSync(dir, { recursive: true });
      const exists = fs.existsSync(filePath);
      if (!exists) fs.writeFileSync(filePath, cfTemplate(name, url), 'utf8');
      return { path: filePath, created: !exists };
    } catch (e) {
      return { error: e.message };
    }
  });
}

// ---------- 菜单 ----------
function buildMenu(win) {
  const send = (cmd, arg) => {
    if (!win.isDestroyed()) win.webContents.send('app:command', cmd, arg);
  };
  const template = [
    {
      label: '文件(&F)',
      submenu: [
        { label: '新建文件', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: '打开文件…', accelerator: 'CmdOrCtrl+O', click: () => send('open-file') },
        { label: '打开文件夹…', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('open-folder') },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-as') },
        { type: 'separator' },
        { label: '关闭标签页', accelerator: 'CmdOrCtrl+W', click: () => send('close-tab') },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', click: () => app.quit() }
      ]
    },
    {
      label: '编辑(&E)',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { type: 'separator' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '运行(&R)',
      submenu: [
        { label: '编译并运行', accelerator: 'F5', click: () => send('run') },
        { label: '仅编译', accelerator: 'Ctrl+Shift+B', click: () => send('build') },
        { label: '运行全部测试', accelerator: 'F6', click: () => send('run-tests') },
        { type: 'separator' },
        { label: '开始 / 继续调试', accelerator: 'F7', click: () => send('debug-start-continue') },
        { label: '暂停调试', accelerator: 'Shift+F7', click: () => send('debug-pause') },
        { label: '切换断点', accelerator: 'F9', click: () => send('debug-toggle-breakpoint') },
        { label: '单步跳过', accelerator: 'F10', click: () => send('debug-next') },
        { label: '单步进入', accelerator: 'F11', click: () => send('debug-step') },
        { label: '单步跳出', accelerator: 'Shift+F11', click: () => send('debug-finish') },
        { label: '停止调试', accelerator: 'Shift+F5', click: () => send('debug-stop') },
        { type: 'separator' },
        { label: '切换输出面板', accelerator: 'Ctrl+J', click: () => send('toggle-output') },
        { type: 'separator' },
        {
          label: '在 PowerShell 终端中运行',
          type: 'radio',
          checked: runMode === 'panel',
          click: () => {
            setRunMode('panel', win);
            send('set-run-mode', 'panel');
          }
        },
        {
          label: '在独立控制台窗口中运行',
          type: 'radio',
          checked: runMode === 'console',
          click: () => {
            setRunMode('console', win);
            send('set-run-mode', 'console');
          }
        },
        { type: 'separator' },
        { label: '选择 C++ 编译器…', click: () => send('select-compiler') },
        { label: '选择 clangd…', click: () => send('select-clangd') },
        { label: '编译选项…', click: () => send('compile-settings') },
        { type: 'separator' },
        { label: '提交到 Codeforces', accelerator: 'F8', click: () => send('cf-submit') }
      ]
    },
    {
      label: '视图(&V)',
      submenu: [
        { label: '切换输出面板', accelerator: 'Ctrl+J', click: () => send('toggle-output') },
        { label: 'PowerShell 终端', click: () => send('toggle-terminal') },
        { label: '新建终端', click: () => send('new-terminal') },
        { label: '切换侧边栏', accelerator: 'CmdOrCtrl+B', click: () => send('toggle-sidebar') },
        { label: '切换迷你地图', accelerator: 'CmdOrCtrl+Shift+M', click: () => send('toggle-minimap') },
        { label: '切换自动换行', accelerator: 'Alt+Z', click: () => send('toggle-wrap') },
        { type: 'separator' },
        { label: '背景设置…', click: () => send('background-settings') },
        { label: '启用 / 禁用背景', click: () => send('background-toggle') },
        { label: '切换下一张背景', click: () => send('background-next') },
        { label: '暂停 / 继续背景轮播', click: () => send('background-pause') },
        { type: 'separator' },
        { label: '开发者工具', role: 'toggleDevTools' },
        { label: '刷新', role: 'reload' }
      ]
    },
    {
      label: '帮助(&H)',
      submenu: [
        { label: '关于 CppEditor', click: () => send('about') }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- 窗口 ----------
let mainWindow = null;

function sendDebugMessage(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

debugSession.on('event', (event) => sendDebugMessage('debug:event', event));
debugSession.on('output', (entry) => sendDebugMessage('debug:output', entry));

async function waitForAppReady(win, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const ready = await win.webContents.executeJavaScript('window.__appReady === true');
      if (ready) return true;
    } catch {
      /* 页面尚未就绪 */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function createWindow(server) {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#1e1f24',
    title: 'CppEditor',
    icon: path.join(ROOT, 'icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1e1f24', symbolColor: '#c8ccd4', height: 38 },
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      offscreen: TERMINAL_TEST,
      backgroundThrottling: !TERMINAL_TEST,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow = win;
  win.webContents.on('did-start-navigation', (_event, details) => {
    if (details.isMainFrame && !details.isSameDocument) terminals.dispose();
  });
  win.webContents.on('render-process-gone', () => terminals.dispose());
  // 关闭整个编辑器前，静默保存所有已修改且有磁盘路径的文件（不弹窗）。
  // 未命名的 scratch 标签页没有磁盘路径，不参与自动保存。
  let closeSaveStarted = false;
  win.on('close', (e) => {
    if (closeSaveStarted) return;
    e.preventDefault();
    closeSaveStarted = true;
    (async () => {
      try {
        const saved = await Promise.race([
          win.webContents.executeJavaScript(
            'window.__saveAllDirty ? window.__saveAllDirty({silent:true}) : Promise.resolve({saved:0,skipped:0})',
            true
          ),
          new Promise((resolve) => setTimeout(() => resolve({ saved: 0, skipped: 0, timeout: true }), 5000))
        ]);
        console.log('close-save: ' + JSON.stringify(saved));
      } catch (err) {
        console.log('close-save-error: ' + String(err));
      }
      await debugSession.stop();
      if (languageManager) await languageManager.stop(false);
      cancelAllTestCases();
      win.close();
    })();
  });
  win.loadURL(`http://127.0.0.1:${server.address().port}/index.html`);
  if (!TERMINAL_TEST) win.once('ready-to-show', () => win.show());
  // 冷启动时首帧可能较慢，兜底尽快显示窗口（否则用户会感觉“卡住打不开”）
  setTimeout(() => {
    if (!TERMINAL_TEST && !win.isDestroyed() && !win.isVisible()) win.show();
  }, 2500);
  // 页面就绪后补发启动期间收到的 companion 题目数据
  waitForAppReady(win, 20000).then((ok) => {
    if (ok && !win.isDestroyed()) {
      rendererAppReady = true;
      flushCompanionQueue(win);
    }
  });
  win.on('closed', () => {
    terminals.dispose();
    debugSession.stop();
    cancelAllTestCases();
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.on('console-message', (event, ...args) => {
    let level = 'log';
    let message = '';
    if (args.length === 1 && typeof args[0] === 'object') {
      level = args[0].level || 'log';
      message = args[0].message || '';
    } else {
      level = ['log', 'warning', 'error'][args[0]] || 'log';
      message = args[1] || '';
    }
    console.log(`[renderer:${level}] ${message}`);
  });

  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  buildMenu(win);

  if (SMOKE_TEST || SCREENSHOT_PATH) {
    win.webContents.once('did-finish-load', async () => {
      const ready = await waitForAppReady(win);
      if (!ready) {
        console.log('APP_NOT_READY');
        app.exit(2);
        return;
      }
      if (SAMPLE_PATH && fs.existsSync(SAMPLE_PATH)) {
        await win.webContents.executeJavaScript(`window.__openPath(${JSON.stringify(SAMPLE_PATH)})`);
        await new Promise((r) => setTimeout(r, 2600));
      }
      if (FOLDER_PATH && fs.existsSync(FOLDER_PATH)) {
        await win.webContents.executeJavaScript(`window.__openFolder(${JSON.stringify(FOLDER_PATH)})`);
        await new Promise((r) => setTimeout(r, 500));
      }
      if (SCREENSHOT_PATH) {
        if (SAMPLE_PATH) win.focus();
        await new Promise((r) => setTimeout(r, 500));
        const image = await win.webContents.capturePage();
        fs.writeFileSync(SCREENSHOT_PATH, image.toPNG());
        console.log('SHOT_OK ' + SCREENSHOT_PATH);
      } else {
        console.log('SMOKE_OK');
      }
      app.exit(0);
    });
  }

  if (AUTOSAVE_TEST_PATH) {
    win.webContents.once('did-finish-load', async () => {
      const ready = await waitForAppReady(win);
      if (!ready) {
        fs.writeFileSync(AUTOSAVE_TEST_PATH, JSON.stringify({ error: 'not-ready' }, null, 2), 'utf8');
        console.log('AUTOSAVE_TEST_ERROR not-ready');
        app.exit(2);
        return;
      }
      const file = AUTOSAVE_TEST_FILE;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'int main(){return 0;} // autosave-init\n', 'utf8');
        const script =
          '(async () => {' +
          'const out = {};' +
          `await window.__openPath(${JSON.stringify(file)});` +
          'await new Promise(r => setTimeout(r, 500));' +
          'const model = window.__editor.getModel();' +
          "model.setValue('int main(){return 1;} // autosave-1\\n');" +
          'await new Promise(r => setTimeout(r, 300));' +
          'out.dirtyBefore = window.__dirtyCount();' +
          'out.saveAll = await window.__saveAllDirty({ silent: true });' +
          'out.dirtyAfter = window.__dirtyCount();' +
          "model.setValue('int main(){return 2;} // autosave-2\\n');" +
          'await new Promise(r => setTimeout(r, 300));' +
          'out.saveAll2 = await window.__saveAllDirty({ silent: true });' +
          'out.dirtyAfter2 = window.__dirtyCount();' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        const disk = fs.readFileSync(file, 'utf8');
        result.disk = disk;
        result.diskMatches = disk.includes('autosave-2');
        fs.writeFileSync(AUTOSAVE_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log(
          'AUTOSAVE_TEST_OK ' +
          JSON.stringify({
            dirtyBefore: result.dirtyBefore,
            saved: result.saveAll,
            dirtyAfter: result.dirtyAfter,
            diskMatches: result.diskMatches
          })
        );
      } catch (err) {
        fs.writeFileSync(AUTOSAVE_TEST_PATH, JSON.stringify({ error: String(err) }, null, 2), 'utf8');
        console.log('AUTOSAVE_TEST_ERROR ' + String(err));
        app.exit(2);
        return;
      }
      // 第二阶段：再次修改后直接关闭窗口，验证关闭流程会静默保存
      win.once('closed', () => {
        try {
          const out = JSON.parse(fs.readFileSync(AUTOSAVE_TEST_PATH, 'utf8'));
          const disk2 = fs.readFileSync(file, 'utf8');
          out.closeDiskMatches = disk2.includes('autosave-close');
          out.closeDisk = disk2;
          fs.writeFileSync(AUTOSAVE_TEST_PATH, JSON.stringify(out, null, 2), 'utf8');
          console.log('AUTOSAVE_CLOSE_OK ' + (out.closeDiskMatches ? 'SAVED' : 'MISSED'));
        } catch (e) {
          console.log('AUTOSAVE_CLOSE_ERROR ' + String(e));
        }
      });
      try {
        await win.webContents.executeJavaScript(
          '(async () => {' +
          'const model = window.__editor.getModel();' +
          "model.setValue('int main(){return 3;} // autosave-close\\n');" +
          'return true;' +
          '})()'
        );
      } catch (err) {
        console.log('AUTOSAVE_CLOSE_SET_ERROR ' + String(err));
      }
      win.close();
    });
    return win;
  }

  return win;
}

// ---------- 生命周期 ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    if (TERMINAL_TEST) {
      let status = 0;
      try {
        registerIpc();
        const win = createWindow(await createStaticServer());
        if (!await waitForAppReady(win,20000)) throw Error('Editor not ready');
        await require('./tests/terminal')({win,app,terminals});
        console.log('TERMINAL_TESTS_OK');
      } catch (err) {
        status = 1;
        console.error(err.stack || err);
      } finally {
        terminals.dispose();
        await debugSession.stop();
        if (languageManager) await languageManager.stop(false);
        app.exit(status);
      }
      return;
    }
    const testLog = path.join(app.getPath('temp'), 'cppeditor-test.log');
    const log = (msg) => fs.appendFileSync(testLog, msg + '\n', 'utf8');
    log('argv=' + JSON.stringify(process.argv));
    const companionServers = await createCompanionServers();
    if (companionServers.length > 0) {
      log('companion-listening=' + companionServers.map((s) => s.address().port).join(','));
      console.log('COMPANION_LISTENING ' + companionServers.map((s) => s.address().port).join(','));
    }
    // 启动后后台预编译 bits/stdc++.h 并确保评测器就绪（避免首个用例等待编译）
    setTimeout(() => {
      ensureRunnerHelperAsync();
      generateBitsPch();
    }, 1200);
    if (BUILD_TEST_FILE) {
      const r = await compileFile(BUILD_TEST_FILE);
      const result = {
        ok: r.ok,
        code: r.code,
        exePath: r.exePath,
        outputPreview: String(r.output).slice(0, 400)
      };
      console.log('BUILD_TEST_RESULT ' + JSON.stringify(result));
      log('BUILD_TEST_RESULT ' + JSON.stringify(result));
      app.exit(r.ok ? 0 : 1);
      return;
    }
    if (RUN_TEST_EXE) {
      const r = launchExe(RUN_TEST_EXE, RUN_TEST_CWD || path.dirname(RUN_TEST_EXE));
      console.log('RUN_TEST_RESULT ' + JSON.stringify(r));
      log('RUN_TEST_RESULT ' + JSON.stringify(r));
      app.exit(0);
      return;
    }
    if (CLANGD_TEST_PATH) {
      const testDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'cppeditor-clangd-test-'));
      const sourceFile = CLANGD_TEST_FILE ? path.resolve(CLANGD_TEST_FILE) : path.join(testDir, 'clangd-test.cpp');
      const ownsSource = !CLANGD_TEST_FILE;
      const headerFile = path.join(path.dirname(sourceFile), 'clangd-test-helper.hpp');
      const ownsHeader = !fs.existsSync(headerFile);
      const validSource = [
        '#include <bits/stdc++.h>',
        '#include <ext/pb_ds/assoc_container.hpp>',
        '#include "clangd-test-helper.hpp"',
        '#pragma GCC optimize("O3")',
        'using namespace std;',
        'using namespace __gnu_pbds;',
        'int local_helper(int a, int b) { return a + b; }',
        'int main() {',
        '  __int128 wide = 1;',
        '  int n = 5; int local[n]; local[0] = 0;',
        '  int bits = __builtin_popcount(7u);',
        '  gp_hash_table<int, int> table;',
        '  table[1] = 2;',
        '  vector<pair<int, int>> values(1);',
        '  values[0].first = 3;',
        '  vector<int> graph[200005];',
        '  static int huge[200005];',
        '  return local_helper(bits, int(wide)) + external_helper(table[1]) + values[0].first + local[0] + huge[0] + int(graph[0].size());',
        '}',
        ''
      ].join('\n');
      if (ownsSource) fs.writeFileSync(sourceFile, validSource, 'utf8');
      if (ownsHeader) {
        fs.writeFileSync(
          headerFile,
          '#pragma once\ninline int external_helper(int value) { return value + 1; }\n',
          'utf8'
        );
      }
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win, 20000);
        if (!ready || !fs.existsSync(sourceFile)) {
          fs.writeFileSync(CLANGD_TEST_PATH, JSON.stringify({ error: 'not-ready-or-file-missing' }, null, 2));
          app.exit(2);
          return;
        }
        try {
          const script =
            '(async () => {' +
            'const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));' +
            'const waitModel=async(timeout=30000)=>{const t=Date.now();while(Date.now()-t<timeout){if(window.__clangdModelReady())return Date.now()-t;await sleep(50);}throw new Error("clangd model timeout: "+JSON.stringify(window.__clangdStatus()));};' +
            `await window.__openPath(${JSON.stringify(sourceFile)});` +
            'const initialReadyMs=await waitModel();' +
            'await sleep(250);' +
            'const out={initialReadyMs,status:window.__clangdStatus(),badge:{text:document.getElementById("sb-clangd").textContent,className:document.getElementById("sb-clangd").className}};' +
            'out.initialMarkers=window.__clangdMarkers().map(m=>({severity:m.severity,message:m.message,line:m.startLineNumber,column:m.startColumn}));' +
            'out.hover=await window.__clangdRequest("textDocument/hover",7,6);' +
            'out.definition=await window.__clangdRequest("textDocument/definition",18,12);' +
            'out.references=await window.__clangdRequest("textDocument/references",7,6,{context:{includeDeclaration:true}});' +
            'const signatureLine=window.__editor.getModel().getLineContent(18);const comma=signatureLine.indexOf(",");' +
            'out.signature=await window.__clangdRequest("textDocument/signatureHelp",18,comma+2,{context:{triggerKind:1,isRetrigger:false}});' +
            'const externalLine=window.__editor.getModel().getLineContent(18);const externalColumn=externalLine.indexOf("external_helper")+2;' +
            'out.externalDefinition=await window.__clangdRequest("textDocument/definition",18,externalColumn);' +
            'out.localRename=await window.__clangdRename(7,6,"renamed_local_helper");' +
            'window.__editor.setPosition({lineNumber:18,column:externalColumn});' +
            'window.__editor.trigger("clangd-test","editor.action.revealDefinition",{});await sleep(700);' +
            'out.definitionOpened=window.__activeTabName();' +
            `await window.__openPath(${JSON.stringify(sourceFile)});` +
            'await waitModel();await sleep(500);' +
            'out.externalRename=await window.__clangdRename(18,externalColumn,"renamed_external_helper");' +
            `const valid=${JSON.stringify(validSource)};` +
            'let model=window.__editor.getModel();' +
            'model.setValue(valid.replace("values[0].first = 3;","values[0].fi"));await sleep(300);' +
            'let line=model.getLineContent(15);out.firstCompletion=await window.__clangdComplete(15,line.length+1);' +
            'model.setValue(valid.replace("values[0].first = 3;","auto item = make_pair(1, 2);\\n  item.se"));await sleep(300);' +
            'line=model.getLineContent(16);out.secondCompletion=await window.__clangdComplete(16,line.length+1);' +
            'window.__newFile();model=window.__editor.getModel();' +
            'model.setValue("#include <bits/stdc++.h>\\nusing namespace std;\\nint main(){ vector<pair<int,int>> values(1); values[0].fi }\\n");' +
            'out.unsavedReadyMs=await waitModel();line=model.getLineContent(3);' +
            'out.unsavedCompletion=await window.__clangdComplete(3,line.indexOf("fi")+3);' +
            'out.unsavedMarkers=window.__clangdMarkers().map(m=>m.message);' +
            'return out;' +
            '})()';
          const result = await win.webContents.executeJavaScript(script);
          const renameSetup = await win.webContents.executeJavaScript(
            '(async () => {' +
            'const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));' +
            'const out={stage:"open"};' +
            `await window.__openPath(${JSON.stringify(sourceFile)});` +
            'out.stage="model";const model=window.__editor.getModel();' +
            'out.before={active:window.__activeTabName(),uri:model&&model.uri.toString(),lines:model&&model.getLineCount()};' +
            `model.setValue(${JSON.stringify(validSource)});` +
            'const readyAt=Date.now();while(Date.now()-readyAt<30000&&!window.__clangdModelReady())await sleep(50);' +
            'out.stage="position";out.after={active:window.__activeTabName(),uri:window.__editor.getModel()&&window.__editor.getModel().uri.toString(),lines:window.__editor.getModel()&&window.__editor.getModel().getLineCount()};' +
            'window.__editor.setPosition({lineNumber:7,column:6});window.__editor.focus();' +
            'out.stage="rename";' +
            'window.__editor.trigger("clangd-test","editor.action.rename",{});' +
            'const currentInput=()=>[...document.querySelectorAll(".rename-input")].find(input=>input.offsetParent!==null&&input.value);' +
            'const started=Date.now();while(Date.now()-started<5000&&!currentInput())await sleep(50);' +
            'out.opened=!!currentInput();return out;' +
            '})().catch(error=>({error:String(error),stack:error&&error.stack}))'
          );
          result.renameSetup = renameSetup;
          if (renameSetup && renameSetup.opened) {
            result.renameFocus = await win.webContents.executeJavaScript(
              '(() => {' +
              'const input=[...document.querySelectorAll(".rename-input")].find(node=>node.offsetParent!==null&&node.value);' +
              'if(!input)return {found:false};input.focus();input.select();' +
              'return {found:true,active:document.activeElement===input,value:input.value};' +
              '})()'
            );
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] });
            win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: ['control'] });
            win.webContents.insertText('applied_local_helper');
            await new Promise((resolve) => setTimeout(resolve, 150));
            result.renameInputValue = await win.webContents.executeJavaScript(
              '[...document.querySelectorAll(".rename-input")].find(node=>node.offsetParent!==null)?.value || ""'
            );
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
            win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
            await new Promise((resolve) => setTimeout(resolve, 1200));
            result.renameLines = await win.webContents.executeJavaScript(
              '(() => {' +
              `const target=${JSON.stringify(sourceFile.replace(/\\/g, '/').toLowerCase())};` +
              'const model=monaco.editor.getModels().find(m=>String(m.uri.fsPath||"").replace(/\\\\/g,"/").toLowerCase()===target);' +
              'return model&&model.getLineCount()>=18?[model.getLineContent(7),model.getLineContent(18)]:[];' +
              '})()'
            );
          } else {
            result.renameLines = [];
          }
          result.renameApplied = result.renameLines.length === 2 &&
            result.renameLines.every((line) => line.includes('applied_local_helper'));
          const manager = getLanguageManager();
          const previousProcess = manager.process;
          const previousPid = previousProcess && previousProcess.pid;
          result.crashRecovery = {
            previousPid: previousPid || null,
            restarted: false,
            readyMs: null,
            status: manager.currentStatus()
          };
          if (previousProcess && previousPid) {
            const restartStarted = Date.now();
            previousProcess.kill();
            while (Date.now() - restartStarted < 15000) {
              await new Promise((resolve) => setTimeout(resolve, 100));
              if (
                manager.ready &&
                manager.process &&
                manager.process.pid &&
                manager.process.pid !== previousPid
              ) {
                result.crashRecovery.restarted = true;
                result.crashRecovery.readyMs = Date.now() - restartStarted;
                break;
              }
            }
            result.crashRecovery.status = manager.currentStatus();
            if (result.crashRecovery.restarted) {
              result.crashRecovery.completion = await win.webContents.executeJavaScript(
                '(async () => {' +
                'const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));' +
                `await window.__openPath(${JSON.stringify(sourceFile)});` +
                `const valid=${JSON.stringify(validSource)};` +
                'const model=window.__editor.getModel();' +
                'model.setValue(valid.replace("values[0].first = 3;","values[0].fi"));' +
                'const started=Date.now();while(Date.now()-started<15000&&!window.__clangdModelReady())await sleep(50);' +
                'const line=model.getLineContent(15);' +
                'return window.__clangdComplete(15,line.length+1);' +
                '})()'
              );
            }
          }
          const localRenameResources = new Set((result.localRename || []).map((edit) => (
            edit.resource && (edit.resource.path || edit.resource.external || edit.resource._formatted)
          )).filter(Boolean));
          const externalRenameResources = new Set((result.externalRename || []).map((edit) => (
            edit.resource && (edit.resource.path || edit.resource.external || edit.resource._formatted)
          )).filter(Boolean));
          const checks = {
            ready: result.status && result.status.state === 'ready',
            badge: result.badge && /\bready\b/.test(result.badge.className || ''),
            gccCompatibility: Array.isArray(result.initialMarkers) && result.initialMarkers.length === 0,
            hover: !!result.hover,
            definition: Array.isArray(result.definition) && result.definition.length > 0,
            references: Array.isArray(result.references) && result.references.length >= 2,
            signature: !!(result.signature && result.signature.signatures && result.signature.signatures.length),
            externalDefinition: Array.isArray(result.externalDefinition) && result.externalDefinition.length > 0,
            definitionOpened: result.definitionOpened === path.basename(headerFile),
            firstCompletion: Array.isArray(result.firstCompletion) &&
              result.firstCompletion.some((item) => item.label === 'first' && item.insertText === 'first'),
            secondCompletion: Array.isArray(result.secondCompletion) &&
              result.secondCompletion.some((item) => item.label === 'second' && item.insertText === 'second'),
            unsavedCompletion: Array.isArray(result.unsavedCompletion) &&
              result.unsavedCompletion.some((item) => item.label === 'first' && item.insertText === 'first'),
            localRename: Array.isArray(result.localRename) &&
              result.localRename.length >= 2 &&
              localRenameResources.size === 1,
            externalRename: Array.isArray(result.externalRename) &&
              result.externalRename.length >= 2 &&
              externalRenameResources.size >= 2,
            renameApplied: result.renameApplied === true,
            crashRecovery: result.crashRecovery.restarted === true &&
              result.crashRecovery.status &&
              result.crashRecovery.status.state === 'ready' &&
              Array.isArray(result.crashRecovery.completion) &&
              result.crashRecovery.completion.some((item) => (
                item.label === 'first' && item.insertText === 'first'
              ))
          };
          result.checks = checks;
          const failedChecks = Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name);
          fs.writeFileSync(CLANGD_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
          console.log('CLANGD_TEST_DONE ' + JSON.stringify({
            state: result.status && result.status.state,
            initialMarkers: result.initialMarkers && result.initialMarkers.length,
            first: result.firstCompletion && result.firstCompletion.some((item) => item.label === 'first'),
            second: result.secondCompletion && result.secondCompletion.some((item) => item.label === 'second'),
            unsaved: result.unsavedCompletion && result.unsavedCompletion.some((item) => item.label === 'first'),
            failedChecks
          }));
          await manager.stop(false);
          app.exit(failedChecks.length ? 2 : 0);
        } catch (error) {
          fs.writeFileSync(CLANGD_TEST_PATH, JSON.stringify({ error: String(error), stack: error && error.stack }, null, 2));
          console.log('CLANGD_TEST_ERROR ' + String(error));
          app.exit(2);
        } finally {
          if (ownsSource) {
            try { fs.unlinkSync(sourceFile); } catch { /* 测试源文件可能已被清理。 */ }
          }
          if (ownsHeader) {
            try { fs.unlinkSync(headerFile); } catch { /* 测试头文件可能已被清理。 */ }
          }
          try { fs.rmdirSync(testDir); } catch { /* 只删除确认为空的测试目录。 */ }
        }
      });
      return;
    }
    if (BACKGROUND_TEST_PATH) {
      const assetDir = path.join(app.getPath('temp'), 'cppeditor-background-test-' + process.pid);
      fs.mkdirSync(path.join(assetDir, 'nested'), { recursive: true });
      fs.writeFileSync(path.join(assetDir, 'one.svg'),
        '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="#26364a"/><circle cx="690" cy="310" r="190" fill="#d95b64"/><path d="M0 480L330 170L590 600H0Z" fill="#4eae91"/></svg>');
      fs.writeFileSync(path.join(assetDir, 'nested', 'two.svg'),
        '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="#2b2838"/><rect x="80" y="70" width="300" height="460" fill="#4d98d8"/><circle cx="650" cy="290" r="210" fill="#e0aa52"/></svg>');
      process.env.CPPEDITOR_BACKGROUND_TEST_ASSET = assetDir;
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win, 20000);
        if (!ready) {
          fs.writeFileSync(BACKGROUND_TEST_PATH, JSON.stringify({ error: 'not-ready' }, null, 2));
          app.exit(2);
          return;
        }
        try {
          const script =
            '(async () => {' +
            'const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));' +
            `const folder=${JSON.stringify(assetDir)};` +
            `const folderSource=${JSON.stringify('${CPPEDITOR_BACKGROUND_TEST_ASSET}')};` +
            `const onePath=${JSON.stringify(path.join(assetDir, 'one.svg'))};` +
            `const twoPath=${JSON.stringify(path.join(assetDir, 'nested', 'two.svg'))};` +
            `const one=${JSON.stringify(pathToFileURL(path.join(assetDir, 'one.svg')).href)};` +
            `const dataImage=${JSON.stringify('data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="240"><rect width="80" height="240" fill="#376b72"/></svg>').toString('base64'))};` +
            `const sample=${JSON.stringify(path.join(ROOT, 'samples', 'main.cpp'))};` +
            'await window.editorAPI.setRunMode("console");' +
            'const section=(images,opacity)=>({enabled:true,images,opacity,size:"cover",position:"center",repeat:"no-repeat",blur:0,styles:[],interval:10,random:false});' +
            'const settings={enabled:true,' +
            'editor:{enabled:true,useFront:true,style:{"background-position":"100% 100%","background-size":"contain","background-repeat":"no-repeat",opacity:0.48},styles:[{filter:"saturate(1.1)"},{filter:"contrast(1.05)"}],images:[onePath,twoPath],interval:10,random:false},' +
            'fullscreen:section([one],0.12),sidebar:section([dataImage],0.18),auxiliarybar:section([one],0.2),panel:section([folderSource],0.16)};' +
            'const payload=await window.editorAPI.setBackgroundSettings(settings);' +
            'window.CppBackground.applyPayload(payload);await sleep(350);' +
            'const result={};' +
            'result.resolvedCounts=Object.fromEntries(Object.entries(payload.resolved).map(([k,v])=>[k,v.length]));' +
            'result.firstEditor=document.getElementById("background-editor").dataset.source;' +
            'result.activeAreas=["editor","fullscreen","sidebar","auxiliarybar","panel"].filter(a=>document.body.classList.contains("cpp-bg-"+a+"-active"));' +
            'result.editorOpacity=document.getElementById("background-editor").style.opacity;' +
            'result.editorSize=document.getElementById("background-editor").style.backgroundSize;' +
            'const assetUrl=payload.resolved.editor[0].url;' +
            'result.assetLoaded=await new Promise(resolve=>{const image=new Image();image.onload=()=>resolve(image.naturalWidth>0);image.onerror=()=>resolve(false);image.src=assetUrl;});' +
            'window.CppBackground.next("editor");await sleep(80);' +
            'result.nextEditor=document.getElementById("background-editor").dataset.source;' +
            'result.nextChanged=result.firstEditor!==result.nextEditor;' +
            'window.CppBackground.togglePaused();result.paused=window.CppBackground.getState().paused;' +
            'window.CppBackground.togglePaused();result.resumed=!window.CppBackground.getState().paused;' +
            'window.CppBackground.openSettings();await sleep(300);' +
            'result.modalTabs=document.querySelectorAll(".background-area-tabs button").length;' +
            'result.sourceControls=document.querySelectorAll(".background-source-actions button").length;' +
            'result.galleryCards=document.querySelectorAll(".background-source-card").length;' +
            'result.friendlyPicker=document.querySelector(".background-source-actions .background-primary").textContent;' +
            'result.advancedCollapsed=!document.querySelector(".background-advanced").open;' +
            'document.querySelector(".background-settings-actions button:nth-last-child(2)").click();await sleep(100);' +
            'const persisted=await window.editorAPI.getBackgroundSettings();result.persisted=persisted.settings.editor.images[0]===onePath&&persisted.settings.editor.images[1]===twoPath;' +
            'result.dataUrlResolved=persisted.resolved.sidebar[0].url.startsWith("data:image/");' +
            'result.fileUrlResolved=persisted.resolved.fullscreen[0].local===true;' +
            'result.environmentFolderResolved=persisted.resolved.panel.length===2;' +
            'const disabled=JSON.parse(JSON.stringify(persisted.settings));disabled.enabled=false;' +
            'window.CppBackground.applyPayload(await window.editorAPI.setBackgroundSettings(disabled));await sleep(80);' +
            'result.disabledClean=!document.body.classList.contains("cpp-background-enabled")&&document.querySelectorAll(".cpp-background-layer.active").length===0;' +
            'disabled.enabled=true;window.CppBackground.applyPayload(await window.editorAPI.setBackgroundSettings(disabled));' +
            'await window.__openPath(sample);await sleep(2800);' +
            'const editorBackground=document.querySelector("#editor-host .monaco-editor-background");' +
            'result.monacoBackground=editorBackground?getComputedStyle(editorBackground).backgroundColor:"missing";' +
            'return result;' +
            '})()';
          const result = await win.webContents.executeJavaScript(script);
          result.settingsMergePreserved = readSettings().runMode === 'console';
          if (BACKGROUND_TEST_SHOT) {
            const image = await win.webContents.capturePage();
            fs.writeFileSync(BACKGROUND_TEST_SHOT, image.toPNG());
            win.setSize(960, 640);
            await new Promise((resolve) => setTimeout(resolve, 250));
            await win.webContents.executeJavaScript('window.CppBackground.openSettings()');
            await new Promise((resolve) => setTimeout(resolve, 350));
            const modalImage = await win.webContents.capturePage();
            const extension = path.extname(BACKGROUND_TEST_SHOT);
            const modalPath = BACKGROUND_TEST_SHOT.slice(0, -extension.length) + '-modal' + extension;
            fs.writeFileSync(modalPath, modalImage.toPNG());
          }
          fs.writeFileSync(BACKGROUND_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
          console.log('BACKGROUND_TEST_DONE ' + JSON.stringify(result));
          app.exit(0);
        } catch (error) {
          fs.writeFileSync(BACKGROUND_TEST_PATH, JSON.stringify({ error: String(error) }, null, 2), 'utf8');
          console.log('BACKGROUND_TEST_ERROR ' + String(error));
          app.exit(2);
        } finally {
          try { fs.rmSync(assetDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
        }
      });
      return;
    }
    if (CLOSE_TAB_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          fs.writeFileSync(CLOSE_TAB_TEST_PATH, JSON.stringify({ error: 'not-ready' }, null, 2), 'utf8');
          app.exit(2);
          return;
        }
        const tempDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'cppeditor-close-tab-test-'));
        const firstFile = path.join(tempDir, 'first.cpp');
        const secondFile = path.join(tempDir, 'second.cpp');
        const runningFile = path.join(tempDir, 'running.cpp');
        const debugFile = path.join(tempDir, 'debug-close.cpp');
        fs.writeFileSync(firstFile, 'int main(){return 0;}\n', 'utf8');
        fs.writeFileSync(secondFile, 'int main(){return 1;}\n', 'utf8');
        fs.writeFileSync(runningFile, 'int main(){for(;;){} return 0;}\n', 'utf8');
        fs.writeFileSync(
          debugFile,
          '#include <iostream>\nint main() {\n    int value = 1;\n    value += 2;\n    std::cout << value << "\\n";\n    return 0;\n}\n',
          'utf8'
        );
        try {
          const script =
            '(async () => {' +
            'const out = {};' +
            `await window.__openPath(${JSON.stringify(firstFile)});` +
            "window.__setTestCases([{name:'first-case',input:'',expected:''}]);" +
            `await window.__openPath(${JSON.stringify(secondFile)});` +
            "window.__setTestCases([{name:'second-case',input:'',expected:''}]);" +
            "window.__showView('tests');" +
            'out.beforeClose = window.__panelState();' +
            'await window.__closeActiveTab();' +
            'out.afterFirstClose = window.__panelState();' +
            "out.firstCasesRestored = window.__testCaseNames();" +
            "window.__showView('debug');" +
            'await window.__closeActiveTab();' +
            'out.afterLastClose = window.__panelState();' +
            "out.explorerActive = document.getElementById('view-explorer').classList.contains('active');" +
            "out.testsActive = document.getElementById('view-tests').classList.contains('active');" +
            "out.debugActive = document.getElementById('view-debug').classList.contains('active');" +
            `await window.__openPath(${JSON.stringify(runningFile)});` +
            "window.__setTestCases([{name:'running-case',input:'',expected:''}]);" +
            'window.__testsTimeLimit(400);' +
            "window.__showView('tests');" +
            'const runningPromise = window.__runTests();' +
            'await new Promise(r => setTimeout(r, 80));' +
            'await window.__closeActiveTab();' +
            'out.afterRunningClose = window.__panelState();' +
            'await runningPromise;' +
            'await new Promise(r => setTimeout(r, 500));' +
            'out.afterRunningSettled = window.__panelState();' +
            'const debugAvailable = await window.editorAPI.debugAvailable();' +
            'out.debugAvailable = !!(debugAvailable && debugAvailable.ok);' +
            'if (out.debugAvailable) {' +
            `await window.__openPath(${JSON.stringify(debugFile)});` +
            'window.__debugToggle(3);' +
            'await window.__debugStart();' +
            'const debugStartedAt = Date.now();' +
            'while (Date.now() - debugStartedAt < 15000 && window.__debugState().status !== "paused") {' +
            'await new Promise(r => setTimeout(r, 80));' +
            '}' +
            'out.beforeDebugClose = window.__panelState();' +
            'await window.__closeActiveTab();' +
            'await new Promise(r => setTimeout(r, 300));' +
            'out.afterDebugClose = window.__panelState();' +
            '}' +
            'return out;' +
            '})()';
          const result = await win.webContents.executeJavaScript(script);
          fs.writeFileSync(CLOSE_TAB_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
          console.log('CLOSE_TAB_TEST_DONE');
        } catch (error) {
          fs.writeFileSync(CLOSE_TAB_TEST_PATH, JSON.stringify({ error: String(error) }, null, 2), 'utf8');
          app.exit(2);
          return;
        } finally {
          for (const file of [
            firstFile,
            secondFile,
            runningFile,
            debugFile,
            path.join(tempDir, 'running.exe'),
            path.join(tempDir, 'debug-close.debug.exe')
          ]) {
            try {
              fs.unlinkSync(file);
            } catch {
              /* 测试清理失败不影响结果。 */
            }
          }
          try {
            fs.rmdirSync(tempDir);
          } catch {
            /* 目录非空时保留，避免递归删除误伤。 */
          }
        }
        app.exit(0);
      });
      return;
    }
    if (STRESS_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win, 20000);
        if (!ready) {
          fs.writeFileSync(STRESS_TEST_PATH, JSON.stringify({ error: 'not-ready' }, null, 2), 'utf8');
          app.exit(2);
          return;
        }
        const tempDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'cppeditor-stress-test-'));
        const sourceFile = path.join(tempDir, 'main.cpp');
        fs.writeFileSync(sourceFile, '#include <iostream>\nint main(){long long x;if(std::cin>>x)std::cout<<x<<"\\n";}\n', 'utf8');
        try {
          const script =
            '(async () => {' +
            'const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));' +
            'const out={};' +
            `const source=${JSON.stringify(sourceFile)};` +
            `const gen=${JSON.stringify(path.join(tempDir, 'main.gen.cpp'))};` +
            `const brute=${JSON.stringify(path.join(tempDir, 'main.brute.cpp'))};` +
            'await window.__openPath(source);' +
            "window.__showView('stress');" +
            'out.initial=window.__stressState();' +
            "await window.__stressCreate('generator');" +
            "await window.__stressCreate('answer');" +
            'out.afterCreate=window.__stressState();' +
            `await window.editorAPI.saveFile(gen, ${JSON.stringify('#include <iostream>\nint main(){std::cout<<41<<"\\n";}\n')});` +
            `await window.editorAPI.saveFile(brute, ${JSON.stringify('#include <iostream>\nint main(){long long x;if(std::cin>>x)std::cout<<x<<"\\n";}\n')});` +
            'window.__stressSet({rounds:3,timeLimitMs:1000,memoryLimitMB:128});' +
            'await window.__stressRun();out.ac=window.__stressState();' +
            `await window.editorAPI.saveFile(source, ${JSON.stringify('#include <iostream>\nint main(){long long x;if(std::cin>>x)std::cout<<x+1<<"\\n";}\n')});` +
            'window.__stressSet({rounds:1,timeLimitMs:1000,memoryLimitMB:128});' +
            'await window.__stressRun();out.wa=window.__stressState();' +
            'out.waDom={badge:document.querySelector(".stress-badge.WA")?.textContent||"",blocks:document.querySelectorAll("#stress-result .stress-block").length,counter:document.getElementById("stress-counter").textContent};' +
            `await window.editorAPI.saveFile(source, ${JSON.stringify('int main(){for(;;){} }\n')});` +
            'window.__stressSet({rounds:1,timeLimitMs:500,memoryLimitMB:128});' +
            'await window.__stressRun();out.tle=window.__stressState();' +
            `await window.editorAPI.saveFile(source, ${JSON.stringify('#include <cstdlib>\nint main(){std::abort();}\n')});` +
            'window.__stressSet({rounds:1,timeLimitMs:1000,memoryLimitMB:128});' +
            'await window.__stressRun();out.re=window.__stressState();' +
            `await window.editorAPI.saveFile(source, ${JSON.stringify('int main(){ this is not valid C++; }\n')});` +
            'window.__stressSet({rounds:1,timeLimitMs:1000,memoryLimitMB:128});' +
            'await window.__stressRun();out.ce=window.__stressState();' +
            `await window.editorAPI.saveFile(source, ${JSON.stringify('#include <iostream>\n#include <vector>\nint main(){std::vector<char> x(128*1024*1024);for(size_t i=0;i<x.size();i+=4096)x[i]=1;long long v;if(std::cin>>v)std::cout<<v<<"\\n";}\n')});` +
            'window.__stressSet({rounds:1,timeLimitMs:3000,memoryLimitMB:16});' +
            'await window.__stressRun();out.mle=window.__stressState();' +
            `await window.editorAPI.saveFile(gen, ${JSON.stringify('int main(){for(;;){} }\n')});` +
            'window.__stressSet({rounds:5,timeLimitMs:5000,memoryLimitMB:128});' +
            'const stopPromise=window.__stressRun();' +
            'const stopAt=Date.now();while(Date.now()-stopAt<15000&&!window.__stressState().running)await sleep(40);' +
            'window.__stressStop();await stopPromise;await sleep(150);out.stopped=window.__stressState();' +
            'await window.__closeTab(source);await sleep(100);out.afterSourceClose=window.__stressState();' +
            'out.viewAfterSourceClose=window.__sidebarView();' +
            'window.__activateTab(gen);await sleep(100);out.afterHelperSwitch=window.__stressState();' +
            'return out;' +
            '})()';
          const result = await win.webContents.executeJavaScript(script);
          fs.writeFileSync(STRESS_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
          console.log('STRESS_TEST_DONE');
        } catch (error) {
          fs.writeFileSync(STRESS_TEST_PATH, JSON.stringify({ error: String(error) }, null, 2), 'utf8');
          app.exit(2);
          return;
        } finally {
          try {
            fs.rmSync(tempDir, { recursive: true, force: true });
          } catch {
            /* 临时测试目录清理失败不影响结果文件。 */
          }
        }
        app.exit(0);
      });
      return;
    }
    if (DEBUG_TEST_PATH) {
      const debugTestFile = DEBUG_TEST_FILE ? path.resolve(DEBUG_TEST_FILE) : '';
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win, 20000);
        if (!ready || !debugTestFile || !fs.existsSync(debugTestFile)) {
          fs.writeFileSync(DEBUG_TEST_PATH, JSON.stringify({ error: 'not-ready-or-file-missing' }, null, 2));
          app.exit(2);
          return;
        }
        try {
          const script =
            '(async () => {' +
            'const sleep = (ms) => new Promise(r => setTimeout(r, ms));' +
            'const waitFor = async (fn, timeout) => { const start=Date.now(); while(Date.now()-start<timeout){ const v=fn(); if(v) return v; await sleep(80); } throw new Error("timeout: "+JSON.stringify(window.__debugState())+" output="+document.getElementById("output-content").textContent); };' +
            `await window.__openPath(${JSON.stringify(debugTestFile)});` +
            'await sleep(250);' +
            'window.__debugToggle(14);' +
            'await window.__debugStart();' +
            'const first = await waitFor(() => { const s=window.__debugState(); return s.status==="paused" && s.frame && s.frame.line===14 ? s : null; }, 15000);' +
            'const firstNames = first.variables.map(v => v.name);' +
            'const vector = first.variables.find(v => v.name==="numbers");' +
            'const map = first.variables.find(v => v.name==="scores");' +
            'const hover = await window.editorAPI.debugEvaluate("numbers");' +
            'const containerRow = document.querySelector("#debug-containers .debug-var-toggle"); if(containerRow) containerRow.click();' +
            'await sleep(200);' +
            'const expandedValues = Array.from(document.querySelectorAll("#debug-containers .debug-var-children .debug-var-value")).map(e=>e.textContent);' +
            'await window.__debugAction("step");' +
            'const entered = await waitFor(() => { const s=window.__debugState(); return s.status==="paused" && s.frame && s.frame.function.includes("add_one") ? s : null; }, 15000);' +
            'await window.__debugAction("finish");' +
            'const returned = await waitFor(() => { const s=window.__debugState(); return s.status==="paused" && s.frame && s.frame.function==="main" ? s : null; }, 15000);' +
            'await window.__debugAction("next");' +
            'const steppedOver = await waitFor(() => { const s=window.__debugState(); return s.status==="paused" && s.frame && s.frame.function==="main" && s.frame.line>=15 ? s : null; }, 15000);' +
            'await window.__debugAction("continue");' +
            'const crashed = await waitFor(() => { const s=window.__debugState(); return s.status==="paused" && s.exception ? s : null; }, 15000);' +
            'const rootContainerToggle=document.querySelector("#debug-containers > .debug-var-node > .debug-var-main > .debug-var-toggle"); if(rootContainerToggle) rootContainerToggle.click();' +
            'const sourceLine=window.__editor.getModel().getLineContent(17); const hoverColumn=sourceLine.indexOf("numbers")+2;' +
            'window.__editor.setPosition({lineNumber:17,column:hoverColumn}); window.__editor.trigger("debug-test","editor.action.showHover",{});' +
            'await sleep(1000);' +
            'const hoverNode=document.querySelector(".monaco-hover-content"); const hoverText=hoverNode ? hoverNode.textContent : "";' +
            'return {' +
            'firstLine:first.frame.line, firstNames,' +
            'futureVariablesHidden:!firstNames.includes("calculated")&&!firstNames.includes("bad"),' +
            'vectorChildren:vector ? vector.children.map(c=>c.value) : [],' +
            'mapChildren:map ? map.children.map(c=>c.value) : [],' +
            'hoverChildren:hover && hover.children ? hover.children.map(c=>c.value) : [],' +
            'expandedValues,' +
            'stepIntoFunction:entered.frame.function,' +
            'stepIntoNames:entered.variables.map(v=>v.name),' +
            'finishLine:returned.frame.line,' +
            'stepOverLine:steppedOver.frame.line,' +
            'crashLine:crashed.frame && crashed.frame.line,' +
            'signal:crashed.exception && crashed.exception.signal,' +
            'summary:crashed.exception && crashed.exception.summary,' +
            'scalarRows:document.querySelectorAll("#debug-scalars .debug-var-node").length,' +
            'containerRows:document.querySelectorAll("#debug-containers > .debug-var-node").length,' +
            'visibleContainerValues:Array.from(document.querySelectorAll("#debug-containers > .debug-var-node.expanded > .debug-var-children .debug-var-value")).map(e=>e.textContent),' +
            'hoverText,' +
            'exceptionWidget:!!document.querySelector(".debug-exception-widget") && document.querySelector(".debug-exception-widget").textContent' +
            '};' +
            '})()';
          const result = await win.webContents.executeJavaScript(script);
          if (DEBUG_TEST_SHOT) {
            await new Promise((resolve) => setTimeout(resolve, 300));
            const image = await win.webContents.capturePage();
            fs.writeFileSync(DEBUG_TEST_SHOT, image.toPNG());
          }
          fs.writeFileSync(DEBUG_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
          console.log('DEBUG_TEST_DONE ' + JSON.stringify(result));
          await debugSession.stop();
          app.exit(0);
        } catch (error) {
          fs.writeFileSync(DEBUG_TEST_PATH, JSON.stringify({ error: String(error) }, null, 2), 'utf8');
          console.log('DEBUG_TEST_ERROR ' + String(error));
          await debugSession.stop();
          app.exit(2);
        }
      });
      return;
    }
    if (UI_TEST_PATH) {
      log('UI_TEST_BRANCH file=' + UI_TEST_PATH);
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        log('UI_TEST_LOADED');
        const ready = await waitForAppReady(win);
        if (!ready) {
          log('UI_TEST_APP_NOT_READY');
          console.log('UI_TEST_APP_NOT_READY');
          app.exit(2);
          return;
        }
        log('UI_TEST_APP_READY');
        const uiTestFile = argValue('ui-test-file');
        if (!uiTestFile || !fs.existsSync(uiTestFile)) {
          console.log('UI_TEST_NO_FILE');
          app.exit(2);
          return;
        }
        const script =
          '(async () => {' +
          'const out = {};' +
          'try {' +
          `await window.__openPath(${JSON.stringify(uiTestFile)});` +
          'out.clangdStatus = window.__clangdStatus ? window.__clangdStatus() : null;' +
          `const compile = await window.editorAPI.compile(${JSON.stringify(uiTestFile)});` +
          'out.compileOk = compile.ok;' +
          'out.compileOutput = String(compile.output).slice(0, 300);' +
          `const run = await window.__startProgram(compile.exePath, ${JSON.stringify(path.dirname(uiTestFile))});` +
          'out.runStarted = !!(run && run.ok);' +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.termText = window.__terminalText();" +
          "const inputOk = window.__terminalInput('Codex\\r');" +
          'out.stdinOk = !!inputOk;' +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.termText2 = window.__terminalText();" +
          'await window.editorAPI.stopProcess();' +
          "const ed = window.__editor;" +
          "out.snippetProbe = (function(){ try { var c = ed.getContribution('snippetController2'); return c ? Object.getOwnPropertyNames(Object.getPrototypeOf(c)) : null; } catch(e){ return 'err:' + e.message; } })();" +
          "out.suggestProbe = (function(){ try { var c = ed.getContribution('editor.contrib.suggestController'); return c ? Object.getOwnPropertyNames(Object.getPrototypeOf(c)) : null; } catch(e){ return 'err:' + e.message; } })();" +
          "if (ed) {" +
          "ed.setValue('#include <iostream>\\n#include <vec\\n#include <vector>\\nint main() {\\n    int apple = 42;\\n    app\\n    std::vec\\n}');" +
          'ed.setPosition({ lineNumber: 2, column: 14 });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.includeRows = document.querySelectorAll('.suggest-widget .monaco-list-row').length;" +
          "const sw1 = document.querySelector('.suggest-widget'); out.includeText = sw1 ? sw1.textContent.slice(0, 150) : '';" +
          'ed.setPosition({ lineNumber: 5, column: 8 });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.userRows = document.querySelectorAll('.suggest-widget .monaco-list-row').length;" +
          "const sw2 = document.querySelector('.suggest-widget'); out.userText = sw2 ? sw2.textContent.slice(0, 200) : '';" +
          'ed.setPosition({ lineNumber: 7, column: 13 });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.stdRows = document.querySelectorAll('.suggest-widget .monaco-list-row').length;" +
          "const sw3 = document.querySelector('.suggest-widget'); out.stdText = sw3 ? sw3.textContent.slice(0, 200) : '';" +
          "ed.trigger('t', 'hideSuggestWidget', {});" +
          "ed.setValue('#include <bits/stdc++.h>\\nint main() {\\n    std::vector<int> values;\\n    values.pu\\n}');" +
          'ed.setPosition({ lineNumber: 4, column: ed.getModel().getLineMaxColumn(4) });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.firstVectorMemberRows = document.querySelectorAll('.suggest-widget .monaco-list-row').length;" +
          "out.firstVectorMemberText = (function(){ var w = document.querySelector('.suggest-widget'); return w ? w.textContent.slice(0, 200) : ''; })();" +
          "ed.setValue('#incl');" +
          'ed.setPosition({ lineNumber: 1, column: 6 });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.incSuggRows = document.querySelectorAll('.suggest-widget .monaco-list-row').length;" +
          "const sw4 = document.querySelector('.suggest-widget'); out.incSuggText = sw4 ? sw4.textContent.slice(0, 100) : '';" +
          "const ta = document.querySelector('.monaco-editor textarea');" +
          "if (ta) { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })); }" +
          'await new Promise(r => setTimeout(r, 500));' +
          'out.afterAccept = ed.getValue();' +
          "ed.trigger('t', 'hideSuggestWidget', {});" +
          'await new Promise(r => setTimeout(r, 300));' +
          "ed.setValue('#include <iostream>');" +
          'ed.setPosition({ lineNumber: 1, column: 20 });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.afterIncludePos = (function(){ var p = window.__editor.getPosition(); return { col: p.column, line: window.__editor.getModel().getLineContent(1) }; })();" +
          "out.afterIncludeRows = document.querySelectorAll('.suggest-widget .monaco-list-row').length;" +
          "out.afterIncludeText = (function(){ var w = document.querySelector('.suggest-widget'); return w ? w.textContent.slice(0, 100) : ''; })();" +
          "ed.trigger('t', 'hideSuggestWidget', {});" +
          'await new Promise(r => setTimeout(r, 300));' +
          "ed.setValue('all');" +
          'ed.setPosition({ lineNumber: 1, column: 4 });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.allSnippetText = (function(){ var w = document.querySelector('.suggest-widget'); return w ? w.textContent.slice(0, 120) : ''; })();" +
          "out.allRows = document.querySelectorAll('.suggest-widget .monaco-list-row').length;" +
          "out.callsBeforeSnippet = window.__completionCalls || 0;" +
          "ed.setValue('all');" +
          'ed.setPosition({ lineNumber: 1, column: 4 });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 600));' +
          "var sc3 = ed.getContribution('editor.contrib.suggestController');" +
          "if (sc3 && sc3.selectFirstSuggestion) sc3.selectFirstSuggestion();" +
          "if (sc3 && sc3.acceptSelectedSuggestion) sc3.acceptSelectedSuggestion();" +
          'await new Promise(r => setTimeout(r, 300));' +
          "out.acceptValue = ed.getValue();" +
          "out.acceptInSnippet = (function(){ try { var c = ed.getContribution('snippetController2'); return c && c.isInSnippet ? c.isInSnippet() : 'no-api'; } catch(e){ return 'err'; } })();" +
          "ed.trigger('t', 'type', { text: 'a' });" +
          'await new Promise(r => setTimeout(r, 500));' +
          "out.acceptValueAfterType = ed.getValue();" +
          "out.quickSuggestionsDuring = JSON.stringify(ed.getOption(monaco.editor.EditorOption.quickSuggestions));" +
          "out.suggestVisibleDuringSnippet = (function(){ var w = document.querySelector('.suggest-widget'); return w ? getComputedStyle(w).display !== 'none' : false; })();" +
          "out.suggestRowsDuringSnippet = document.querySelectorAll('.suggest-widget .monaco-list-row').length;" +
          "var ta2 = document.querySelector('.monaco-editor textarea');" +
          "if (ta2) ta2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, bubbles: true, cancelable: true }));" +
          'await new Promise(r => setTimeout(r, 700));' +
          "out.acceptAfterExit = (function(){ try { var c = ed.getContribution('snippetController2'); return c && c.isInSnippet ? c.isInSnippet() : 'no-api'; } catch(e){ return 'err'; } })();" +
          "out.quickSuggestionsAfter = JSON.stringify(ed.getOption(monaco.editor.EditorOption.quickSuggestions));" +
          "if (ed.getContribution('snippetController2').isInSnippet()) { ed.getContribution('snippetController2').finish(); }" +
          'await new Promise(r => setTimeout(r, 200));' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 600));' +
          "out.postExitSuggestRows = document.querySelectorAll('.suggest-widget .monaco-list-row').length;" +
          "out.postExitSuggestText = (function(){ var w = document.querySelector('.suggest-widget'); return w ? w.textContent.slice(0, 120) : ''; })();" +
          "out.callsAfterSuggest = window.__completionCalls || 0;" +
          "ed.setValue('#include <algorithm>\\nint myfunc(int x) { return x; }\\nint main() {\\n    myfu\\n    std::sor\\n}');" +
          'ed.setPosition({ lineNumber: 4, column: 9 });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 700));' +
          "var scU = ed.getContribution('editor.contrib.suggestController');" +
          "var rowsU = document.querySelectorAll('.suggest-widget .monaco-list-row');" +
          'out.userFuncRows = rowsU.length;' +
          "var guardU = 0;" +
          "while (scU && guardU++ < 300) { var fr = document.querySelector('.suggest-widget .monaco-list-row.focused'); var ft = fr ? (fr.textContent || '') : ''; if (ft.indexOf('myfunc') === 0) break; scU.selectNextSuggestion(); await new Promise(r => setTimeout(r, 30)); }" +
          'if (scU) scU.acceptSelectedSuggestion();' +
          'await new Promise(r => setTimeout(r, 300));' +
          'out.userFuncAccept = ed.getModel().getLineContent(4);' +
          "ed.trigger('t', 'hideSuggestWidget', {});" +
          'ed.setPosition({ lineNumber: 5, column: 13 });' +
          "ed.trigger('t', 'editor.action.triggerSuggest', {});" +
          'await new Promise(r => setTimeout(r, 700));' +
          "var scS = ed.getContribution('editor.contrib.suggestController');" +
          "var rowsS = document.querySelectorAll('.suggest-widget .monaco-list-row');" +
          "var guardS = 0;" +
          "while (scS && guardS++ < 300) { var fr = document.querySelector('.suggest-widget .monaco-list-row.focused'); var ft = fr ? (fr.textContent || '') : ''; if (ft.indexOf('sort') === 0) break; scS.selectNextSuggestion(); await new Promise(r => setTimeout(r, 30)); }" +
          'if (scS) scS.acceptSelectedSuggestion();' +
          'await new Promise(r => setTimeout(r, 300));' +
          'out.stdFuncAccept = ed.getModel().getLineContent(5);' +
          "ed.trigger('t', 'hideSuggestWidget', {});" +
          "const edHost = document.querySelector('.monaco-editor');" +
          "out.editorBg = edHost ? getComputedStyle(edHost).backgroundColor : 'none';" +
          "const sel = ed.getSelection(); out.hasSelection = !!(sel && (sel.startLineNumber !== sel.endLineNumber || sel.startColumn !== sel.endColumn));" +
          "out.editorTheme = ed.getOption(monaco.editor.EditorOption.theme);" +
          'out.editorColor = ed.getColor ? ed.getColor("editor.background") : null;' +
          "ed.setValue('#include <iostream>\\nint main() {\\n    std::cout << \"x\"\\n    return 0;\\n}\\n');" +
          'await new Promise(r => setTimeout(r, 3200));' +
          "out.lintMarkers = window.__markers ? window.__markers().map(function(m){ return { sev: m.severity, line: m.startLineNumber, col: m.startColumn, msg: m.message.slice(0, 60) }; }) : [];" +
          "out.problemRows = document.querySelectorAll('#problems-list .problem-row').length;" +
          "out.problemsState = document.getElementById('problems-state').textContent;" +
          "out.squiggles = document.querySelectorAll('.squiggly-error, .squiggly-warning, .squiggly-info').length;" +
          "out.cdr = document.querySelectorAll('.cdr').length;" +
          "const sq = document.querySelector('.squiggly-error, .squiggly-warning, .cdr');" +
          "out.squiggleInfo = sq ? (sq.className + ' | ' + getComputedStyle(sq).backgroundImage.slice(0, 80) + ' | ' + getComputedStyle(sq).textDecorationLine) : 'none';" +
          'ed.setValue("");' +
          '}' +
          '} catch (err) { out.error = String(err); }' +
          'return out;' +
          '})()';
        log('UI_TEST_SCRIPT_LEN ' + script.length);
        let result;
        try {
          result = await win.webContents.executeJavaScript(script);
        } catch (err) {
          log('UI_TEST_SCRIPT_ERROR ' + err.message);
          console.log('UI_TEST_SCRIPT_ERROR ' + err.message);
          app.exit(2);
          return;
        }
        fs.writeFileSync(UI_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        log('UI_TEST_RESULT ' + JSON.stringify(result).slice(0, 800));
        console.log('UI_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (TREE_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('TREE_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        const script =
          '(async () => {' +
          'const out = {};' +
          'try {' +
          `await window.__openFolder(${JSON.stringify(TREE_FOLDER)});` +
          'await new Promise(r => setTimeout(r, 500));' +
          "out.totalRows = document.querySelectorAll('#tree-root .tree-node').length;" +
          "out.visibleRows = [...document.querySelectorAll('#tree-root .tree-node')].filter(function(n){ return n.offsetParent !== null; }).length;" +
          "const rows = [...document.querySelectorAll('#tree-root .tree-node.dir')];" +
          "const srcRow = rows.find(function(n){ return n.querySelector('.label') && n.querySelector('.label').textContent === 'src'; });" +
          'out.foundSrc = !!srcRow;' +
          'if (srcRow) {' +
          "srcRow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));" +
          'await new Promise(r => setTimeout(r, 500));' +
          'out.expandedAfterClick = srcRow.classList.contains("expanded");' +
          "out.childRows = srcRow.querySelectorAll(':scope > .tree-children > li').length;" +
          "const childUl = srcRow.querySelector(':scope > .tree-children');" +
          "out.childDisplay = childUl ? getComputedStyle(childUl).display : 'none';" +
          "const srcLabel = srcRow.querySelector('.label');" +
          "out.srcRect = srcLabel ? { x: Math.round(srcLabel.getBoundingClientRect().x), y: Math.round(srcLabel.getBoundingClientRect().y) } : null;" +
          "const firstChildLabel = srcRow.querySelector(':scope > .tree-children > li .label');" +
          "out.childRect = firstChildLabel ? { x: Math.round(firstChildLabel.getBoundingClientRect().x), y: Math.round(firstChildLabel.getBoundingClientRect().y) } : null;" +
          "out.rowsLayout = [...document.querySelectorAll('#tree-root .tree-node .label')].map(function(l){ return l.textContent + '@' + Math.round(l.getBoundingClientRect().x) + ',' + Math.round(l.getBoundingClientRect().y); }).slice(0, 25);" +
          'window.__showView("tests");' +
          'await new Promise(r => setTimeout(r, 200));' +
          'await window.__openFolder(' + JSON.stringify(TREE_FOLDER) + ');' +
          'await new Promise(r => setTimeout(r, 400));' +
          'out.viewAfterOpen = window.__sidebarView();' +
          "out.explorerActive = (function(){ var v = document.getElementById('view-explorer'); return v ? v.classList.contains('active') : false; })();" +
          "document.getElementById('btn-sidebar').click();" +
          'await new Promise(r => setTimeout(r, 200));' +
          "out.hiddenBefore = document.body.classList.contains('sidebar-hidden');" +
          'await window.__openFolder(' + JSON.stringify(TREE_FOLDER) + ');' +
          'await new Promise(r => setTimeout(r, 400));' +
          "out.visibleAfter = !document.body.classList.contains('sidebar-hidden');" +
          'out.viewAfterOpen2 = window.__sidebarView();' +
          '}' +
          '} catch (err) { out.error = String(err); }' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        fs.writeFileSync(TREE_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('TREE_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (TESTS_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('TESTS_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        const sumFile = argValue('tests-sum-file');
        const tleFile = argValue('tests-tle-file');
        const reFile = argValue('tests-re-file');
        const vecFile = argValue('tests-vec-file');
        const stackFile = argValue('tests-stack-file');
        const vecopFile = argValue('tests-vecop-file');
        const throwFile = argValue('tests-throw-file');
        const assertFile = argValue('tests-assert-file');
        const stratFile = argValue('tests-strat-file');
        const script =
          '(async () => {' +
          'const out = {};' +
          'try {' +
          // 会话内启用“越界断言”编译选项，保证 operator[] 越界断言在 -O2 下仍触发；结束前恢复
          'var cset = await window.editorAPI.getCompileSettings();' +
          "cset.settings.sanitize = 'glibcxx';" +
          'await window.editorAPI.setCompileSettings(cset.settings);' +
          `await window.__openPath(${JSON.stringify(sumFile)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'c1', input: '1 2\\n', expected: '3\\n' }, { name: 'c2', input: '5 7\\n', expected: '12\\n' }, { name: 'c3', input: '100 200\\n', expected: '999\\n' }]);" +
          'window.__testsTimeLimit(2000);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 4500));' +
          'out.statuses = window.__testStatuses();' +
          'out.times = window.__testTimes();' +
          'out.summary = window.__testSummaryText();' +
          'out.sidebarView = window.__sidebarView();' +
          "out.testsViewActive = document.getElementById('view-tests').classList.contains('active');" +
          "out.abTestsActive = document.getElementById('ab-tests').classList.contains('active');" +
          "out.waExpanded = (function(){ var r = document.querySelector('.test-case.WA'); return r ? r.classList.contains('open') : false; })();" +
          "out.acCollapsed = (function(){ var r = document.querySelector('.test-case.AC'); return r ? !r.classList.contains('open') : false; })();" +
          "out.problemsTabExists = !!document.querySelector('.op-tab[data-panel=\"problems\"]');" +
          "out.sidebarProblemsGone = !document.getElementById('view-problems');" +
          `await window.__openPath(${JSON.stringify(tleFile)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'loop', input: '', expected: '' }]);" +
          'window.__testsTimeLimit(400);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 3000));' +
          'out.tleStatuses = window.__testStatuses();' +
          'out.tleTimes = window.__testTimes();' +
          "out.tleExpanded = (function(){ var r = document.querySelector('.test-case.TLE'); return r ? r.classList.contains('open') : false; })();" +
          `await window.__openPath(${JSON.stringify(reFile)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'crash', input: '', expected: '' }]);" +
          'window.__testsTimeLimit(2000);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 4000));' +
          'out.reStatuses = window.__testStatuses();' +
          'out.reTimes = window.__testTimes();' +
          "out.reExpanded = (function(){ var r = document.querySelector('.test-case.RE'); return r ? r.classList.contains('open') : false; })();" +
          "out.reSummary = window.__testSummaryText();" +
          "out.reDetail = window.__testCasesDetail();" +
          `await window.__openPath(${JSON.stringify(vecFile)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'vec', input: '', expected: '' }]);" +
          'window.__testsTimeLimit(2000);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 4000));' +
          "out.vecDetail = window.__testCasesDetail();" +
          `await window.__openPath(${JSON.stringify(stackFile)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'stack', input: '', expected: '' }]);" +
          'window.__testsTimeLimit(2000);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 4000));' +
          "out.stackDetail = window.__testCasesDetail();" +
          `await window.__openPath(${JSON.stringify(vecopFile)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'vecop', input: '', expected: '' }]);" +
          'window.__testsTimeLimit(2000);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 4000));' +
          "out.vecopDetail = window.__testCasesDetail();" +
          `await window.__openPath(${JSON.stringify(throwFile)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'throw', input: '', expected: '' }]);" +
          'window.__testsTimeLimit(2000);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 4000));' +
          "out.throwDetail = window.__testCasesDetail();" +
          `await window.__openPath(${JSON.stringify(assertFile)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'assert', input: '', expected: '' }]);" +
          'window.__testsTimeLimit(2000);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 4000));' +
          "out.assertDetail = window.__testCasesDetail();" +
          `await window.__openPath(${JSON.stringify(stratFile)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'strat', input: '', expected: '' }]);" +
          'window.__testsTimeLimit(2000);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 4000));' +
          "out.stratDetail = window.__testCasesDetail();" +
          '} catch (err) { out.error = String(err); }' +
          "cset.settings.sanitize = 'none';" +
          'await window.editorAPI.setCompileSettings(cset.settings);' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        fs.writeFileSync(TESTS_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('TESTS_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (FLAGS_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('FLAGS_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        const script =
          '(async () => {' +
          'const out = {};' +
          'try {' +
          'const info = await window.editorAPI.getCompileSettings();' +
          'const s = info.settings;' +
          'out.sanitizerAvailable = info.sanitizerAvailable;' +
          'out.defaults = { opt: s.opt, std: s.std, warnings: s.warnings, debug: s.debug, sanitize: s.sanitize, extra: s.extra };' +
          "s.opt = 'O3'; s.std = 'c++20'; s.warnings = 'strict'; s.debug = false; s.sanitize = 'glibcxx'; s.extra = '-DLOCAL';" +
          'await window.editorAPI.setCompileSettings(s);' +
          `const c = await window.editorAPI.compile(${JSON.stringify(FLAGS_TEST_FILE)});` +
          'out.compileOk = c.ok;' +
          'out.command = c.command || [];' +
          'const j = out.command.join(" ");' +
          'out.hasO3 = j.includes("-O3");' +
          'out.hasCpp20 = j.includes("-std=c++20");' +
          'out.hasWerror = j.includes("-Werror");' +
          'out.hasGlibcxx = j.includes("-D_GLIBCXX_ASSERTIONS");' +
          'out.hasLocal = j.includes("-DLOCAL");' +
          'out.noG = !j.includes(" -g ");' +
          "s.opt = 'O2'; s.std = 'c++17'; s.warnings = 'default'; s.debug = true; s.sanitize = 'none'; s.extra = '';" +
          'await window.editorAPI.setCompileSettings(s);' +
          'window.__openCompileModal();' +
          'await new Promise(r => setTimeout(r, 300));' +
          "out.modalSelects = document.querySelectorAll('.cs-select').length;" +
          "out.modalSanitizeOptions = (function(){ var sel = document.querySelector('.cs-select'); return false; })();" +
          "out.modalNote = (function(){ var n = document.querySelector('.cs-note'); return n ? n.textContent.slice(0, 50) : ''; })();" +
          "var ov = document.querySelector('.modal-overlay'); if (ov) ov.remove();" +
          "document.getElementById('btn-more').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));" +
          'await new Promise(r => setTimeout(r, 200));' +
          "out.moreMenuVisible = !document.getElementById('more-dropdown').classList.contains('hidden');" +
          "document.getElementById('mm-compile').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));" +
          'await new Promise(r => setTimeout(r, 200));' +
          "out.settingsFromMoreMenu = !!document.querySelector('.modal-dialog.wide');" +
          "var ov2 = document.querySelector('.modal-overlay'); if (ov2) ov2.remove();" +
          "document.getElementById('sb-flags').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));" +
          'await new Promise(r => setTimeout(r, 200));' +
          "out.settingsFromBadge = !!document.querySelector('.modal-dialog.wide');" +
          "var ov3 = document.querySelector('.modal-overlay'); if (ov3) ov3.remove();" +
          '} catch (err) { out.error = String(err); }' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        fs.writeFileSync(FLAGS_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('FLAGS_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (COMPANION_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          log('COMPANION_TEST_NOT_READY');
          console.log('COMPANION_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        log('COMPANION_TEST_READY');
        console.log('COMPANION_TEST_READY');
        // 等待外部 POST：main 收到后转发给 renderer，renderer 导入并 ack，随后退出
      });
      return;
    }
    if (COMPANION_UI_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('COMPANION_UI_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        const uiTestFile = argValue('companion-ui-file');
        const uiWs = argValue('companion-ui-ws');
        const script =
          '(async () => {' +
          'const out = {};' +
          'try {' +
          `window.__cfSetWorkspace(${JSON.stringify(uiWs)});` +
          "const pA = { name: 'A. X', url: 'https://codeforces.com/contest/9998/problem/A', timeLimit: 1000, memoryLimit: 64, tests: [{ input: '8\\n', output: 'YES\\n' }] };" +
          "const pB = { name: 'B. Y', url: 'https://codeforces.com/contest/9998/problem/B', timeLimit: 2000, memoryLimit: 256, tests: [{ input: '1\\n', output: '2\\n' }] };" +
          "const pC = { name: 'C. Z', url: 'https://codeforces.com/contest/9998/problem/C', timeLimit: 3000, memoryLimit: 256, tests: [{ input: '3\\n', output: '4\\n' }] };" +
          "const pD = { name: 'D. W', url: 'https://codeforces.com/problemset/problem/9998/D', timeLimit: 1000, memoryLimit: 256, tests: [{ input: '5\\n', output: '6\\n' }] };" +
          `await window.__openPath(${JSON.stringify(uiTestFile)});` +
          'await window.__companionImport(pA);' +
          'out.tabsAfterA = window.__tabNames();' +
          'await window.__companionImport(pB);' +
          'out.tabsAfterB = window.__tabNames();' +
          'await window.__companionImport(pC);' +
          'out.tabsAfterC = window.__tabNames();' +
          'await window.__companionImport(pD);' +
          'out.tabsAfterD = window.__tabNames();' +
          '} catch (err) { out.error = String(err); }' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        fs.writeFileSync(COMPANION_UI_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('COMPANION_UI_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (CF_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('CF_TEST_NOT_READY');
          app.exit(2);
          return;
         }
         const cfFile = argValue('cf-test-file');
         const cfWorkspace = cfFile ? path.dirname(cfFile) : app.getPath('temp');
         const cfTestCookie = argValue('cf-test-cookie') || 'dummy123';
         const cfTestLoginOnly = process.argv.includes('--cf-test-login-only');
         const cfTestUseSettings = process.argv.includes('--cf-test-use-settings');
         const cfTestPreflightOnly = process.argv.includes('--cf-test-preflight-only');
         const script =
           '(async () => {' +
           'const out = {};' +
           'try {' +
           `window.__cfSetWorkspace(${JSON.stringify(cfWorkspace)});` +
          'window.__openCfSettingsModal();' +
          'await new Promise(r => setTimeout(r, 300));' +
          "out.modalHasJsessionid = !!document.querySelector('.tc-form-input');" +
          "var ov = document.querySelector('.modal-overlay'); if (ov) ov.remove();" +
           (cfTestUseSettings ? '' :
             `await window.editorAPI.cfSaveSettings({ jsessionid: ${JSON.stringify(cfTestCookie)} });`) +
           'const s = await window.editorAPI.cfGetSettings();' +
           (cfTestUseSettings
             ? 'out.hasSavedJsessionid = !!s.jsessionid;'
             : 'out.savedJsessionid = s.jsessionid;') +
          'const login = await window.editorAPI.cfTestLogin();' +
          'out.loginOk = login.ok;' +
          'out.loginError = login.error || "";' +
           (cfTestLoginOnly ? '' :
             'const sub = await window.editorAPI.cfSubmit({ contestId: "2230", index: "A", code: "int main(){}", stdHint: "c++17", dryRun: ' + (cfTestPreflightOnly ? 'true' : 'false') + ' });' +
             'out.submitOk = sub.ok;' +
             'out.submitError = sub.error || "";' +
             'out.submitDryRun = !!sub.dryRun;' +
             'out.submitLanguage = sub.language || "";' +
             'out.submitHandleMatchesLogin = !!sub.handle && sub.handle === login.handle;') +
          `await window.__openPath(${JSON.stringify(cfFile)});` +
          'await new Promise(r => setTimeout(r, 500));' +
          'out.resolveFromFileName = window.__cfResolve();' +
          "const pA = { name: 'A', url: 'https://codeforces.com/contest/2230/problem/B', tests: [{ input: '1\\n', output: '2\\n' }] };" +
          'await window.__companionImport(pA);' +
           'out.resolveFromProblemInfo = window.__cfResolve();' +
           'const judge = window.__cfShowJudge({ contestId: "2230", index: "B" });' +
           'judge.update({ kind: "ok", text: "Accepted", detailText: "提交 #123 · 61 ms · 256 KB", targetUrl: "https://codeforces.com/contest/2230/my" });' +
           'out.judgeStatus = document.querySelector(".cf-judge-status").textContent.trim();' +
           'out.judgeDetail = document.querySelector(".cf-judge-detail").textContent.trim();' +
           'out.judgeViewEnabled = !document.querySelector(".cf-judge-dialog .modal-btns button").disabled;' +
           'out.testingDetail = window.__cfResultDetail({ submissionId: 123, verdict: "TESTING", passedTestCount: 4, timeUsedMs: 15, memoryUsedKB: 128 });' +
           '} catch (err) { out.error = String(err); }' +
           'return out;' +
           '})()';
         const result = await win.webContents.executeJavaScript(script);
         if (CF_TEST_SHOT) {
           await new Promise((resolve) => setTimeout(resolve, 250));
           const image = await win.webContents.capturePage();
           fs.writeFileSync(CF_TEST_SHOT, image.toPNG());
         }
         fs.writeFileSync(CF_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('CF_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (BIND_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('BIND_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        const ws = argValue('bind-ws');
        const script =
          '(async () => {' +
          'const out = {};' +
          'try {' +
          `window.__cfSetWorkspace(${JSON.stringify(ws)});` +
          "const pA = { name: 'A. X', url: 'https://codeforces.com/contest/9999/problem/A', timeLimit: 1000, tests: [{ input: '8\\n', output: 'YES\\n' }] };" +
          "const pA2 = { name: 'A. X', url: 'https://codeforces.com/contest/2230/problem/A', timeLimit: 1000, tests: [{ input: '8\\n', output: 'YES\\n' }, { input: '5\\n', output: 'NO\\n' }] };" +
          "const pB = { name: 'B. Y', url: 'https://codeforces.com/contest/2230/problem/B', timeLimit: 2000, tests: [{ input: '1\\n', output: '2\\n' }] };" +
          'await window.__companionImport(pA);' +
          'out.tabsAfterA = window.__tabNames();' +
          'out.bindingA = window.__cfBinding(pA.url);' +
          'out.casesAfterA = window.__testCaseNames();' +
          'await window.__companionImport(pA2);' +
          'out.tabsAfterReimport = window.__tabNames();' +
          'out.casesAfterReimport = window.__testCaseNames();' +
          'await window.__companionImport(pB);' +
          'out.tabsAfterB = window.__tabNames();' +
          'out.bindingB = window.__cfBinding(pB.url);' +
          "const pL = { name: 'P1001 A+B Problem', url: 'https://www.luogu.com.cn/problem/P1001', timeLimit: 1000, memoryLimit: 128, tests: [{ input: '1 2\\n', output: '3\\n' }] };" +
          "const pP = { name: '1000 A+B Problem', url: 'http://poj.org/problem?id=1000', timeLimit: 1000, memoryLimit: 64, tests: [{ input: '1 2\\n', output: '3\\n' }] };" +
          "const pH = { name: '1000 A+B Problem', url: 'https://acm.hdu.edu.cn/showproblem.php?pid=1000', timeLimit: 1000, memoryLimit: 64, tests: [{ input: '1 2\\n', output: '3\\n' }] };" +
          'await window.__companionImport(pL);' +
          'out.tabsAfterLuogu = window.__tabNames();' +
          'out.bindingLuogu = window.__cfBinding(pL.url);' +
          'out.luoguFileExists = !(await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\luogu\\\\P1001\\\\P1001.cpp")).error;' +
          'await window.__companionImport(pP);' +
          'out.tabsAfterPoj = window.__tabNames();' +
          'out.pojFileExists = !(await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\poj\\\\1000\\\\1000.cpp")).error;' +
          'await window.__companionImport(pH);' +
          'out.tabsAfterHdu = window.__tabNames();' +
          'out.hduFileExists = !(await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\hdu\\\\1000\\\\1000.cpp")).error;' +
          "const pN1 = { name: 'NC 50908 拼三角', url: 'https://ac.nowcoder.com/acm/problem/50908', timeLimit: 1000, memoryLimit: 256, tests: [{ input: '1\\n', output: '2\\n' }] };" +
          "const pN2 = { name: 'NC 比赛 A', url: 'https://ac.nowcoder.com/acm/contest/59988/A', timeLimit: 1000, memoryLimit: 256, tests: [{ input: '1\\n', output: '2\\n' }] };" +
          'await window.__companionImport(pN1);' +
          'out.tabsAfterNowcoderProblem = window.__tabNames();' +
          'out.nowcoderProblemFile = !(await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\nowcoder\\\\50908\\\\50908.cpp")).error;' +
          'await window.__companionImport(pN2);' +
          'out.tabsAfterNowcoderContest = window.__tabNames();' +
          'out.nowcoderContestFile = !(await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\nowcoder\\\\contest59988\\\\A.cpp")).error;' +
          "const pAC = { name: 'A - Welcome to AtCoder', url: 'https://atcoder.jp/contests/abc123/tasks/abc123_a', timeLimit: 2000, memoryLimit: 1024, tests: [{ input: '1\\n', output: '2\\n' }] };" +
          "const pQ1 = { name: 'QOJ 1000', url: 'https://qoj.ac/problem/1000', timeLimit: 1000, memoryLimit: 256, tests: [{ input: '1 2\\n', output: '3\\n' }] };" +
          "const pQ2 = { name: 'QOJ 17343', url: 'https://qoj.ac/contest/3729/problem/17343', timeLimit: 1000, memoryLimit: 256, tests: [{ input: '1\\n', output: '2\\n' }] };" +
          "const pHN = { name: 'HDU 1004', url: 'https://acm.hdu.edu.cn/contest/problem?cid=1198&pid=1004', timeLimit: 1000, memoryLimit: 512, tests: [{ input: '5\\n', output: '6\\n' }] };" +
          'await window.__companionImport(pAC);' +
          'out.tabsAfterAtcoder = window.__tabNames();' +
          'out.atcoderFile = !(await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\atcoder\\\\abc123\\\\abc123_a.cpp")).error;' +
          'await window.__companionImport(pQ1);' +
          'out.tabsAfterQojProblem = window.__tabNames();' +
          'out.qojProblemFile = !(await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\qoj\\\\1000\\\\1000.cpp")).error;' +
          'await window.__companionImport(pQ2);' +
          'out.tabsAfterQojContest = window.__tabNames();' +
          'out.qojContestFile = !(await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\qoj\\\\contest3729\\\\17343.cpp")).error;' +
          'await window.__companionImport(pHN);' +
          'out.tabsAfterHduNew = window.__tabNames();' +
          'out.hduNewFile = !(await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\hdu\\\\1198\\\\1004\\\\1004.cpp")).error;' +
          'const tabsBeforeReAtcoder = window.__tabNames().length;' +
          'await window.__companionImport(pAC);' +
          'out.tabsAfterReAtcoder = window.__tabNames();' +
          'out.tabsBeforeReNowcoder = window.__tabNames().length;' +
          'await window.__companionImport(pN1);' +
          'out.tabsAfterReNowcoder = window.__tabNames();' +
          'out.tabsBeforeReLuogu = window.__tabNames().length;' +
          'await window.__companionImport(pL);' +
          'out.tabsAfterReLuogu = window.__tabNames();' +
          'window.__forceCloseTabs();' +
          'await window.__openBinding(pA.url);' +
          'await new Promise(r => setTimeout(r, 600));' +
          'out.tabsAfterReopen = window.__tabNames();' +
          'out.casesAfterReopen = window.__testCaseNames();' +
          'window.__forceCloseTabs();' +
          'await window.__companionImport(pA);' +
          'out.tabsAfterReimportInNewSession = window.__tabNames();' +
          'out.casesAfterReimportInNewSession = window.__testCaseNames();' +
          'window.__forceCloseTabs();' +
          'await window.__openBinding(pL.url);' +
          'await new Promise(r => setTimeout(r, 600));' +
          'out.tabsAfterLuoguReopen = window.__tabNames();' +
          'out.casesAfterLuoguReopen = window.__testCaseNames();' +
          '} catch (err) { out.error = String(err); }' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        fs.writeFileSync(BIND_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('BIND_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (TREEOPS_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('TREEOPS_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        const ws = argValue('treeops-ws');
        const script =
          '(async () => {' +
          'const out = {};' +
          'const sleep = (ms) => new Promise(r => setTimeout(r, ms));' +
          'try {' +
          `window.__cfSetWorkspace(${JSON.stringify(ws)});` +
          "const pA = { name: 'A. X', url: 'https://codeforces.com/contest/2230/problem/A', tests: [{ input: '8\\n', output: 'YES\\n' }] };" +
          'await window.__companionImport(pA);' +
          'out.folderRootAfterImport = window.__folderRoot();' +
          'out.tabsAfterImport = window.__tabNames();' +
          'const np = window.__tree.newFileAt(' + JSON.stringify(ws) + ');' +
          'await sleep(300);' +
          "const inp = document.querySelector('.modal-dialog input');" +
          "if (inp) inp.value = 'solve.cpp';" +
          "document.querySelector('.modal-btns button.primary').click();" +
          'await np;' +
          'await sleep(600);' +
          'out.tabsAfterNewFile = window.__tabNames();' +
          'const st = await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\solve.cpp");' +
          'out.solveExists = !st.error;' +
          'const nf = window.__tree.newFolderAt(' + JSON.stringify(ws) + ');' +
          'await sleep(300);' +
          "const inp2 = document.querySelector('.modal-dialog input');" +
          "if (inp2) inp2.value = 'data';" +
          "document.querySelector('.modal-btns button.primary').click();" +
          'await nf;' +
          'await sleep(500);' +
          'const st2 = await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\data");' +
          'out.dataDirExists = !st2.error && !!st2.isDir;' +
          'const rn = window.__tree.renameNode({ path: ' + JSON.stringify(ws) + ' + "\\\\solve.cpp", name: "solve.cpp", isDir: false });' +
          'await sleep(300);' +
          "const inp3 = document.querySelector('.modal-dialog input');" +
          "if (inp3) inp3.value = 'renamed.cpp';" +
          "document.querySelector('.modal-btns button.primary').click();" +
          'await rn;' +
          'await sleep(600);' +
          'out.tabsAfterRename = window.__tabNames();' +
          'const st3 = await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\renamed.cpp");' +
          'out.renamedExists = !st3.error;' +
          'const st4 = await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\solve.cpp");' +
          'out.oldGone = !!st4.error;' +
          'const del = window.__tree.deleteNode({ path: ' + JSON.stringify(ws) + ' + "\\\\renamed.cpp", name: "renamed.cpp", isDir: false });' +
          'await sleep(300);' +
          "const delBtn = [...document.querySelectorAll('.modal-btns button')].find(b => b.textContent === '删除');" +
          'if (delBtn) delBtn.click();' +
          'await del;' +
          'await sleep(600);' +
          'const st5 = await window.editorAPI.stat(' + JSON.stringify(ws) + ' + "\\\\renamed.cpp");' +
          'out.deleted = !!st5.error;' +
          'out.tabsAfterDelete = window.__tabNames();' +
          '} catch (err) { out.error = String(err); }' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        fs.writeFileSync(TREEOPS_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('TREEOPS_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (LINT_DOM_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('LINT_DOM_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        const sample = argValue('lint-dom-file');
        const script =
          '(async () => {' +
          'const out = {};' +
          `await window.__openPath(${JSON.stringify(sample)});` +
          'await new Promise(r => setTimeout(r, 3500));' +
          "const cdr = [...document.querySelectorAll('.cdr')];" +
          'out.cdrCount = cdr.length;' +
          'out.cdrInfo = cdr.slice(0, 6).map(function(el){' +
          'const cs = getComputedStyle(el);' +
          'return {' +
          "cls: el.className," +
          "h: cs.height," +
          "bg: cs.backgroundImage.slice(0, 140)," +
          "repeat: cs.backgroundRepeat," +
          "size: cs.backgroundSize," +
          "pos: cs.backgroundPosition," +
          "borderB: cs.borderBottomWidth + ' ' + cs.borderBottomStyle + ' ' + cs.borderBottomColor," +
          "deco: cs.textDecorationLine," +
          "shadow: cs.boxShadow," +
          "w: cs.width" +
          '};' +
          '});' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        fs.writeFileSync(LINT_DOM_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('LINT_DOM_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (STDERR_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('STDERR_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        const file = argValue('stderr-file');
        const script =
          '(async () => {' +
          'const out = {};' +
          `await window.__openPath(${JSON.stringify(file)});` +
          'await new Promise(r => setTimeout(r, 600));' +
          "window.__setTestCases([{ name: 'c1', input: '1 2\\n', expected: '3\\n' }, { name: 'c2', input: '5 7\\n', expected: '12\\n' }]);" +
          'window.__testsTimeLimit(2000);' +
          'await window.__runTests();' +
          'await new Promise(r => setTimeout(r, 5000));' +
          'out.details = window.__testCasesDetail();' +
          "out.stderrBlocks = document.querySelectorAll('.test-case .tc-block.stderr').length;" +
          "out.stderrBlockText = (function(){ var b = document.querySelector('.test-case .tc-block.stderr pre'); return b ? b.textContent.trim().slice(0, 40) : ''; })();" +
          "out.waNoteVisible = (function(){ var n = document.querySelector('.test-case.WA .tc-diff'); return n ? n.textContent : ''; })();" +
          'window.__editTestCase(1);' +
          'await new Promise(r => setTimeout(r, 300));' +
          "var ta = document.querySelectorAll('.tc-form-textarea');" +
          "if (ta[0]) ta[0].value = '9 9';" +
          "if (ta[1]) ta[1].value = '18';" +
          "var okBtn = document.querySelector('.modal-btns button.primary'); if (okBtn) okBtn.click();" +
          'await new Promise(r => setTimeout(r, 400));' +
          'out.afterEdit = window.__testCaseAt(1);' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        fs.writeFileSync(STDERR_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('STDERR_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    if (UNTITLED_TEST_PATH) {
      registerIpc();
      const server = await createStaticServer();
      const win = createWindow(server);
      win.webContents.once('did-finish-load', async () => {
        const ready = await waitForAppReady(win);
        if (!ready) {
          console.log('UNTITLED_TEST_NOT_READY');
          app.exit(2);
          return;
        }
        const realFile = argValue('untitled-real');
        const script =
          '(async () => {' +
          'const out = {};' +
          'const sleep = (ms) => new Promise(r => setTimeout(r, ms));' +
          'out.keysAfterLoad = window.__testsByFileKeys();' +
          `await window.__openPath(${JSON.stringify(realFile)});` +
          'await sleep(400);' +
          'out.casesRealFile = window.__testCaseNames();' +
          'window.__newFile();' +
          'await sleep(400);' +
          'out.casesNewFile = window.__testCaseNames();' +
          "window.__setTestCases([{ name: '样例 1', input: '1', expected: '2' }]);" +
          'await sleep(400);' +
          'out.casesUntitledAfterImport = window.__testCaseNames();' +
          `await window.__openPath(${JSON.stringify(realFile)});` +
          'await sleep(400);' +
          'out.casesRealFile2 = window.__testCaseNames();' +
          'const untitledKey = window.__tabKeys().find(k => k.startsWith("untitled-"));' +
          'window.__activateTab(untitledKey);' +
          'await sleep(400);' +
          'out.casesUntitledRetained = window.__testCaseNames();' +
          'out.keysFinal = window.__testsByFileKeys();' +
          'return out;' +
          '})()';
        const result = await win.webContents.executeJavaScript(script);
        fs.writeFileSync(UNTITLED_TEST_PATH, JSON.stringify(result, null, 2), 'utf8');
        console.log('UNTITLED_TEST_DONE');
        app.exit(0);
      });
      return;
    }
    log('no-test-branch');
    runMode = readSettings().runMode === 'console' ? 'console' : 'panel';
    registerIpc();
    const server = await createStaticServer();
    createWindow(server);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(server);
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  terminals.dispose();
  cleanupActiveLint();
  if (languageManager) languageManager.stop(false);
});

process.on('exit', () => {
  cleanupActiveLint();
  // app.exit() 会跳过 Electron 的 before-quit；测试/截图模式也要清空内部文档清单。
  if (languageManager) languageManager.stop(false);
});
