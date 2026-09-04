'use strict';

const { EventEmitter } = require('events');
const childProcess = require('child_process');
const path = require('path');

function addResult(target, key, value) {
  if (!Object.prototype.hasOwnProperty.call(target, key)) {
    target[key] = value;
  } else if (Array.isArray(target[key])) {
    target[key].push(value);
  } else {
    target[key] = [target[key], value];
  }
}

class MiValueParser {
  constructor(text, index = 0) {
    this.text = text;
    this.index = index;
  }

  peek() {
    return this.text[this.index];
  }

  parseName() {
    const start = this.index;
    while (this.index < this.text.length && /[A-Za-z0-9_-]/.test(this.text[this.index])) {
      this.index++;
    }
    return this.text.slice(start, this.index);
  }

  parseCString() {
    this.index++; // opening quote
    let output = '';
    let bytes = [];
    const flushBytes = () => {
      if (bytes.length === 0) return;
      output += Buffer.from(bytes).toString('utf8');
      bytes = [];
    };
    const pushCharacter = (ch) => {
      const code = ch.charCodeAt(0);
      if (code <= 0x7f) bytes.push(code);
      else {
        flushBytes();
        output += ch;
      }
    };
    while (this.index < this.text.length) {
      const ch = this.text[this.index++];
      if (ch === '"') break;
      if (ch !== '\\') {
        pushCharacter(ch);
        continue;
      }
      if (this.index >= this.text.length) break;
      const esc = this.text[this.index++];
      const simple = {
        n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v',
        a: '\x07', '\\': '\\', '"': '"', "'": "'"
      };
      if (Object.prototype.hasOwnProperty.call(simple, esc)) {
        pushCharacter(simple[esc]);
      } else if (/[0-7]/.test(esc)) {
        let octal = esc;
        while (octal.length < 3 && /[0-7]/.test(this.text[this.index] || '')) {
          octal += this.text[this.index++];
        }
        bytes.push(parseInt(octal, 8));
      } else if (esc === 'x') {
        let hex = '';
        while (hex.length < 2 && /[0-9A-Fa-f]/.test(this.text[this.index] || '')) {
          hex += this.text[this.index++];
        }
        if (hex) bytes.push(parseInt(hex, 16));
      } else {
        pushCharacter(esc);
      }
    }
    flushBytes();
    return output;
  }

  parseBare() {
    const start = this.index;
    while (this.index < this.text.length && !/[,}\]]/.test(this.text[this.index])) {
      this.index++;
    }
    return this.text.slice(start, this.index);
  }

  startsWithResult() {
    return /^[A-Za-z_][A-Za-z0-9_-]*=/.test(this.text.slice(this.index));
  }

  parseValue() {
    const ch = this.peek();
    if (ch === '"') return this.parseCString();
    if (ch === '{') return this.parseTuple();
    if (ch === '[') return this.parseList();
    return this.parseBare();
  }

  parseResult(target) {
    const name = this.parseName();
    if (!name || this.text[this.index] !== '=') return false;
    this.index++;
    addResult(target, name, this.parseValue());
    return true;
  }

  parseResultSequence(endCharacter) {
    const result = {};
    while (this.index < this.text.length && this.peek() !== endCharacter) {
      if (!this.parseResult(result)) break;
      if (this.peek() === ',') this.index++;
      else break;
    }
    return result;
  }

  parseTuple() {
    this.index++;
    const result = this.parseResultSequence('}');
    if (this.peek() === '}') this.index++;
    return result;
  }

  parseList() {
    this.index++;
    if (this.peek() === ']') {
      this.index++;
      return [];
    }
    if (this.startsWithResult()) {
      const result = this.parseResultSequence(']');
      if (this.peek() === ']') this.index++;
      return result;
    }
    const result = [];
    while (this.index < this.text.length && this.peek() !== ']') {
      result.push(this.parseValue());
      if (this.peek() === ',') this.index++;
      else break;
    }
    if (this.peek() === ']') this.index++;
    return result;
  }
}

function parseMiLine(line) {
  const text = String(line || '').trim();
  if (!text || text === '(gdb)') return null;
  let index = 0;
  while (/\d/.test(text[index] || '')) index++;
  const token = index > 0 ? parseInt(text.slice(0, index), 10) : null;
  const prefix = text[index];
  if (!'^*+=~@&'.includes(prefix)) return { type: 'raw', text };
  index++;
  if ('~@&'.includes(prefix)) {
    const parser = new MiValueParser(text, index);
    return {
      type: 'stream',
      stream: prefix === '~' ? 'console' : prefix === '@' ? 'target' : 'log',
      text: parser.peek() === '"' ? parser.parseCString() : text.slice(index)
    };
  }
  const classStart = index;
  while (index < text.length && text[index] !== ',') index++;
  const recordClass = text.slice(classStart, index);
  let results = {};
  if (text[index] === ',') {
    const parser = new MiValueParser(text, index + 1);
    results = parser.parseResultSequence(null);
  }
  return {
    type: prefix === '^' ? 'result' : prefix === '*' ? 'exec' : 'notify',
    token,
    class: recordClass,
    results
  };
}

function miQuote(value) {
  return '"' + String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n') + '"';
}

function asList(value, repeatedKey) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (repeatedKey && Object.prototype.hasOwnProperty.call(value, repeatedKey)) {
    return Array.isArray(value[repeatedKey]) ? value[repeatedKey] : [value[repeatedKey]];
  }
  return [];
}

function normalizeFrame(frame) {
  if (!frame || typeof frame !== 'object') return null;
  return {
    level: Number.parseInt(frame.level || '0', 10) || 0,
    address: frame.addr || '',
    function: frame.func || '<unknown>',
    file: frame.fullname || frame.file || '',
    shortFile: frame.file || '',
    line: Number.parseInt(frame.line || '0', 10) || 0,
    from: frame.from || ''
  };
}

function isContainerType(type, displayHint) {
  const value = String(type || '').replace(/std::__cxx11::/g, 'std::');
  if (['array', 'map', 'string'].includes(String(displayHint || '').toLowerCase())) return true;
  if (/\[[0-9]*\]\s*$/.test(value)) return true;
  return /\b(?:std::)?(?:vector|array|deque|list|forward_list|map|multimap|unordered_map|unordered_multimap|set|multiset|unordered_set|unordered_multiset|stack|queue|priority_queue|basic_string|string|string_view|span|bitset|optional|variant)\s*</.test(value) ||
    /\bstd::(?:string|wstring|u8string|u16string|u32string)\b/.test(value);
}

function classifySignal(signal, meaning, output) {
  const recent = String(output || '');
  const lower = recent.toLowerCase();
  let summary = meaning || '程序收到异常信号';
  if (signal === 'SIGSEGV') summary = '非法内存访问（空指针、野指针或数组越界）';
  else if (signal === 'SIGFPE') summary = '算术异常（通常为整数除零或溢出）';
  else if (signal === 'SIGILL') summary = '执行了非法指令';
  else if (signal === 'SIGBUS') summary = '内存访问未对齐或地址无效';
  else if (signal === 'SIGABRT') {
    if (lower.includes('assertion') || lower.includes('assertion failed')) {
      summary = '断言失败，程序调用 abort 终止';
    } else if (lower.includes('terminate called after throwing')) {
      summary = '存在未捕获的 C++ 异常，程序被终止';
    } else {
      summary = '程序主动中止（SIGABRT）';
    }
  }
  return {
    title: '发生运行时异常',
    signal: signal || 'UNKNOWN',
    meaning: meaning || '',
    summary,
    output: recent.slice(-4000)
  };
}

class GdbDebugger extends EventEmitter {
  constructor() {
    super();
    this.process = null;
    this.pending = new Map();
    this.nextToken = 1;
    this.stdoutBuffer = '';
    this.status = 'idle';
    this.expectedExit = false;
    this.breakpoints = new Map();
    this.allowedVarObjects = new Set();
    this.rootVarObjects = [];
    this.stopSequence = 0;
    this.recentOutput = '';
    this.currentFrame = null;
    this.currentException = null;
    this.consoleCapture = null;
    this.pauseRequested = false;
  }

  get active() {
    return !!this.process;
  }

  async start(options) {
    await this.stop();
    this.expectedExit = false;
    this.status = 'starting';
    this.breakpoints.clear();
    this.allowedVarObjects.clear();
    this.rootVarObjects = [];
    this.stopSequence = 0;
    this.recentOutput = '';
    this.currentException = null;
    this.pauseRequested = false;

    await new Promise((resolve, reject) => {
      const proc = childProcess.spawn(
        options.gdbPath,
        ['--interpreter=mi2', '--quiet', '--nx'],
        {
          cwd: options.cwd,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        }
      );
      this.process = proc;
      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => this._handleStdout(chunk));
      proc.stderr.on('data', (chunk) => this._emitOutput('log', chunk));
      proc.once('spawn', resolve);
      proc.once('error', reject);
      proc.on('exit', (code) => this._handleExit(code));
    });

    await this.command('-gdb-set mi-async on');
    await this.command('-gdb-set pagination off');
    await this.command('-gdb-set confirm off');
    await this.command('-gdb-set print elements 200');
    await this.command('-gdb-set print max-depth 8');
    await this.command('-gdb-set new-console on').catch(() => null);
    await this.command('-enable-pretty-printing').catch(() => null);

    if (options.prettyPrinterRoot) {
      const pythonRoot = String(options.prettyPrinterRoot).replace(/\\/g, '/');
      const python =
        `python import sys; p=${JSON.stringify(pythonRoot)}; ` +
        'sys.path.insert(0,p) if p not in sys.path else None; ' +
        'import libstdcxx.v6 as v6; v6.register_libstdcxx_printers(None)';
      await this.command('-interpreter-exec console ' + miQuote(python)).catch(() => null);
    }

    await this.command('-file-exec-and-symbols ' + miQuote(options.exePath.replace(/\\/g, '/')));
    await this.command('-environment-cd ' + miQuote(options.cwd.replace(/\\/g, '/')));
    await this.setBreakpoints(options.breakpoints || []);
    if (!options.breakpoints || options.breakpoints.length === 0) {
      await this.command('-break-insert -t main');
    }

    this.status = 'running';
    this.emit('event', { type: 'started', exePath: options.exePath });
    const runResult = await this.command('-exec-run');
    if (runResult.class !== 'running' && runResult.class !== 'done') {
      throw new Error('GDB 无法启动被调试程序');
    }
    return { ok: true };
  }

  command(commandText, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this.process || !this.process.stdin || !this.process.stdin.writable) {
        reject(new Error('调试器未运行'));
        return;
      }
      const token = this.nextToken++;
      const timer = setTimeout(() => {
        this.pending.delete(token);
        reject(new Error('GDB 命令超时：' + commandText));
      }, timeoutMs);
      this.pending.set(token, { resolve, reject, timer, commandText });
      try {
        this.process.stdin.write(String(token) + commandText + '\n');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(token);
        reject(err);
      }
    });
  }

  async setBreakpoints(items) {
    if (!this.active) return [];
    const oldNumbers = [...this.breakpoints.values()];
    if (oldNumbers.length) {
      await this.command('-break-delete ' + oldNumbers.join(' ')).catch(() => null);
    }
    this.breakpoints.clear();
    const verified = [];
    for (const item of items) {
      const file = String(item.file || '').replace(/\\/g, '/');
      const line = Number.parseInt(item.line, 10);
      if (!file || !line) continue;
      try {
        const result = await this.command('-break-insert -f ' + miQuote(file + ':' + line));
        const bkpt = result.results.bkpt || {};
        const number = bkpt.number || '';
        if (number) this.breakpoints.set(file.toLowerCase() + ':' + line, number);
        verified.push({
          file: bkpt.fullname || file,
          line: Number.parseInt(bkpt.line || line, 10),
          requestedLine: line,
          verified: !!number
        });
      } catch (err) {
        verified.push({ file, line, requestedLine: line, verified: false, error: err.message });
      }
    }
    return verified;
  }

  async execute(action) {
    if (!this.active) throw new Error('调试器未运行');
    if (action === 'pause') {
      this.pauseRequested = true;
      try {
        return await this.command('-exec-interrupt --all');
      } catch (error) {
        this.pauseRequested = false;
        throw error;
      }
    }
    if (!['continue', 'next', 'step', 'finish'].includes(action)) {
      throw new Error('未知调试命令：' + action);
    }
    await this.command('-stack-select-frame 0').catch(() => null);
    this._clearPausedPresentation();
    const commands = {
      continue: '-exec-continue',
      next: '-exec-next',
      step: '-exec-step',
      finish: '-exec-finish'
    };
    this.status = 'running';
    this.emit('event', { type: 'running', action });
    return this.command(commands[action]);
  }

  async selectFrame(level) {
    if (!this.active || this.status !== 'paused') throw new Error('程序未暂停');
    await this.command('-stack-select-frame ' + Number.parseInt(level, 10));
    const result = await this.command('-stack-info-frame');
    await this._publishPause('frame-selected', result.results.frame || null, this.currentException);
    return { ok: true };
  }

  async evaluate(expression) {
    if (!this.active || this.status !== 'paused') return { error: '程序未暂停' };
    try {
      const variable = await this._createVariable(String(expression || '').trim(), true);
      return variable || { error: '无法求值' };
    } catch (err) {
      return { error: err.message };
    }
  }

  async expandVariable(varObject, from = 0, to = 100) {
    if (!this.active || this.status !== 'paused') return { error: '程序未暂停' };
    if (!this.allowedVarObjects.has(varObject)) return { error: '变量对象已失效' };
    try {
      const result = await this.command(
        '-var-list-children --all-values ' + varObject + ' ' +
        Math.max(0, Number.parseInt(from, 10) || 0) + ' ' +
        Math.min(500, Math.max(1, Number.parseInt(to, 10) || 100))
      );
      return {
        children: this._normalizeChildren(result.results.children),
        hasMore: result.results.has_more === '1'
      };
    } catch (err) {
      return { error: err.message };
    }
  }

  async stop() {
    if (!this.process) {
      this.status = 'idle';
      return { ok: true };
    }
    this.expectedExit = true;
    const proc = this.process;
    this.process = null;
    this.status = 'idle';
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('调试会话已结束'));
    }
    this.pending.clear();
    try {
      childProcess.spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 10000
      });
    } catch {
      try { proc.kill(); } catch { /* ignore */ }
    }
    this._clearPausedPresentation();
    this.emit('event', { type: 'terminated', stoppedByUser: true });
    return { ok: true };
  }

  _handleStdout(chunk) {
    this.stdoutBuffer += chunk;
    const lines = this.stdoutBuffer.split(/\r?\n/);
    this.stdoutBuffer = lines.pop() || '';
    for (const line of lines) {
      const record = parseMiLine(line);
      if (record) this._handleRecord(record);
    }
  }

  _handleRecord(record) {
    if (record.type === 'stream') {
      if (record.stream === 'console' && this.consoleCapture) {
        this.consoleCapture.text += record.text;
        return;
      }
      this._emitOutput(record.stream, record.text);
      return;
    }
    if (record.type === 'result' && record.token != null) {
      const pending = this.pending.get(record.token);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(record.token);
        if (record.class === 'error') {
          pending.reject(new Error(record.results.msg || 'GDB 命令失败'));
        } else {
          pending.resolve(record);
        }
      }
      return;
    }
    if (record.type === 'exec' && record.class === 'running') {
      this.status = 'running';
      this.emit('event', { type: 'running' });
      return;
    }
    if (record.type === 'exec' && record.class === 'stopped') {
      this._handleStopped(record.results);
    }
  }

  _emitOutput(channel, text) {
    const value = String(text || '');
    if (!value) return;
    if (channel !== 'log') {
      this.recentOutput = (this.recentOutput + value).slice(-12000);
    }
    this.emit('output', { channel, text: value });
  }

  async _handleStopped(results) {
    const reason = results.reason || 'stopped';
    if (reason === 'exited-normally' || reason === 'exited' || reason === 'exited-signalled') {
      this.status = 'idle';
      const exitCode = results['exit-code'] || '';
      const abnormal = reason !== 'exited-normally' && exitCode !== '0';
      this.emit('event', {
        type: 'terminated',
        reason,
        exitCode,
        exception: abnormal
          ? {
              title: '程序异常退出',
              signal: results['signal-name'] || '',
              summary: exitCode ? '程序退出码：' + exitCode : '程序未正常结束',
              output: this.recentOutput.slice(-4000)
            }
          : null
      });
      return;
    }
    this.status = 'paused';
    const signal = results['signal-name'] || '';
    const userPause = this.pauseRequested;
    this.pauseRequested = false;
    let stoppedFrame = results.frame || null;
    if (userPause) stoppedFrame = await this._selectUserThread(stoppedFrame);
    const exception = reason === 'signal-received' && !userPause
      ? classifySignal(signal, results['signal-meaning'] || '', this.recentOutput)
      : null;
    if (exception) exception.frame = normalizeFrame(stoppedFrame);
    this.currentException = exception;
    await this._publishPause(userPause ? 'user-request' : reason, stoppedFrame, exception);
  }

  async _publishPause(reason, stoppedFrame, exception) {
    const sequence = ++this.stopSequence;
    try {
      await this._deleteRootVariables();
      const [stackResult, variablesResult] = await Promise.all([
        this.command('-stack-list-frames 0 50'),
        this.command('-stack-list-variables --all-values')
      ]);
      if (sequence !== this.stopSequence || !this.active) return;
      const frames = asList(stackResult.results.stack, 'frame').map(normalizeFrame).filter(Boolean);
      const selected = stoppedFrame ? normalizeFrame(stoppedFrame) : frames.find((f) => f.level === 0) || frames[0] || null;
      this.currentFrame = selected;
      const declarationLines = await this._scopeDeclarationLines();
      const rawVariables = asList(variablesResult.results.variables).filter((raw) => {
        if (!selected || !selected.line || raw.arg === '1') return true;
        const declarationLine = declarationLines.get(raw.name);
        return !declarationLine || declarationLine < selected.line;
      });
      const variables = [];
      for (const raw of rawVariables.slice(0, 200)) {
        const variable = await this._createVariable(raw.name, false, raw);
        if (variable) variables.push(variable);
      }
      if (sequence !== this.stopSequence || !this.active) return;
      this.emit('event', {
        type: 'stopped',
        reason,
        frame: selected,
        frames,
        variables,
        exception
      });
    } catch (err) {
      this.emit('event', {
        type: 'stopped',
        reason,
        frame: stoppedFrame ? normalizeFrame(stoppedFrame) : null,
        frames: [],
        variables: [],
        exception,
        error: err.message
      });
    }
  }

  async _createVariable(expression, temporary, fallback) {
    if (!expression) return null;
    let result;
    try {
      result = await this.command('-var-create - * ' + miQuote(expression));
    } catch (err) {
      if (fallback) {
        return {
          name: expression,
          expression,
          type: fallback.type || '',
          value: fallback.value || '<无法读取>',
          numChildren: 0,
          hasMore: false,
          varObject: '',
          displayHint: '',
          isContainer: false,
          children: [],
          error: err.message
        };
      }
      throw err;
    }
    const data = result.results || {};
    const varObject = data.name || '';
    if (varObject) {
      this.allowedVarObjects.add(varObject);
      this.rootVarObjects.push(varObject);
    }
    const variable = {
      name: expression,
      expression,
      type: data.type || (fallback && fallback.type) || '',
      value: data.value || (fallback && fallback.value) || '',
      numChildren: Number.parseInt(data.numchild || '0', 10) || 0,
      hasMore: data.has_more === '1',
      varObject,
      displayHint: data.displayhint || '',
      isContainer: isContainerType(data.type, data.displayhint),
      children: []
    };
    if (variable.isContainer && (variable.numChildren > 0 || variable.hasMore) && varObject) {
      const expanded = await this.expandVariable(varObject, 0, Math.min(variable.numChildren, 100));
      if (!expanded.error) {
        variable.children = expanded.children;
        variable.hasMore = expanded.hasMore;
      }
    }
    return variable;
  }

  _normalizeChildren(childrenValue) {
    const rawChildren = asList(childrenValue, 'child');
    return rawChildren.map((child, index) => {
      const varObject = child.name || '';
      if (varObject) this.allowedVarObjects.add(varObject);
      return {
        name: child.exp || '[' + index + ']',
        expression: child.exp || '',
        type: child.type || '',
        value: child.value || '',
        numChildren: Number.parseInt(child.numchild || '0', 10) || 0,
        hasMore: child.has_more === '1',
        varObject,
        displayHint: child.displayhint || '',
        isContainer: isContainerType(child.type, child.displayhint),
        children: []
      };
    });
  }

  async _deleteRootVariables() {
    const roots = this.rootVarObjects.splice(0);
    this.allowedVarObjects.clear();
    for (const name of roots) {
      await this.command('-var-delete ' + name).catch(() => null);
    }
  }

  async _captureConsole(commandText) {
    if (this.consoleCapture) throw new Error('GDB 控制台命令正在执行');
    const capture = { text: '' };
    this.consoleCapture = capture;
    try {
      await this.command(commandText);
      return capture.text;
    } finally {
      if (this.consoleCapture === capture) this.consoleCapture = null;
    }
  }

  async _scopeDeclarationLines() {
    const lines = new Map();
    try {
      const python =
        "python import gdb,json; walk=lambda b: [] if b is None else list(b)+walk(b.superblock); " +
        "print('CODEX_SCOPE='+json.dumps([(s.name,s.line) for s in walk(gdb.selected_frame().block()) " +
        "if s.name and (s.is_variable or s.is_argument)]))";
      const output = await this._captureConsole('-interpreter-exec console ' + miQuote(python));
      const marker = output.split(/\r?\n/).find((line) => line.startsWith('CODEX_SCOPE='));
      if (!marker) return lines;
      const entries = JSON.parse(marker.slice('CODEX_SCOPE='.length));
      for (const entry of entries) {
        const name = Array.isArray(entry) ? entry[0] : '';
        const line = Number.parseInt(Array.isArray(entry) ? entry[1] : '0', 10) || 0;
        if (name && line && !lines.has(name)) lines.set(name, line);
      }
    } catch {
      // Older GDB builds may not expose Python symbols; unfiltered MI variables still work.
    }
    return lines;
  }

  async _selectUserThread(fallbackFrame) {
    const fallback = normalizeFrame(fallbackFrame);
    if (fallback && fallback.file && fallback.line) return fallbackFrame;
    try {
      const result = await this.command('-thread-info');
      const threads = asList(result.results.threads);
      const userThread = threads.find((thread) => {
        const frame = normalizeFrame(thread.frame);
        return frame && frame.file && frame.line > 0;
      });
      if (!userThread || !userThread.id) return fallbackFrame;
      await this.command('-thread-select ' + userThread.id);
      await this.command('-stack-select-frame 0').catch(() => null);
      const frameResult = await this.command('-stack-info-frame');
      return frameResult.results.frame || userThread.frame || fallbackFrame;
    } catch {
      return fallbackFrame;
    }
  }

  _clearPausedPresentation() {
    this.stopSequence++;
    this.currentFrame = null;
    this.currentException = null;
  }

  _handleExit(code) {
    const wasExpected = this.expectedExit;
    this.process = null;
    this.status = 'idle';
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('GDB 已退出'));
    }
    this.pending.clear();
    if (!wasExpected) {
      this.emit('event', { type: 'terminated', debuggerExitCode: code });
    }
  }
}

function debuggerPathForCompiler(compiler) {
  if (!compiler) return null;
  const candidate = path.join(path.dirname(compiler), 'gdb.exe');
  return candidate;
}

module.exports = {
  GdbDebugger,
  parseMiLine,
  miQuote,
  isContainerType,
  classifySignal,
  debuggerPathForCompiler
};
