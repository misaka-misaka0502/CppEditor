'use strict';

// Monaco AMD 加载配置（loader.js 已注入全局 require）
window.MonacoEnvironment = {
  getWorkerUrl: () => '/vs/base/worker/workerMain.js'
};
require.config({ paths: { vs: '/vs' } });

const $ = (id) => document.getElementById(id);

const ICONS = {
  folder:
    '<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>',
  folderOpen:
    '<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M20 6h-8l-2-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 12H4V8h16v10z"/></svg>',
  file:
    '<svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>'
};

const state = {
  editor: null,
  models: new Map(),       // key -> monaco model
  viewStates: new Map(),   // key -> view state
  tabs: [],                // { key, path, name, dirty, model }
  activeKey: null,
  untitledCounter: 0,
  folderRoot: null,
  sidebarVisible: true,
  minimapEnabled: true,
  wrapEnabled: false,
  switching: false,
  outputVisible: false,
  compilerPath: null,
  compilerVersion: '',
  language: {
    client: null,
    status: { state: 'idle', message: '等待打开 C++ 文件', version: '', path: null },
    diagnostics: new Map()
  },
  runMode: 'panel',
  sanitizerAvailable: null,
  autoSaving: false,
  cf: { workspace: '', bindings: new Map(), submitting: false, tracker: null },
  sidebarView: 'explorer',
  lint: { timer: null, seq: 0, lastChecked: new Map() },
  tests: {
    cases: [],
    mode: 'cases',
    timeLimitMs: 1000,
    running: false,
    abort: false,
    runToken: 0,
    runKey: null,
    manualInput: '',
    fileInfo: null,
    lastResult: null,
    statusText: '',
    problemInfo: null
  },
  testsByFile: new Map(),
  lastCompiled: new Map(),
  stress: {
    sourceKey: null,
    generatorPath: null,
    answerPath: null,
    generatorExists: false,
    answerExists: false,
    rounds: 100,
    timeLimitMs: 1000,
    memoryLimitMB: 512,
    running: false,
    runToken: 0,
    activeRunIds: new Set(),
    currentRound: 0,
    status: 'idle',
    statusText: '',
    result: null,
    fileCheckToken: 0
  },
  stressByFile: new Map(),
  debug: {
    status: 'idle',
    targetFile: null,
    launchToken: 0,
    breakpoints: new Map(),
    decorationIds: new Map(),
    breakpointDecorationCount: new Map(),
    variables: [],
    frames: [],
    currentFrame: null,
    exception: null,
    exceptionWidget: null,
    hoverCache: new Map(),
    output: ''
  }
};

let term;

const LINT_DEBOUNCE_MS = 800;
const MAX_LINT_SIZE = 1500000;
const AUTOSAVE_INTERVAL_MS = 30000;

const TEST_STATUS_TEXT = {
  AC: '通过',
  WA: '答案错误',
  TLE: '超时',
  RE: '运行错误',
  running: '运行中'
};

const CRASH_CODES = {
  0xC0000005: '访问冲突（野指针 / 数组越界）',
  0xC00000FD: '栈溢出（无限递归或数组过大）',
  0xC0000409: '未处理异常或断言失败',
  0xC000001D: '非法指令',
  0xC0000094: '整数除零',
  0xC0000095: '整数溢出',
  0x80000003: '断点触发',
  0xC000001B: '浮点异常'
};

function crashName(code) {
  const c = code >>> 0;
  return CRASH_CODES[c] || (c >= 0xC0000000 ? 'Windows 崩溃（0x' + c.toString(16).toUpperCase() + '）' : null);
}

function classifyCrash(exitCode, stderr) {
  const code = exitCode >>> 0;
  const s = String(stderr || '');
  const sl = s.toLowerCase();

  // 1) libstdc++ 容器断言（operator[] 越界等，_GLIBCXX_ASSERTIONS / 默认断言）
  if (sl.includes('assertion') && sl.includes('stl_vector.h')) {
    return 'vector 越界（operator[] 越界访问，断言检查触发）';
  }
  if (sl.includes('assertion') && sl.includes('stl_deque.h')) {
    return 'deque 越界（operator[] 越界访问，断言检查触发）';
  }
  if (sl.includes('assertion') && sl.includes('stl_map.h')) {
    return 'map 越界（断言检查触发）';
  }
  if (sl.includes('assertion') && sl.includes('stl_unordered')) {
    return 'unordered_map/set 越界（断言检查触发）';
  }

  // 2) 未捕获异常（terminate）
  if (sl.includes('terminate called after throwing')) {
    const typeMatch = /instance of '([^']+)'/.exec(s);
    const type = typeMatch ? typeMatch[1] : null;
    const whatMatch = /what\(\):\s*([^\n]+)/i.exec(s);
    const what = whatMatch ? whatMatch[1].trim() : '';
    if (sl.includes('vector::_m_range_check')) return 'vector 越界（at() 越界访问）';
    if (sl.includes('basic_string::at') || sl.includes('string::at')) return 'string 越界（at() 越界访问）';
    if (sl.includes('map::at') || sl.includes('unordered_map::at')) return 'map 越界（at() 越界访问）';
    if (sl.includes('out_of_range')) return '容器越界（at() 越界访问）';
    if (sl.includes('bad_alloc')) return '内存分配失败（数组过大或内存不足）';
    if (sl.includes('length_error')) return '容器长度错误（length_error）';
    if (type) return '未捕获异常：' + type + (what ? '（' + what + '）' : '');
    return '未捕获异常（程序抛出异常但未处理）';
  }

  // 3) 经典 assert
  const assertMatch = /Assertion failed:\s*([^,]+),\s*file\s+([^,]+),\s*line\s+(\d+)/i.exec(s);
  if (assertMatch) {
    const file = assertMatch[2].trim().split(/[\\/]/).pop();
    return '断言失败：' + assertMatch[1].trim() + '（' + file + ':' + assertMatch[3] + '）';
  }
  if (sl.includes('assertion failed') || sl.includes('assertion')) {
    const m = /Assertion[^\n]*/.exec(s);
    return '断言失败：' + (m ? m[0].replace(/\s+/g, ' ') : '未给出条件');
  }

  // 4) 其他崩溃类型
  if (code === 0xC00000FD || s.includes('stack overflow')) {
    return '栈溢出（无限递归或栈上数组过大）';
  }
  if (sl.includes('stack smashing detected')) {
    return '缓冲区溢出（栈破坏检测）';
  }
  if (code === 0xC0000005) {
    return '数组越界或野指针（访问冲突）';
  }
  if (code === 0xC0000409) {
    return '未处理异常或断言失败（无错误信息）';
  }
  if (CRASH_CODES[code]) return CRASH_CODES[code];
  if (code >= 0xC0000000) {
    return '其他错误（Windows 崩溃 0x' + code.toString(16).toUpperCase() + '）';
  }
  return '其他错误（退出码 ' + exitCode + '）';
}

const THEME = {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6a737d', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'c678dd' },
    { token: 'keyword.preprocessor', foreground: 'e5c07b' },
    { token: 'preprocessor', foreground: 'e5c07b' },
    { token: 'type', foreground: 'e5c07b' },
    { token: 'string', foreground: '98c379' },
    { token: 'number', foreground: 'd19a66' },
    { token: 'operator', foreground: '56b6c2' },
    { token: 'delimiter', foreground: 'abb2bf' },
    { token: 'identifier', foreground: 'abb2bf' },
    { token: 'function', foreground: '61afef' },
    { token: 'variable', foreground: 'e06c75' },
    { token: 'predefined', foreground: 'e06c75' }
  ],
  colors: {
    'editor.background': '#1e1f24',
    'editor.foreground': '#abb2bf',
    'editor.lineHighlightBackground': '#282a31',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#3e4451aa',
    'editor.inactiveSelectionBackground': '#3e445166',
    'editor.selectionHighlightBackground': '#3a445577',
    'editor.wordHighlightBackground': '#3a4455',
    'editor.wordHighlightStrongBackground': '#3a4455',
    'editor.rangeHighlightBackground': '#3a445577',
    'editor.hoverHighlightBackground': '#3a4455',
    'editorCursor.foreground': '#61afef',
    'editorIndentGuide.background1': '#2c2e36',
    'editorIndentGuide.activeBackground1': '#4a4e5a',
    'editorBracketHighlight.foreground1': '#61afef',
    'editorBracketHighlight.foreground2': '#c678dd',
    'editorBracketHighlight.foreground3': '#98c379',
    'editorBracketHighlight.foreground4': '#e06c75',
    'editorBracketHighlight.foreground5': '#d19a66',
    'editorBracketHighlight.foreground6': '#56b6c2',
    'editorBracketPairGuide.background1': '#3a3f4b',
    'editorBracketPairGuide.background2': '#3a3f4b',
    'editorBracketPairGuide.activeBackground1': '#61afef',
    'editorBracketPairGuide.activeBackground2': '#c678dd',
    'editorError.foreground': '#f14c4c',
    'editorError.border': '#00000000',
    'editorWarning.foreground': '#e2c08d',
    'editorWarning.border': '#00000000',
    'editorInfo.foreground': '#4da3ff',
    'editorInfo.border': '#00000000',
    'editorGutter.background': '#1e1f24',
    'editorLineNumber.foreground': '#495061',
    'editorActiveLineNumber.foreground': '#c8ccd4',
    'editorWidget.background': '#25262b',
    'editorWidget.border': '#3a3f4b',
    'editorSuggestWidget.background': '#25262b',
    'editorSuggestWidget.border': '#3a3f4b',
    'editorSuggestWidget.selectedBackground': '#3a3f4b',
    'editorSuggestWidget.selectedForeground': '#ffffff',
    'editorSuggestWidget.focusHighlightForeground': '#4da3ff',
    'editorHoverWidget.background': '#25262b',
    'editorHoverWidget.border': '#3a3f4b',
    'editorStickyScroll.background': '#1a1b1f',
    'editorStickyScrollHover.background': '#23242a',
    'editor.findMatchBackground': '#4d5a78',
    'editor.findMatchHighlightBackground': '#3d4460',
    'editor.findRangeHighlightBackground': '#3d4460',
    'input.background': '#25262b',
    'input.foreground': '#c8ccd4',
    'input.border': '#3a3f4b',
    'inputOption.activeBackground': '#3a3f4b',
    'list.hoverBackground': '#2b2d34',
    'list.activeSelectionBackground': '#3a3f4b',
    'list.activeSelectionForeground': '#ffffff',
    'list.focusBackground': '#3a3f4b',
    'list.highlightForeground': '#4da3ff',
    'widget.shadow': '#00000088',
    'scrollbarSlider.background': '#3a3f4b88',
    'scrollbarSlider.hoverBackground': '#4a4f5a99',
    'scrollbarSlider.activeBackground': '#5a5f6aaa'
  }
};

const EDITOR_OPTIONS = {
  model: null,
  theme: 'cpp-dark',
  language: 'cpp',
  automaticLayout: true,
  fontSize: 14,
  fontFamily: "'Cascadia Code', 'Cascadia Mono', Consolas, 'Courier New', monospace",
  fontLigatures: true,
  tabSize: 4,
  insertSpaces: true,
  autoIndent: 'full',
  autoClosingBrackets: 'languageDefined',
  autoClosingQuotes: 'languageDefined',
  autoSurround: 'languageDefined',
  bracketPairColorization: { enabled: true },
  guides: {
    bracketPairs: true,
    indentation: true,
    highlightActiveIndentation: true
  },
  minimap: { enabled: true, scale: 1 },
  scrollBeyondLastLine: false,
  smoothScrolling: true,
  cursorBlinking: 'smooth',
  cursorSmoothCaretAnimation: 'on',
  renderLineHighlight: 'all',
  padding: { top: 10 },
  wordWrap: 'off',
  folding: true,
  stickyScroll: { enabled: true },
  tabCompletion: 'off',
  quickSuggestions: { other: true, comments: false, strings: false },
  wordBasedSuggestions: 'off',
  renderWhitespace: 'selection',
  fixedOverflowWidgets: true,
  glyphMargin: true
};

// ---------- 工具 ----------
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function pathBase(p) {
  return String(p).split(/[\\/]/).pop();
}

function pathDir(p) {
  return String(p).replace(/[\\/][^\\/]*$/, '') || '.';
}

function sameFilePath(left, right) {
  return !!left && !!right &&
    String(left).replace(/\\/g, '/').toLowerCase() === String(right).replace(/\\/g, '/').toLowerCase();
}

function activeTab() {
  return state.tabs.find((t) => t.key === state.activeKey);
}

function toast(msg, type = 'ok') {
  const host = $('toast-host');
  if (!host) return;
  // 同一条消息已在展示中时不再重复弹出（companion 会重复推送同一数据）
  if (Array.from(host.children).some((el) => el.textContent === msg)) return;
  // 最多同时保留 4 条，避免堆叠
  while (host.children.length >= 4) host.firstChild.remove();
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }, 2400);
}
window.__showToast = toast;

const pendingEditorActions = [];
function whenEditorReady(fn) {
  if (state.editor) {
    fn();
    return;
  }
  pendingEditorActions.push(fn);
}

function flushPendingEditorActions() {
  const queue = pendingEditorActions.splice(0);
  for (const fn of queue) {
    try {
      fn();
    } catch (err) {
      console.error('pending action failed', err);
    }
  }
}

let wasInSnippet = false;
let snippetWatchTimer = null;

// 片段编辑期间关闭 quickSuggestions（不创建补全会话），片段结束后恢复并清理残留会话
function guardSnippetSuggest() {
  if (!state.editor) return;
  let inSnippet = false;
  try {
    const c = state.editor.getContribution('snippetController2');
    inSnippet = !!(c && c.isInSnippet && c.isInSnippet());
  } catch {
    /* 忽略 */
  }
  if (inSnippet !== wasInSnippet) {
    if (inSnippet) {
      state.editor.updateOptions({
        quickSuggestions: { other: false, comments: false, strings: false }
      });
    } else if (wasInSnippet) {
      state.editor.updateOptions({
        quickSuggestions: { other: true, comments: false, strings: false }
      });
      // 清理可能残留的补全会话
      try {
        const sc = state.editor.getContribution('editor.contrib.suggestController');
        if (sc && sc.cancelSuggestWidget) sc.cancelSuggestWidget();
      } catch {
        /* 忽略 */
      }
      state.editor.trigger('snippet-guard', 'hideSuggestWidget', {});
    }
  }
  wasInSnippet = inSnippet;
}

function startSnippetWatcher() {
  if (snippetWatchTimer) return;
  snippetWatchTimer = setInterval(guardSnippetSuggest, 200);
}

function showModal({ title, body, bodyHtml, buttons }) {
  return new Promise((resolve) => {
    const root = $('modal-root');
    root.innerHTML = '';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog';
    const h = document.createElement('h3');
    h.textContent = title;
    const b = document.createElement('div');
    b.className = 'modal-body';
    if (bodyHtml) b.innerHTML = bodyHtml;
    else b.textContent = body;
    const btns = document.createElement('div');
    btns.className = 'modal-btns';
    const cleanup = () => overlay.remove();
    for (const btn of buttons) {
      const el = document.createElement('button');
      el.textContent = btn.label;
      if (btn.kind === 'primary') el.classList.add('primary');
      el.addEventListener('click', () => { cleanup(); resolve(btn.id); });
      btns.appendChild(el);
    }
    overlay.addEventListener('mousedown', (ev) => {
      if (ev.target === overlay) { cleanup(); resolve(null); }
    });
    dialog.appendChild(h);
    dialog.appendChild(b);
    dialog.appendChild(btns);
    overlay.appendChild(dialog);
    root.appendChild(overlay);
  });
}

// ---------- 标签页 ----------
function subscribeModel(tab) {
  tab.model.onDidChangeContent(() => {
    if (state.switching) return;
    trackDebugBreakpointLines(tab);
    if (!tab.dirty) {
      tab.dirty = true;
      renderTabs();
      updateWindowTitle();
    }
  });
}

function addTab(key, name, content) {
  if (state.models.has(key)) {
    activateTab(key);
    return;
  }
  const uri = key.startsWith('untitled') ? undefined : monaco.Uri.file(key);
  const model = monaco.editor.createModel(content || '', 'cpp', uri);
  const tab = { key, path: key.startsWith('untitled') ? null : key, name, dirty: false, model };
  state.models.set(key, model);
  state.tabs.push(tab);
  subscribeModel(tab);
  renderTabs();
  activateTab(key);
}

function activateTab(key) {
  const tab = state.tabs.find((t) => t.key === key);
  if (!tab) return;
  if (state.activeKey === key) {
    state.editor.focus();
    return;
  }
  const prev = activeTab();
  if (prev && prev.key !== key) cancelTestsForTab(prev.key);
  const prevStressKey = stressSourceKeyForTab(prev);
  const nextStressKey = stressSourceKeyForTab(tab);
  if (prevStressKey && prevStressKey !== nextStressKey) cancelStressRun(prevStressKey, false);
  if (prev) state.viewStates.set(prev.key, state.editor.saveViewState());
  state.activeKey = key;
  state.switching = true;
  state.editor.setModel(tab.model);
  state.switching = false;
  const vs = state.viewStates.get(key);
  if (vs) state.editor.restoreViewState(vs);
  else state.editor.setPosition({ lineNumber: 1, column: 1 });
  state.editor.focus();
  renderTabs();
  updateStatusFile(tab);
  updateWindowTitle();
  loadCasesForActiveTab();
  loadStressForActiveTab();
  refreshDebugDecorations();
  updateDebugExceptionWidget();
}

function cancelTestsForTab(key) {
  if (!key || state.tests.runKey !== key) return;
  state.tests.abort = true;
  state.tests.runToken += 1;
  state.tests.runKey = null;
  state.tests.running = false;
  state.tests.statusText = '';
}

async function detachClosedTabPanels(tab, wasActive) {
  cancelTestsForTab(tab.key);
  const closedStressKey = stressSourceKeyForTab(tab);
  if (tab.path && sameFilePath(tab.path, closedStressKey)) {
    cancelStressRun(closedStressKey, false);
    state.stressByFile.delete(closedStressKey);
    if (sameFilePath(state.stress.sourceKey, closedStressKey)) clearStressState();
    if (state.sidebarView === 'stress') showSidebarView('explorer');
  }
  state.lint.lastChecked.delete(tab.model.id);
  if (wasActive) {
    clearTimeout(state.lint.timer);
    state.lint.timer = null;
    state.lint.seq += 1;
  }

  const debugFrameFile = state.debug.currentFrame && state.debug.currentFrame.file;
  const ownsDebugSession = !!tab.path && (
    sameDebugPath(tab.path, state.debug.targetFile) ||
    sameDebugPath(tab.path, debugFrameFile)
  );
  if (ownsDebugSession && state.debug.status !== 'idle') {
    state.debug.launchToken += 1;
    try {
      await window.editorAPI.debugStop();
    } catch (error) {
      toast('关闭文件时停止调试失败：' + error.message, 'error');
    }
    state.debug.targetFile = null;
    setDebugStatus('idle', '已停止');
    clearDebugPauseData();
  }

  // 测试与调试视图都依赖活动源文件。关闭当前文件后返回资源管理器，
  // 防止旧题目的面板和已经失效的操作按钮继续留在左侧。
  if (wasActive && (state.sidebarView === 'tests' || state.sidebarView === 'stress' || state.sidebarView === 'debug')) {
    showSidebarView('explorer');
  }
}

function closeTab(key) {
  return (async () => {
    const idx = state.tabs.findIndex((t) => t.key === key);
    if (idx < 0) return;
    const tab = state.tabs[idx];
    if (tab.dirty) {
      const choice = await showModal({
        title: '未保存的更改',
        body: `“${tab.name}” 已修改但尚未保存，是否保存？`,
        buttons: [
          { id: 'save', label: '保存', kind: 'primary' },
          { id: 'discard', label: '不保存' },
          { id: 'cancel', label: '取消' }
        ]
      });
      if (!choice || choice === 'cancel') return;
      if (choice === 'save') {
        const ok = await saveTab(tab);
        if (!ok) return;
      }
    }
    const wasActive = state.activeKey === key;
    const nextTab = state.tabs[idx + 1] || state.tabs[idx - 1];
    await detachClosedTabPanels(tab, wasActive);
    state.tabs.splice(idx, 1);
    state.models.delete(key);
    state.viewStates.delete(key);
    state.debug.decorationIds.delete(key);
    state.debug.breakpointDecorationCount.delete(key);
    tab.model.dispose();
    if (state.tabs.length === 0) {
      state.activeKey = null;
      state.editor.setModel(null);
      renderTabs();
      updateStatusFile(null);
      updateWindowTitle();
      loadCasesForActiveTab();
      loadStressForActiveTab();
      refreshDebugDecorations();
      updateDebugExceptionWidget();
    } else if (wasActive) {
      activateTab(nextTab.key);
    } else {
      renderTabs();
    }
  })();
}

function cycleTab(dir) {
  if (state.tabs.length < 2) return;
  const idx = state.tabs.findIndex((t) => t.key === state.activeKey);
  const next = state.tabs[(idx + dir + state.tabs.length) % state.tabs.length];
  activateTab(next.key);
}

function renderTabs() {
  const bar = $('tabbar');
  bar.innerHTML = '';
  if (state.tabs.length === 0) {
    document.body.classList.add('no-tabs');
    bar.classList.add('empty');
    return;
  }
  document.body.classList.remove('no-tabs');
  bar.classList.remove('empty');
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.key === state.activeKey ? ' active' : '') + (tab.dirty ? ' dirty' : '');
    el.title = tab.path || tab.name;
    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = tab.name;
    const close = document.createElement('span');
    close.className = 'tab-close';
    close.textContent = '×';
    close.title = '关闭';
    el.appendChild(name);
    el.appendChild(close);
    el.addEventListener('mousedown', (ev) => {
      if (ev.button === 1) {
        ev.preventDefault();
        closeTab(tab.key);
      }
    });
    el.addEventListener('click', () => activateTab(tab.key));
    close.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeTab(tab.key);
    });
    bar.appendChild(el);
  }
}

// ---------- 保存 ----------
async function finalizeSave(tab, res, opts) {
  opts = opts || {};
  if (!res) return false;
  if (res.error) {
    toast('保存失败：' + res.error, 'error');
    return false;
  }
  if (res.canceled) return false;
  if (!tab.path && res.path && res.path !== tab.key) {
    const oldKey = tab.key;
    const vs = state.editor.saveViewState();
    const newModel = monaco.editor.createModel(tab.model.getValue(), 'cpp', monaco.Uri.file(res.path));
    state.models.delete(oldKey);
    state.viewStates.delete(oldKey);
    tab.model.dispose();
    tab.model = newModel;
    tab.key = res.path;
    tab.path = res.path;
    tab.name = res.name || pathBase(res.path);
    if (state.activeKey === oldKey) state.activeKey = tab.key;
    state.models.set(tab.key, newModel);
    state.viewStates.set(tab.key, vs);
    state.editor.setModel(newModel);
    if (vs) state.editor.restoreViewState(vs);
    subscribeModel(tab);
    // 迁移该文件的测试用例/题目信息到新路径
    const oldEntry = state.testsByFile.get(oldKey);
    if (oldEntry) {
      state.testsByFile.delete(oldKey);
      state.testsByFile.set(res.path, oldEntry);
      window.editorAPI.saveTests(Object.fromEntries(state.testsByFile));
    }
  }
  // 若保存的是 companion 导入过的题目文件，补建 题目→文件 绑定
  if (tab.path && state.tests.problemInfo && state.tests.problemInfo.url) {
    const u = state.tests.problemInfo.url;
    if (!state.cf.bindings.has(u)) {
      state.cf.bindings.set(u, { path: tab.path });
      window.editorAPI.cfSetBinding({ url: u, path: tab.path });
    }
  }
  tab.dirty = false;
  renderTabs();
  updateStatusFile(tab);
  updateWindowTitle();
  if (state.language.client) {
    state.language.client.saveModel(tab.model).catch((error) => {
      console.debug('[clangd] didSave unavailable:', error && error.message ? error.message : error);
    });
  }
  if (!opts.silent) toast('已保存 ' + tab.name, 'ok');
  return true;
}

async function saveTab(tab, opts) {
  const content = tab.model.getValue();
  const res = tab.path
    ? await window.editorAPI.saveFile(tab.path, content)
    : await window.editorAPI.saveFileAs(tab.name || 'untitled.cpp', content);
  return finalizeSave(tab, res, opts);
}

async function saveTabAs(tab) {
  const res = await window.editorAPI.saveFileAs(tab.path || tab.name || 'untitled.cpp', tab.model.getValue());
  return finalizeSave(tab, res);
}

async function saveAllDirty({ silent = true } = {}) {
  if (state.autoSaving) return { saved: 0, skipped: 0, busy: true };
  state.autoSaving = true;
  try {
    const dirty = state.tabs.filter((t) => t.dirty && t.path);
    let saved = 0;
    let skipped = 0;
    for (const tab of dirty) {
      if (await saveTab(tab, { silent })) saved++;
      else skipped++;
    }
    return { saved, skipped, total: dirty.length };
  } finally {
    state.autoSaving = false;
  }
}

// ---------- 打开文件 / 文件夹 ----------
async function openFilePath(p) {
  const existing = state.tabs.find((tab) => tab.path && sameFilePath(tab.path, p));
  if (existing) {
    activateTab(existing.key);
    return existing;
  }
  const data = await window.editorAPI.readFile(p);
  if (!data) return;
  if (data.error) {
    toast('无法读取文件：' + data.error, 'error');
    return;
  }
  addTab(data.path, data.name, data.content);
  return state.tabs.find((tab) => tab.path && sameFilePath(tab.path, data.path)) || null;
}

async function openFileDialog() {
  const res = await window.editorAPI.openFile();
  if (!res || res.canceled) return;
  if (res.error) {
    toast('无法读取文件：' + res.error, 'error');
    return;
  }
  whenEditorReady(() => addTab(res.path, res.name, res.content));
}

async function openFolderDialog() {
  const res = await window.editorAPI.openFolder();
  if (!res || res.canceled) return;
  await loadFolder(res.path);
}

function newFile() {
  state.untitledCounter += 1;
  const key = 'untitled-' + state.untitledCounter;
  const name = 'untitled' + (state.untitledCounter > 1 ? state.untitledCounter : '') + '.cpp';
  addTab(key, name, '');
}

// ---------- 文件树 ----------
async function loadFolder(rootPath) {
  const res = await window.editorAPI.listDir(rootPath, 3);
  if (!res || res.error) {
    toast('无法打开文件夹', 'error');
    return;
  }
  state.folderRoot = rootPath;
  showSidebarView('explorer'); // 打开文件夹后自动切到资源管理器视图
  renderTree(res);
  updateExplorerActions();
}

function renderTree(data) {
  const rootEl = $('tree-root');
  rootEl.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'tree-node dir root expanded';
  header.innerHTML =
    `<span class="arrow"></span><span class="icon">${ICONS.folderOpen}</span><span class="label">${escapeHtml(data.name)}</span>`;
  header.title = data.root;
  const rootActions = document.createElement('span');
  rootActions.className = 'tree-actions';
  rootActions.appendChild(actionBtn('＋', '新建文件', () => newFileAt(data.root)));
  rootActions.appendChild(actionBtn('▾', '新建文件夹', () => newFolderAt(data.root)));
  header.appendChild(rootActions);
  const ul = document.createElement('ul');
  ul.className = 'tree-children';
  header.appendChild(ul);
  rootEl.appendChild(header);
  buildTreeRows(data.children || [], ul);
  header.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    showNodeContextMenu(ev.clientX, ev.clientY, {
      path: data.root,
      name: data.name,
      isDir: true
    });
  });
  header.addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleFolder(header, { path: data.root, name: data.name, isDir: true, children: data.children }, ul);
  });
}

function buildTreeRows(children, ul) {
  for (const node of children) {
    const li = document.createElement('li');
    const icon = node.isDir ? ICONS.folder : ICONS.file;
    const arrow = node.isDir
      ? '<span class="arrow"></span>'
      : '<span class="arrow spacer"></span>';
    li.className = 'tree-node ' + (node.isDir ? 'dir' : 'file');
    li.innerHTML = arrow + `<span class="icon">${icon}</span><span class="label">${escapeHtml(node.name)}</span>`;
    const label = li.querySelector('.label');
    label.title = node.path;
    li.dataset.path = node.path;
    const actions = document.createElement('span');
    actions.className = 'tree-actions';
    if (node.isDir) {
      actions.appendChild(actionBtn('＋', '新建文件', () => newFileAt(node.path)));
      actions.appendChild(actionBtn('▾', '新建文件夹', () => newFolderAt(node.path)));
    }
    actions.appendChild(actionBtn('✎', '重命名', () => renameNode(node)));
    actions.appendChild(actionBtn('🗑', '删除', () => deleteNode(node)));
    li.appendChild(actions);
    li.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      showNodeContextMenu(ev.clientX, ev.clientY, node);
    });
    const dot = node.name.lastIndexOf('.');
    if (!node.isDir && dot > 0) li.dataset.ext = node.name.slice(dot + 1).toLowerCase();
    ul.appendChild(li);
    if (node.isDir) {
      const childUl = document.createElement('ul');
      childUl.className = 'tree-children';
      li.appendChild(childUl);
      if (node.children && node.children.length) buildTreeRows(node.children, childUl);
      li.addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleFolder(li, node, childUl);
      });
    } else {
      li.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openFilePath(node.path);
      });
    }
  }
}

async function toggleFolder(li, node, childUl) {
  if (li.classList.contains('expanded')) {
    li.classList.remove('expanded');
    return;
  }
  li.classList.add('expanded');
  if (node.children === null) {
    const kids = await window.editorAPI.listChildren(node.path);
    if (kids && !kids.error && kids.length) {
      node.children = kids;
      childUl.innerHTML = '';
      buildTreeRows(kids, childUl);
    }
  }
}

// ---------- 资源管理器：新建 / 重命名 / 删除 ----------
function pathDirOf(p) {
  const s = String(p);
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return i > 0 ? s.slice(0, i) : s;
}

function joinPath(dir, name) {
  return String(dir).replace(/[\\/]+$/, '') + '\\' + name;
}

function inputModal(title, label, defaultValue) {
  return new Promise((resolve) => {
    const root = $('modal-root');
    root.innerHTML = '';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog';
    const h = document.createElement('h3');
    h.textContent = title;
    const l = document.createElement('div');
    l.className = 'tc-form-label';
    l.textContent = label;
    const input = document.createElement('input');
    input.className = 'tc-form-input';
    input.value = defaultValue || '';
    input.select();
    const btns = document.createElement('div');
    btns.className = 'modal-btns';
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => {
      overlay.remove();
      resolve(null);
    });
    const ok = document.createElement('button');
    ok.className = 'primary';
    ok.textContent = '确定';
    ok.addEventListener('click', () => {
      overlay.remove();
      resolve(input.value.trim());
    });
    btns.appendChild(cancel);
    btns.appendChild(ok);
    dialog.appendChild(h);
    dialog.appendChild(l);
    dialog.appendChild(input);
    dialog.appendChild(btns);
    overlay.appendChild(dialog);
    overlay.addEventListener('mousedown', (ev) => {
      if (ev.target === overlay) {
        overlay.remove();
        resolve(null);
      }
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') ok.click();
      if (e.key === 'Escape') cancel.click();
    });
    root.appendChild(overlay);
    input.focus();
  });
}

function hideContextMenu() {
  $('ctx-menu').classList.add('hidden');
}

function showContextMenu(x, y, items) {
  const menu = $('ctx-menu');
  menu.innerHTML = '';
  for (const it of items) {
    if (it === '-') {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      menu.appendChild(sep);
    } else {
      const el = document.createElement('div');
      el.className = 'ctx-item' + (it.danger ? ' danger' : '');
      el.textContent = it.label;
      el.addEventListener('click', () => {
        hideContextMenu();
        it.action();
      });
      menu.appendChild(el);
    }
  }
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - rect.height - 8) + 'px';
}

function showNodeContextMenu(x, y, node) {
  const items = [];
  if (node.isDir) {
    items.push({ label: '新建文件', action: () => newFileAt(node.path) });
    items.push({ label: '新建文件夹', action: () => newFolderAt(node.path) });
    items.push('-');
  }
  items.push({ label: '重命名', action: () => renameNode(node) });
  items.push({ label: '删除', action: () => deleteNode(node), danger: true });
  showContextMenu(x, y, items);
}

function actionBtn(text, title, fn) {
  const b = document.createElement('button');
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    fn();
  });
  return b;
}

function saveExpandedPaths() {
  const set = new Set();
  document.querySelectorAll('#tree-root .tree-node.dir.expanded > .label').forEach((l) => {
    if (l.title) set.add(l.title);
  });
  return set;
}

function refreshTreeKeepExpanded() {
  const expanded = saveExpandedPaths();
  return loadFolder(state.folderRoot).then(() => {
    if (expanded.size) {
      document.querySelectorAll('#tree-root .tree-node.dir > .label').forEach((l) => {
        if (expanded.has(l.title)) {
          const li = l.closest('.tree-node');
          if (li && !li.classList.contains('expanded')) li.classList.add('expanded');
        }
      });
    }
  });
}

function updateExplorerActions() {
  const hasRoot = !!state.folderRoot;
  $('btn-new-file').disabled = !hasRoot;
  $('btn-new-folder').disabled = !hasRoot;
}

async function newFileAt(dirPath) {
  const name = await inputModal('新建文件', '文件名（如 solution.cpp）', 'main.cpp');
  if (!name) return;
  const p = joinPath(dirPath, name);
  const res = await window.editorAPI.createFile(p);
  if (res.error) {
    toast('创建失败：' + res.error, 'error');
    return;
  }
  await refreshTreeKeepExpanded();
  openFilePath(p);
}

async function newFolderAt(dirPath) {
  const name = await inputModal('新建文件夹', '文件夹名称', 'newfolder');
  if (!name) return;
  const p = joinPath(dirPath, name);
  const res = await window.editorAPI.createDir(p);
  if (res.error) {
    toast('创建失败：' + res.error, 'error');
    return;
  }
  await refreshTreeKeepExpanded();
}

function rekeyTab(tab, newPath) {
  const oldKey = tab.key;
  const vs = state.editor.getModel() === tab.model ? state.editor.saveViewState() : null;
  const content = tab.model.getValue();
  const newModel = monaco.editor.createModel(content, 'cpp', monaco.Uri.file(newPath));
  state.models.delete(oldKey);
  state.viewStates.delete(oldKey);
  tab.model.dispose();
  tab.model = newModel;
  tab.key = newPath;
  tab.path = newPath;
  tab.name = pathBase(newPath);
  if (state.activeKey === oldKey) {
    state.activeKey = tab.key;
    state.editor.setModel(newModel);
    if (vs) state.editor.restoreViewState(vs);
  }
  state.models.set(tab.key, newModel);
  const entry = state.testsByFile.get(oldKey);
  if (entry) {
    state.testsByFile.delete(oldKey);
    state.testsByFile.set(newPath, entry);
    window.editorAPI.saveTests(Object.fromEntries(state.testsByFile));
    if (entry.problem && entry.problem.url) {
      const u = entry.problem.url;
      if (state.cf.bindings.has(u)) {
        state.cf.bindings.set(u, { path: newPath });
        window.editorAPI.cfSetBinding({ url: u, path: newPath });
      }
    }
  }
  const oldStressKey = stressSourceKeyFromPath(oldKey);
  const newStressKey = stressSourceKeyFromPath(newPath);
  if (sameFilePath(oldKey, oldStressKey) && state.stressByFile.has(oldStressKey)) {
    const stressEntry = state.stressByFile.get(oldStressKey);
    state.stressByFile.delete(oldStressKey);
    state.stressByFile.set(newStressKey, stressEntry);
  }
  subscribeModel(tab);
  renderTabs();
  updateWindowTitle();
}

async function renameNode(node) {
  const name = await inputModal('重命名', '新名称', node.name);
  if (!name || name === node.name) return;
  const newPath = joinPath(pathDirOf(node.path), name);
  const res = await window.editorAPI.renamePath(node.path, newPath);
  if (res.error) {
    toast('重命名失败：' + res.error, 'error');
    return;
  }
  const sep = node.path.includes('\\') ? '\\' : '/';
  const prefix = node.path + sep;
  for (const t of [...state.tabs]) {
    if (t.path === node.path) rekeyTab(t, newPath);
    else if (node.isDir && t.path && t.path.startsWith(prefix)) {
      rekeyTab(t, t.path.replace(node.path, newPath));
    }
  }
  await refreshTreeKeepExpanded();
  toast('已重命名为 ' + name, 'ok');
}

async function deleteNode(node) {
  const kind = node.isDir ? '文件夹' : '文件';
  const choice = await showModal({
    title: '删除' + kind,
    body: (node.isDir ? '文件夹及其全部内容' : '文件') + '“' + node.name + '”将被移入回收站，确定删除？',
    buttons: [
      { id: 'del', label: '删除', kind: 'primary' },
      { id: 'cancel', label: '取消' }
    ]
  });
  if (choice !== 'del') return;
  const res = await window.editorAPI.deletePath(node.path);
  if (res.error) {
    toast('删除失败：' + res.error, 'error');
    return;
  }
  const sep = node.path.includes('\\') ? '\\' : '/';
  const prefix = node.path + sep;
  for (const t of [...state.tabs]) {
    if (t.path === node.path || (node.isDir && t.path && t.path.startsWith(prefix))) {
      await detachClosedTabPanels(t, state.activeKey === t.key);
      state.models.delete(t.key);
      state.viewStates.delete(t.key);
      state.debug.decorationIds.delete(t.key);
      state.debug.breakpointDecorationCount.delete(t.key);
      t.model.dispose();
      const idx = state.tabs.indexOf(t);
      if (idx >= 0) state.tabs.splice(idx, 1);
    }
  }
  if (!state.tabs.some((t) => t.key === state.activeKey)) {
    const next = state.tabs[0];
    state.activeKey = null;
    if (next) activateTab(next.key);
    else {
      state.editor.setModel(null);
      renderTabs();
      updateStatusFile(null);
      updateWindowTitle();
      loadCasesForActiveTab();
      loadStressForActiveTab();
      refreshDebugDecorations();
      updateDebugExceptionWidget();
    }
  } else {
    renderTabs();
  }
  await refreshTreeKeepExpanded();
  toast('已删除 ' + node.name, 'ok');
}

// ---------- UI 命令 ----------
function toggleSidebar() {
  state.sidebarVisible = !state.sidebarVisible;
  document.body.classList.toggle('sidebar-hidden', !state.sidebarVisible);
  setTimeout(() => state.editor && state.editor.layout(), 200);
}

function showSidebarView(name) {
  state.sidebarView = name;
  state.sidebarVisible = true;
  document.body.classList.remove('sidebar-hidden');
  document.body.classList.toggle('debug-view', name === 'debug');
  document.body.classList.toggle('stress-view', name === 'stress');
  ['explorer', 'tests', 'stress', 'debug'].forEach((v) => {
    const btn = $('ab-' + v);
    if (btn) btn.classList.toggle('active', v === name);
    const view = $('view-' + v);
    if (view) view.classList.toggle('active', v === name);
  });
  setTimeout(() => state.editor && state.editor.layout(), 200);
}

// ---------- 运行与调试 ----------
function normalizeDebugPath(value) {
  return String(value || '').replace(/\\/g, '/').toLowerCase();
}

function sameDebugPath(left, right) {
  return !!left && !!right && normalizeDebugPath(left) === normalizeDebugPath(right);
}

function debugBreakpointsFor(file) {
  const key = normalizeDebugPath(file);
  if (!state.debug.breakpoints.has(key)) state.debug.breakpoints.set(key, new Set());
  return state.debug.breakpoints.get(key);
}

function allDebugBreakpoints() {
  const items = [];
  for (const [normalizedFile, lines] of state.debug.breakpoints) {
    const tab = state.tabs.find((entry) => normalizeDebugPath(entry.path) === normalizedFile);
    const file = tab && tab.path ? tab.path : normalizedFile;
    for (const line of lines) items.push({ file, line });
  }
  return items.sort((a, b) => normalizeDebugPath(a.file).localeCompare(normalizeDebugPath(b.file)) || a.line - b.line);
}

async function syncDebugBreakpoints() {
  if (state.debug.status === 'idle' || state.debug.status === 'starting') return;
  try {
    await window.editorAPI.debugSetBreakpoints(allDebugBreakpoints());
  } catch (error) {
    toast('断点同步失败：' + error.message, 'error');
  }
}

function toggleBreakpointAt(lineNumber) {
  const tab = activeTab();
  if (!tab || !tab.path || !lineNumber) {
    toast('请先保存源文件再设置断点', 'error');
    return;
  }
  const lines = debugBreakpointsFor(tab.path);
  if (lines.has(lineNumber)) lines.delete(lineNumber);
  else lines.add(lineNumber);
  refreshDebugDecorations();
  renderDebugBreakpoints();
  syncDebugBreakpoints();
}

function refreshDebugDecorations() {
  if (!state.editor || typeof monaco === 'undefined') return;
  for (const tab of state.tabs) {
    const oldIds = state.debug.decorationIds.get(tab.key) || [];
    const decorations = [];
    if (tab.path) {
      for (const line of debugBreakpointsFor(tab.path)) {
        decorations.push({
          range: new monaco.Range(line, 1, line, 1),
          options: { glyphMarginClassName: 'debug-breakpoint-glyph', glyphMarginHoverMessage: { value: '断点' } }
        });
      }
    }
    const frame = state.debug.currentFrame;
    const exceptionFrame = state.debug.exception && state.debug.exception.frame;
    if (frame && tab.path && sameDebugPath(tab.path, frame.file) && frame.line > 0) {
      const isException = !!exceptionFrame && sameDebugPath(frame.file, exceptionFrame.file) && frame.line === exceptionFrame.line;
      decorations.push({
        range: new monaco.Range(frame.line, 1, frame.line, 1),
        options: {
          isWholeLine: true,
          className: isException ? 'debug-exception-line' : 'debug-current-line',
          glyphMarginClassName: isException ? 'debug-exception-glyph' : 'debug-current-line-glyph'
        }
      });
    }
    if (
      exceptionFrame && tab.path && sameDebugPath(tab.path, exceptionFrame.file) && exceptionFrame.line > 0 &&
      (!frame || !sameDebugPath(frame.file, exceptionFrame.file) || frame.line !== exceptionFrame.line)
    ) {
      decorations.push({
        range: new monaco.Range(exceptionFrame.line, 1, exceptionFrame.line, 1),
        options: {
          isWholeLine: true,
          className: 'debug-exception-line',
          glyphMarginClassName: 'debug-exception-glyph'
        }
      });
    }
    state.debug.decorationIds.set(tab.key, tab.model.deltaDecorations(oldIds, decorations));
    state.debug.breakpointDecorationCount.set(
      tab.key,
      tab.path ? debugBreakpointsFor(tab.path).size : 0
    );
  }
}

function trackDebugBreakpointLines(tab) {
  if (!tab || !tab.path) return;
  const ids = state.debug.decorationIds.get(tab.key) || [];
  const count = state.debug.breakpointDecorationCount.get(tab.key) || 0;
  if (!count) return;
  const moved = new Set();
  for (const id of ids.slice(0, count)) {
    const range = tab.model.getDecorationRange(id);
    if (range) moved.add(range.startLineNumber);
  }
  state.debug.breakpoints.set(normalizeDebugPath(tab.path), moved);
  renderDebugBreakpoints();
  syncDebugBreakpoints();
}

function setDebugStatus(status, text) {
  state.debug.status = status;
  const statusNode = $('debug-status');
  statusNode.className = state.debug.exception && status === 'paused' ? 'exception' : status;
  $('debug-status-text').textContent = text || ({
    idle: '未启动', starting: '正在启动…', running: '运行中', paused: '已暂停'
  }[status] || status);
  const paused = status === 'paused';
  const running = status === 'running';
  $('btn-debug-start').disabled = running || status === 'starting';
  $('btn-debug-pause').disabled = !running;
  $('btn-debug-next').disabled = !paused;
  $('btn-debug-step').disabled = !paused;
  $('btn-debug-finish').disabled = !paused;
  $('btn-debug-stop').disabled = status === 'idle';
}

function createDebugVariableNode(variable) {
  const node = document.createElement('div');
  node.className = 'debug-var-node';
  const main = document.createElement('div');
  main.className = 'debug-var-main';
  const expandable = !!variable.varObject && (
    (variable.children && variable.children.length > 0) || variable.numChildren > 0 || variable.hasMore
  );
  const toggle = document.createElement('button');
  toggle.className = 'debug-var-toggle' + (expandable ? '' : ' empty');
  toggle.textContent = '▶';
  toggle.title = expandable ? '展开' : '';
  const name = document.createElement('span');
  name.className = 'debug-var-name';
  name.textContent = variable.name || variable.expression || '?';
  name.title = name.textContent;
  const equals = document.createElement('span');
  equals.className = 'debug-var-equals';
  equals.textContent = '=';
  const value = document.createElement('span');
  value.className = 'debug-var-value';
  value.textContent = variable.value || '<无值>';
  value.title = variable.value || '';
  const type = document.createElement('span');
  type.className = 'debug-var-type';
  type.textContent = variable.type || '';
  type.title = variable.type || '';
  main.append(toggle, name, equals, value, type);
  node.appendChild(main);

  const children = document.createElement('div');
  children.className = 'debug-var-children';
  const renderChildren = () => {
    children.innerHTML = '';
    for (const child of variable.children || []) children.appendChild(createDebugVariableNode(child));
    if (!children.children.length) {
      const empty = document.createElement('div');
      empty.className = 'debug-var-loading';
      empty.textContent = '无子项';
      children.appendChild(empty);
    }
  };
  if (expandable) {
    node.appendChild(children);
    renderChildren();
    toggle.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (node.classList.contains('expanded')) {
        node.classList.remove('expanded');
        toggle.title = '展开';
        return;
      }
      node.classList.add('expanded');
      toggle.title = '收起';
      if ((!variable.children || variable.children.length === 0) && variable.varObject) {
        children.innerHTML = '<div class="debug-var-loading">正在读取…</div>';
        try {
          const result = await window.editorAPI.debugExpand(variable.varObject, 0, 100);
          if (result && result.error) throw new Error(result.error);
          variable.children = result && result.children ? result.children : [];
          variable.hasMore = !!(result && result.hasMore);
          renderChildren();
        } catch (error) {
          children.innerHTML = '';
          const failed = document.createElement('div');
          failed.className = 'debug-var-loading';
          failed.textContent = '读取失败：' + error.message;
          children.appendChild(failed);
        }
      }
    });
  }
  return node;
}

function renderDebugVariableGroup(id, variables, emptyText) {
  const host = $(id);
  host.innerHTML = '';
  if (!variables.length) {
    const empty = document.createElement('div');
    empty.className = 'debug-empty';
    empty.textContent = emptyText;
    host.appendChild(empty);
    return;
  }
  for (const variable of variables) host.appendChild(createDebugVariableNode(variable));
}

function renderDebugVariables() {
  const scalars = state.debug.variables.filter((variable) => !variable.isContainer);
  const containers = state.debug.variables.filter((variable) => variable.isContainer);
  $('debug-scalars-count').textContent = String(scalars.length);
  $('debug-containers-count').textContent = String(containers.length);
  const empty = state.debug.status === 'running' ? '程序运行中' : '尚未暂停';
  renderDebugVariableGroup('debug-scalars', scalars, empty);
  renderDebugVariableGroup('debug-containers', containers, empty);
}

function renderDebugStack() {
  const host = $('debug-stack');
  host.innerHTML = '';
  $('debug-stack-count').textContent = String(state.debug.frames.length);
  if (!state.debug.frames.length) {
    host.innerHTML = '<div class="debug-empty">尚未暂停</div>';
    return;
  }
  for (const frame of state.debug.frames) {
    const row = document.createElement('div');
    row.className = 'debug-frame' + (
      state.debug.currentFrame && frame.level === state.debug.currentFrame.level ? ' active' : ''
    );
    row.title = (frame.file || frame.from || '') + (frame.line ? ':' + frame.line : '');
    const fn = document.createElement('span');
    fn.className = 'debug-frame-func';
    fn.textContent = '#' + frame.level + '  ' + (frame.function || '<unknown>');
    const loc = document.createElement('span');
    loc.className = 'debug-frame-loc';
    loc.textContent = (frame.shortFile || pathBase(frame.file || frame.from || '')) + (frame.line ? ':' + frame.line : '');
    row.append(fn, loc);
    row.addEventListener('click', async () => {
      try {
        await window.editorAPI.debugSelectFrame(frame.level);
      } catch (error) {
        toast('无法切换栈帧：' + error.message, 'error');
      }
    });
    host.appendChild(row);
  }
}

async function revealDebugLocation(file, line) {
  if (!file || !line || !state.editor) return;
  let tab = state.tabs.find((entry) => sameDebugPath(entry.path, file));
  if (!tab) {
    await openFilePath(file);
    tab = state.tabs.find((entry) => sameDebugPath(entry.path, file));
  } else if (state.activeKey !== tab.key) {
    activateTab(tab.key);
  }
  if (!tab) return;
  state.editor.setPosition({ lineNumber: line, column: 1 });
  state.editor.revealLineInCenter(line);
  refreshDebugDecorations();
  updateDebugExceptionWidget();
}

function renderDebugBreakpoints() {
  const host = $('debug-breakpoints');
  host.innerHTML = '';
  const items = allDebugBreakpoints();
  $('debug-breakpoints-count').textContent = String(items.length);
  if (!items.length) {
    host.innerHTML = '<div class="debug-empty">暂无断点</div>';
    return;
  }
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'debug-breakpoint-row';
    row.title = item.file + ':' + item.line;
    const loc = document.createElement('span');
    loc.className = 'debug-breakpoint-loc';
    loc.textContent = pathBase(item.file) + ':' + item.line;
    row.appendChild(loc);
    row.addEventListener('click', () => revealDebugLocation(item.file, item.line));
    host.appendChild(row);
  }
}

function updateDebugExceptionWidget() {
  if (!state.editor || typeof monaco === 'undefined') return;
  if (!state.debug.exceptionWidget) {
    const dom = document.createElement('div');
    dom.className = 'debug-exception-widget';
    const widget = {
      dom,
      position: null,
      getId: () => 'cppeditor.debug.exception',
      getDomNode: () => dom,
      getPosition: () => widget.position
    };
    state.debug.exceptionWidget = widget;
    state.editor.addContentWidget(widget);
  }
  const widget = state.debug.exceptionWidget;
  const frame = state.debug.exception && state.debug.exception.frame
    ? state.debug.exception.frame
    : state.debug.currentFrame;
  const tab = activeTab();
  if (!state.debug.exception || !frame || !tab || !sameDebugPath(tab.path, frame.file)) {
    widget.position = null;
    state.editor.layoutContentWidget(widget);
    return;
  }
  const exception = state.debug.exception;
  widget.dom.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'debug-exception-widget-head';
  const title = document.createElement('span');
  title.textContent = exception.title || '发生运行时异常';
  const signal = document.createElement('span');
  signal.className = 'debug-exception-widget-signal';
  signal.textContent = exception.signal || 'RE';
  head.append(title, signal);
  const body = document.createElement('div');
  body.className = 'debug-exception-widget-body';
  const summary = document.createElement('div');
  summary.textContent = exception.summary || '程序异常停止';
  const detail = document.createElement('div');
  detail.className = 'debug-exception-widget-detail';
  detail.textContent = exception.meaning || '';
  body.append(summary, detail);
  widget.dom.append(head, body);
  widget.position = {
    position: { lineNumber: frame.line, column: 1 },
    preference: [monaco.editor.ContentWidgetPositionPreference.BELOW, monaco.editor.ContentWidgetPositionPreference.ABOVE]
  };
  state.editor.layoutContentWidget(widget);
}

function renderDebugException() {
  const host = $('debug-exception');
  const exception = state.debug.exception;
  host.classList.toggle('hidden', !exception);
  host.textContent = exception ? (exception.signal ? exception.signal + '：' : '') + exception.summary : '';
  updateDebugExceptionWidget();
}

function clearDebugPauseData() {
  state.debug.variables = [];
  state.debug.frames = [];
  state.debug.currentFrame = null;
  state.debug.exception = null;
  state.debug.hoverCache.clear();
  renderDebugVariables();
  renderDebugStack();
  renderDebugException();
  refreshDebugDecorations();
}

async function startDebugging() {
  if (state.debug.status === 'paused') {
    await runDebugAction('continue');
    return;
  }
  if (state.debug.status !== 'idle') return;
  const tab = activeTab();
  if (!tab) {
    toast('请先打开一个 C++ 源文件', 'error');
    return;
  }
  if (tab.dirty || !tab.path) {
    const saved = await saveTab(tab);
    if (!saved) return;
  }
  const launchToken = ++state.debug.launchToken;
  state.debug.targetFile = tab.path;
  showSidebarView('debug');
  clearDebugPauseData();
  setDebugStatus('starting', '正在编译调试版本…');
  setOutputVisible(true);
  switchPanelTab('build');
  clearOutput();
  appendOutput('正在以调试模式编译 ' + tab.name + ' …', 'cmd-line');
  try {
    const result = await window.editorAPI.debugStart({ file: tab.path, breakpoints: allDebugBreakpoints() });
    const tabStillOpen = state.tabs.some((entry) => entry.key === tab.key);
    if (launchToken !== state.debug.launchToken || !tabStillOpen) {
      if (result && result.ok) {
        try {
          await window.editorAPI.debugStop();
        } catch {
          /* 文件关闭后只需确保调试会话不再继续。 */
        }
      }
      return;
    }
    const command = (result.command || []).map((part) => part.includes(' ') ? '"' + part + '"' : part).join(' ');
    if (command) appendOutput('$ ' + command, 'cmd-line');
    if (!result.ok) {
      state.debug.targetFile = null;
      setDebugStatus('idle', '启动失败');
      setOpStatus('调试启动失败', 'error');
      if (result.error === 'debugger-not-found') {
        appendOutput('未找到与当前编译器配套的 gdb.exe。', 'err-line');
      } else {
        appendOutput(result.output || result.error || '无法启动调试器', 'err-line');
      }
      toast('调试启动失败', 'error');
      return;
    }
    setOpStatus('调试编译成功 ✓', 'ok');
    appendOutput(result.output || '（无警告）', 'ok-line');
  } catch (error) {
    if (launchToken !== state.debug.launchToken) return;
    state.debug.targetFile = null;
    setDebugStatus('idle', '启动失败');
    setOpStatus('调试启动失败', 'error');
    appendOutput(error.message, 'err-line');
  }
}

async function runDebugAction(action) {
  if (action === 'pause' && state.debug.status !== 'running') return;
  if (action !== 'pause' && state.debug.status !== 'paused') return;
  try {
    await window.editorAPI.debugAction(action);
  } catch (error) {
    toast('调试命令失败：' + error.message, 'error');
  }
}

async function stopDebugging() {
  state.debug.launchToken += 1;
  try {
    await window.editorAPI.debugStop();
    state.debug.targetFile = null;
  } catch (error) {
    toast('停止调试失败：' + error.message, 'error');
  }
}

async function handleDebugEvent(event) {
  if (!event || !event.type) return;
  if (event.type === 'started' || event.type === 'running') {
    setDebugStatus('running', '运行中');
    clearDebugPauseData();
    renderDebugVariables();
    return;
  }
  if (event.type === 'stopped') {
    state.debug.variables = event.variables || [];
    state.debug.frames = event.frames || [];
    state.debug.currentFrame = event.frame || null;
    state.debug.exception = event.exception || null;
    state.debug.hoverCache.clear();
    setDebugStatus('paused', state.debug.exception ? '运行时异常' : '已暂停');
    renderDebugVariables();
    renderDebugStack();
    renderDebugException();
    refreshDebugDecorations();
    showSidebarView('debug');
    if (event.frame && event.frame.file && event.frame.line) {
      await revealDebugLocation(event.frame.file, event.frame.line);
    }
    if (event.error) toast('变量读取不完整：' + event.error, 'error');
    return;
  }
  if (event.type === 'terminated') {
    const exception = event.exception || null;
    state.debug.targetFile = null;
    setDebugStatus('idle', event.stoppedByUser ? '已停止' : '调试结束');
    clearDebugPauseData();
    if (exception) {
      state.debug.exception = exception;
      renderDebugException();
      setDebugStatus('idle', '程序异常退出');
    }
  }
}

function registerDebugHoverProvider() {
  monaco.languages.registerHoverProvider('cpp', {
    provideHover: async (model, position) => {
      if (state.debug.status !== 'paused') return null;
      const frame = state.debug.currentFrame;
      if (frame && frame.file && model.uri && model.uri.scheme === 'file' && !sameDebugPath(model.uri.fsPath, frame.file)) {
        return null;
      }
      const word = model.getWordAtPosition(position);
      if (!word || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(word.word)) return null;
      let variable = state.debug.hoverCache.get(word.word);
      if (!variable) {
        try {
          variable = await window.editorAPI.debugEvaluate(word.word);
        } catch {
          return null;
        }
        if (!variable || variable.error || state.debug.status !== 'paused') return null;
        state.debug.hoverCache.set(word.word, variable);
      }
      const safe = (value) => String(value == null ? '' : value).replace(/`/g, '\\`');
      const contents = [
        { value: '**`' + safe(word.word) + '`**  `' + safe(variable.type || '') + '`' },
        { value: '值：`' + safe(variable.value || '<无值>') + '`' }
      ];
      if (variable.isContainer && variable.children && variable.children.length) {
        const preview = variable.children.slice(0, 30).map((child) =>
          '`' + safe(child.name) + '` = `' + safe(child.value || '<无值>') + '`'
        ).join('  \n');
        contents.push({ value: '**容器内容**  \n' + preview + (variable.children.length > 30 ? '  \n…' : '') });
      }
      return {
        range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
        contents
      };
    }
  });
}

// ---------- 更多菜单 ----------
function hideMoreMenu() {
  $('more-dropdown').classList.add('hidden');
}

function toggleMoreMenu() {
  $('more-dropdown').classList.toggle('hidden');
}

function updateMoreMenuRadios() {
  $('mm-mode-panel').classList.toggle('active', state.runMode === 'panel');
  $('mm-mode-console').classList.toggle('active', state.runMode === 'console');
}

function openMoreMenu() {
  updateMoreMenuRadios();
  toggleMoreMenu();
}

// ---------- 编译运行 ----------
function setOutputVisible(visible, ensure = true) {
  state.outputVisible = visible;
  document.body.classList.toggle('show-output', visible);
  term?.update(ensure);
  if (!visible && $('panel-term').classList.contains('active')) state.editor?.focus();
  setTimeout(() => state.editor && state.editor.layout(), 200);
}

function switchPanelTab(name, ensure = true) {
  document.querySelectorAll('.op-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.panel === name);
  });
  document.querySelectorAll('.op-pane').forEach((p) => {
    p.classList.toggle('active', p.id === 'panel-' + name);
  });
  term?.update(ensure);
}

function appendOutput(text, cls) {
  const el = $('output-content');
  const div = document.createElement('div');
  if (cls) div.className = cls;
  div.textContent = text;
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
}

function setOpStatus(text, cls) {
  const el = $('op-status');
  el.textContent = text;
  el.className = 'op-status' + (cls ? ' ' + cls : '');
}

function clearOutput() {
  $('output-content').innerHTML = '';
  setOpStatus('', '');
}

// ---------- 集成终端 ----------
async function runInPanel(exePath, cwd) {
  return term.run(exePath, cwd);
}

async function refreshRunMode() {
  const mode = await window.editorAPI.getRunMode();
  state.runMode = mode === 'console' ? 'console' : 'panel';
  updateMoreMenuRadios();
}

// ---------- 实时语法检查 ----------
function scheduleLint(model) {
  if (!model || model.isDisposed()) return;
  if (model.getValueLength() > MAX_LINT_SIZE) return;
  if (state.lint.lastChecked.get(model.id) === model.getVersionId()) return;
  clearTimeout(state.lint.timer);
  state.lint.timer = setTimeout(() => runLint(model), LINT_DEBOUNCE_MS);
}

async function runLint(model) {
  if (!model || model.isDisposed()) return;
  const seq = ++state.lint.seq;
  const modelVersion = model.getVersionId();
  const file = model.uri ? model.uri.fsPath : null;
  const content = model.getValue();
  setProblemsState('正在检查语法…', 'checking');
  const res = await window.editorAPI.checkSyntax(file, content);
  if (
    seq !== state.lint.seq ||
    model.isDisposed() ||
    model.getVersionId() !== modelVersion
  ) return; // 丢弃其他模型或旧内容的过期结果
  state.lint.lastChecked.set(model.id, modelVersion);
  applyLintMarkers(model, res);
  renderProblems(model, res);
}

function applyLintMarkers(model, res) {
  const markers = [];
  if (res && res.diagnostics) {
    for (const d of res.diagnostics) {
      const severity =
        d.severity === 'error'
          ? monaco.MarkerSeverity.Error
          : d.severity === 'warning'
            ? monaco.MarkerSeverity.Warning
            : monaco.MarkerSeverity.Info;
      const lineText = model.getLineContent(d.line) || '';
      const startCol = Math.max(1, d.column);
      let endCol = startCol + 3;
      if (startCol <= lineText.length) {
        const wordMatch = /[A-Za-z_]\w*/.exec(lineText.slice(startCol - 1));
        if (wordMatch && wordMatch.index === 0) {
          endCol = startCol + Math.max(1, wordMatch[0].length);
        }
        // 无单词时向后扩展，让波浪线更醒目（最多 25 个字符）
        endCol = Math.min(Math.max(endCol, startCol + 4), lineText.length + 1, startCol + 25);
      }
      endCol = Math.max(endCol, startCol + 1);
      markers.push({
        severity,
        message: d.message,
        startLineNumber: d.line,
        startColumn: startCol,
        endLineNumber: d.line,
        endColumn: endCol
      });
    }
  }
  // clangd 负责输入后的即时反馈；GCC 结果到达后由唯一权威诊断接管，避免双层波浪线。
  if (res && !res.error) monaco.editor.setModelMarkers(model, 'clangd', []);
  monaco.editor.setModelMarkers(model, 'cpp-syntax', markers);
}

function setProblemsState(text, cls) {
  const el = $('problems-state');
  el.textContent = text;
  el.className = 'problems-state' + (cls ? ' problems-' + cls : '');
}

function renderProblems(model, res) {
  const list = $('problems-list');
  list.innerHTML = '';
  const tabBtn = document.querySelector('.op-tab[data-panel="problems"]');
  if (res && res.error) {
    if (tabBtn) tabBtn.textContent = '问题';
    setProblemsState('语法检查不可用：' + res.error, 'error');
    const row = document.createElement('div');
    row.className = 'problems-empty';
    row.textContent = '无法运行语法检查：' + res.error + '（可在“运行 → 选择 C++ 编译器…”中设置）';
    list.appendChild(row);
    if (!state.outputVisible) {
      setOutputVisible(true);
      switchPanelTab('problems');
    }
    return;
  }
  const diags = (res && res.diagnostics) || [];
  const errors = diags.filter((d) => d.severity === 'error').length;
  const warnings = diags.filter((d) => d.severity === 'warning').length;
  const infos = diags.filter((d) => d.severity === 'info').length;
  if (tabBtn) tabBtn.textContent = diags.length > 0 ? '问题 (' + diags.length + ')' : '问题';
  if (diags.length === 0) {
    setProblemsState('未检测到语法错误 ✓', 'ok');
    const empty = document.createElement('div');
    empty.className = 'problems-empty';
    empty.textContent = '当前文件没有语法错误。';
    list.appendChild(empty);
    return;
  }
  setProblemsState(
    errors + ' 个错误' + (warnings ? '，' + warnings + ' 个警告' : '') + (infos ? '，' + infos + ' 条提示' : ''),
    errors > 0 ? 'error' : 'ok'
  );
  for (const d of diags) {
    const row = document.createElement('div');
    row.className = 'problem-row';
    const dot = document.createElement('span');
    dot.className = 'p-dot ' + (d.severity === 'info' ? 'info' : d.severity);
    const msg = document.createElement('span');
    msg.className = 'p-msg';
    msg.textContent = d.message.replace(/\n/g, ' ');
    msg.title = d.message + '\n' + (model.uri ? model.uri.fsPath : '') + ':' + d.line + ':' + d.column;
    const pos = document.createElement('span');
    pos.className = 'p-pos';
    pos.textContent = '行 ' + d.line + '，列 ' + d.column;
    row.appendChild(dot);
    row.appendChild(msg);
    row.appendChild(pos);
    row.addEventListener('click', () => jumpToProblem(model, d));
    list.appendChild(row);
  }
  if (!state.outputVisible) {
    setOutputVisible(true);
    switchPanelTab('problems');
  }
}

function jumpToProblem(model, d) {
  if (!state.editor) return;
  const line = Math.min(d.line, model.getLineCount());
  const column = Math.max(1, Math.min(d.column, model.getLineContent(line).length + 1));
  state.editor.setPosition({ lineNumber: line, column });
  state.editor.revealPositionInCenter({ lineNumber: line, column });
  state.editor.focus();
}

// ---------- 测试系统 ----------
function testsKey() {
  const tab = activeTab();
  return tab ? tab.path || tab.key : null;
}

async function loadTestsStore() {
  const stored = await window.editorAPI.loadTests();
  state.testsByFile = new Map();
  let purged = false;
  for (const [k, v] of Object.entries(stored || {})) {
    if (k.startsWith('untitled-')) {
      purged = true; // 未命名标签页键不稳定，历史遗留数据直接丢弃
      continue;
    }
    if (Array.isArray(v)) {
      state.testsByFile.set(k, { cases: v, problem: null });
    } else {
      state.testsByFile.set(k, { cases: v.cases || [], problem: v.problem || null });
    }
  }
  if (purged) {
    window.editorAPI.saveTests(Object.fromEntries(state.testsByFile));
  }
}

function syncCasesToStore() {
  const key = testsKey();
  if (!key) return;
  state.testsByFile.set(key, {
    cases: state.tests.cases.map(({ name, input, expected }) => ({ name, input, expected })),
    problem: state.tests.problemInfo
  });
  // 未命名标签页的用例只在会话内保留，不写入持久化文件
  const persisted = {};
  for (const [k, v] of state.testsByFile) {
    if (!k.startsWith('untitled-')) persisted[k] = v;
  }
  window.editorAPI.saveTests(persisted);
}

function loadCasesForActiveTab() {
  const key = testsKey();
  const entry = key ? (state.testsByFile.get(key) || { cases: [], problem: null }) : { cases: [], problem: null };
  state.tests.problemInfo = entry.problem || null;
  state.tests.cases = (entry.cases || []).map((c) => ({
    name: c.name,
    input: c.input,
    expected: c.expected,
    status: null,
    elapsedMs: null,
    output: null,
    stderr: null,
    peakMemoryKB: null,
    diffLine: null,
    crashInfo: null,
    waNote: null
  }));
  state.tests.lastResult = null;
  state.tests.fileInfo = null;
  state.tests.manualInput = '';
  state.tests.statusText = '';
  renderTests();
}

function beginTestRun(tab) {
  const token = ++state.tests.runToken;
  state.tests.runKey = tab.key;
  state.tests.running = true;
  state.tests.abort = false;
  return token;
}

function isCurrentTestRun(token, key) {
  return token === state.tests.runToken &&
    state.tests.runKey === key &&
    state.tabs.some((tab) => tab.key === key);
}

function finishTestRun(token, key) {
  if (!isCurrentTestRun(token, key)) return false;
  state.tests.running = false;
  state.tests.runKey = null;
  state.tests.statusText = '';
  return true;
}

function addTestCase({ name, input, expected }) {
  state.tests.cases.push({
    name: name || '用例 ' + (state.tests.cases.length + 1),
    input: input || '',
    expected: expected || '',
    status: null,
    elapsedMs: null,
    output: null,
    stderr: null,
    peakMemoryKB: null,
    diffLine: null,
    crashInfo: null,
    waNote: null
  });
  syncCasesToStore();
  renderTests();
}

function removeTestCase(idx) {
  if (idx < 0 || idx >= state.tests.cases.length) return;
  state.tests.cases.splice(idx, 1);
  syncCasesToStore();
  renderTests();
}

async function editTestCase(idx) {
  const tc = state.tests.cases[idx];
  if (!tc) return;
  const data = await showTestCaseModal({
    title: '编辑测试用例',
    button: '保存',
    name: tc.name,
    input: tc.input,
    expected: tc.expected
  });
  if (!data) return;
  tc.name = data.name || tc.name;
  tc.input = data.input;
  tc.expected = data.expected;
  tc.status = null;
  tc.elapsedMs = null;
  tc.output = null;
  tc.stderr = null;
  tc.peakMemoryKB = null;
  tc.diffLine = null;
  tc.crashInfo = null;
  tc.waNote = null;
  syncCasesToStore();
  renderTests();
  toast('测试用例已更新', 'ok');
}

function normalizeOutput(s) {
  return String(s || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
}

function firstDiffLine(a, b) {
  const la = a.split('\n');
  const lb = b.split('\n');
  const n = Math.max(la.length, lb.length);
  for (let i = 0; i < n; i++) {
    if ((la[i] || '') !== (lb[i] || '')) return i + 1;
  }
  return null;
}

function fmtMem(kb) {
  if (kb == null || kb <= 0) return '';
  if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MB';
  return kb + ' KB';
}

function applyCaseResult(tc, res) {
  tc.elapsedMs = res.elapsedMs != null ? res.elapsedMs : 0;
  tc.output = res.output != null ? res.output : '';
  tc.stderr = res.stderr != null ? res.stderr : '';
  tc.peakMemoryKB = res.peakMemoryKB != null ? res.peakMemoryKB : null;
  tc.diffLine = null;
  tc.crashInfo = null;
  tc.waNote = null;
  if (res.error) {
    tc.status = 'RE';
    tc.crashInfo = res.message || res.error;
    return;
  }
  if (res.timedOut) {
    tc.status = 'TLE';
    return;
  }
  if (res.exitCode !== 0) {
    tc.status = 'RE';
    tc.crashInfo = classifyCrash(res.exitCode, res.stderr);
    return;
  }
  const expected = normalizeOutput(tc.expected);
  const actual = normalizeOutput(res.output);
  const hasStderr = tc.stderr.trim().length > 0;
  if (expected === actual && !hasStderr) {
    tc.status = 'AC';
  } else {
    tc.status = 'WA';
    if (hasStderr) {
      tc.waNote = '标准错误（stderr）有输出，按 WA 判定';
    } else {
      tc.diffLine = firstDiffLine(expected, actual);
    }
  }
}

async function ensureTestExe(tab) {
  if (!(await ensureCompiler())) return null;
  if (!state.tabs.includes(tab) || tab.model.isDisposed()) return null;
  if (tab.dirty) {
    const saved = await saveTab(tab);
    if (!saved) return null;
  }
  const key = tab.path || tab.key;
  const modelVersion = tab.model.getVersionId();
  const cached = state.lastCompiled.get(key);
  if (cached && cached.version === modelVersion) return cached;
  setOutputVisible(true);
  switchPanelTab('build');
  clearOutput();
  appendOutput('正在编译 ' + tab.name + ' …', 'cmd-line');
  setOpStatus('编译中…', 'running');
  const res = await window.editorAPI.compile(tab.path);
  if (!state.tabs.includes(tab) || tab.model.isDisposed()) return null;
  if (res.error === 'compiler-not-found') {
    setOpStatus('编译失败：未找到编译器', 'error');
    appendOutput('请通过“运行 → 选择 C++ 编译器…”手动指定 g++.exe。', 'err-line');
    return null;
  }
  const cmdLine = (res.command || []).map((c) => (c.includes(' ') ? '"' + c + '"' : c)).join(' ');
  appendOutput('$ ' + cmdLine, 'cmd-line');
  if (!res.ok) {
    setOpStatus('编译失败 ✗', 'error');
    appendOutput(res.output || '无输出', 'err-line');
    toast('编译失败，无法运行测试', 'error');
    return null;
  }
  setOpStatus('编译成功 ✓', 'ok');
  appendOutput(res.output || '（无警告）', 'ok-line');
  // 预热执行：新编译的 exe 首次运行会被系统扫描/冷启动拖慢，
  // 先空跑一次（空输入、短时限）吸收开销，避免第一个用例异常缓慢或误判 TLE
  await window.editorAPI.runTestCase(
    res.exePath,
    pathDir(tab.path || '.'),
    '',
    Math.min(state.tests.timeLimitMs || 1000, 1000)
  );
  if (!state.tabs.includes(tab) || tab.model.isDisposed()) return null;
  const entry = { version: modelVersion, exe: res.exePath };
  state.lastCompiled.set(key, entry);
  return entry;
}

async function runAllTests() {
  const tab = activeTab();
  if (!tab || state.tests.running) return;
  if (state.tests.cases.length === 0) {
    toast('请先添加测试用例', 'error');
    showSidebarView('tests');
    return;
  }
  const runToken = beginTestRun(tab);
  renderTests();
  const exe = await ensureTestExe(tab);
  if (!isCurrentTestRun(runToken, tab.key)) return;
  if (!exe) {
    finishTestRun(runToken, tab.key);
    renderTests();
    return;
  }
  showSidebarView('tests');
  state.tests.statusText = '';
  renderTests();
  const cwd = pathDir(tab.path || '.');
  const total = state.tests.cases.length;
  let pass = 0;
  for (let i = 0; i < total; i++) {
    if (state.tests.abort) break;
    const tc = state.tests.cases[i];
    tc.status = 'running';
    tc.elapsedMs = null;
    tc.output = null;
    tc.stderr = null;
    tc.peakMemoryKB = null;
    tc.diffLine = null;
    tc.crashInfo = null;
    tc.waNote = null;
    state.tests.statusText = '正在运行 ' + (i + 1) + '/' + total + ' …';
    renderTests();
    const res = await window.editorAPI.runTestCase(exe.exe, cwd, tc.input, state.tests.timeLimitMs);
    if (!isCurrentTestRun(runToken, tab.key)) return;
    applyCaseResult(tc, res);
    if (tc.status === 'AC') pass++;
    renderTests();
  }
  if (!finishTestRun(runToken, tab.key)) return;
  renderTests();
  toast('测试完成：' + pass + '/' + total + ' 通过', pass === total ? 'ok' : 'error');
}

async function runSingleCase(i) {
  const tab = activeTab();
  if (!tab || state.tests.running) return;
  const tc = state.tests.cases[i];
  if (!tc) return;
  const runToken = beginTestRun(tab);
  renderTests();
  const exe = await ensureTestExe(tab);
  if (!isCurrentTestRun(runToken, tab.key)) return;
  if (!exe) {
    finishTestRun(runToken, tab.key);
    renderTests();
    return;
  }
  showSidebarView('tests');
  tc.status = 'running';
  tc.elapsedMs = null;
  tc.output = null;
  tc.stderr = null;
  tc.peakMemoryKB = null;
  tc.diffLine = null;
  tc.crashInfo = null;
  tc.waNote = null;
  renderTests();
  const res = await window.editorAPI.runTestCase(exe.exe, pathDir(tab.path || '.'), tc.input, state.tests.timeLimitMs);
  if (!isCurrentTestRun(runToken, tab.key)) return;
  applyCaseResult(tc, res);
  if (!finishTestRun(runToken, tab.key)) return;
  renderTests();
}

async function runSingleInput() {
  const tab = activeTab();
  if (!tab || state.tests.running) return;
  let input = '';
  if (state.tests.mode === 'manual') {
    input = state.tests.manualInput;
  } else {
    if (!state.tests.fileInfo) {
      toast('请先选择输入文件', 'error');
      return;
    }
    input = state.tests.fileInfo.content;
  }
  const runToken = beginTestRun(tab);
  renderTests();
  const exe = await ensureTestExe(tab);
  if (!isCurrentTestRun(runToken, tab.key)) return;
  if (!exe) {
    finishTestRun(runToken, tab.key);
    renderTests();
    return;
  }
  showSidebarView('tests');
  const res = await window.editorAPI.runTestCase(exe.exe, pathDir(tab.path || '.'), input, state.tests.timeLimitMs);
  if (!isCurrentTestRun(runToken, tab.key)) return;
  if (!finishTestRun(runToken, tab.key)) return;
  state.tests.lastResult = res;
  renderTests();
}

function renderTestCaseBlock(label, text, cls) {
  const d = document.createElement('div');
  d.className = 'tc-block' + (cls ? ' ' + cls : '');
  const l = document.createElement('div');
  l.className = 'tc-block-label';
  l.textContent = label;
  const pre = document.createElement('pre');
  pre.textContent = text;
  d.appendChild(l);
  d.appendChild(pre);
  return d;
}

function renderTestCaseRow(tc, i) {
  const row = document.createElement('div');
  row.className = 'test-case ' + (tc.status || 'pending');
  // 测试后仅 AC 默认收起，其他结果展开以便直接查看失败原因与输出。
  if (tc.status && tc.status !== 'AC') row.classList.add('open');
  const head = document.createElement('div');
  head.className = 'tc-head';
  const badge = document.createElement('span');
  badge.className = 'tc-badge ' + (tc.status || 'pending');
  badge.textContent = tc.status ? tc.status.toUpperCase() : '未运行';
  badge.title = tc.status ? TEST_STATUS_TEXT[tc.status] : '尚未运行';
  const name = document.createElement('span');
  name.className = 'tc-name';
  name.textContent = tc.name;
  const time = document.createElement('span');
  time.className = 'tc-time';
  if (tc.elapsedMs != null) {
    time.textContent = tc.status === 'TLE'
      ? '>' + state.tests.timeLimitMs + ' ms'
      : tc.elapsedMs + ' ms';
    const mem = fmtMem(tc.peakMemoryKB);
    if (mem) time.textContent += ' · ' + mem;
  }
  const btnEdit = document.createElement('button');
  btnEdit.className = 'tc-btn';
  btnEdit.textContent = '✎';
  btnEdit.title = '编辑此用例';
  btnEdit.addEventListener('click', (ev) => {
    ev.stopPropagation();
    editTestCase(i);
  });
  const btnRun = document.createElement('button');
  btnRun.className = 'tc-btn';
  btnRun.textContent = '▶';
  btnRun.title = '运行此用例';
  btnRun.addEventListener('click', (ev) => {
    ev.stopPropagation();
    runSingleCase(i);
  });
  const btnDel = document.createElement('button');
  btnDel.className = 'tc-btn';
  btnDel.textContent = '×';
  btnDel.title = '删除此用例';
  btnDel.addEventListener('click', (ev) => {
    ev.stopPropagation();
    removeTestCase(i);
  });
  head.appendChild(badge);
  head.appendChild(name);
  head.appendChild(time);
  head.appendChild(btnEdit);
  head.appendChild(btnRun);
  head.appendChild(btnDel);
  const detail = document.createElement('div');
  detail.className = 'tc-detail';
  if (tc.status === 'WA' && tc.diffLine != null) {
    const diff = document.createElement('div');
    diff.className = 'tc-diff';
    diff.textContent = '首次输出不一致：第 ' + tc.diffLine + ' 行';
    detail.appendChild(diff);
  }
  if (tc.status === 'WA' && tc.waNote) {
    const note = document.createElement('div');
    note.className = 'tc-diff';
    note.textContent = tc.waNote;
    detail.appendChild(note);
  }
  if (tc.status === 'RE' && tc.crashInfo) {
    const crash = document.createElement('div');
    crash.className = 'tc-diff';
    crash.textContent = '运行错误：' + tc.crashInfo;
    detail.appendChild(crash);
  }
  if (tc.status === 'TLE') {
    const tle = document.createElement('div');
    tle.className = 'tc-diff';
    tle.textContent = '超过时限 ' + state.tests.timeLimitMs + ' ms，已强制终止';
    detail.appendChild(tle);
  }
  detail.appendChild(renderTestCaseBlock('输入', tc.input));
  detail.appendChild(renderTestCaseBlock('期望输出', tc.expected));
  detail.appendChild(renderTestCaseBlock('实际输出', tc.output != null ? tc.output : '（未运行）'));
  if (tc.stderr && tc.stderr.trim()) {
    detail.appendChild(renderTestCaseBlock('标准错误 (stderr)', tc.stderr, 'stderr'));
  }
  row.appendChild(head);
  row.appendChild(detail);
  head.addEventListener('click', () => row.classList.toggle('open'));
  return row;
}

function renderTestsStatus() {
  const el = $('tests-status');
  if (state.tests.statusText) {
    el.textContent = state.tests.statusText;
    el.className = '';
    return;
  }
  const counts = { AC: 0, WA: 0, TLE: 0, RE: 0, running: 0 };
  for (const c of state.tests.cases) {
    if (counts[c.status] != null) counts[c.status]++;
  }
  const parts = [];
  if (counts.running) parts.push('<span class="tsum running">运行中</span>');
  for (const k of ['AC', 'WA', 'TLE', 'RE']) {
    if (counts[k]) parts.push('<span class="tsum ' + k.toLowerCase() + '">' + k + ' ' + counts[k] + '</span>');
  }
  if (parts.length === 0) {
    el.textContent = '';
    el.className = '';
    return;
  }
  el.innerHTML = parts.join(' · ');
}

function renderSingleResult() {
  const st = $('tests-single-status');
  const out = $('tests-single-output');
  const r = state.tests.lastResult;
  if (!r) {
    st.textContent = '尚未运行';
    st.className = 'ts-label';
    out.textContent = '';
    return;
  }
  if (r.error) {
    st.textContent = '运行失败：' + r.error;
    st.className = 'ts-label ts-status err';
    out.textContent = '';
    return;
  }
  const parts = [];
  if (r.timedOut) parts.push('TLE（超过时限）');
  else if (r.exitCode !== 0) {
    const name = classifyCrash(r.exitCode, r.stderr);
    parts.push(name ? 'RE（' + name + '）' : 'RE（退出码 ' + r.exitCode + '）');
  }
  else parts.push('正常结束');
  parts.push('耗时 ' + r.elapsedMs + ' ms');
  const mem = fmtMem(r.peakMemoryKB);
  if (mem) parts.push('峰值内存 ' + mem);
  st.textContent = parts.join(' · ');
  st.className = 'ts-label ts-status ' + (r.timedOut || r.exitCode !== 0 ? 'err' : 'ok');
  out.textContent =
    r.output +
    (r.stderr && r.stderr.trim() ? '\n\n--- 标准错误 (stderr) ---\n' + r.stderr : '');
}

function renderTests() {
  const mode = state.tests.mode;
  const hasTab = !!activeTab();
  $('tests-mode').value = mode;
  $('tests-timelimit').value = String(state.tests.timeLimitMs);
  $('btn-tests-run').disabled = !hasTab || state.tests.running;
  $('btn-tests-stop').disabled = !state.tests.running;
  $('btn-tests-add').disabled = !hasTab || state.tests.running;
  $('btn-tests-import').disabled = !hasTab || state.tests.running;
  $('btn-tests-url-import').disabled = !hasTab || state.tests.running;
  $('btn-tests-run-single').disabled = !hasTab || state.tests.running;
  $('btn-tests-pick-file').disabled = !hasTab || state.tests.running;
  $('tests-mode').disabled = !hasTab || state.tests.running;
  $('tests-timelimit').disabled = !hasTab || state.tests.running;

  $('tests-list').style.display = mode === 'cases' ? 'block' : 'none';
  $('tests-single').style.display = mode === 'cases' ? 'none' : 'flex';
  $('tests-manual-input').style.display = mode === 'manual' ? 'block' : 'none';
  $('tests-file-row').style.display = mode === 'file' ? 'flex' : 'none';
  if (mode === 'manual') $('tests-manual-input').value = state.tests.manualInput;
  $('tests-file-name').textContent = state.tests.fileInfo ? state.tests.fileInfo.name : '未选择文件';

  const list = $('tests-list');
  list.innerHTML = '';
  if (state.tests.cases.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'tests-empty';
    empty.textContent = hasTab
      ? '还没有测试用例。点击“＋ 添加用例”手动创建，或“导入样例文件夹”自动导入 .in/.out 样例对。'
      : '请先打开一个 C++ 源文件。';
    list.appendChild(empty);
  }
  state.tests.cases.forEach((tc, i) => list.appendChild(renderTestCaseRow(tc, i)));
  renderTestsStatus();
  renderTestsProblem();
  renderSingleResult();
}

function renderTestsProblem() {
  const el = $('tests-problem');
  const p = state.tests.problemInfo;
  if (!p) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  $('tests-problem-name').textContent = p.name + (p.group && p.group !== 'Codeforces' ? ' · ' + p.group : '');
  const parts = [];
  if (p.timeLimitMs) parts.push('时限 ' + p.timeLimitMs / 1000 + 's');
  if (p.memoryLimit) parts.push('内存 ' + p.memoryLimit + 'MB');
  $('tests-problem-meta').textContent = parts.join(' · ');
}

// ---------- 对拍 ----------
function stressSourceKeyFromPath(filePath) {
  if (!filePath) return null;
  for (const [sourceKey, entry] of state.stressByFile) {
    if (sameFilePath(filePath, entry.generatorPath) || sameFilePath(filePath, entry.answerPath)) {
      return sourceKey;
    }
  }
  const helperMatch = /^(.*)\.(?:gen|brute)\.cpp$/i.exec(String(filePath));
  return helperMatch ? helperMatch[1] + '.cpp' : String(filePath);
}

function stressSourceKeyForTab(tab) {
  return tab && tab.path ? stressSourceKeyFromPath(tab.path) : null;
}

function stressHelperPaths(sourceKey) {
  const source = String(sourceKey || '');
  const stem = source.replace(/\.(?:cpp|cc|cxx|c)$/i, '');
  return {
    generatorPath: stem + '.gen.cpp',
    answerPath: stem + '.brute.cpp'
  };
}

function stressDefaults(sourceKey) {
  const paths = sourceKey ? stressHelperPaths(sourceKey) : { generatorPath: null, answerPath: null };
  return {
    sourceKey: sourceKey || null,
    generatorPath: paths.generatorPath,
    answerPath: paths.answerPath,
    generatorExists: false,
    answerExists: false,
    rounds: 100,
    timeLimitMs: 1000,
    memoryLimitMB: 512,
    running: false,
    runToken: 0,
    activeRunIds: new Set(),
    currentRound: 0,
    status: 'idle',
    statusText: sourceKey ? '准备就绪' : '请先打开一个已保存的 C++ 源文件',
    result: null,
    fileCheckToken: 0
  };
}

function stressSnapshot() {
  return {
    sourceKey: state.stress.sourceKey,
    generatorPath: state.stress.generatorPath,
    answerPath: state.stress.answerPath,
    generatorExists: state.stress.generatorExists,
    answerExists: state.stress.answerExists,
    rounds: state.stress.rounds,
    timeLimitMs: state.stress.timeLimitMs,
    memoryLimitMB: state.stress.memoryLimitMB,
    currentRound: state.stress.currentRound,
    status: state.stress.status,
    statusText: state.stress.statusText,
    result: state.stress.result
  };
}

function syncStressToStore() {
  if (!state.stress.sourceKey) return;
  state.stressByFile.set(state.stress.sourceKey, stressSnapshot());
}

function clearStressState() {
  const token = (state.stress.runToken || 0) + 1;
  const fileCheckToken = (state.stress.fileCheckToken || 0) + 1;
  state.stress = stressDefaults(null);
  state.stress.runToken = token;
  state.stress.fileCheckToken = fileCheckToken;
  renderStress();
}

async function loadStressForActiveTab() {
  const sourceKey = stressSourceKeyForTab(activeTab());
  const sourceStillOpen = sourceKey &&
    state.tabs.some((tab) => tab.path && sameFilePath(tab.path, sourceKey));
  if (!sourceKey || !sourceStillOpen) {
    clearStressState();
    return;
  }
  if (sameFilePath(state.stress.sourceKey, sourceKey)) {
    renderStress();
  } else {
    const saved = state.stressByFile.get(sourceKey);
    const next = { ...stressDefaults(sourceKey), ...(saved || {}) };
    next.sourceKey = sourceKey;
    next.activeRunIds = new Set();
    next.running = false;
    next.runToken = (state.stress.runToken || 0) + 1;
    next.status = saved && saved.result ? saved.status : 'idle';
    next.statusText = saved && saved.result ? saved.statusText : '准备就绪';
    state.stress = next;
    renderStress();
  }

  const checkToken = ++state.stress.fileCheckToken;
  const [generatorStat, answerStat] = await Promise.all([
    window.editorAPI.stat(state.stress.generatorPath),
    window.editorAPI.stat(state.stress.answerPath)
  ]);
  if (checkToken !== state.stress.fileCheckToken || !sameFilePath(state.stress.sourceKey, sourceKey)) return;
  state.stress.generatorExists = !!(generatorStat && !generatorStat.error && !generatorStat.isDir);
  state.stress.answerExists = !!(answerStat && !answerStat.error && !answerStat.isDir);
  syncStressToStore();
  renderStress();
}

function stressTabForPath(filePath) {
  return state.tabs.find((tab) => tab.path && sameFilePath(tab.path, filePath)) || null;
}

async function createStressHelper(kind) {
  const sourceKey = stressSourceKeyForTab(activeTab());
  if (!sourceKey) {
    toast('请先保存并打开本题源文件', 'error');
    return;
  }
  if (!sameFilePath(state.stress.sourceKey, sourceKey)) await loadStressForActiveTab();
  const isGenerator = kind === 'generator';
  const filePath = isGenerator ? state.stress.generatorPath : state.stress.answerPath;
  const label = isGenerator ? '数据生成器' : '标准答案';
  const res = await window.editorAPI.ensureEmptyFile(filePath);
  if (res.error) {
    toast('创建' + label + '失败：' + res.error, 'error');
    return;
  }
  if (isGenerator) state.stress.generatorExists = true;
  else state.stress.answerExists = true;
  syncStressToStore();
  renderStress();
  if (state.folderRoot) await refreshTreeKeepExpanded();
  await openFilePath(filePath);
  toast(res.created ? '已创建空的' + label + '文件' : label + '文件已存在，已直接打开', 'ok');
}

function clampInteger(value, min, max, fallback) {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

async function saveStressTabs(paths) {
  for (const filePath of paths) {
    const tab = stressTabForPath(filePath);
    if (tab && tab.dirty) {
      const saved = await saveTab(tab);
      if (!saved) return false;
    }
  }
  return true;
}

function stressCommandText(command) {
  return (command || []).map((part) => String(part).includes(' ') ? '"' + part + '"' : part).join(' ');
}

async function compileStressTarget(role, filePath, token, sourceKey) {
  state.stress.statusText = '正在编译' + role + '…';
  renderStress();
  appendOutput('正在编译' + role + '：' + pathBase(filePath), 'cmd-line');
  const res = await window.editorAPI.compile(filePath);
  if (!isCurrentStressRun(token, sourceKey)) return null;
  const command = stressCommandText(res.command);
  if (command) appendOutput('$ ' + command, 'cmd-line');
  if (!res.ok) {
    appendOutput(res.output || '编译失败且没有输出。', 'err-line');
    finishStressRun(token, sourceKey, {
      status: 'CE',
      title: role + '编译失败',
      message: '对拍尚未开始。请修正 ' + pathBase(filePath) + ' 的编译错误。',
      compileOutput: res.output || '（编译器没有输出）',
      role
    });
    toast(role + '编译失败，对拍未开始', 'error');
    return null;
  }
  appendOutput(res.output || role + '编译成功。', 'ok-line');
  return res.exePath;
}

function isCurrentStressRun(token, sourceKey) {
  return state.stress.running &&
    token === state.stress.runToken &&
    sameFilePath(state.stress.sourceKey, sourceKey) &&
    state.tabs.some((tab) => tab.path && sameFilePath(tab.path, sourceKey));
}

async function runStressProgram(exePath, cwd, input, role, round, token, sourceKey) {
  const runId = 'stress-' + token + '-' + round + '-' + role + '-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  state.stress.activeRunIds.add(runId);
  try {
    return await window.editorAPI.runTestCase(
      exePath,
      cwd,
      input,
      state.stress.timeLimitMs,
      state.stress.memoryLimitMB,
      runId
    );
  } finally {
    state.stress.activeRunIds.delete(runId);
  }
}

function stressFailureForResult(role, result, round, input) {
  const common = {
    title: role + '运行失败',
    role,
    round,
    input,
    output: result && result.output || '',
    stderr: result && result.stderr || '',
    elapsedMs: result && result.elapsedMs,
    peakMemoryKB: result && result.peakMemoryKB
  };
  if (!result || result.error) {
    return { ...common, status: 'RE', message: result && (result.message || result.error) || '无法启动程序。' };
  }
  if (result.memoryExceeded) {
    return {
      ...common,
      status: 'MLE',
      message: role + '超过内存限制 ' + state.stress.memoryLimitMB + ' MB，已强制终止。'
    };
  }
  if (result.timedOut) {
    return {
      ...common,
      status: 'TLE',
      message: role + '超过时限 ' + state.stress.timeLimitMs + ' ms，已强制终止。'
    };
  }
  if (result.exitCode !== 0) {
    const crash = classifyCrash(result.exitCode, result.stderr);
    return {
      ...common,
      status: 'RE',
      message: role + '异常退出：' + (crash || '退出码 ' + result.exitCode) + '。'
    };
  }
  return null;
}

function finishStressRun(token, sourceKey, result) {
  if (token !== state.stress.runToken || !sameFilePath(state.stress.sourceKey, sourceKey)) return false;
  state.stress.running = false;
  state.stress.activeRunIds.clear();
  state.stress.status = result.status;
  state.stress.statusText = result.message || result.title || '';
  state.stress.result = result;
  syncStressToStore();
  renderStress();
  return true;
}

function cancelStressRun(sourceKey, userRequested = true) {
  if (!state.stress.running || !sameFilePath(state.stress.sourceKey, sourceKey)) return;
  const round = state.stress.currentRound;
  state.stress.runToken += 1;
  state.stress.running = false;
  for (const runId of state.stress.activeRunIds) {
    window.editorAPI.cancelTestCase(runId).catch(() => {});
  }
  state.stress.activeRunIds.clear();
  state.stress.status = 'STOPPED';
  state.stress.statusText = userRequested ? '已由用户停止' : '题目已切换或关闭，对拍已停止';
  state.stress.result = {
    status: 'STOPPED',
    title: '对拍已停止',
    message: state.stress.statusText,
    round
  };
  syncStressToStore();
  renderStress();
}

async function startStressTest() {
  const current = activeTab();
  const sourceKey = stressSourceKeyForTab(current);
  if (!sourceKey || !state.tabs.some((tab) => tab.path && sameFilePath(tab.path, sourceKey))) {
    toast('请保持本题源文件处于打开状态', 'error');
    showSidebarView('stress');
    return;
  }
  if (state.stress.running) return;
  if (!sameFilePath(state.stress.sourceKey, sourceKey)) await loadStressForActiveTab();
  await loadStressForActiveTab();
  if (!state.stress.generatorExists || !state.stress.answerExists) {
    toast('请先创建数据生成器和标准答案文件', 'error');
    showSidebarView('stress');
    return;
  }
  state.stress.rounds = clampInteger($('stress-rounds').value, 1, 1000000, 100);
  state.stress.timeLimitMs = clampInteger($('stress-timelimit').value, 1, 600000, 1000);
  state.stress.memoryLimitMB = clampInteger($('stress-memory').value, 16, 8192, 512);
  const files = [sourceKey, state.stress.generatorPath, state.stress.answerPath];
  if (!(await saveStressTabs(files))) return;
  if (!(await ensureCompiler())) return;

  const token = ++state.stress.runToken;
  state.stress.running = true;
  state.stress.activeRunIds.clear();
  state.stress.currentRound = 0;
  state.stress.status = 'running';
  state.stress.statusText = '正在编译三个程序…';
  state.stress.result = null;
  syncStressToStore();
  showSidebarView('stress');
  renderStress();
  setOutputVisible(true);
  switchPanelTab('build');
  clearOutput();
  setOpStatus('正在准备对拍…', 'running');

  const sourceExe = await compileStressTarget('本题程序', sourceKey, token, sourceKey);
  if (!sourceExe) return;
  const generatorExe = await compileStressTarget('数据生成器', state.stress.generatorPath, token, sourceKey);
  if (!generatorExe) return;
  const answerExe = await compileStressTarget('标准答案', state.stress.answerPath, token, sourceKey);
  if (!answerExe) return;
  if (!isCurrentStressRun(token, sourceKey)) return;
  setOpStatus('对拍运行中…', 'running');

  const cwd = pathDir(sourceKey);
  for (let round = 1; round <= state.stress.rounds; round++) {
    if (!isCurrentStressRun(token, sourceKey)) return;
    state.stress.currentRound = round;
    state.stress.statusText = '正在生成第 ' + round + ' 组数据…';
    renderStress();

    const generated = await runStressProgram(generatorExe, cwd, '', 'generator', round, token, sourceKey);
    if (!isCurrentStressRun(token, sourceKey)) return;
    const generatorFailure = stressFailureForResult('数据生成器', generated, round, '');
    if (generatorFailure) {
      setOpStatus('对拍停止：' + generatorFailure.status, 'error');
      finishStressRun(token, sourceKey, generatorFailure);
      return;
    }
    const input = generated.output || '';
    state.stress.statusText = 'Test ' + round + '：正在运行本题程序与标准答案…';
    renderStress();

    const [sourceResult, answerResult] = await Promise.all([
      runStressProgram(sourceExe, cwd, input, 'source', round, token, sourceKey),
      runStressProgram(answerExe, cwd, input, 'answer', round, token, sourceKey)
    ]);
    if (!isCurrentStressRun(token, sourceKey)) return;
    const sourceFailure = stressFailureForResult('本题程序', sourceResult, round, input);
    const answerFailure = stressFailureForResult('标准答案', answerResult, round, input);
    const failure = sourceFailure || answerFailure;
    if (failure) {
      failure.sourceOutput = sourceResult.output || '';
      failure.answerOutput = answerResult.output || '';
      failure.sourceStderr = sourceResult.stderr || '';
      failure.answerStderr = answerResult.stderr || '';
      failure.sourceElapsedMs = sourceResult.elapsedMs;
      failure.answerElapsedMs = answerResult.elapsedMs;
      failure.sourcePeakMemoryKB = sourceResult.peakMemoryKB;
      failure.answerPeakMemoryKB = answerResult.peakMemoryKB;
      setOpStatus('对拍停止：' + failure.status, 'error');
      finishStressRun(token, sourceKey, failure);
      return;
    }

    const sourceOutput = normalizeOutput(sourceResult.output);
    const answerOutput = normalizeOutput(answerResult.output);
    if (sourceOutput !== answerOutput) {
      const result = {
        status: 'WA',
        title: '第 ' + round + ' 轮输出不一致',
        message: '本题程序与标准答案首次在第 ' + firstDiffLine(answerOutput, sourceOutput) + ' 行出现不同。',
        round,
        input,
        sourceOutput: sourceResult.output || '',
        answerOutput: answerResult.output || '',
        sourceStderr: sourceResult.stderr || '',
        answerStderr: answerResult.stderr || '',
        sourceElapsedMs: sourceResult.elapsedMs,
        answerElapsedMs: answerResult.elapsedMs,
        sourcePeakMemoryKB: sourceResult.peakMemoryKB,
        answerPeakMemoryKB: answerResult.peakMemoryKB
      };
      setOpStatus('对拍发现错误 ✗', 'error');
      finishStressRun(token, sourceKey, result);
      toast('对拍在 Test ' + round + ' 发现答案不一致', 'error');
      return;
    }
  }

  const result = {
    status: 'AC',
    title: '全部对拍通过',
    message: '连续 ' + state.stress.rounds + ' 组随机数据输出一致。',
    round: state.stress.rounds
  };
  setOpStatus('对拍完成 ✓', 'ok');
  finishStressRun(token, sourceKey, result);
  toast('对拍完成：' + state.stress.rounds + ' 轮全部通过', 'ok');
}

function appendStressBlock(parent, label, text, cls) {
  if (text == null || text === '') return;
  const block = document.createElement('div');
  block.className = 'stress-block' + (cls ? ' ' + cls : '');
  const title = document.createElement('div');
  title.className = 'stress-block-label';
  title.textContent = label;
  const pre = document.createElement('pre');
  pre.textContent = text;
  block.appendChild(title);
  block.appendChild(pre);
  parent.appendChild(block);
}

function renderStressResult() {
  const host = $('stress-result');
  host.innerHTML = '';
  const result = state.stress.result;
  if (!result) {
    const empty = document.createElement('div');
    empty.className = 'stress-empty';
    empty.textContent = state.stress.sourceKey
      ? '生成器每轮先输出一组标准输入，本题程序与标准答案会同时读取它。输出不同或任一程序异常时，对拍会停在现场。'
      : '打开本题源文件后，可创建同目录的数据生成器与标准答案。';
    host.appendChild(empty);
    return;
  }
  const card = document.createElement('div');
  card.className = 'stress-result-card ' + result.status;
  const head = document.createElement('div');
  head.className = 'stress-result-head';
  const badge = document.createElement('span');
  badge.className = 'stress-badge ' + result.status;
  badge.textContent = result.status;
  const title = document.createElement('span');
  title.className = 'stress-result-title';
  title.textContent = result.title || result.status;
  head.appendChild(badge);
  head.appendChild(title);
  card.appendChild(head);
  if (result.message) {
    const message = document.createElement('div');
    message.className = 'stress-result-message';
    message.textContent = result.message;
    card.appendChild(message);
  }
  const metrics = [];
  if (result.round) metrics.push('Test ' + result.round);
  if (result.sourceElapsedMs != null) metrics.push('本题 ' + result.sourceElapsedMs + ' ms' + (fmtMem(result.sourcePeakMemoryKB) ? ' / ' + fmtMem(result.sourcePeakMemoryKB) : ''));
  if (result.answerElapsedMs != null) metrics.push('标准答案 ' + result.answerElapsedMs + ' ms' + (fmtMem(result.answerPeakMemoryKB) ? ' / ' + fmtMem(result.answerPeakMemoryKB) : ''));
  if (result.elapsedMs != null) metrics.push((result.role || '程序') + ' ' + result.elapsedMs + ' ms' + (fmtMem(result.peakMemoryKB) ? ' / ' + fmtMem(result.peakMemoryKB) : ''));
  if (metrics.length) {
    const metricEl = document.createElement('div');
    metricEl.className = 'stress-metrics';
    metricEl.textContent = metrics.join(' · ');
    card.appendChild(metricEl);
  }
  appendStressBlock(card, '触发输入', result.input);
  appendStressBlock(card, '本题程序输出', result.sourceOutput);
  appendStressBlock(card, '标准答案输出', result.answerOutput);
  appendStressBlock(card, '程序输出', result.output);
  appendStressBlock(card, '本题程序 stderr', result.sourceStderr, 'stderr');
  appendStressBlock(card, '标准答案 stderr', result.answerStderr, 'stderr');
  appendStressBlock(card, 'stderr', result.stderr, 'stderr');
  appendStressBlock(card, '编译器输出', result.compileOutput, 'stderr');
  host.appendChild(card);
}

function renderStress() {
  const hasSource = !!state.stress.sourceKey;
  const running = state.stress.running;
  $('stress-rounds').value = String(state.stress.rounds);
  $('stress-timelimit').value = String(state.stress.timeLimitMs);
  $('stress-memory').value = String(state.stress.memoryLimitMB);
  $('stress-source-file').textContent = hasSource ? pathBase(state.stress.sourceKey) : '未打开源文件';
  $('stress-source-file').title = state.stress.sourceKey || '';
  $('stress-generator-file').textContent = state.stress.generatorExists ? pathBase(state.stress.generatorPath) : '尚未创建';
  $('stress-generator-file').title = state.stress.generatorPath || '';
  $('stress-answer-file').textContent = state.stress.answerExists ? pathBase(state.stress.answerPath) : '尚未创建';
  $('stress-answer-file').title = state.stress.answerPath || '';
  $('btn-stress-generator').textContent = state.stress.generatorExists ? '打开' : '＋ 新增数据生成器';
  $('btn-stress-answer').textContent = state.stress.answerExists ? '打开' : '＋ 新增标准答案';
  $('btn-stress-generator').disabled = !hasSource || running;
  $('btn-stress-answer').disabled = !hasSource || running;
  $('btn-stress-run').disabled = !hasSource || running || !state.stress.generatorExists || !state.stress.answerExists;
  $('btn-stress-stop').disabled = !running;
  $('stress-rounds').disabled = !hasSource || running;
  $('stress-timelimit').disabled = !hasSource || running;
  $('stress-memory').disabled = !hasSource || running;
  $('stress-counter').textContent = 'Test ' + state.stress.currentRound;
  $('stress-status-text').textContent = state.stress.statusText || '';
  const live = $('stress-live');
  live.className = running ? 'running' : (state.stress.status || 'idle');
  const progress = state.stress.rounds > 0 ? Math.min(100, state.stress.currentRound / state.stress.rounds * 100) : 0;
  $('stress-progress-bar').style.width = progress + '%';
  renderStressResult();
}

function showTestCaseModal({ title, button, name, input, expected }) {
  return new Promise((resolve) => {
    const root = $('modal-root');
    root.innerHTML = '';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog wide';
    const h = document.createElement('h3');
    h.textContent = title || '测试用例';
    const mkLabel = (t) => {
      const l = document.createElement('div');
      l.className = 'tc-form-label';
      l.textContent = t;
      return l;
    };
    const nameInput = document.createElement('input');
    nameInput.className = 'tc-form-input';
    nameInput.placeholder = '例如：样例 1（可选）';
    nameInput.value = name || '';
    const inArea = document.createElement('textarea');
    inArea.className = 'tc-form-textarea';
    inArea.spellcheck = false;
    inArea.placeholder = '程序标准输入（stdin）…';
    inArea.value = input || '';
    const outArea = document.createElement('textarea');
    outArea.className = 'tc-form-textarea';
    outArea.spellcheck = false;
    outArea.placeholder = '期望输出…';
    outArea.value = expected || '';
    const btns = document.createElement('div');
    btns.className = 'modal-btns';
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => {
      overlay.remove();
      resolve(null);
    });
    const ok = document.createElement('button');
    ok.className = 'primary';
    ok.textContent = button || '确定';
    ok.addEventListener('click', () => {
      overlay.remove();
      resolve({ name: nameInput.value.trim(), input: inArea.value, expected: outArea.value });
    });
    btns.appendChild(cancel);
    btns.appendChild(ok);
    dialog.appendChild(h);
    dialog.appendChild(mkLabel('名称（可选）'));
    dialog.appendChild(nameInput);
    dialog.appendChild(mkLabel('输入'));
    dialog.appendChild(inArea);
    dialog.appendChild(mkLabel('期望输出'));
    dialog.appendChild(outArea);
    dialog.appendChild(btns);
    overlay.appendChild(dialog);
    overlay.addEventListener('mousedown', (ev) => {
      if (ev.target === overlay) {
        overlay.remove();
        resolve(null);
      }
    });
    root.appendChild(overlay);
    nameInput.focus();
  });
}

async function importSampleFolder() {
  const res = await window.editorAPI.importSampleFolder();
  if (!res || res.canceled) return;
  if (res.error) {
    toast('导入失败：' + res.error, 'error');
    return;
  }
  if (!res.cases || res.cases.length === 0) {
    toast('该文件夹中没有找到 .in / .out（或 .ans）样例对', 'error');
    return;
  }
  for (const c of res.cases) addTestCase(c);
  toast('已导入 ' + res.cases.length + ' 组样例', 'ok');
}

async function pickInputFile() {
  const res = await window.editorAPI.pickInputFile();
  if (!res || res.canceled) return;
  if (res.error) {
    toast('读取失败：' + res.error, 'error');
    return;
  }
  state.tests.fileInfo = { path: res.path, name: res.name, content: res.content };
  renderTests();
}

// ---------- Competitive Companion 导入 ----------
async function importProblemFromUrl() {
  const url = await inputModal(
    '从链接导入题目',
    '支持 QOJ 题目链接，例如 https://qoj.ac/problem/1000',
    'https://qoj.ac/problem/'
  );
  if (!url) return;
  const res = await window.editorAPI.fetchProblemFromUrl(url);
  if (!res || res.error) {
    toast('导入失败：' + ((res && res.error) || '未知错误'), 'error');
    return;
  }
  await handleCompanionProblem(res.data);
}

function ensureTimeLimitOption(ms) {
  const sel = $('tests-timelimit');
  if (!sel) return;
  const value = String(ms);
  if (!Array.from(sel.options).some((o) => o.value === value)) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = ms + ' ms';
    sel.appendChild(o);
  }
  sel.value = value;
}

function problemFileName(data) {
  const p = identifyProblem(data);
  if (!p) return 'Problem.cpp';
  if (p.oj === 'codeforces') return 'CF' + p.contestId + p.index + '.cpp';
  if (p.oj === 'nowcoder' && p.kind === 'contest') return p.index + '.cpp';
  if (p.oj === 'atcoder') return p.taskId + '.cpp';
  if (p.oj === 'qoj' && p.kind === 'contest') return p.problemId + '.cpp';
  if (p.oj === 'hdu' && p.kind === 'new') return p.pid + '.cpp';
  return p.id + '.cpp';
}

function parseCfUrl(url) {
  if (!url) return null;
  const patterns = [
    /\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/,
    /\/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)\/?$/,
    /\/gym\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/,
    /\/group\/[^/]+\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/,
    /\/edu\/course\/[^/]+\/lesson\/[^/]+\/[^/]+\/practice\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/
  ];
  for (const re of patterns) {
    const m = re.exec(url);
    if (m) return { contestId: m[1], index: m[2] };
  }
  return null;
}

// 识别题目所属 OJ 与编号（洛谷 / POJ / HDU / Codeforces）
function identifyProblem(data) {
  const url = data.url || '';
  let m;
  m = /atcoder\.jp\/contests\/([^/]+)\/tasks\/([^/?#]+)(?:\?.*)?\/?$/.exec(url);
  if (m) return { oj: 'atcoder', contestId: m[1], taskId: m[2] };
  m = /qoj\.ac\/contest\/(\d+)\/problem\/(\d+)(?:[/?#].*)?$/.exec(url);
  if (m) return { oj: 'qoj', kind: 'contest', contestId: m[1], problemId: m[2] };
  m = /qoj\.ac\/problem\/(\d+)(?:[/?#].*)?$/.exec(url);
  if (m) return { oj: 'qoj', kind: 'problem', id: m[1] };
  m = /luogu\.com\.cn\/problem\/([A-Za-z0-9_]+)\/?$/.exec(url);
  if (m) return { oj: 'luogu', id: m[1] };
  m = /poj\.org\/problem\?id=(\d+)/.exec(url);
  if (m) return { oj: 'poj', id: m[1] };
  m = /ac\.nowcoder\.com\/acm\/problem\/([A-Za-z0-9]+)\/?$/.exec(url);
  if (m) return { oj: 'nowcoder', kind: 'problem', id: m[1] };
  m = /ac\.nowcoder\.com\/acm\/contest\/(\d+)\/([A-Za-z0-9]+)\/?$/.exec(url);
  if (m) return { oj: 'nowcoder', kind: 'contest', contestId: m[1], index: m[2] };
  m = /acm\.hdu\.edu\.cn\/contest\/problem\?([^#]*)$/.exec(url);
  if (m) {
    const qs = new URLSearchParams(m[1]);
    const cid = qs.get('cid') || qs.get('contestid');
    const pid = qs.get('pid') || qs.get('problemid');
    if (cid && pid) return { oj: 'hdu', kind: 'new', cid, pid };
  }
  m =
    /acm\.hdu\.edu\.cn\/(?:contests\/)?contest_showproblem\.php\?pid=(\d+)/.exec(url) ||
    /acm\.hdu\.edu\.cn\/showproblem\.php\?pid=(\d+)/.exec(url);
  if (m) return { oj: 'hdu', id: m[1] };
  const cf = parseCfUrl(url);
  if (cf) return { oj: 'codeforces', contestId: cf.contestId, index: cf.index };
  return null;
}

// 每个题目的工作区相对路径：洛谷/POJ/HDU 每题一个独立文件夹
function problemFileSpec(data) {
  const p = identifyProblem(data);
  if (!p) return null;
  if (p.oj === 'codeforces') {
    return { relDir: ['codeforces', p.contestId], fileName: p.index + '.cpp' };
  }
  if (p.oj === 'nowcoder') {
    if (p.kind === 'contest') {
      return { relDir: ['nowcoder', 'contest' + p.contestId], fileName: p.index + '.cpp' };
    }
    return { relDir: ['nowcoder', p.id], fileName: p.id + '.cpp' };
  }
  if (p.oj === 'atcoder') {
    return { relDir: ['atcoder', p.contestId], fileName: p.taskId + '.cpp' };
  }
  if (p.oj === 'qoj') {
    if (p.kind === 'contest') {
      return { relDir: ['qoj', 'contest' + p.contestId], fileName: p.problemId + '.cpp' };
    }
    return { relDir: ['qoj', p.id], fileName: p.id + '.cpp' };
  }
  if (p.oj === 'hdu' && p.kind === 'new') {
    return { relDir: ['hdu', p.cid, p.pid], fileName: p.pid + '.cpp' };
  }
  return { relDir: [p.oj, p.id], fileName: p.id + '.cpp' };
}

function problemPathInWorkspace(ws, spec) {
  return String(ws).replace(/[\\/]+$/, '') + '\\' + spec.relDir.join('\\') + '\\' + spec.fileName;
}

function specSuffixRe(spec) {
  if (!spec) return null;
  const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = spec.relDir.map(esc);
  parts.push(esc(spec.fileName));
  return new RegExp(parts.join('[\\\\/]') + '$', 'i');
}

function findOpenTabForProblem(url, spec) {
  if (!url && !spec) return null;
  for (const tab of state.tabs) {
    const entry = state.testsByFile.get(tab.key);
    if (url && entry && entry.problem && entry.problem.url === url) return tab;
  }
  if (spec) {
    const re = specSuffixRe(spec);
    for (const tab of state.tabs) {
      if (tab.path && re.test(tab.path)) return tab;
    }
  }
  return null;
}

async function ensureWorkspace() {
  let ws = state.cf.workspace || state.folderRoot || '';
  if (!ws) {
    const choice = await showModal({
      title: '选择 Codeforces 工作区',
      body: '自动保存题目源文件需要一个工作区文件夹。设置后，同一道题每次都会打开同一个文件，样例也会一直保留。',
      buttons: [
        { id: 'pick', label: '选择文件夹', kind: 'primary' },
        { id: 'skip', label: '暂不（使用未保存标签页）' }
      ]
    });
    if (choice !== 'pick') return null;
    const res = await window.editorAPI.openFolder();
    if (!res || !res.path) return null;
    ws = res.path;
    state.cf.workspace = ws;
    window.editorAPI.cfSetWorkspace(ws);
  }
  // 在资源管理区打开工作区，比赛时可直接切换各题文件
  if (state.folderRoot !== ws) {
    await loadFolder(ws);
  }
  return ws;
}

async function openBoundTabForProblem(url, spec) {
  const open = findOpenTabForProblem(url, spec);
  if (open) {
    if (open.key !== state.activeKey) activateTab(open.key);
    return open;
  }
  if (url && state.cf.bindings.has(url)) {
    const bound = state.cf.bindings.get(url);
    if (!state.tabs.some((t) => t.path === bound.path)) await openFilePath(bound.path);
    let tab = state.tabs.find((t) => t.path === bound.path);
    if (tab) return tab;
    // 绑定文件已被移动/删除 → 按原路径重建
    if (spec && state.cf.workspace) {
      const r = await window.editorAPI.ensureProblemFile({
        filePath: problemPathInWorkspace(state.cf.workspace, spec),
        name: '',
        url
      });
      if (r && r.path) await openFilePath(r.path);
      return state.tabs.find((t) => t.path === (r && r.path)) || null;
    }
  }
  return null;
}

async function createProblemFileTab(data, spec) {
  const ws = await ensureWorkspace();
  if (ws && spec) {
    const r = await window.editorAPI.ensureProblemFile({
      filePath: problemPathInWorkspace(ws, spec),
      name: data.name || '',
      url: data.url || ''
    });
    if (r && r.path) {
      await openFilePath(r.path);
      if (data.url) {
        state.cf.bindings.set(data.url, { path: r.path });
        window.editorAPI.cfSetBinding({ url: data.url, path: r.path });
      }
      return activeTab();
    }
  }
  // 回退：未保存标签页
  state.untitledCounter += 1;
  addTab('untitled-' + state.untitledCounter, problemFileName(data), '');
  return activeTab();
}

let lastCompanionKey = '';
let lastCompanionTime = 0;

function companionPayloadKey(data) {
  const tests = (data.tests || [])
    .slice(0, 3)
    .map((t) => (t && t.input || '') + '|' + (t && t.output || ''))
    .join('#');
  return (data.url || '') + '|' + (data.name || '') + '|' + tests;
}

async function handleCompanionProblem(data) {
  if (!state.editor) return; // 主进程会缓存到就绪后再发送，这里只做兜底
  const key = companionPayloadKey(data);
  const now = Date.now();
  if (key && key === lastCompanionKey && now - lastCompanionTime < 5000) return;
  lastCompanionKey = key;
  lastCompanionTime = now;
  const tests = (data.tests || []).filter((t) => t && (t.input || t.output));
  if (tests.length === 0) return;
  const url = data.url || '';
  const spec = problemFileSpec(data);

  let tab = await openBoundTabForProblem(url, spec);
  if (!tab) tab = await createProblemFileTab(data, spec);
  if (!tab) return;

  // 替换旧样例（"样例 " 前缀），避免重复导入
  state.tests.cases = state.tests.cases.filter((c) => !/^样例\s/.test(c.name));
  tests.forEach((t, i) => {
    state.tests.cases.push({
      name: '样例 ' + (i + 1),
      input: t.input || '',
      expected: t.output || '',
      status: null,
      elapsedMs: null,
      output: null,
      stderr: null,
      peakMemoryKB: null,
      diffLine: null,
      crashInfo: null,
      waNote: null
    });
  });

  state.tests.problemInfo = {
    name: data.name || 'Codeforces 题目',
    group: data.group || 'Codeforces',
    url: url,
    timeLimitMs: data.timeLimit || null,
    memoryLimit: data.memoryLimit || null
  };
  if (data.timeLimit && data.timeLimit > 0) {
    state.tests.timeLimitMs = data.timeLimit;
    ensureTimeLimitOption(data.timeLimit);
  }

  syncCasesToStore();
  renderTests();
  showSidebarView('tests');
  const secs = data.timeLimit ? data.timeLimit / 1000 : null;
  toast(
    '已导入 ' + (data.name || '题目') + ' 的 ' + tests.length + ' 组样例' +
    (secs ? '（时限 ' + secs + 's）' : ''),
    'ok'
  );
  window.editorAPI.companionAck({
    imported: tests.length,
    fileName: tab.name,
    problem: data.name || '',
    timeLimit: data.timeLimit || null
  });
}

async function refreshCompiler() {
  const res = await window.editorAPI.detectCompiler();
  const badge = $('sb-compiler');
  if (res && res.path) {
    state.compilerPath = res.path;
    state.compilerVersion = res.version || '';
    badge.textContent = 'g++ ' + (state.compilerVersion || '');
    badge.title = res.path;
    badge.classList.add('compiler');
  } else {
    state.compilerPath = null;
    badge.textContent = '未检测到编译器';
    badge.title = '运行菜单 → 选择 C++ 编译器…';
    badge.classList.remove('compiler');
  }
}

async function ensureCompiler() {
  if (state.compilerPath) return true;
  const res = await window.editorAPI.detectCompiler();
  if (res && res.path) {
    state.compilerPath = res.path;
    state.compilerVersion = res.version || '';
    refreshCompiler();
    return true;
  }
  const choice = await showModal({
    title: '未检测到 C++ 编译器',
    body: '没有找到 g++。可以手动选择 g++.exe 的位置，或安装 MinGW-w64 后重试。',
    buttons: [
      { id: 'pick', label: '选择编译器', kind: 'primary' },
      { id: 'cancel', label: '取消' }
    ]
  });
  if (choice === 'pick') return selectCompiler();
  return false;
}

async function selectCompiler() {
  const res = await window.editorAPI.selectCompiler();
  if (res && res.path) {
    state.compilerPath = res.path;
    state.compilerVersion = res.version || '';
    refreshCompiler();
    toast('编译器已设置：' + res.path, 'ok');
    return true;
  }
  return false;
}

function updateLanguageStatus(status) {
  state.language.status = status || state.language.status;
  const badge = $('sb-clangd');
  if (!badge) return;
  const current = state.language.status;
  const kind = current.state || 'idle';
  badge.className = 'sb-item clangd ' + kind;
  if (kind === 'ready') {
    badge.textContent = 'clangd ' + (current.version || '就绪');
  } else if (kind === 'starting') {
    badge.textContent = 'clangd 启动中';
  } else if (kind === 'unavailable') {
    badge.textContent = 'clangd 未安装';
  } else if (kind === 'error') {
    badge.textContent = 'clangd 异常';
  } else if (kind === 'disabled') {
    badge.textContent = 'clangd 已关闭';
  } else {
    badge.textContent = 'clangd 等待';
  }
  badge.title = (current.message || 'clangd 语义补全') +
    (current.path ? '\n' + current.path : '') +
    (kind === 'unavailable' ? '\n点击选择 clangd.exe' : '\n点击重新启动语言服务');
}

async function selectClangd() {
  const res = await window.editorAPI.selectClangd();
  if (!res || res.canceled) return false;
  if (res.error) {
    toast('clangd 设置失败：' + res.error, 'error');
    return false;
  }
  toast('clangd 已设置：' + (res.version || res.path), 'ok');
  const status = await window.editorAPI.getLanguageStatus();
  updateLanguageStatus(status);
  return true;
}

async function restartLanguageService() {
  updateLanguageStatus({ ...state.language.status, state: 'starting', message: '正在重新启动 clangd…' });
  try {
    await window.editorAPI.restartLanguageService();
  } catch (error) {
    toast('clangd 重启失败：' + (error && error.message ? error.message : error), 'error');
  }
  updateLanguageStatus(await window.editorAPI.getLanguageStatus());
}

// ---------- 编译选项 ----------
function refreshCompileBadge() {
  const s = state.compileSettings;
  const el = $('sb-flags');
  if (!s) {
    el.textContent = '';
    return;
  }
  const parts = [s.opt || 'O2', s.std || 'c++17'];
  if (s.sanitize === 'glibcxx') parts.push('越界断言');
  else if (s.sanitize === 'ubsan') parts.push('UBSan');
  else if (s.sanitize === 'asan') parts.push('ASan');
  if (s.warnings === 'strict') parts.push('Werror');
  else if (s.warnings === 'none') parts.push('无警告');
  el.textContent = parts.join(' · ');
  el.title = '编译选项（运行 → 编译选项…）';
}

async function refreshCompileSettings() {
  const res = await window.editorAPI.getCompileSettings();
  state.compileSettings = res.settings;
  state.sanitizerAvailable = res.sanitizerAvailable;
  refreshCompileBadge();
}

async function refreshCfBindings() {
  const b = await window.editorAPI.cfGetBindings();
  state.cf.workspace = b.workspace || '';
  state.cf.bindings = new Map(Object.entries(b.problems || {}));
}

function openCompileSettingsModal() {
  return new Promise((resolve) => {
    const root = $('modal-root');
    root.innerHTML = '';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog wide';
    const h = document.createElement('h3');
    h.textContent = '编译选项';
    const s = state.compileSettings || {};

    const mkLabel = (t) => {
      const l = document.createElement('div');
      l.className = 'tc-form-label';
      l.textContent = t;
      return l;
    };
    const mkRow = (label, control) => {
      const row = document.createElement('div');
      row.className = 'cs-row';
      const lb = document.createElement('span');
      lb.className = 'cs-row-label';
      lb.textContent = label;
      row.appendChild(lb);
      row.appendChild(control);
      return row;
    };
    const mkSelect = (options, value) => {
      const sel = document.createElement('select');
      sel.className = 'cs-select';
      for (const [v, t] of options) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = t;
        sel.appendChild(o);
      }
      sel.value = value;
      return sel;
    };

    const optSel = mkSelect([['O0', '-O0（调试）'], ['O1', '-O1'], ['O2', '-O2（推荐）'], ['O3', '-O3（激进优化）']], s.opt || 'O2');
    const stdSel = mkSelect([['c++17', 'C++17'], ['c++20', 'C++20'], ['c++23', 'C++23'], ['gnu++20', 'GNU++20']], s.std || 'c++17');
    const warnSel = mkSelect([['default', '标准（-Wall -Wextra）'], ['strict', '严格（+ -Werror）'], ['none', '关闭（-w）']], s.warnings || 'default');
    const sanitizeOptions = [['none', '关闭'], ['glibcxx', '越界断言（-D_GLIBCXX_ASSERTIONS）']];
    const sup = state.sanitizerAvailable || {};
    if (sup.ubsan) sanitizeOptions.push(['ubsan', 'UBSan（未定义行为）']);
    if (sup.asan) sanitizeOptions.push(['asan', 'ASan+UBSan（越界/内存）']);
    const sanitizeSel = mkSelect(sanitizeOptions, s.sanitize || 'none');
    const debugChk = document.createElement('input');
    debugChk.type = 'checkbox';
    debugChk.className = 'cs-check';
    debugChk.checked = s.debug !== false;
    const extraInput = document.createElement('input');
    extraInput.className = 'tc-form-input';
    extraInput.placeholder = '例如：-DLOCAL -DDEBUG';
    extraInput.value = s.extra || '';

    const sanitizeNote = document.createElement('div');
    sanitizeNote.className = 'cs-note';
    sanitizeNote.textContent = sup.ubsan || sup.asan
      ? 'ASan 需要 libasan 运行库，若运行时报缺少 DLL 请改用 UBSan。'
      : '本机 g++ 缺少 libubsan/libasan，不支持 sanitizer；可用“越界断言”检测 vector 等容器越界。';

    const btns = document.createElement('div');
    btns.className = 'modal-btns';
    const defaultsBtn = document.createElement('button');
    defaultsBtn.textContent = '恢复默认';
    defaultsBtn.addEventListener('click', () => {
      optSel.value = 'O2';
      stdSel.value = 'c++17';
      warnSel.value = 'default';
      sanitizeSel.value = 'none';
      debugChk.checked = true;
      extraInput.value = '';
    });
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => {
      overlay.remove();
      resolve(null);
    });
    const save = document.createElement('button');
    save.className = 'primary';
    save.textContent = '保存';
    save.addEventListener('click', async () => {
      const settings = {
        opt: optSel.value,
        std: stdSel.value,
        warnings: warnSel.value,
        debug: debugChk.checked,
        sanitize: sanitizeSel.value,
        extra: extraInput.value.trim()
      };
      overlay.remove();
      resolve(settings);
    });
    btns.appendChild(defaultsBtn);
    btns.appendChild(cancel);
    btns.appendChild(save);

    dialog.appendChild(h);
    dialog.appendChild(mkRow('优化级别', optSel));
    dialog.appendChild(mkRow('语言标准', stdSel));
    dialog.appendChild(mkRow('警告级别', warnSel));
    dialog.appendChild(mkRow('错误检测', sanitizeSel));
    dialog.appendChild(sanitizeNote);
    dialog.appendChild(mkRow('调试信息', debugChk));
    dialog.appendChild(mkLabel('自定义参数'));
    dialog.appendChild(extraInput);
    dialog.appendChild(btns);
    overlay.appendChild(dialog);
    overlay.addEventListener('mousedown', (ev) => {
      if (ev.target === overlay) {
        overlay.remove();
        resolve(null);
      }
    });
    root.appendChild(overlay);
  });
}

async function saveCompileSettings(settings) {
  await window.editorAPI.setCompileSettings(settings);
  state.compileSettings = settings;
  state.lastCompiled.clear(); // 编译选项变更后强制重新编译
  refreshCompileBadge();
  toast('编译选项已保存，下次编译生效', 'ok');
}

// ---------- Codeforces 一键提交 ----------
const CF_VERDICT_TEXT = {
  IN_QUEUE: '排队中',
  TESTING: '评测中',
  OK: 'Accepted',
  Accepted: 'Accepted',
  WRONG_ANSWER: 'Wrong Answer',
  TIME_LIMIT_EXCEEDED: 'Time Limit Exceeded',
  MEMORY_LIMIT_EXCEEDED: 'Memory Limit Exceeded',
  RUNTIME_ERROR: 'Runtime Error',
  COMPILATION_ERROR: 'Compilation Error',
  PRESENTATION_ERROR: 'Presentation Error',
  OUTPUT_LIMIT_EXCEEDED: 'Output Limit Exceeded',
  IDLENESS_LIMIT_EXCEEDED: 'Idleness Limit Exceeded',
  SKIPPED: 'Skipped',
  CHALLENGED: 'Challenged',
  PARTIAL: 'Partial',
  CRASHED: 'Judging Crashed',
  REJECTED: 'Rejected',
  FAILED: 'Failed'
};

function resolveCfProblem() {
  const tab = activeTab();
  if (!tab) return null;
  const p = state.tests.problemInfo;
  if (p && p.url) {
    const patterns = [
      { re: /\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/, prefix: (id) => '/contest/' + id },
      { re: /\/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)\/?$/, prefix: (id) => '/contest/' + id },
      { re: /\/gym\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/, prefix: (id) => '/gym/' + id },
      {
        re: /\/group\/([A-Za-z0-9_-]+)\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/,
        group: true
      }
    ];
    for (const item of patterns) {
      const m = item.re.exec(p.url);
      if (!m) continue;
      if (item.group) {
        return {
          contestId: m[2],
          index: m[3],
          routePrefix: '/group/' + m[1] + '/contest/' + m[2]
        };
      }
      return { contestId: m[1], index: m[2], routePrefix: item.prefix(m[1]) };
    }
  }
  const fm = /^CF(\d+)([A-Za-z0-9]+)\.cpp$/i.exec(tab.name);
  if (fm) return { contestId: fm[1], index: fm[2], routePrefix: '/contest/' + fm[1] };
  return null;
}

function verdictText(v) {
  return CF_VERDICT_TEXT[v] || v;
}

function showCfProblemModal() {
  return new Promise((resolve) => {
    const root = $('modal-root');
    root.innerHTML = '';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog wide';
    const h = document.createElement('h3');
    h.textContent = '选择 Codeforces 题目';
    const hint = document.createElement('div');
    hint.className = 'cs-note';
    hint.textContent = '无法从当前文件识别题目，请填写比赛的 contestId 与题号。';
    const mkLabel = (t) => {
      const l = document.createElement('div');
      l.className = 'tc-form-label';
      l.textContent = t;
      return l;
    };
    const cidInput = document.createElement('input');
    cidInput.className = 'tc-form-input';
    cidInput.placeholder = '例如 2230';
    const idxInput = document.createElement('input');
    idxInput.className = 'tc-form-input';
    idxInput.placeholder = '例如 A';
    const btns = document.createElement('div');
    btns.className = 'modal-btns';
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => {
      overlay.remove();
      resolve(null);
    });
    const ok = document.createElement('button');
    ok.className = 'primary';
    ok.textContent = '确定';
    ok.addEventListener('click', () => {
      const contestId = cidInput.value.trim();
      const index = idxInput.value.trim().toUpperCase();
      if (!contestId || !index) return;
      overlay.remove();
      resolve({ contestId, index });
    });
    btns.appendChild(cancel);
    btns.appendChild(ok);
    dialog.appendChild(h);
    dialog.appendChild(hint);
    dialog.appendChild(mkLabel('Contest ID'));
    dialog.appendChild(cidInput);
    dialog.appendChild(mkLabel('题号（Problem Index）'));
    dialog.appendChild(idxInput);
    dialog.appendChild(btns);
    overlay.appendChild(dialog);
    overlay.addEventListener('mousedown', (ev) => {
      if (ev.target === overlay) {
        overlay.remove();
        resolve(null);
      }
    });
    root.appendChild(overlay);
    cidInput.focus();
  });
}

function showCfSubmitModal({ problem, codeLength, stdHint }) {
  return new Promise((resolve) => {
    const root = $('modal-root');
    root.innerHTML = '';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog wide';
    const h = document.createElement('h3');
    h.textContent = '提交到 Codeforces';
    const info = document.createElement('div');
    info.className = 'cs-note';
    info.textContent =
      '题目：CF' + problem.contestId + problem.index +
      '（contest ' + problem.contestId + ' · ' + problem.index + '）\n' +
      '语言：自动匹配（' + stdHint + '）\n代码长度：' + codeLength + ' 字符';
    info.style.whiteSpace = 'pre-line';
    const warn = document.createElement('div');
    warn.className = 'cs-note';
    warn.textContent = '提交将在应用内完成，并持续显示排队、测试中和最终判定。';
    const btns = document.createElement('div');
    btns.className = 'modal-btns';
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => {
      overlay.remove();
      resolve(false);
    });
    const ok = document.createElement('button');
    ok.className = 'primary';
    ok.textContent = '提交';
    ok.addEventListener('click', () => {
      overlay.remove();
      resolve(true);
    });
    const check = document.createElement('button');
    check.id = 'cf-preflight';
    check.textContent = '检查提交页';
    check.title = '只检查登录、题号、语言和提交按钮，不发送代码';
    check.addEventListener('click', async () => {
      check.disabled = ok.disabled = true;
      warn.textContent = '正在检查官网提交页，不会发送代码…';
      try {
        const res = await window.editorAPI.cfSubmit({ ...problem, stdHint, dryRun: true });
        warn.textContent = res.ok
          ? '检查通过 · ' + res.handle + ' · ' + res.language + ' · 提交按钮可用，未发送代码。'
          : (res.error || '检查未通过。');
      } catch (err) {
        warn.textContent = err.message || '检查提交页失败。';
      } finally {
        check.disabled = ok.disabled = false;
      }
    });
    btns.appendChild(check);
    btns.appendChild(cancel);
    btns.appendChild(ok);
    dialog.appendChild(h);
    dialog.appendChild(info);
    dialog.appendChild(warn);
    dialog.appendChild(btns);
    overlay.appendChild(dialog);
    overlay.addEventListener('mousedown', (ev) => {
      if (ev.target === overlay) {
        overlay.remove();
        resolve(false);
      }
    });
    root.appendChild(overlay);
    ok.focus();
  });
}

function openCfSettingsModal() {
  return new Promise((resolve) => {
    const root = $('modal-root');
    root.innerHTML = '';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog wide';
    const h = document.createElement('h3');
    h.textContent = 'Codeforces 提交设置';
    const mkLabel = (t) => {
      const l = document.createElement('div');
      l.className = 'tc-form-label';
      l.textContent = t;
      return l;
    };
    const api = window.editorAPI;
    const note = document.createElement('div');
    note.className = 'cs-note';
    note.textContent = '可直接在官网窗口登录。已有登录信息时，点「测试登录状态」即可。';
    const makeButton = (label, id) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.id = id;
      return button;
    };
    const actions = document.createElement('div');
    actions.className = 'modal-btns';
    const login = makeButton('打开官网登录', 'cf-login');
    login.className = 'primary';
    const test = makeButton('测试登录状态', 'cf-test-login');
    const clear = makeButton('清除本机登录', 'cf-clear-login');
    actions.append(login, test, clear);
    const result = document.createElement('div');
    result.className = 'cs-test-result';
    result.setAttribute('role', 'status');
    const jsInput = document.createElement('input');
    jsInput.type = 'password';
    jsInput.autocomplete = 'off';
    jsInput.className = 'tc-form-input';
    jsInput.placeholder = '可选，粘贴新的 JSESSIONID，留空保留原登录';
    const save = makeButton('保存 JSESSIONID', 'cf-save-login');
    const cancel = makeButton('关闭', 'cf-close-settings');
    const btns = document.createElement('div');
    btns.className = 'modal-btns';
    btns.append(save, cancel);
    const close = () => {
      jsInput.value = '';
      overlay.remove();
      resolve(null);
    };
    cancel.addEventListener('click', close);
    const show = (message, kind = '') => {
      result.textContent = message;
      result.className = 'cs-test-result ' + kind;
    };
    let busy = false;
    const run = async (message, task) => {
      if (busy) return;
      busy = true;
      const controls = [login, test, clear, jsInput, save];
      controls.forEach(el => { el.disabled = true; });
      show(message);
      try {
        await task();
      } catch (err) {
        show(err.message || '操作失败，请重试。', 'err');
      } finally {
        busy = false;
        controls.forEach(el => { el.disabled = false; });
        save.disabled = !jsInput.value.trim();
      }
    };
    jsInput.addEventListener('input', () => { save.disabled = busy || !jsInput.value.trim(); });
    const storeSession = async () => {
      const jsessionid = jsInput.value.trim();
      if (!jsessionid) return;
      const saved = await api.cfSaveSettings({ jsessionid });
      if (!saved.ok) throw new Error(saved.error || '保存登录信息失败。');
      jsInput.value = '';
    };
    save.addEventListener('click', () => run('正在保存…', async () => {
      await storeSession();
      show('已在本机加密保存，可测试登录状态。', 'ok');
    }));
    login.addEventListener('click', () => run('请在官网窗口完成登录，关闭窗口可取消。', async () => {
      const res = await api.cfLogin();
      if (!res.ok) return show(res.error, 'err');
      jsInput.value = '';
      show('已登录 ' + res.handle, 'ok');
    }));
    test.addEventListener('click', () => run('正在测试登录状态…', async () => {
      await storeSession();
      const res = await api.cfTestLogin();
      if (res.ok) show('登录正常 · ' + res.handle, 'ok');
      else show(res.error, 'err');
    }));
    clear.addEventListener('click', () => {
      if (!window.confirm('清除此编辑器保存的 Codeforces 登录？工作区和题目绑定会保留。')) return;
      run('正在清除本机登录…', async () => {
        const res = await api.cfSaveSettings({ jsessionid: '' });
        if (!res.ok) return show(res.error, 'err');
        jsInput.value = '';
        show('已清除本机登录。');
      });
    });
    dialog.append(h, note, actions, result, mkLabel('手动更新 JSESSIONID（仅在本机加密保存）'), jsInput);
    // 工作区设置
    dialog.appendChild(mkLabel('工作区（题目文件保存位置）'));
    const wsRow = document.createElement('div');
    wsRow.className = 'cs-row';
    const wsPathSpan = document.createElement('span');
    wsPathSpan.className = 'cs-ws-path';
    const wsPickBtn = document.createElement('button');
    wsPickBtn.className = 'cs-test-btn';
    wsPickBtn.textContent = '选择…';
    const wsClearBtn = document.createElement('button');
    wsClearBtn.className = 'cs-test-btn';
    wsClearBtn.textContent = '清除';
    const updateWsDisplay = () => {
      wsPathSpan.textContent = state.cf.workspace || '未设置';
      wsPathSpan.title = state.cf.workspace || '';
    };
    updateWsDisplay();
    wsPickBtn.addEventListener('click', async () => {
      const res = await window.editorAPI.openFolder();
      if (res && res.path) {
        state.cf.workspace = res.path;
        await window.editorAPI.cfSetWorkspace(res.path);
        if (state.folderRoot !== res.path) await loadFolder(res.path);
        updateWsDisplay();
        toast('工作区已设置：' + res.path, 'ok');
      }
    });
    wsClearBtn.addEventListener('click', async () => {
      state.cf.workspace = '';
      await window.editorAPI.cfSetWorkspace('');
      updateWsDisplay();
      toast('已清除默认工作区', 'ok');
    });
    wsRow.appendChild(wsPathSpan);
    wsRow.appendChild(wsPickBtn);
    wsRow.appendChild(wsClearBtn);
    dialog.appendChild(wsRow);
    dialog.appendChild(btns);
    overlay.appendChild(dialog);
    overlay.addEventListener('mousedown', (ev) => {
      if (ev.target === overlay) close();
    });
    root.appendChild(overlay);
    run('正在读取登录状态…', async () => {
      const settings = await api.cfGetSettings();
      if (settings.error) return show(settings.error, 'err');
      if (settings.browserHandle) return show('已保存官网账号 · ' + settings.browserHandle);
      show(settings.configured ? '已保存登录信息，无需重新输入。' : '尚未登录 Codeforces。');
    });
  });
}

function showCfJudgeModal(problem) {
  const root = $('modal-root');
  root.innerHTML = '';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const dialog = document.createElement('div');
  dialog.className = 'modal-dialog cf-judge-dialog';
  const h = document.createElement('h3');
  h.textContent = 'Codeforces 评测';

  const problemLine = document.createElement('div');
  problemLine.className = 'cf-judge-problem';
  problemLine.textContent = 'CF' + problem.contestId + problem.index;

  const status = document.createElement('div');
  status.className = 'cf-judge-status pending';
  const marker = document.createElement('span');
  marker.className = 'cf-judge-marker';
  const statusText = document.createElement('span');
  statusText.textContent = '正在准备提交…';
  status.appendChild(marker);
  status.appendChild(statusText);

  const detail = document.createElement('div');
  detail.className = 'cf-judge-detail';
  detail.textContent = '正在启动安全的浏览器会话';

  const btns = document.createElement('div');
  btns.className = 'modal-btns';
  const view = document.createElement('button');
  const login = document.createElement('button');
  login.textContent = '登录设置';
  login.hidden = true;
  login.addEventListener('click', () => {
    controller.close();
    openCfSettingsModal();
  });
  btns.appendChild(login);
  view.textContent = '查看提交记录';
  view.disabled = true;
  const close = document.createElement('button');
  close.textContent = '关闭';
  btns.appendChild(view);
  btns.appendChild(close);

  dialog.appendChild(h);
  dialog.appendChild(problemLine);
  dialog.appendChild(status);
  dialog.appendChild(detail);
  dialog.appendChild(btns);
  overlay.appendChild(dialog);
  root.appendChild(overlay);

  let url = '';
  const controller = {
    update({ kind, text, detailText, targetUrl, loginRequired } = {}) {
      login.hidden = !loginRequired;
      if (kind) status.className = 'cf-judge-status ' + kind;
      if (text) statusText.textContent = text;
      if (detailText !== undefined) detail.textContent = detailText;
      if (targetUrl) {
        url = targetUrl;
        view.disabled = false;
      }
    },
    isOpen() {
      return overlay.isConnected;
    },
    close() {
      overlay.remove();
      if (state.cf.tracker === controller) state.cf.tracker = null;
    }
  };
  view.addEventListener('click', () => {
    if (url) window.editorAPI.openExternal(url);
  });
  close.addEventListener('click', () => controller.close());
  return controller;
}

function cfResultDetail(result) {
  const parts = [];
  if (result.submissionId) parts.push('提交 #' + result.submissionId);
  if (result.verdict === 'TESTING') {
    parts.push('正在评测测试点 ' + (Number(result.passedTestCount || 0) + 1));
  } else if (result.verdict === 'IN_QUEUE') {
    parts.push('等待评测机分配');
  } else if (result.verdict === 'COMPILATION_ERROR') {
    parts.push('编译未通过');
  } else if (result.verdict && result.verdict !== 'OK') {
    parts.push('出错测试点 ' + (Number(result.passedTestCount || 0) + 1));
  } else if (result.verdict === 'OK') {
    parts.push('通过 ' + Number(result.passedTestCount || 0) + ' 个测试点');
  }
  if (result.timeUsedMs) parts.push(result.timeUsedMs + ' ms');
  if (result.memoryUsedKB) parts.push(result.memoryUsedKB + ' KB');
  return parts.join(' · ');
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

window.editorAPI.onCfStatus((event) => {
  const tracker = state.cf.tracker;
  if (!tracker) return;
  const verification = event && event.stage === 'verification';
  tracker.update({
    kind: verification ? 'warning' : 'pending',
    text: verification ? '等待安全验证' : (event.message || '正在连接 Codeforces…'),
    detailText: verification
      ? '请在弹出的 Codeforces 窗口中完成验证，完成后会自动继续提交。'
      : '使用 Chromium 浏览器会话，不会把 JSESSIONID 发送给其他服务。'
  });
  if (verification) toast('请在弹出的 Codeforces 窗口中完成安全验证', 'info');
});

async function submitToCodeforces() {
  if (state.cf.submitting) {
    toast('已有一份代码正在提交或评测中', 'info');
    return;
  }
  const tab = activeTab();
  if (!tab) {
    toast('请先打开要提交的代码文件', 'error');
    return;
  }
  // Repeated shortcuts must not replace an open dialog or start a second confirmation.
  const modalRoot = $('modal-root');
  if (modalRoot.querySelector('.modal-overlay')) return;
  const settings = await window.editorAPI.cfGetSettings();
  if (modalRoot.querySelector('.modal-overlay') || state.cf.submitting || activeTab() !== tab) return;
  if (!settings.configured) {
    toast(settings.error || '请先登录 Codeforces。', 'info');
    openCfSettingsModal();
    return;
  }
  let problem = resolveCfProblem();
  if (!problem) {
    const manual = await showCfProblemModal();
    if (!manual) return;
    problem = {
      contestId: manual.contestId,
      index: manual.index,
      routePrefix: '/contest/' + manual.contestId
    };
  }
  const code = tab.model.getValue();
  if (!code.trim()) {
    toast('代码为空，无法提交', 'error');
    return;
  }
  const stdHint = (state.compileSettings || {}).std || 'c++17';
  const confirmed = await showCfSubmitModal({
    problem,
    codeLength: code.length,
    stdHint
  });
  if (!confirmed) return;

  state.cf.submitting = true;
  const tracker = showCfJudgeModal(problem);
  state.cf.tracker = tracker;
  try {
    const res = await window.editorAPI.cfSubmit({
      contestId: problem.contestId,
      index: problem.index,
      routePrefix: problem.routePrefix,
      code,
      stdHint
    });
    if (!res.ok) {
      tracker.update({
        kind: 'error',
        text: '提交失败',
        loginRequired: res.loginRequired,
        detailText: res.error || 'Codeforces 没有接受本次提交'
      });
      toast('提交失败：' + res.error, 'error');
      return;
    }

    const awaitingRecord = !!res.confirmationPending && !res.submissionId;
    tracker.update({
      kind: 'pending',
      text: awaitingRecord ? '提交请求已送达，正在确认评测记录' : '提交成功，等待进入评测队列',
      detailText: '账号 ' + res.handle + ' · ' + res.language +
        (res.requestStatus ? ' · HTTP ' + res.requestStatus : ''),
      targetUrl: res.myUrl
    });
    toast(
      awaitingRecord
        ? 'Codeforces 已响应提交请求，正在确认评测记录'
        : '已提交到 Codeforces，正在获取评测状态',
      'ok'
    );

    let submissionId = res.submissionId || null;
    let missingRecordAttempts = 0;
    let queryErrors = 0;
    for (let attempt = 0; attempt < 150; attempt++) {
      if (attempt > 0) await waitMs(2000);
      if (!tracker.isOpen()) return;
      const result = await window.editorAPI.cfPollVerdict({
        contestId: res.contestId,
        index: res.index,
        handle: res.handle,
        afterSeconds: res.submittedAt,
        submissionId
      });
      if (!tracker.isOpen()) return;
      if (!result.ok) {
        queryErrors++;
        tracker.update({
          kind: 'warning',
          text: queryErrors >= 5 ? '暂时无法获取评测，请查看提交记录' : '评测状态暂时不可用，正在重试',
          detailText: result.error || '网络连接暂时不稳定',
          targetUrl: res.myUrl
        });
        if (queryErrors >= 5) return;
        continue;
      }
      queryErrors = 0;
      if (!result.found) {
        missingRecordAttempts += 1;
        if (missingRecordAttempts >= 45) {
          tracker.update({
            kind: 'warning',
            text: '未找到新的提交记录',
            detailText: 'Codeforces 已响应提交请求，但 90 秒内没有返回对应题目的评测记录。请打开提交记录确认。',
            targetUrl: res.myUrl
          });
          toast('暂未找到新的 Codeforces 提交记录，请打开提交记录确认', 'info');
          return;
        }
        tracker.update({
          kind: 'pending',
          text: '提交请求已送达，等待评测记录出现',
          detailText: '账号 ' + res.handle + ' · ' + res.language,
          targetUrl: res.myUrl
        });
        continue;
      }
      missingRecordAttempts = 0;
      submissionId = result.submissionId || submissionId;
      if (result.pending) {
        tracker.update({
          kind: 'pending',
          text: verdictText(result.verdict),
          detailText: cfResultDetail(result),
          targetUrl: res.myUrl
        });
        continue;
      }

      const accepted = result.verdict === 'OK';
      tracker.update({
        kind: accepted ? 'ok' : 'error',
        text: verdictText(result.verdict),
        detailText: cfResultDetail(result),
        targetUrl: res.myUrl
      });
      toast(
        'Codeforces：' + verdictText(result.verdict) +
          (result.submissionId ? '（#' + result.submissionId + '）' : ''),
        accepted ? 'ok' : 'error'
      );
      return;
    }

    tracker.update({
      kind: 'warning',
      text: '评测时间较长',
      detailText: '应用等待已超时，可打开提交记录继续查看。',
      targetUrl: res.myUrl
    });
    toast('评测尚未结束，可在提交记录中继续查看', 'info');
  } catch (err) {
    tracker.update({
      kind: 'error',
      text: '提交过程出错',
      detailText: err.message || String(err)
    });
    toast('Codeforces 提交出错：' + (err.message || String(err)), 'error');
  } finally {
    state.cf.submitting = false;
  }
}

async function buildActive({ run = false } = {}) {
  const tab = activeTab();
  if (!tab) {
    toast('请先打开或新建一个 C++ 文件', 'error');
    return;
  }
  if (!(await ensureCompiler())) return;
  if (run && term.running) { toast('请先停止当前程序','error'); return; }
  switchPanelTab('build');
  if (tab.dirty) {
    const saved = await saveTab(tab);
    if (!saved) return;
  }
  setOutputVisible(true);
  clearOutput();
  appendOutput('正在编译 ' + tab.name + ' …', 'cmd-line');
  setOpStatus('编译中…', 'running');
  const res = await window.editorAPI.compile(tab.path);
  if (res.error === 'compiler-not-found') {
    setOpStatus('编译失败：未找到编译器', 'error');
    appendOutput('请通过“运行 → 选择 C++ 编译器…”手动指定 g++.exe。', 'err-line');
    return;
  }
  const cmdLine = (res.command || []).map((c) => (c.includes(' ') ? '"' + c + '"' : c)).join(' ');
  appendOutput('$ ' + cmdLine, 'cmd-line');
  if (res.ok) {
    setOpStatus('编译成功 ✓', 'ok');
    appendOutput(res.output || '（无警告）', 'ok-line');
    if (run) {
      if (state.runMode === 'console') {
        const launched = await window.editorAPI.launchExe(res.exePath, pathDir(tab.path));
        if (launched && launched.ok) {
          appendOutput('程序已在独立控制台窗口运行。', 'info-line');
          toast('编译成功，正在运行 ' + pathBase(res.exePath), 'ok');
        } else {
          setOpStatus('编译成功，启动失败', 'error');
          appendOutput('启动程序失败：' + (launched && launched.message ? launched.message : launched.error), 'err-line');
        }
      } else {
        appendOutput('程序将在 PowerShell 终端运行（可在“运行”菜单切换为独立控制台）。', 'info-line');
        await runInPanel(res.exePath, pathDir(tab.path));
      }
    } else {
      toast('编译成功', 'ok');
    }
  } else {
    setOpStatus('编译失败 ✗' + (res.code !== null ? '（退出码 ' + res.code + '）' : ''), 'error');
    appendOutput(res.output || '无输出', 'err-line');
    toast('编译失败', 'error');
  }
}

function updateStatusFile(tab) {
  $('sb-file').textContent = tab ? (tab.path || tab.name) : '未打开文件';
  $('tb-file').textContent = tab
    ? (tab.dirty ? '● ' : '') + (tab.path || tab.name)
    : '';
}

function updatePos() {
  const pos = state.editor.getPosition();
  $('sb-pos').textContent = pos ? `Ln ${pos.lineNumber}, Col ${pos.column}` : 'Ln 1, Col 1';
}

function updateWindowTitle() {
  const tab = activeTab();
  document.title = (tab ? (tab.dirty ? '● ' : '') + tab.name + ' — ' : '') + 'CppEditor';
}

function showAbout() {
  showModal({
    title: '关于 CppEditor',
    bodyHtml:
      '<p>CppEditor v1.0.0 — 为 C++ 编码打造的轻量桌面编辑器。</p>' +
      '<div class="about-tech"><span>Electron</span><span>Monaco Editor</span><span>C++</span></div>' +
      '<p style="margin-top:10px">支持语法高亮、括号自动补全与配对高亮、智能自动缩进、多标签页、文件树与查找替换。</p>',
    buttons: [{ id: 'ok', label: '好的', kind: 'primary' }]
  });
}

const EDITOR_ONLY_COMMANDS = new Set([
  'new', 'save', 'save-as', 'run', 'run-tests', 'cf-submit', 'build',
  'close-tab', 'toggle-minimap', 'toggle-wrap', 'debug-start-continue',
  'debug-toggle-breakpoint', 'debug-next', 'debug-step', 'debug-finish'
]);

function runCommand(cmd, arg) {
  if (EDITOR_ONLY_COMMANDS.has(cmd) && !state.editor) {
    toast('编辑器正在加载，请稍候…', 'info');
    return;
  }
  switch (cmd) {
    case 'new':
      newFile();
      break;
    case 'open-file':
      openFileDialog();
      break;
    case 'open-folder':
      openFolderDialog();
      break;
    case 'save':
      if (state.activeKey) saveTab(activeTab());
      break;
    case 'save-as':
      if (state.activeKey) saveTabAs(activeTab());
      break;
    case 'run':
      buildActive({ run: true });
      break;
    case 'run-tests':
      runAllTests();
      break;
    case 'debug-start-continue':
      startDebugging();
      break;
    case 'debug-pause':
      runDebugAction('pause');
      break;
    case 'debug-toggle-breakpoint': {
      const position = state.editor && state.editor.getPosition();
      if (position) toggleBreakpointAt(position.lineNumber);
      break;
    }
    case 'debug-next':
      runDebugAction('next');
      break;
    case 'debug-step':
      runDebugAction('step');
      break;
    case 'debug-finish':
      runDebugAction('finish');
      break;
    case 'debug-stop':
      stopDebugging();
      break;
    case 'cf-submit':
      submitToCodeforces();
      break;
    case 'build':
      buildActive();
      break;
    case 'toggle-terminal':
      term.toggle();
      break;
    case 'new-terminal':
      term.open();
      break;
    case 'toggle-output':
      setOutputVisible(!state.outputVisible);
      break;
    case 'select-compiler':
      selectCompiler();
      break;
    case 'select-clangd':
      selectClangd();
      break;
    case 'compile-settings':
      openCompileSettingsModal().then((settings) => {
        if (settings) saveCompileSettings(settings);
      });
      break;
    case 'background-settings':
      window.CppBackground.openSettings();
      break;
    case 'background-toggle':
      window.CppBackground.toggle();
      break;
    case 'background-next':
      window.CppBackground.next();
      break;
    case 'background-pause':
      window.CppBackground.togglePaused();
      break;
    case 'set-run-mode':
      state.runMode = arg === 'console' ? 'console' : 'panel';
      updateMoreMenuRadios();
      toast(state.runMode === 'console' ? '运行位置：独立控制台窗口' : '运行位置：PowerShell 终端', 'ok');
      break;
    case 'close-tab':
      if (state.activeKey) closeTab(state.activeKey);
      break;
    case 'toggle-sidebar':
      toggleSidebar();
      break;
    case 'toggle-minimap':
      state.minimapEnabled = !state.minimapEnabled;
      state.editor.updateOptions({ minimap: { enabled: state.minimapEnabled } });
      break;
    case 'toggle-wrap':
      state.wrapEnabled = !state.wrapEnabled;
      state.editor.updateOptions({ wordWrap: state.wrapEnabled ? 'on' : 'off' });
      break;
    case 'about':
      showAbout();
      break;
  }
}

// ---------- 拖放 ----------
function wireDragDrop() {
  const hasFiles = (e) => e.dataTransfer && e.dataTransfer.types.includes('Files');
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragleave', () => document.body.classList.remove('dragging'));
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.remove('dragging');
    const files = Array.from(e.dataTransfer.files || []);
    for (const file of files) {
      let p = null;
      try {
        p = window.editorAPI.pathForFile(file);
      } catch {
        p = file.path;
      }
      if (!p) continue;
      const stat = await window.editorAPI.stat(p);
      if (stat && stat.isDir) await loadFolder(p);
      else whenEditorReady(() => openFilePath(p));
    }
  });
}

// ---------- 初始化 ----------
// 基础 UI 在 Monaco 加载完成前就绑定，冷启动时窗口立即可点、有反馈
function wireUi() {
  term = new window.TerminalPanel({
    show(ensure = true) {
      setOutputVisible(true,false);
      switchPanelTab('term',ensure);
    },
    hide: () => setOutputVisible(false),
    layout: () => state.editor?.layout(),
    cwd: () => state.folderRoot || (activeTab()?.path ? pathDir(activeTab().path) : null),
    stopDebug: stopDebugging,
    error: message => toast(message,'error'),
  });
  window.__terminalText = () => term.dump();
  window.__terminalInput = data => {
    if (!term.current) return false;
    term.current.term.input(data,true);
    return true;
  };
  if (!state.editor) showLoadingOverlay();
  $('btn-new').addEventListener('click', () => runCommand('new'));
  $('btn-open').addEventListener('click', () => runCommand('open-file'));
  $('btn-folder').addEventListener('click', () => runCommand('open-folder'));
  $('btn-save').addEventListener('click', () => runCommand('save'));
  $('btn-run').addEventListener('click', () => runCommand('run'));
  $('btn-tests').addEventListener('click', () => runCommand('run-tests'));
  $('btn-cf-submit').addEventListener('click', () => runCommand('cf-submit'));
  $('btn-build').addEventListener('click', () => runCommand('build'));
  $('btn-sidebar').addEventListener('click', () => runCommand('toggle-sidebar'));
  $('btn-more').addEventListener('click', (e) => {
    e.stopPropagation();
    openMoreMenu();
  });
  $('mm-compile').addEventListener('click', () => {
    hideMoreMenu();
    runCommand('compile-settings');
  });
  $('mm-compiler').addEventListener('click', () => {
    hideMoreMenu();
    selectCompiler();
  });
  $('mm-clangd').addEventListener('click', () => {
    hideMoreMenu();
    selectClangd();
  });
  $('mm-background').addEventListener('click', () => {
    hideMoreMenu();
    window.CppBackground.openSettings();
  });
  $('mm-cf-settings').addEventListener('click', () => {
    hideMoreMenu();
    openCfSettingsModal();
  });
  $('mm-about').addEventListener('click', () => {
    hideMoreMenu();
    showAbout();
  });
  $('mm-mode-panel').addEventListener('click', () => {
    hideMoreMenu();
    window.editorAPI.setRunMode('panel');
  });
  $('mm-mode-console').addEventListener('click', () => {
    hideMoreMenu();
    window.editorAPI.setRunMode('console');
  });
  $('sb-clangd').addEventListener('click', () => {
    if (state.language.status.state === 'unavailable') selectClangd();
    else restartLanguageService();
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#more-menu')) hideMoreMenu();
    hideContextMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideMoreMenu();
    if (e.key === 'Escape') hideContextMenu();
  });
  $('ab-explorer').addEventListener('click', () => showSidebarView('explorer'));
  $('ab-tests').addEventListener('click', () => showSidebarView('tests'));
  $('ab-stress').addEventListener('click', () => showSidebarView('stress'));
  $('ab-debug').addEventListener('click', () => showSidebarView('debug'));
  $('btn-debug-start').addEventListener('click', () => startDebugging());
  $('btn-debug-pause').addEventListener('click', () => runDebugAction('pause'));
  $('btn-debug-next').addEventListener('click', () => runDebugAction('next'));
  $('btn-debug-step').addEventListener('click', () => runDebugAction('step'));
  $('btn-debug-finish').addEventListener('click', () => runDebugAction('finish'));
  $('btn-debug-stop').addEventListener('click', () => stopDebugging());
  document.querySelectorAll('.debug-section-head').forEach((head) => {
    head.addEventListener('click', () => head.closest('.debug-section').classList.toggle('open'));
  });
  $('btn-refresh').addEventListener('click', () => {
    if (state.folderRoot) loadFolder(state.folderRoot);
  });
  $('btn-new-file').addEventListener('click', () => {
    if (state.folderRoot) newFileAt(state.folderRoot);
  });
  $('btn-new-folder').addEventListener('click', () => {
    if (state.folderRoot) newFolderAt(state.folderRoot);
  });
  $('btn-op-clear').addEventListener('click', () => {
    const tab = document.querySelector('.op-tab.active');
    if (tab && tab.dataset.panel === 'term') term.clear();
    else clearOutput();
  });
  $('btn-op-close').addEventListener('click', () => setOutputVisible(false));
  $('btn-tests-run').addEventListener('click', () => runAllTests());
  $('btn-tests-stop').addEventListener('click', () => {
    state.tests.abort = true;
    toast('已停止测试', 'ok');
  });
  $('btn-tests-add').addEventListener('click', async () => {
    const data = await showTestCaseModal({ title: '添加测试用例', button: '添加' });
    if (data) addTestCase(data);
  });
  $('btn-tests-import').addEventListener('click', () => importSampleFolder());
  $('btn-tests-url-import').addEventListener('click', () => importProblemFromUrl());
  $('btn-tests-run-single').addEventListener('click', () => runSingleInput());
  $('btn-tests-pick-file').addEventListener('click', () => pickInputFile());
  $('tests-mode').addEventListener('change', (e) => {
    state.tests.mode = e.target.value;
    renderTests();
  });
  $('tests-timelimit').addEventListener('change', (e) => {
    state.tests.timeLimitMs = parseInt(e.target.value, 10) || 1000;
  });
  $('btn-stress-generator').addEventListener('click', () => createStressHelper('generator'));
  $('btn-stress-answer').addEventListener('click', () => createStressHelper('answer'));
  $('btn-stress-run').addEventListener('click', () => startStressTest());
  $('btn-stress-stop').addEventListener('click', () => {
    cancelStressRun(state.stress.sourceKey, true);
    toast('已停止对拍', 'ok');
  });
  $('stress-rounds').addEventListener('change', (e) => {
    state.stress.rounds = clampInteger(e.target.value, 1, 1000000, 100);
    syncStressToStore();
    renderStress();
  });
  $('stress-timelimit').addEventListener('change', (e) => {
    state.stress.timeLimitMs = clampInteger(e.target.value, 1, 600000, 1000);
    syncStressToStore();
    renderStress();
  });
  $('stress-memory').addEventListener('change', (e) => {
    state.stress.memoryLimitMB = clampInteger(e.target.value, 16, 8192, 512);
    syncStressToStore();
    renderStress();
  });
  $('sb-flags').addEventListener('click', () => runCommand('compile-settings'));
  $('tests-manual-input').addEventListener('input', (e) => {
    state.tests.manualInput = e.target.value;
  });
  $('tests-problem-open').addEventListener('click', () => {
    if (state.tests.problemInfo && state.tests.problemInfo.url) {
      window.editorAPI.openExternal(state.tests.problemInfo.url);
    }
  });
  $('wl-open-file').addEventListener('click', () => runCommand('open-file'));
  $('wl-open-folder').addEventListener('click', () => runCommand('open-folder'));

  document.querySelectorAll('.op-tab').forEach((t) => {
    t.addEventListener('click', () => switchPanelTab(t.dataset.panel));
  });

  window.editorAPI.onCommand((cmd, arg) => runCommand(cmd, arg));
  window.editorAPI.onCompanionProblem((data) => handleCompanionProblem(data));
  window.editorAPI.onDebugEvent((event) => handleDebugEvent(event));
  window.editorAPI.onDebugOutput((entry) => {
    if (!entry || !entry.text) return;
    state.debug.output = (state.debug.output + entry.text).slice(-12000);
    if (entry.channel === 'target') appendOutput(entry.text.replace(/\s+$/, ''), 'info-line');
  });

  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'Tab') {
      e.preventDefault();
      if (state.editor) cycleTab(e.shiftKey ? -1 : 1);
    }
  });

  wireDragDrop();
  renderTabs();
  updateWindowTitle();
  refreshCompiler();
  refreshRunMode();
  refreshCompileSettings();
  refreshCfBindings();
  loadTestsStore().then(() => loadCasesForActiveTab());

  // 测试/截图钩子
  window.__openPath = async (p) => {
    const tab = await openFilePath(p);
    return tab ? { key: tab.key, name: tab.name, path: tab.path } : null;
  };
  window.__openFolder = loadFolder;
  window.__startProgram = (exePath, cwd) => runInPanel(exePath, cwd);
  window.__lintNow = (model) => runLint(model || state.editor.getModel());
  window.__markers = () => monaco.editor.getModelMarkers({});
  window.__setTestCases = (arr) => {
    state.tests.cases = (arr || []).map((c) => ({
      name: c.name, input: c.input, expected: c.expected,
      status: null, elapsedMs: null, output: null, stderr: null,
      diffLine: null, crashInfo: null, waNote: null
    }));
    syncCasesToStore();
    renderTests();
  };
  window.__testsTimeLimit = (ms) => { state.tests.timeLimitMs = ms; };
  window.__runTests = () => runAllTests();
  window.__newFile = () => newFile();
  window.__tabKeys = () => state.tabs.map((t) => t.key);
  window.__closeTab = (key) => closeTab(key);
  window.__closeActiveTab = () => state.activeKey ? closeTab(state.activeKey) : Promise.resolve();
  window.__activateTab = (key) => activateTab(key);
  window.__testsByFileKeys = () => [...state.testsByFile.keys()];
  window.__testStatuses = () => state.tests.cases.map((c) => c.status);
  window.__testTimes = () => state.tests.cases.map((c) => c.elapsedMs);
  window.__testSummaryText = () => state.tests.statusText;
  window.__testCasesDetail = () => state.tests.cases.map((c) => ({
    status: c.status, crashInfo: c.crashInfo, elapsedMs: c.elapsedMs,
    stderr: c.stderr, waNote: c.waNote, peakMemoryKB: c.peakMemoryKB
  }));
  window.__editTestCase = (i) => editTestCase(i);
  window.__testCaseAt = (i) => {
    const c = state.tests.cases[i];
    return c ? { name: c.name, input: c.input, expected: c.expected, status: c.status, stderr: c.stderr } : null;
  };
  window.__openCompileModal = () => openCompileSettingsModal();
  window.__openCfSettingsModal = () => openCfSettingsModal();
  window.__cfResolve = () => resolveCfProblem();
  window.__cfShowJudge = (problem) => showCfJudgeModal(problem || { contestId: '2230', index: 'A' });
  window.__cfResultDetail = (result) => cfResultDetail(result || {});
  window.__cfSetWorkspace = (p) => { state.cf.workspace = p; };
  window.__cfBinding = (url) => state.cf.bindings.get(url) || null;
  window.__folderRoot = () => state.folderRoot;
  window.__showView = (v) => showSidebarView(v);
  window.__tree = { newFileAt, newFolderAt, renameNode, deleteNode };
  window.__openBinding = async (url) => {
    const b = state.cf.bindings.get(url);
    if (!b) return null;
    const tab = await openFilePath(b.path);
    return tab ? { key: tab.key, name: tab.name, path: tab.path } : null;
  };
  window.__forceCloseTabs = () => {
    for (const t of state.tabs) {
      try {
        t.model.dispose();
      } catch {
        /* 忽略 */
      }
    }
    state.tabs = [];
    state.models.clear();
    state.viewStates.clear();
    state.activeKey = null;
    state.editor.setModel(null);
    renderTabs();
    updateWindowTitle();
  };
  window.__companionImport = (data) => handleCompanionProblem(data);
  window.__tabNames = () => state.tabs.map((t) => t.name);
  window.__activeTabName = () => {
    const t = activeTab();
    return t ? t.name : null;
  };
  window.__testCaseNames = () => state.tests.cases.map((c) => c.name);
  window.__sidebarView = () => state.sidebarView;
  window.__stressCreate = (kind) => createStressHelper(kind);
  window.__stressRun = () => startStressTest();
  window.__stressStop = () => cancelStressRun(state.stress.sourceKey, true);
  window.__stressSet = ({ rounds, timeLimitMs, memoryLimitMB } = {}) => {
    if (rounds != null) state.stress.rounds = clampInteger(rounds, 1, 1000000, 100);
    if (timeLimitMs != null) state.stress.timeLimitMs = clampInteger(timeLimitMs, 1, 600000, 1000);
    if (memoryLimitMB != null) state.stress.memoryLimitMB = clampInteger(memoryLimitMB, 16, 8192, 512);
    syncStressToStore();
    renderStress();
  };
  window.__stressState = () => ({
    sourceKey: state.stress.sourceKey,
    generatorPath: state.stress.generatorPath,
    answerPath: state.stress.answerPath,
    generatorExists: state.stress.generatorExists,
    answerExists: state.stress.answerExists,
    rounds: state.stress.rounds,
    timeLimitMs: state.stress.timeLimitMs,
    memoryLimitMB: state.stress.memoryLimitMB,
    running: state.stress.running,
    currentRound: state.stress.currentRound,
    status: state.stress.status,
    statusText: state.stress.statusText,
    result: state.stress.result
  });
  window.__panelState = () => ({
    activeKey: state.activeKey,
    tabCount: state.tabs.length,
    sidebarView: state.sidebarView,
    testsCount: state.tests.cases.length,
    testsRunning: state.tests.running,
    testsRunKey: state.tests.runKey,
    testRunDisabled: $('btn-tests-run').disabled,
    testAddDisabled: $('btn-tests-add').disabled,
    stressSourceKey: state.stress.sourceKey,
    stressRunning: state.stress.running,
    stressStatus: state.stress.status,
    debugStatus: state.debug.status,
    debugTargetFile: state.debug.targetFile
  });
  window.__saveAllDirty = (opts) => saveAllDirty(opts);
  window.__dirtyCount = () => state.tabs.filter((t) => t.dirty).length;
  window.__clangdStatus = () => (
    state.language.client ? state.language.client.status() : { state: 'unavailable' }
  );
  window.__clangdModelReady = () => {
    const model = state.editor && state.editor.getModel();
    return !!(model && state.language.client && state.language.client.isModelReady(model));
  };
  window.__clangdComplete = async (lineNumber, column) => {
    const model = state.editor && state.editor.getModel();
    if (!model || !state.language.client) return [];
    const suggestions = await state.language.client.complete(model, { lineNumber, column });
    return suggestions.map((item) => ({
      label: typeof item.label === 'string' ? item.label : item.label && item.label.label,
      detail: item.detail || '',
      insertText: item.insertText || ''
    }));
  };
  window.__clangdRequest = async (method, lineNumber, column, extra) => {
    const model = state.editor && state.editor.getModel();
    if (!model || !state.language.client) return null;
    const params = {
      textDocument: { uri: '' },
      position: {
        line: Math.max(0, Number(lineNumber || 1) - 1),
        character: Math.max(0, Number(column || 1) - 1)
      },
      ...(extra || {})
    };
    return state.language.client.request(model, method, params, 12000);
  };
  window.__clangdRename = async (lineNumber, column, newName) => {
    const model = state.editor && state.editor.getModel();
    if (!model || !state.language.client) return [];
    return state.language.client.rename(model, { lineNumber, column }, newName);
  };
  window.__clangdMarkers = () => {
    const model = state.editor && state.editor.getModel();
    return model ? monaco.editor.getModelMarkers({ owner: 'clangd', resource: model.uri }) : [];
  };
  window.__debugStart = () => startDebugging();
  window.__debugStop = () => stopDebugging();
  window.__debugAction = (action) => runDebugAction(action);
  window.__debugToggle = (line) => toggleBreakpointAt(line);
  window.__debugState = () => ({
    status: state.debug.status,
    variables: state.debug.variables,
    frames: state.debug.frames,
    frame: state.debug.currentFrame,
    exception: state.debug.exception,
    breakpoints: allDebugBreakpoints()
  });
  renderDebugVariables();
  renderDebugStack();
  renderDebugBreakpoints();
  renderStress();
  setDebugStatus('idle', '未启动');
  updateExplorerActions();
  setInterval(() => {
    saveAllDirty({ silent: true });
  }, AUTOSAVE_INTERVAL_MS);
}

async function initApp() {
  monaco.editor.defineTheme('cpp-dark', THEME);
  state.editor = monaco.editor.create($('editor-host'), EDITOR_OPTIONS);
  window.__editor = state.editor;
  monaco.editor.registerEditorOpener({
    openCodeEditor: async (_source, resource, selectionOrPosition) => {
      if (!resource || resource.scheme !== 'file') return false;
      await openFilePath(resource.fsPath);
      const tab = state.tabs.find((candidate) => (
        candidate.path && sameFilePath(candidate.path, resource.fsPath)
      ));
      if (!tab) return false;
      if (tab.key !== state.activeKey) activateTab(tab.key);
      if (selectionOrPosition && selectionOrPosition.startLineNumber) {
        state.editor.setSelection(selectionOrPosition);
        state.editor.revealRangeInCenter(selectionOrPosition);
      } else if (selectionOrPosition && selectionOrPosition.lineNumber) {
        state.editor.setPosition(selectionOrPosition);
        state.editor.revealPositionInCenter(selectionOrPosition);
      }
      state.editor.focus();
      return true;
    }
  });
  let languageScratchDirectory = '';
  try {
    languageScratchDirectory = await window.editorAPI.getLanguageScratchDirectory();
  } catch {
    /* 旧版主进程下仍可为已保存文件提供 clangd。 */
  }
  state.language.client = window.initClangdClient(monaco, {
    api: window.editorAPI,
    scratchDirectory: languageScratchDirectory,
    ensureModel: async (resource) => {
      if (!resource || resource.scheme !== 'file') return null;
      let tab = state.tabs.find((candidate) => (
        candidate.path && sameFilePath(candidate.path, resource.fsPath)
      ));
      let model = tab && tab.model;
      if (model && !model.isDisposed()) return model;
      const originalKey = state.activeKey;
      await openFilePath(resource.fsPath);
      tab = state.tabs.find((candidate) => (
        candidate.path && sameFilePath(candidate.path, resource.fsPath)
      ));
      model = tab && tab.model;
      if (originalKey && state.tabs.some((tab) => tab.key === originalKey)) {
        activateTab(originalKey);
      }
      return model && !model.isDisposed() ? model : null;
    },
    onStatus: updateLanguageStatus,
    shouldApplyDiagnostics: (model, payload) => {
      const gccVersion = state.lint.lastChecked.get(model.id) || 0;
      const clangdVersion = Number(payload && payload.version);
      const checkedVersion = Number.isFinite(clangdVersion)
        ? clangdVersion
        : model.getVersionId();
      return checkedVersion > gccVersion;
    },
    onDiagnostics: (model, diagnostics) => {
      state.language.diagnostics.set(model.uri.toString(), diagnostics);
    }
  });

  state.editor.onDidChangeCursorPosition(updatePos);
  state.editor.onDidChangeModel(() => {
    updatePos();
    scheduleLint(state.editor.getModel());
  });
  state.editor.onDidChangeModelContent(() => scheduleLint(state.editor.getModel()));
  state.editor.onDidChangeCursorPosition(() => setTimeout(guardSnippetSuggest, 0));
  state.editor.onDidChangeModelContent(() => setTimeout(guardSnippetSuggest, 0));
  state.editor.onMouseDown((event) => {
    if (event.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && event.target.position) {
      toggleBreakpointAt(event.target.position.lineNumber);
    }
  });
  startSnippetWatcher();
  // Tab 键（片段退出键）按下后立即清理补全会话，确保退出后补全恢复正常
  state.editor.onKeyDown((e) => {
    if (e.keyCode === monaco.KeyCode.Tab) {
      setTimeout(() => {
        try {
          const sc = state.editor.getContribution('editor.contrib.suggestController');
          if (sc && sc.cancelSuggestWidget) sc.cancelSuggestWidget();
        } catch {
          /* 忽略 */
        }
        guardSnippetSuggest();
      }, 0);
    }
  });

  initCppCompletions(
    monaco,
    () => state.editor,
    () => !!(
      state.language.client &&
      state.language.client.isModelReady(state.editor && state.editor.getModel())
    )
  );
  registerDebugHoverProvider();
  // 窗口尺寸变化（含最大化）后强制重新布局，避免比例失调
  window.addEventListener('resize', () => {
    requestAnimationFrame(() => state.editor && state.editor.layout());
  });

  flushPendingEditorActions();
  hideLoadingOverlay();
  window.__appReady = true;
}

function showLoadingOverlay() {
  const el = $('loading-overlay');
  if (el) el.classList.remove('hidden');
}

function hideLoadingOverlay() {
  const el = $('loading-overlay');
  if (el) el.classList.add('hidden');
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', wireUi);
} else {
  wireUi();
}

require(['vs/editor/editor.main'], () => {
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
});
