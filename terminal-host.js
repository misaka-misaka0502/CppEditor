'use strict';

// The main process owns all ConPTYs. Each tab has its own console, shell, cwd and lifetime.
const path = require('path');
const fs = require('fs');
const os = require('os');
const {randomBytes} = require('crypto');

const dependencies = new Map([
  ['/terminal/xterm.js', '@xterm/xterm/lib/xterm.js'],
  ['/terminal/xterm.css', '@xterm/xterm/css/xterm.css'],
  ['/terminal/fit.js', '@xterm/addon-fit/lib/addon-fit.js']
]);

function findShell() {
  const modern = path.join(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files',
    'PowerShell', '7', 'pwsh.exe');
  return fs.existsSync(modern) ? modern :
    path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
}

// Use the native Windows argv quoting rules, including empty arguments and trailing backslashes.
// Script paths and arguments never become PowerShell source.
function quoteArg(value) {
  const s = String(value);
  return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

const setup = [
  '[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)',
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  '$global:OutputEncoding = [Console]::OutputEncoding'
];

// F5 owns a fresh PowerShell. Start the executable on its real console without injecting text
// into a user's command line. A per-run OSC 633 completion event is invisible in xterm.js.
const runScript = String.raw`
# Ctrl+C can cancel the entire startup pipeline. The first interactive prompt still runs.
$global:EditorRunKey = $env:EDITOR_RUN_KEY
$global:LASTEXITCODE = -1073741510
function global:prompt {
  if ($global:EditorRunKey) {
    $rc = $global:LASTEXITCODE
    if ([Console]::CursorLeft) { [Console]::WriteLine() }
    Write-Host ('[进程已退出，退出码 ' + $rc + ']') -ForegroundColor DarkGray
    [Console]::Write(([string][char]27 + ']633;D;' + $rc + ';' + $global:EditorRunKey + [char]7))
    $global:EditorRunKey = $null
  }
  'PS ' + $pwd + ('>' * ($nestedPromptLevel + 1)) + ' '
}
& {
  $info = [Diagnostics.ProcessStartInfo]::new()
  $info.UseShellExecute = $false
  $info.WorkingDirectory = [Environment]::CurrentDirectory
  $info.FileName = $env:EDITOR_RUN_FILE
  $info.Arguments = $env:EDITOR_RUN_ARGS
  $label = $env:EDITOR_RUN_LABEL
  $env:EDITOR_RUN_FILE = $env:EDITOR_RUN_ARGS = $env:EDITOR_RUN_LABEL = $env:EDITOR_RUN_KEY = $null
  try {
    Write-Host ('PS ' + $pwd + '> ') -NoNewline
    Write-Host $label -ForegroundColor Cyan
    $child = [Diagnostics.Process]::Start($info)
    $child.WaitForExit()
    $global:LASTEXITCODE = $child.ExitCode
  } catch {
    $global:LASTEXITCODE = -1
    Write-Host $_.Exception.Message -ForegroundColor Red
  } finally {
    if ($child) { $child.Dispose() }
    while ([Console]::KeyAvailable) { $null = [Console]::ReadKey($true) }
  }
}
`;

function size({cols,rows} = {}) {
  return {
    cols: Math.min(800,Math.max(10,Math.trunc(cols) || 100)),
    rows: Math.min(300,Math.max(2,Math.trunc(rows) || 12))
  };
}

class TerminalHost {
  constructor(getWindow, testing = false) {
    this.getWindow = getWindow;
    this.testing = testing;
    this.sessions = new Map();
    this.task = null;
  }
  send(id, type, data) {
    const win = this.getWindow();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send('terminal:event', {id,type,data});
  }
  register(ipc) {
    const valid = event => event.sender === this.getWindow()?.webContents &&
      event.senderFrame === event.sender.mainFrame;
    ipc.handle('terminal:open', (e, opts) => {
      if (!valid(e)) return {ok:false};
      try { return this.open(opts); } catch (error) { return {ok:false,error:error.message}; }
    });
    ipc.on('terminal:data', (e,id,text) => {
      if (valid(e)) this.write(id,text);
    });
    ipc.on('terminal:resize', (e,id,dimensions) => {
      if (!valid(e)) return;
      const {cols,rows} = size(dimensions);
      try { this.sessions.get(id)?.pty.resize(cols,rows); } catch { /* already exited */ }
    });
    ipc.on('terminal:ack', (e,id,n) => {
      if (!valid(e)) return;
      const s = this.sessions.get(id);
      if (!s || !Number.isSafeInteger(n) || n < 1) return;
      s.pending = Math.max(0, s.pending - n);
      if (s.paused && s.pending < 65536) {
        s.pty.resume();
        s.paused = false;
      }
    });
    ipc.handle('terminal:close', (e,id) => valid(e) && this.close(id));
  }
  open({id,cwd,cols,rows}, run) {
    const shell = findShell();
    const env = {...process.env, ...run?.env};
    // Windows PowerShell cannot load the PowerShell 7 edition of PSReadLine.
    if (path.basename(shell).toLowerCase() === 'powershell.exe') {
      for (const name of Object.keys(env)) {
        if (name.toLowerCase() === 'psmodulepath') {
          env[name] = env[name].split(';').filter(x => !/\\powershell\\(?:\d+\\)?modules\\?$/i.test(x)).join(';');
        }
      }
    }
    const commands = [...setup];
    if (this.testing) commands.push('if (Get-Module PSReadLine) { Set-PSReadLineOption -HistorySaveStyle SaveNothing }');
    const args = ['-NoLogo','-NoExit'];
    if (this.testing || run) args.push('-NoProfile');
    if (run) {
      if (this.task) throw Error('请先停止当前程序。');
      const [file,...argv] = run.command;
      const label = run.command.map(value =>
        path.isAbsolute(value) && path.dirname(value) === cwd ? '.\\' + path.basename(value) : value);
      Object.assign(env,{
        EDITOR_RUN_FILE:file,
        EDITOR_RUN_ARGS:argv.map(quoteArg).join(' '),
        EDITOR_RUN_LABEL:('& ' + label.map(s => /[\s'"$&();|{}#]/.test(s) ?
          "'" + s.replace(/'/g,"''") + "'" : s).join(' ')).replace(/[\x00-\x1f\x7f]/g,' '),
        EDITOR_RUN_KEY:randomBytes(16).toString('hex')
      });
      commands.push(runScript);
    }
    args.push('-Command',commands.join('; '));
    const s = this.spawn({id,cwd,cols,rows},shell,args,env);
    if (run) {
      this.task = s;
      s.completion = new RegExp('\\x1b\\]633;D;(-?\\d+);' + env.EDITOR_RUN_KEY + '(?:\\x07|\\x1b\\\\)');
    }
    return {ok:true,pid:s.pty.pid,shell:path.basename(shell)};
  }
  spawn({id,cwd,cols,rows},file,args,env) {
    if (!Number.isSafeInteger(id) || id < 1 || this.sessions.has(id)) throw Error('无效的终端编号。');
    if (!cwd || !path.isAbsolute(cwd) || !fs.statSync(cwd,{throwIfNoEntry:false})?.isDirectory()) cwd = os.homedir();
    env = {...env, TERM:'xterm-256color', COLORTERM:'truecolor'};
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.PYEDITOR_OPEN_TARGET;
    const pty = require('node-pty').spawn(file,args,{
      ...size({cols,rows}),name:'xterm-256color',cwd,env,useConpty:true,useConptyDll:true
    });
    const s = {id,pty,buffer:'',tail:'',pending:0,paused:false};
    this.sessions.set(id,s);
    pty.onData(data => {
      if (this.sessions.get(id) !== s) return;
      s.buffer += data;
      if (this.task === s) {
        const text = s.tail + data;
        const done = s.completion.exec(text);
        s.tail = text.slice(-100);
        if (done) {
          this.flush(s);
          this.finish(s, Number(done[1]));
        }
      }
      if (s.buffer.length >= 32768) this.flush(s);
      else if (!s.timer) s.timer = setTimeout(() => this.flush(s),5);
    });
    pty.onExit(({exitCode}) => {
      if (this.sessions.get(id) !== s) return;
      this.flush(s);
      this.sessions.delete(id);
      this.finish(s,exitCode ?? -1);
      this.send(id,'exit',exitCode ?? -1);
    });
    return s;
  }
  flush(s) {
    clearTimeout(s.timer);
    s.timer = null;
    if (!s.buffer || this.sessions.get(s.id) !== s) return;
    this.send(s.id,'data',s.buffer);
    s.pending += s.buffer.length;
    s.buffer = '';
    if (!s.paused && s.pending > 262144) {
      s.pty.pause();
      s.paused = true;
    }
  }
  finish(s,code) {
    if (this.task !== s) return;
    clearTimeout(s.stopTimer);
    this.task = null;
    this.send(s.id,'complete',code);
  }
  write(id,text) {
    const s = this.sessions.get(id);
    if (!s || typeof text !== 'string') return false;
    try {
      s.pty.write(text);
      return true;
    } catch { return false; }
  }
  stop() {
    const s = this.task;
    if (!s) return {ok:false};
    this.write(s.id,'\x03');
    if (!s.stopTimer) s.stopTimer = setTimeout(() => {
      if (this.task === s) this.close(s.id);
    },1000);
    return {ok:true};
  }
  close(id) {
    const s = this.sessions.get(id);
    if (!s) return false;
    this.flush(s);
    this.sessions.delete(id);
    this.finish(s,-1);
    this.send(id,'exit',-1);
    try {
      if (s.paused) s.pty.resume();
      s.pty.kill();
    } catch { /* child already exited */ }
    return true;
  }
  dispose() {
    for (const id of this.sessions.keys()) this.close(id);
  }
}

module.exports = {TerminalHost,dependencies,quoteArg};
