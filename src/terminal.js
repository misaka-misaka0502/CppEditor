'use strict';

(() => {
  const el = id => document.getElementById(id);
  const api = window.editorAPI;
  const dims = s => ({id:s.id, cols:s.term.cols, rows:s.term.rows});
  const theme = {
    background:'#1a1b1f', foreground:'#d6dae3', cursor:'#d6dae3', cursorAccent:'#1a1b1f',
    selectionBackground:'#45658a98', black:'#1a1b1f', brightBlack:'#8d95a7',
    red:'#ea787d', brightRed:'#ff969a', green:'#98c379', brightGreen:'#b7e38e',
    yellow:'#e5c07b', brightYellow:'#ffdc95', blue:'#61afef', brightBlue:'#8dceff',
    magenta:'#c678dd', brightMagenta:'#db9af5', cyan:'#56b6c2', brightCyan:'#70ddda',
    white:'#c8ccd4', brightWhite:'#fff'
  };

  class TerminalPanel {
    constructor(actions) {
      this.actions = actions;
      this.sessions = new Map();
      this.next = 1;
      this.no = 1;
      this.current = null;
      this.task = null;
      this.debug = null;
      this.deck = el('terminal-deck');
      this.selector = el('term-sessions');
      this.selector.onchange = () => this.select(this.sessions.get(+this.selector.value));
      el('btn-terminal').onclick = () => this.toggle();
      el('term-add').onclick = () => this.open();
      el('term-kill').onclick = () => this.remove(this.current);
      el('term-eof').onclick = () => this.eof(this.current);
      el('btn-term-stop').onclick = () => {
        const s = this.current;
        if (s?.running) api.stopProcess();
        s?.term.focus();
      };
      api.onTerminal(event => this.event(event));
      this.observer = new ResizeObserver(() => this.layout());
      this.observer.observe(this.deck);
      this.wireGrip();
      window.addEventListener('keydown', e => {
        if (e.isComposing || !e.ctrlKey || e.altKey || e.code !== 'Backquote') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) e.shiftKey ? this.open() : this.toggle();
      },true);
    }

    get running() { return !!(this.task?.running || this.debug?.running); }
    get visible() {
      return document.body.classList.contains('show-output') && el('panel-term').classList.contains('active');
    }
    toggle() {
      if (!this.visible) this.actions.show();
      else if (!this.current?.element.contains(document.activeElement)) this.focus();
      else this.actions.hide();
    }
    update(ensure = false) {
      el('output-panel').classList.toggle('show-terminal', this.visible);
      el('btn-terminal').classList.toggle('active', this.visible);
      if (!this.visible && el('panel-term').contains(document.activeElement)) document.activeElement.blur();
      if (this.visible && ensure) {
        if (!this.current) this.open();
        else this.focus();
      }
    }
    layout() {
      const s = this.current;
      if (!s || !this.visible || !this.deck.clientWidth || !this.deck.clientHeight) return;
      s.fit.fit();
    }
    focus() {
      if (!this.visible || !this.current) return;
      this.layout();
      this.current.term.focus();
    }
    wireGrip() {
      const grip = el('panel-grip');
      const panel = el('output-panel');
      let start = 0;
      const height = n => {
        if (n) panel.style.setProperty('--bottom-height', n + 'px');
        else panel.style.removeProperty('--bottom-height');
        this.actions.layout();
      };
      const saved = Number(localStorage.getItem('panelHeight'));
      if (saved >= 124) height(saved);
      grip.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        start = panel.offsetHeight + e.clientY;
        grip.classList.add('dragging');
        grip.setPointerCapture(e.pointerId);
      });
      grip.addEventListener('pointermove', e => {
        if (grip.hasPointerCapture(e.pointerId))
          height(Math.max(124, Math.min(panel.parentElement.clientHeight-110, start-e.clientY)));
      });
      grip.onlostpointercapture = () => {
        grip.classList.remove('dragging');
        localStorage.setItem('panelHeight',String(panel.offsetHeight));
      };
      grip.ondblclick = () => { height(0); localStorage.removeItem('panelHeight'); };
    }
    select(s) {
      if (!s) return;
      if (this.current) this.current.element.hidden = true;
      this.current = s;
      s.element.hidden = false;
      this.selector.value = String(s.id);
      this.render();
      this.focus();
    }
    render() {
      const s = this.current;
      if (!s) return;
      const badge = el('term-state');
      badge.textContent = s.running ? (s === this.debug ? '● 调试中' : '● 运行中') :
        s.closed ? '已结束' : s.code != null ? '退出码 ' + s.code : '';
      badge.className = s.running ? 'running' : s.code ? 'failed' : '';
      el('btn-term-stop').hidden = !s.running;
      el('term-eof').hidden = !s.running;
      this.selector.title = s.cwd || 'PowerShell';
    }
    create(kind,cwd) {
      const element = document.createElement('div');
      element.className = 'terminal-view';
      this.deck.appendChild(element);
      const term = new window.Terminal({
        fontFamily:'Consolas, "Cascadia Mono", "Microsoft YaHei UI", monospace',
        fontSize:14, lineHeight:1.13, cursorStyle:'block', cursorBlink:true, cursorInactiveStyle:'outline',
        overviewRuler:{width:0}, scrollback:10000, scrollOnUserInput:true, rightClickSelectsWord:false,
        theme, windowsPty:{backend:'conpty', buildNumber:api.windowsBuild}
      });
      const fit = new window.FitAddon.FitAddon();
      const id = this.next++;
      const option = new Option(kind === 'debug' ? 'Python 调试' :
        kind === 'run' ? '运行 · PowerShell' : 'PowerShell ' + this.no++, String(id));
      this.selector.add(option);
      const s = {id,term,element,fit,option,cwd,running:kind !== 'shell'};
      this.sessions.set(id,s);
      term.loadAddon(fit);
      term.open(element);
      term.onResize(() => api.terminalResize(id,dims(s)));
      term.onData(data => {
        if (s.closed) {
          if (data === '\r') { this.remove(s,false); this.open(); }
          return;
        }
        // Replies to ConPTY device queries should not turn an idle task into a user shell.
        if (s === this.task && !s.running && !/^\x1b\[[?>\d;]*[cRIOt]$/.test(data)) this.retain(s);
        api.terminalWrite(id,data);
      });
      term.attachCustomKeyEventHandler(e => {
        if (e.type !== 'keydown' || e.isComposing || !e.ctrlKey || e.altKey) return true;
        const key = e.key.toLowerCase();
        if (key === 'c' && (term.hasSelection() || e.shiftKey)) {
          e.preventDefault();
          this.copy(s);
          return false;
        }
        if (key === 'v') {
          e.preventDefault();
          navigator.clipboard.readText().then(text => this.paste(s,text)).catch(() => this.actions.error('无法读取剪贴板'));
          return false;
        }
        if (key === 'd' && s.running) {
          e.preventDefault();
          this.eof(s);
          return false;
        }
        // Let the application handle function keys and panel shortcuts.
        if (key === 'j' || key === 'b' || key === 'tab' || e.code === 'Backquote') return false;
        return true;
      });
      element.addEventListener('contextmenu',e => {
        e.preventDefault();
        if (term.hasSelection()) this.copy(s);
        else navigator.clipboard.readText().then(text => this.paste(s,text)).catch(() => this.actions.error('无法读取剪贴板'));
      },true);
      element.addEventListener('paste',e => {
        if (!e.clipboardData) return;
        e.preventDefault();
        e.stopPropagation();
        this.paste(s,e.clipboardData.getData('text/plain'));
      },true);
      if (this.actions.trace) this.addTraceLinks(term);
      this.select(s);
      return s;
    }

    addTraceLinks(term) {
      term.registerLinkProvider({
        provideLinks:(line,cb) => {
          const text = term.buffer.active.getLine(line-1)?.translateToString(true) || '';
          const matches = [...text.matchAll(/File "([^"\r\n]+)", line (\d+)/g)];
          const cell = text => Array.from(text).reduce((n,c) => n + (/[\u2e80-\u9fff\uac00-\ud7af\uff01-\uff60]/.test(c) ? 2 : 1),0);
          cb(matches.map(m => ({
            range:{start:{x:1+cell(text.slice(0,m.index)),y:line},end:{x:cell(text.slice(0,m.index)+m[0]),y:line}},
            text:m[0],activate:() => this.actions.trace(m[1],Number(m[2]))
          })));
        }
      });
    }
    copy(s) {
      if (!s.term.hasSelection()) return;
      navigator.clipboard.writeText(s.term.getSelection()).then(() => s.term.clearSelection())
        .catch(() => this.actions.error('复制失败'));
    }
    paste(s,text) {
      if (!text || this.current !== s || s.closed) return;
      if (!s.running && /[\r\n]/.test(text.trimEnd()) && !window.confirm('粘贴的多行内容可能会执行多条命令。确认粘贴？')) return;
      s.term.paste(text);
      s.term.focus();
    }
    eof(s) {
      if (!s?.running) return;
      s.term.input('\x1a\r',true);
      s.term.focus();
    }
    retain(s) {
      s.option.text = 'PowerShell ' + this.no++;
      s.code = null;
      this.task = null;
      this.render();
    }
    clear() {
      this.current?.term.clear();
      this.focus();
    }
    remove(s,replace = true) {
      if (!s || !this.sessions.has(s.id)) return;
      if (s === this.debug) {
        if (s.running) this.actions.stopDebug();
        this.debug = null;
      }
      if (s === this.task) this.task = null;
      if (!s.closed) api.terminalClose(s.id);
      this.sessions.delete(s.id);
      s.term.dispose();
      s.element.remove();
      s.option.remove();
      if (this.current !== s) return;
      this.current = null;
      if (!replace) return;
      if (this.sessions.size) this.select([...this.sessions.values()].at(-1));
      else this.actions.hide();
    }
    fail(s,error) {
      if (!this.sessions.has(s.id)) return;
      s.closed = true;
      s.running = false;
      s.term.writeln('\x1b[31m启动失败：' + error + '\x1b[0m');
      s.term.writeln('按 Enter 新建 PowerShell 终端。');
      this.render();
    }
    async open() {
      this.actions.show(false);
      const s = this.create('shell',this.actions.cwd());
      try {
        const result = await api.terminalOpen({...dims(s),cwd:s.cwd});
        if (!result?.ok) this.fail(s,result?.error || '未找到 PowerShell');
      } catch (err) { this.fail(s,err.message); }
    }
    async run(file,cwd) {
      if (this.running) { this.actions.error('请先停止当前程序'); return; }
      if (this.task) this.remove(this.task,false);
      this.actions.show(false);
      const s = this.task = this.create('run',cwd);
      try {
        const res = await api.startProcess(file,cwd,dims(s));
        if (!res?.ok) this.fail(s,res?.error || '无法启动程序');
        return res;
      } catch (err) {
        this.fail(s,err.message);
        return {ok:false,error:err.message};
      }
    }
    beginDebug(cwd) {
      if (this.debug) this.remove(this.debug,false);
      this.actions.show(false);
      this.debug = this.create('debug',cwd);
      return dims(this.debug);
    }
    debugOutput(text) {
      this.debug?.term.write(text.replace(/\r?\n/g,'\r\n'));
    }
    endDebug(code) {
      const s = this.debug;
      if (!s || !s.running) return;
      s.closed = true;
      s.running = false;
      this.debugOutput('\n\x1b[90m[调试结束' + (code != null ? '，退出码 ' + code : '') + ']\x1b[0m\n');
      this.debugOutput('按 Enter 新建 PowerShell 终端。\n');
      this.render();
    }
    event({id,type,data}) {
      const s = this.sessions.get(id);
      if (!s) return;
      if (type === 'data') {
        s.term.write(data,() => api.terminalAck(id,data.length));
      } else if (type === 'complete') {
        s.running = false;
        s.code = data;
        this.render();
      } else if (type === 'exit') {
        if (s === this.debug) return;
        s.closed = true;
        s.running = false;
        this.render();
        s.term.write('\r\n\x1b[90m[终端已结束，按 Enter 新建 PowerShell]\x1b[0m\r\n');
      }
    }
    dump() {
      if (!this.current) return '';
      const buf = this.current.term.buffer.active;
      const lines = [];
      for (let i=0;i<buf.length;i++) {
        const line = buf.getLine(i);
        if (i && !line.isWrapped) lines.push('\n');
        lines.push(line.translateToString(true));
      }
      return lines.join('').trimEnd();
    }
  }
  window.TerminalPanel = TerminalPanel;
})();
