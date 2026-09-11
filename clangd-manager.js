'use strict';

const { EventEmitter } = require('events');
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');

const REQUEST_TIMEOUTS = {
  'textDocument/completion': 2500,
  'textDocument/signatureHelp': 2500,
  'textDocument/hover': 3500,
  'textDocument/definition': 5000,
  'textDocument/references': 7000,
  'textDocument/prepareRename': 5000,
  'textDocument/rename': 10000
};
const COMPILER_INFO_CACHE = new Map();

function normalizeExecutablePath(value) {
  return String(value || '').trim().replace(/^"(.*)"$/, '$1');
}

function executableVersion(executable) {
  if (!executable || !fs.existsSync(executable)) return '';
  try {
    const result = childProcess.spawnSync(executable, ['--version'], {
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true
    });
    if (result.status !== 0) return '';
    const text = String(result.stdout || result.stderr || '');
    const match = text.match(/clangd version\s+([^\s]+)/i);
    return match ? match[1] : text.split(/\r?\n/)[0].trim();
  } catch {
    return '';
  }
}

function detectClangd(projectRoot, configuredPath) {
  const configured = normalizeExecutablePath(configuredPath);
  const candidates = [
    configured,
    path.join(projectRoot, 'tools', 'clangd', 'bin', 'clangd.exe'),
    path.join(projectRoot, 'tools', 'clangd', 'clangd.exe'),
    'C:\\Program Files\\LLVM\\bin\\clangd.exe',
    'C:\\Program Files (x86)\\LLVM\\bin\\clangd.exe',
    'D:\\LLVM\\bin\\clangd.exe',
    'D:\\Softwares\\LLVM\\bin\\clangd.exe'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return path.resolve(candidate);
  }
  try {
    const result = childProcess.spawnSync('where.exe', ['clangd.exe'], {
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true
    });
    if (result.status === 0 && result.stdout) {
      const first = result.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
      if (first && fs.existsSync(first)) return path.resolve(first);
    }
  } catch {
    /* 未安装时正常降级。 */
  }
  return null;
}

function splitCommandLine(value) {
  const source = String(value || '').trim();
  if (!source) return [];
  const result = [];
  let current = '';
  let quote = null;
  let escaped = false;
  for (const char of source) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote === '"') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        result.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (escaped) current += '\\';
  if (current) result.push(current);
  return result;
}

function compilerSystemInfo(compiler) {
  const key = normalizeExecutablePath(compiler).toLowerCase();
  if (COMPILER_INFO_CACHE.has(key)) return COMPILER_INFO_CACHE.get(key);
  const info = { target: '', includePaths: [] };
  try {
    const targetResult = childProcess.spawnSync(compiler, ['-dumpmachine'], {
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true
    });
    if (targetResult.status === 0) info.target = String(targetResult.stdout || '').trim();
  } catch {
    /* target 不是必需项，clangd 仍可使用通用模式。 */
  }
  try {
    const includeResult = childProcess.spawnSync(compiler, ['-E', '-x', 'c++', '-v', '-'], {
      input: '',
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true
    });
    const output = String(includeResult.stderr || '') + '\n' + String(includeResult.stdout || '');
    const start = output.search(/#include <\.\.\.> search starts here:\s*/i);
    if (start >= 0) {
      const rest = output.slice(start).replace(/^.*?#include <\.\.\.> search starts here:\s*/is, '');
      const end = rest.search(/\r?\nEnd of search list\./i);
      const block = end >= 0 ? rest.slice(0, end) : rest;
      for (const line of block.split(/\r?\n/)) {
        const value = line.trim().replace(/\s+\(framework directory\)$/, '');
        if (!value || /^ignoring /i.test(value)) continue;
        const resolved = path.resolve(value);
        if (fs.existsSync(resolved) && !info.includePaths.includes(resolved)) {
          info.includePaths.push(resolved);
        }
      }
    }
  } catch {
    /* query-driver 仍可补充标准库路径。 */
  }
  COMPILER_INFO_CACHE.set(key, info);
  return info;
}

function languageFlags(settings, compiler) {
  const compile = settings || {};
  const flags = [
    '-x',
    'c++',
    '-std=' + (compile.std || 'c++17'),
    // MinGW GCC 默认接受竞赛代码中常见的 VLA；避免 clangd 为同一处产生一警告两备注。
    '-Wno-vla-cxx-extension'
  ];
  if (compiler) {
    const systemInfo = compilerSystemInfo(compiler);
    if (systemInfo.target) flags.push('--target=' + systemInfo.target);
    for (const includePath of systemInfo.includePaths) {
      flags.push('-isystem', includePath);
    }
  }
  if (compile.sanitize === 'glibcxx') flags.push('-D_GLIBCXX_ASSERTIONS');
  for (const flag of splitCommandLine(compile.extra)) {
    if (!flag || flag === '-c' || flag === '-fsyntax-only') continue;
    if (flag === '-o' || flag.startsWith('-o')) continue;
    flags.push(flag);
  }
  return flags;
}

class ClangdManager extends EventEmitter {
  constructor(options) {
    super();
    this.projectRoot = options.projectRoot;
    this.storageDir = options.storageDir;
    this.getCompiler = options.getCompiler;
    this.getCompileSettings = options.getCompileSettings;
    this.getLanguageSettings = options.getLanguageSettings;
    this.process = null;
    this.stdoutBuffer = Buffer.alloc(0);
    this.pending = new Map();
    this.documents = new Map();
    this.nextId = 1;
    this.startPromise = null;
    this.ready = false;
    this.intentionalStop = false;
    this.restartTimer = null;
    this.restartHistory = [];
    this.status = {
      state: 'idle',
      message: '等待打开 C++ 文件',
      path: null,
      version: ''
    };
  }

  currentStatus() {
    const settings = this.getLanguageSettings();
    const executable = detectClangd(this.projectRoot, settings.clangdPath);
    if (!settings.enabled) {
      return { state: 'disabled', message: '语义补全已关闭', path: executable, version: executableVersion(executable) };
    }
    if (!this.process && !executable) {
      return { state: 'unavailable', message: '未找到 clangd，正在使用内置补全', path: null, version: '' };
    }
    return { ...this.status, path: this.status.path || executable };
  }

  _setStatus(state, message, extra) {
    this.status = {
      state,
      message,
      path: extra && extra.path !== undefined ? extra.path : this.status.path,
      version: extra && extra.version !== undefined ? extra.version : this.status.version
    };
    this.emit('status', this.currentStatus());
  }

  _writeCompilationDatabase(compiler, compileSettings) {
    const databaseDir = path.join(this.storageDir, 'compile-db');
    fs.mkdirSync(databaseDir, { recursive: true });
    const entries = [];
    let flags = null;
    for (const document of this.documents.values()) {
      if (!compiler) continue;
      let file;
      try {
        file = fileURLToPath(document.uri);
      } catch {
        continue;
      }
      if (!flags) flags = languageFlags(compileSettings, compiler);
      entries.push({
        directory: path.dirname(file),
        file,
        arguments: [compiler, ...flags, file]
      });
    }
    const databasePath = path.join(databaseDir, 'compile_commands.json');
    fs.writeFileSync(databasePath, JSON.stringify(entries, null, 2), 'utf8');
    return databaseDir;
  }

  async ensureStarted() {
    const languageSettings = this.getLanguageSettings();
    if (!languageSettings.enabled) {
      this._setStatus('disabled', '语义补全已关闭');
      return false;
    }
    if (this.process && this.ready) return true;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this._start().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async _start() {
    const languageSettings = this.getLanguageSettings();
    const executable = detectClangd(this.projectRoot, languageSettings.clangdPath);
    if (!executable) {
      this._setStatus('unavailable', '未找到 clangd，正在使用内置补全', { path: null, version: '' });
      return false;
    }
    const compiler = this.getCompiler();
    if (!compiler || !fs.existsSync(compiler)) {
      this._setStatus('unavailable', '未找到 g++，clangd 无法匹配编译环境', {
        path: executable,
        version: executableVersion(executable)
      });
      return false;
    }

    const version = executableVersion(executable);
    const databaseDir = this._writeCompilationDatabase(compiler, this.getCompileSettings());
    const args = [
      '--enable-config',
      '--compile-commands-dir=' + databaseDir,
      '--clang-tidy=false',
      '--completion-style=detailed',
      '--header-insertion=never',
      '--function-arg-placeholders=true',
      '--limit-results=100',
      '--pch-storage=memory',
      '--log=error'
    ];
    this.intentionalStop = false;
    this.ready = false;
    this.stdoutBuffer = Buffer.alloc(0);
    this._setStatus('starting', '正在启动 clangd…', { path: executable, version });

    let proc;
    try {
      proc = childProcess.spawn(executable, args, {
        cwd: this.projectRoot,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (error) {
      this._setStatus('error', '无法启动 clangd：' + error.message, { path: executable, version });
      return false;
    }
    this.process = proc;
    proc.stdout.on('data', (data) => this._consumeStdout(data));
    proc.stderr.on('data', (data) => {
      const text = String(data || '').trim();
      if (text) this.emit('log', text);
    });
    proc.on('error', (error) => {
      if (this.process !== proc) return;
      this._rejectPending(new Error('clangd process error: ' + error.message));
      this._setStatus('error', 'clangd 进程错误：' + error.message, { path: executable, version });
    });
    proc.on('close', (code, signal) => {
      if (this.process !== proc) return;
      this.process = null;
      this.ready = false;
      this._rejectPending(new Error('clangd exited'));
      if (this.intentionalStop) {
        this._setStatus(this.documents.size ? 'starting' : 'idle', this.documents.size ? '正在重新启动 clangd…' : '等待打开 C++ 文件', {
          path: executable,
          version
        });
        return;
      }
      this._setStatus('error', 'clangd 意外退出' + (code != null ? '（代码 ' + code + '）' : signal ? '（' + signal + '）' : ''), {
        path: executable,
        version
      });
      this._scheduleRestart();
    });

    try {
      const rootUri = this.documents.size > 0
        ? Array.from(this.documents.values())[0].uri.replace(/\/[^/]*$/, '/')
        : null;
      await this._requestRaw('initialize', {
        processId: process.pid,
        clientInfo: { name: 'CppEditor', version: '1.2.0' },
        rootUri,
        capabilities: {
          workspace: {
            applyEdit: false,
            workspaceFolders: false
          },
          textDocument: {
            synchronization: { didSave: true, dynamicRegistration: false },
            completion: {
              completionItem: {
                snippetSupport: true,
                commitCharactersSupport: true,
                documentationFormat: ['markdown', 'plaintext'],
                deprecatedSupport: true,
                preselectSupport: true,
                insertReplaceSupport: true,
                resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] }
              },
              contextSupport: true
            },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            signatureHelp: {
              signatureInformation: {
                documentationFormat: ['markdown', 'plaintext'],
                parameterInformation: { labelOffsetSupport: true },
                activeParameterSupport: true
              },
              contextSupport: true
            },
            definition: { linkSupport: true },
            references: {},
            rename: { prepareSupport: true }
          }
        },
        initializationOptions: {
          fallbackFlags: languageFlags(this.getCompileSettings(), compiler)
        },
        workspaceFolders: null
      }, 12000);
      this._notify('initialized', {});
      this.ready = true;
      this.restartHistory = [];
      for (const document of this.documents.values()) this._sendDidOpen(document);
      this._setStatus('ready', 'clangd 语义补全已就绪', { path: executable, version });
      return true;
    } catch (error) {
      this._setStatus('error', 'clangd 初始化失败：' + error.message, { path: executable, version });
      await this.stop(true);
      return false;
    }
  }

  _scheduleRestart() {
    if (this.intentionalStop || this.restartTimer || this.documents.size === 0) return;
    const now = Date.now();
    this.restartHistory = this.restartHistory.filter((time) => now - time < 60000);
    if (this.restartHistory.length >= 4) {
      this._setStatus('error', 'clangd 连续崩溃，已暂停自动重启');
      return;
    }
    this.restartHistory.push(now);
    const delay = Math.min(4000, 500 * Math.pow(2, this.restartHistory.length - 1));
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.ensureStarted();
    }, delay);
  }

  _consumeStdout(chunk) {
    this.stdoutBuffer = Buffer.concat([this.stdoutBuffer, Buffer.from(chunk)]);
    while (this.stdoutBuffer.length > 0) {
      let headerEnd = this.stdoutBuffer.indexOf('\r\n\r\n');
      let separatorLength = 4;
      if (headerEnd < 0) {
        headerEnd = this.stdoutBuffer.indexOf('\n\n');
        separatorLength = 2;
      }
      if (headerEnd < 0) return;
      const header = this.stdoutBuffer.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.stdoutBuffer = this.stdoutBuffer.subarray(headerEnd + separatorLength);
        continue;
      }
      const length = Number(match[1]);
      const bodyStart = headerEnd + separatorLength;
      if (this.stdoutBuffer.length < bodyStart + length) return;
      const body = this.stdoutBuffer.subarray(bodyStart, bodyStart + length).toString('utf8');
      this.stdoutBuffer = this.stdoutBuffer.subarray(bodyStart + length);
      try {
        this._handleMessage(JSON.parse(body));
      } catch (error) {
        this.emit('log', '无法解析 clangd 消息：' + error.message);
      }
    }
  }

  _handleMessage(message) {
    if (message.method && Object.prototype.hasOwnProperty.call(message, 'id')) {
      let result = null;
      if (message.method === 'workspace/configuration') {
        const items = message.params && Array.isArray(message.params.items) ? message.params.items : [];
        result = items.map(() => null);
      } else if (message.method === 'workspace/applyEdit') {
        result = { applied: false, failureReason: 'CppEditor does not apply server edits automatically.' };
      }
      this._send({ jsonrpc: '2.0', id: message.id, result });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(message, 'id')) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        const error = new Error(message.error.message || 'clangd request failed');
        error.code = message.error.code;
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method === 'textDocument/publishDiagnostics') {
      this.emit('diagnostics', message.params || {});
      return;
    }
    if (message.method === 'window/logMessage' || message.method === 'window/showMessage') {
      const text = message.params && message.params.message;
      if (text) this.emit('log', text);
      return;
    }
  }

  _send(message) {
    if (!this.process || !this.process.stdin || !this.process.stdin.writable) {
      throw new Error('clangd is not running');
    }
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    this.process.stdin.write(Buffer.concat([
      Buffer.from('Content-Length: ' + body.length + '\r\n\r\n', 'ascii'),
      body
    ]));
  }

  _notify(method, params) {
    this._send({ jsonrpc: '2.0', method, params });
  }

  _requestRaw(method, params, timeoutMs) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        try {
          this._notify('$/cancelRequest', { id });
        } catch {
          /* 进程可能已经退出。 */
        }
        reject(new Error(method + ' timed out'));
      }, timeoutMs || REQUEST_TIMEOUTS[method] || 5000);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this._send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async request(method, params, timeoutMs) {
    const started = await this.ensureStarted();
    if (!started || !this.ready) throw new Error('clangd unavailable');
    return this._requestRaw(method, params, timeoutMs);
  }

  _rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  _sendDidOpen(document) {
    this._notify('textDocument/didOpen', {
      textDocument: {
        uri: document.uri,
        languageId: 'cpp',
        version: document.version,
        text: document.text
      }
    });
    document.sentVersion = document.version;
  }

  openDocument(input) {
    if (!input || !input.uri) return;
    const document = {
      uri: String(input.uri),
      version: Number(input.version) || 1,
      text: String(input.text || ''),
      sentVersion: 0
    };
    const previous = this.documents.get(document.uri);
    this.documents.set(document.uri, document);
    const compiler = this.getCompiler();
    if (compiler) this._writeCompilationDatabase(compiler, this.getCompileSettings());
    if (this.ready) {
      if (previous) this._notify('textDocument/didClose', { textDocument: { uri: document.uri } });
      this._notify('workspace/didChangeConfiguration', { settings: {} });
      this._sendDidOpen(document);
      this._setStatus('ready', 'clangd 语义补全已就绪');
    } else {
      this.ensureStarted();
    }
  }

  changeDocument(input) {
    if (!input || !input.uri) return;
    const uri = String(input.uri);
    let document = this.documents.get(uri);
    if (!document) {
      this.openDocument(input);
      return;
    }
    document.version = Math.max(document.version + 1, Number(input.version) || 1);
    document.text = String(input.text || '');
    if (this.ready && document.sentVersion !== document.version) {
      this._notify('textDocument/didChange', {
        textDocument: { uri, version: document.version },
        contentChanges: [{ text: document.text }]
      });
      document.sentVersion = document.version;
    }
  }

  saveDocument(input) {
    if (!input || !input.uri || !this.ready) return;
    const document = this.documents.get(String(input.uri));
    if (!document) return;
    const incomingVersion = Number(input.version) || 0;
    if (
      input.text !== undefined &&
      (String(input.text) !== document.text || incomingVersion > document.version)
    ) {
      this.changeDocument(input);
    }
    this._notify('textDocument/didSave', {
      textDocument: { uri: document.uri },
      text: document.text
    });
  }

  closeDocument(uriValue) {
    const uri = String(uriValue || '');
    if (!uri || !this.documents.has(uri)) return;
    this.documents.delete(uri);
    const compiler = this.getCompiler();
    if (compiler) this._writeCompilationDatabase(compiler, this.getCompileSettings());
    if (this.ready) {
      try {
        this._notify('textDocument/didClose', { textDocument: { uri } });
      } catch {
        /* 进程退出时无需继续关闭通知。 */
      }
    }
    if (this.documents.size === 0) {
      this._setStatus('idle', '等待打开 C++ 文件');
    }
  }

  async restart() {
    const shouldRestart = this.documents.size > 0;
    await this.stop(true);
    if (shouldRestart) return this.ensureStarted();
    this._setStatus('idle', '等待打开 C++ 文件');
    return true;
  }

  async stop(preserveDocuments) {
    this.intentionalStop = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const proc = this.process;
    this.ready = false;
    this.process = null;
    this._rejectPending(new Error('clangd stopped'));
    if (!preserveDocuments) {
      this.documents.clear();
      try {
        this._writeCompilationDatabase(this.getCompiler(), this.getCompileSettings());
      } catch {
        /* 退出阶段无法刷新数据库时不阻塞应用关闭。 */
      }
    }
    if (!proc) return;
    try {
      if (proc.stdin && proc.stdin.writable) {
        const id = this.nextId++;
        const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method: 'shutdown', params: null }), 'utf8');
        proc.stdin.write(Buffer.concat([
          Buffer.from('Content-Length: ' + body.length + '\r\n\r\n', 'ascii'),
          body
        ]));
        const exitBody = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'exit', params: null }), 'utf8');
        proc.stdin.write(Buffer.concat([
          Buffer.from('Content-Length: ' + exitBody.length + '\r\n\r\n', 'ascii'),
          exitBody
        ]));
      }
    } catch {
      /* 强制结束兜底。 */
    }
    setTimeout(() => {
      try {
        if (!proc.killed) proc.kill();
      } catch {
        /* 已退出。 */
      }
    }, 1200).unref();
  }
}

module.exports = {
  ClangdManager,
  detectClangd,
  executableVersion,
  languageFlags,
  splitCommandLine
};
