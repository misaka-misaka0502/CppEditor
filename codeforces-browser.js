'use strict';

const { BrowserWindow, session, shell } = require('electron');

const DEFAULT_BASE_URL = 'https://codeforces.com';
const DEFAULT_PARTITION = 'persist:cppeditor-codeforces';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPlausibleJsessionid(value) {
  const text = String(value || '').trim();
  return text.length >= 12 && text.length <= 512 && !/[\s;=]/.test(text);
}

function languageTarget(stdHint) {
  const hint = String(stdHint || '').toLowerCase();
  if (hint.includes('23')) return '23';
  if (hint.includes('20')) return '20';
  if (hint.includes('17')) return '17';
  if (hint.includes('14')) return '14';
  return '';
}

function pickLanguageOption(options, stdHint) {
  const cpp = (options || []).filter((item) => /GNU G\+\+|MS C\+\+/i.test(item.text || ''));
  if (cpp.length === 0) return null;
  const gnu = cpp.filter((item) => /GNU G\+\+/i.test(item.text || ''));
  const pool = gnu.length > 0 ? gnu : cpp;
  const target = languageTarget(stdHint);
  if (target) {
    const exact = pool.find((item) => new RegExp('(?:C\\+\\+|G\\+\\+)\\s*' + target, 'i').test(item.text || ''));
    if (exact) return exact;
    const loose = pool.find((item) => String(item.text || '').includes(target));
    if (loose) return loose;
  }
  return pool[0];
}

function cleanUserAgent(userAgent) {
  return String(userAgent || '')
    .replace(/\s+Electron\/[^\s]+/gi, '')
    .replace(/\s+CppEditor\/[^\s]+/gi, '')
    .trim();
}

function isMatchingSubmitRequest(request, baseUrl, submitPath) {
  if (!request || String(request.method || '').toUpperCase() !== 'POST') return false;
  try {
    const target = new URL(request.url || '', baseUrl);
    const base = new URL(baseUrl);
    if (target.origin !== base.origin) return false;
    const targetPath = target.pathname.replace(/\/+$/, '');
    const expectedPath = String(submitPath || '').replace(/\/+$/, '');
    if (targetPath === expectedPath) return true;
    return /(?:^|\/)submitSource$/i.test(targetPath);
  } catch {
    return false;
  }
}

function submissionIdFromUrl(url) {
  const match = String(url || '').match(/\/submission\/(\d+)(?:\/|$|[?#])/i);
  return match ? Number(match[1]) : null;
}

function collectPageState() {
  const bodyText = (document.body && document.body.innerText || '').slice(0, 12000);
  const title = document.title || '';
  const challenge = /Just a moment|Performing security verification|Checking your browser/i.test(title + '\n' + bodyText) ||
    !!document.querySelector('#challenge-form, .cf-challenge, iframe[title*="challenge" i]');
  const chooser = document.querySelector('.lang-chooser');
  const profile = chooser && Array.from(chooser.querySelectorAll('a[href*="/profile/"]'))
    .find((link) => !/\/profile\/(?:register|settings)/i.test(link.href || ''));
  const loggedOut = !!(chooser && chooser.querySelector('a[href*="/enter"], a[href*="/register"]'));
  const form = document.querySelector('form.submit-form, form[action*="/submit"]');
  const errorNode = document.querySelector(
    'form .error:not(:empty), .alert-danger:not(:empty), .error__message:not(:empty), .errorMessage:not(:empty)'
  );
  return {
    url: location.href,
    path: location.pathname,
    title,
    timeOrigin: performance.timeOrigin,
    ready: document.readyState === 'complete' || document.readyState === 'interactive',
    challenge,
    hasSubmitForm: !!form,
    handle: profile ? (profile.textContent || '').trim() : '',
    loggedOut,
    error: errorNode ? (errorNode.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 500) : '',
    bodyPreview: bodyText.replace(/\s+/g, ' ').trim().slice(0, 500)
  };
}

function collectSubmitForm() {
  const form = document.querySelector('form.submit-form, form[action*="/submit"]');
  if (!form) return { ok: false, error: '当前页面没有找到提交表单' };
  const languageSelect = form.querySelector('[name="programTypeId"]');
  const problemField = form.querySelector('[name="submittedProblemIndex"]');
  const sourceField = form.querySelector('[name="source"]');
  const chooser = document.querySelector('.lang-chooser');
  const profile = chooser && Array.from(chooser.querySelectorAll('a[href*="/profile/"]'))
    .find((link) => !/\/profile\/(?:register|settings)/i.test(link.href || ''));
  return {
    ok: true,
    hasProblemField: !!problemField,
    hasSourceField: !!sourceField,
    handle: profile ? (profile.textContent || '').trim() : '',
    languages: languageSelect ? Array.from(languageSelect.options).map((option) => ({
      id: option.value,
      text: (option.textContent || '').trim()
    })) : []
  };
}

function submitNativeForm(data) {
  const form = document.querySelector('form.submit-form, form[action*="/submit"]');
  if (!form) return { ok: false, error: '提交表单已失效，请重试' };
  const setValue = (name, value) => {
    const field = form.querySelector('[name="' + name + '"]');
    if (!field) return false;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  if (!setValue('submittedProblemIndex', data.index)) return { ok: false, error: '提交页没有该题号' };
  if (!setValue('programTypeId', data.languageId)) return { ok: false, error: '无法设置提交语言' };
  if (!setValue('source', data.code)) return { ok: false, error: '无法写入源代码' };
  setValue('sourceFile', '');
  setValue('tabSize', '4');
  const button = form.querySelector('input[type="submit"], button[type="submit"]');
  setTimeout(() => {
    if (button) button.click();
    else if (form.requestSubmit) form.requestSubmit();
    else form.submit();
  }, 0);
  return { ok: true };
}

class CodeforcesBrowserClient {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl || DEFAULT_BASE_URL;
    this.partition = options.partition || DEFAULT_PARTITION;
    this.icon = options.icon || null;
    this.getParentWindow = options.getParentWindow || (() => null);
    this.onStatus = options.onStatus || (() => {});
    this.onDebug = options.onDebug || (() => {});
    this.queue = Promise.resolve();
    this._pageProbePromise = null;
    this._pageProbeResult = null;
  }

  _emit(stage, message) {
    try {
      this.onStatus({ stage, message });
    } catch {
      /* 状态提示不能中断提交。 */
    }
  }

  _exclusive(task) {
    const current = this.queue.then(task, task);
    this.queue = current.catch(() => {});
    return current;
  }

  _getSession() {
    const ses = session.fromPartition(this.partition, { cache: false });
    const userAgent = cleanUserAgent(ses.getUserAgent());
    if (userAgent) ses.setUserAgent(userAgent, 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7');
    return ses;
  }

  async _installJsessionid(ses, jsessionid) {
    const existing = await ses.cookies.get({ name: 'JSESSIONID' });
    for (const cookie of existing) {
      const host = String(cookie.domain || 'codeforces.com').replace(/^\./, '');
      if (!host.endsWith('codeforces.com')) continue;
      const scheme = cookie.secure === false ? 'http://' : 'https://';
      await ses.cookies.remove(scheme + host + (cookie.path || '/'), 'JSESSIONID');
    }
    await ses.cookies.set({
      url: this.baseUrl,
      name: 'JSESSIONID',
      value: String(jsessionid).trim(),
      path: '/',
      secure: true,
      httpOnly: true
    });
    await ses.cookies.flushStore();
  }

  async _prepareSession(jsessionid) {
    if (!isPlausibleJsessionid(jsessionid)) {
      throw new Error('JSESSIONID 格式不正确，请重新复制完整的 Cookie 值');
    }
    const ses = this._getSession();
    const current = await ses.cookies.get({ url: this.baseUrl, name: 'JSESSIONID' });
    if (current.some((cookie) => cookie.value === String(jsessionid).trim())) return ses;
    await this._installJsessionid(ses, jsessionid);
    return ses;
  }

  _createWindow(ses) {
    const parent = this.getParentWindow();
    const win = new BrowserWindow({
      width: 1080,
      height: 760,
      minWidth: 760,
      minHeight: 560,
      show: false,
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      title: 'Codeforces - CppEditor',
      icon: this.icon || undefined,
      backgroundColor: '#ffffff',
      webPreferences: {
        session: ses,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        spellcheck: false
      }
    });
    win.setMenu(null);
    win.__cfDomReady = false;
    win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        win.__cfDomReady = false;
        this._pageProbePromise = null;
        this._pageProbeResult = null;
      }
    });
    win.webContents.on('dom-ready', () => {
      win.__cfDomReady = true;
    });
    win.webContents.on('did-stop-loading', () => {
      win.__cfDomReady = true;
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    return win;
  }

  async _evaluate(win, expression, userGesture = false) {
    if (!win || win.isDestroyed()) throw new Error('Codeforces 窗口已关闭');
    const devtools = win.webContents.debugger;
    if (!devtools.isAttached()) devtools.attach('1.3');
    const response = await devtools.sendCommand('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture
    });
    if (response.exceptionDetails) {
      const description = response.exceptionDetails.exception && response.exceptionDetails.exception.description;
      throw new Error(description || response.exceptionDetails.text || '页面脚本执行失败');
    }
    return response.result ? response.result.value : undefined;
  }

  async _pageState(win) {
    if (!win || win.isDestroyed()) return { closed: true };
    const fallback = {
      url: win.webContents.getURL(),
      path: '',
      title: win.webContents.getTitle(),
      ready: false,
      challenge: /Just a moment|Performing security verification|Checking your browser/i.test(win.webContents.getTitle() || '') ||
        /\/cdn-cgi\/challenge-platform\//i.test(win.webContents.getURL() || ''),
      loading: win.webContents.isLoadingMainFrame()
    };
    try {
      fallback.path = new URL(fallback.url).pathname;
    } catch {
      /* 首次导航前可能还是空 URL。 */
    }
    const hasDocument = !!fallback.url && !!fallback.title;
    if (fallback.challenge || (!win.__cfDomReady && !hasDocument)) return fallback;
    if (this._pageProbePromise) return this._pageProbeResult || fallback;
    const probe = this._evaluate(win, '(' + collectPageState.toString() + ')()');
    this._pageProbePromise = Promise.race([
      probe,
      sleep(2000).then(() => ({ ...fallback, probeTimedOut: true }))
    ]).then((result) => {
      this._pageProbeResult = result;
      return result;
    }).catch((err) => {
      this._pageProbeResult = { ...fallback, transientError: err.message || String(err) };
      return this._pageProbeResult;
    }).finally(() => {
      this._pageProbePromise = null;
    });
    return this._pageProbeResult || fallback;
  }

  async _loadAndWait(win, url, options = {}) {
    const expectSubmitForm = !!options.expectSubmitForm;
    const expectLoginState = !!options.expectLoginState;
    const startedAt = Date.now();
    const autoWaitMs = options.autoWaitMs || 8000;
    const timeoutMs = options.timeoutMs || 180000;
    let verificationShown = false;
    let loadError = null;
    this._pageProbeResult = null;

    this._emit('opening', options.openingMessage || '正在连接 Codeforces…');
    // 不等待 loadURL 承诺结束：Cloudflare 的连续跳转可能让它长时间不 resolve，
    // 页面状态轮询应立即开始，才能及时显示需要人工操作的验证窗口。
    win.loadURL(url).catch((err) => {
      if (!/ERR_ABORTED/i.test(err.message || '')) loadError = err;
    });

    while (Date.now() - startedAt < timeoutMs) {
      if (win.isDestroyed()) throw new Error('Codeforces 验证窗口已关闭');
      const state = await this._pageState(win);
      if (state.closed) throw new Error('Codeforces 验证窗口已关闭');
      if ((Date.now() - startedAt) % 5000 < 400) {
        this.onDebug({ phase: 'load', domReady: !!win.__cfDomReady, ...state });
      }

      if (state.challenge) {
        if (!verificationShown && Date.now() - startedAt >= autoWaitMs) {
          verificationShown = true;
          this._emit('verification', 'Codeforces 需要一次安全验证，请在弹出的窗口中完成');
          win.setTitle('请完成 Codeforces 安全验证 - CppEditor');
          win.show();
          win.focus();
        }
        await sleep(500);
        continue;
      }

      if (expectLoginState && (state.handle || state.loggedOut || /\/enter(?:\/|$)/i.test(state.path || ''))) {
        if (verificationShown && win.isVisible()) win.hide();
        return state;
      }
      if (expectSubmitForm && (state.hasSubmitForm || /\/enter(?:\/|$)/i.test(state.path || ''))) {
        if (verificationShown && win.isVisible()) win.hide();
        return state;
      }
      if (state.ready) {
        if (!expectSubmitForm && !expectLoginState) {
          if (verificationShown && win.isVisible()) win.hide();
          return state;
        }
        if (state.error || Date.now() - startedAt > 15000) return state;
      }
      await sleep(300);
    }

    if (loadError) throw loadError;
    throw new Error(verificationShown
      ? 'Codeforces 安全验证超时，请完成验证后重试'
      : '连接 Codeforces 超时，请检查网络后重试');
  }

  async _withWindow(jsessionid, task) {
    const ses = await this._prepareSession(jsessionid);
    const win = this._createWindow(ses);
    try {
      return await task(win, ses);
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  }

  async testLogin(jsessionid) {
    return this._exclusive(async () => {
      try {
        return await this._withWindow(jsessionid, async (win) => {
          const state = await this._loadAndWait(win, this.baseUrl + '/', {
            openingMessage: '正在通过浏览器会话验证登录状态…',
            expectLoginState: true,
            timeoutMs: 60000
          });
          if (state.handle) return { ok: true, handle: state.handle };
          return { ok: false, error: '未检测到登录状态，JSESSIONID 可能已经失效' };
        });
      } catch (err) {
        return { ok: false, error: err.message || String(err) };
      }
    });
  }

  async _readSubmitForm(win) {
    return this._evaluate(win, '(' + collectSubmitForm.toString() + ')()');
  }

  async _triggerSubmit(win, payload) {
    const expression = '(' + submitNativeForm.toString() + ')(' + JSON.stringify(payload) + ')';
    return this._evaluate(win, expression, true);
  }

  async _watchSubmitRequest(win, submitPath) {
    const state = {
      supported: true,
      sent: false,
      requestId: '',
      requestUrl: '',
      sentAt: 0,
      responseAt: 0,
      completedAt: 0,
      statusCode: 0,
      serverTimeSeconds: 0,
      failedAt: 0,
      errorText: ''
    };
    const devtools = win.webContents.debugger;
    try {
      if (!devtools.isAttached()) devtools.attach('1.3');
    } catch (err) {
      state.supported = false;
      state.errorText = err.message || String(err);
      return { state, stop: () => {} };
    }

    const captureResponse = (response) => {
      if (!response) return;
      state.statusCode = Number(response.status || 0);
      state.responseAt = state.responseAt || Date.now();
      const headers = response.headers || {};
      const dateHeader = Object.keys(headers)
        .find((name) => String(name).toLowerCase() === 'date');
      const serverTime = dateHeader ? Date.parse(headers[dateHeader]) : NaN;
      if (Number.isFinite(serverTime)) state.serverTimeSeconds = Math.floor(serverTime / 1000);
    };

    const onMessage = (_event, method, params) => {
      if (method === 'Network.requestWillBeSent') {
        if (state.requestId && params.requestId === state.requestId && params.redirectResponse) {
          captureResponse(params.redirectResponse);
        }
        if (!state.sent && isMatchingSubmitRequest(params.request, this.baseUrl, submitPath)) {
          state.sent = true;
          state.requestId = params.requestId || '';
          state.requestUrl = params.request && params.request.url || '';
          state.sentAt = Date.now();
        }
        return;
      }
      if (!state.requestId || params.requestId !== state.requestId) return;
      if (method === 'Network.responseReceived') {
        captureResponse(params.response);
      } else if (method === 'Network.loadingFinished') {
        state.completedAt = Date.now();
      } else if (method === 'Network.loadingFailed') {
        state.failedAt = Date.now();
        state.errorText = params.errorText || '提交请求失败';
      }
    };

    devtools.on('message', onMessage);
    try {
      await devtools.sendCommand('Network.enable');
    } catch (err) {
      state.supported = false;
      state.errorText = err.message || String(err);
      devtools.removeListener('message', onMessage);
      return { state, stop: () => {} };
    }
    return {
      state,
      stop: () => {
        try {
          devtools.removeListener('message', onMessage);
        } catch {
          /* 窗口销毁时调试器可能已经一并释放。 */
        }
      }
    };
  }

  async _waitForSubmitResult(win, submitPath, previousTimeOrigin, requestWatcher) {
    const startedAt = Date.now();
    let verificationShown = false;
    this._pageProbeResult = null;
    while (Date.now() - startedAt < 90000) {
      if (win.isDestroyed()) throw new Error('Codeforces 验证窗口已关闭');
      const state = await this._pageState(win);
      const request = requestWatcher && requestWatcher.state || {};
      if ((Date.now() - startedAt) % 5000 < 400) {
        this.onDebug({
          phase: 'submit-result',
          domReady: !!win.__cfDomReady,
          submitRequest: {
            supported: request.supported !== false,
            sent: !!request.sent,
            statusCode: Number(request.statusCode || 0),
            responded: !!request.responseAt,
            completed: !!request.completedAt,
            failed: !!request.failedAt
          },
          ...state
        });
      }
      if (state.challenge) {
        if (!verificationShown && Date.now() - startedAt > 3000) {
          verificationShown = true;
          this._emit('verification', '提交时触发安全验证，请在弹出的窗口中完成');
          win.setTitle('请完成 Codeforces 安全验证 - CppEditor');
          win.show();
          win.focus();
        }
        await sleep(500);
        continue;
      }
      const path = state.path || '';
      if (state.ready && path !== submitPath && !/\/submit\/?$/i.test(path)) {
        if (/\/enter(?:\/|$)/i.test(path)) {
          return { ok: false, error: '登录状态已失效，请更新 JSESSIONID' };
        }
        if (verificationShown && win.isVisible()) win.hide();
        return {
          ok: true,
          redirect: state.url,
          submissionId: submissionIdFromUrl(state.url),
          requestStatus: Number(request.statusCode || 0) || null,
          serverTimeSeconds: Number(request.serverTimeSeconds || 0)
        };
      }
      const documentChanged = state.timeOrigin && previousTimeOrigin && state.timeOrigin !== previousTimeOrigin;
      if (state.ready && state.error && (documentChanged || Date.now() - startedAt > 1000)) {
        return { ok: false, error: '提交被拒绝：' + state.error };
      }
      if (request.failedAt && !state.challenge &&
          (!request.responseAt || Number(request.statusCode || 0) >= 400) &&
          !/ERR_ABORTED/i.test(request.errorText || '')) {
        return {
          ok: false,
          error: '提交请求失败：' + (request.errorText || '网络连接已中断')
        };
      }
      if (request.responseAt && Number(request.statusCode || 0) >= 400) {
        const status = Number(request.statusCode || 0);
        return {
          ok: false,
          error: status === 403 || status === 429
            ? 'Codeforces 拒绝了提交请求（HTTP ' + status + '），请完成安全验证后重试'
            : 'Codeforces 提交请求失败（HTTP ' + status + '）'
        };
      }
      if (request.responseAt && Number(request.statusCode || 0) >= 200 &&
          Date.now() - request.responseAt >= 1500 &&
          (state.ready || Date.now() - request.responseAt >= 5000)) {
        if (verificationShown && win.isVisible()) win.hide();
        return {
          ok: true,
          redirect: state.url,
          submissionId: submissionIdFromUrl(state.url),
          confirmationPending: true,
          requestStatus: Number(request.statusCode || 0),
          serverTimeSeconds: Number(request.serverTimeSeconds || 0)
        };
      }
      if (request.supported !== false && !request.sent && Date.now() - startedAt > 15000) {
        return {
          ok: false,
          error: documentChanged
            ? 'Codeforces 返回了提交页，但没有检测到提交请求，请检查页面提示后重试'
            : '提交按钮没有发出请求，Codeforces 页面可能已经发生变化'
        };
      }
      await sleep(300);
    }
    return { ok: false, error: '提交后长时间没有收到 Codeforces 响应，请到提交记录确认' };
  }

  async submit({ jsessionid, contestId, index, code, stdHint, routePrefix, dryRun = false }) {
    return this._exclusive(async () => {
      if (!contestId || !index) return { ok: false, error: '无法确定题目编号' };
      if (!String(code || '').trim()) return { ok: false, error: '源代码为空' };
      const safeContestId = String(contestId).trim();
      if (!/^\d+$/.test(safeContestId)) return { ok: false, error: 'Contest ID 必须是数字' };
      const safeIndex = String(index).trim().toUpperCase();
      const defaultPrefix = '/contest/' + encodeURIComponent(safeContestId);
      const prefix = typeof routePrefix === 'string' && (
        new RegExp('^/(?:contest|gym)/' + safeContestId + '$').test(routePrefix) ||
        new RegExp('^/group/[A-Za-z0-9_-]+/contest/' + safeContestId + '$').test(routePrefix)
      ) ? routePrefix : defaultPrefix;
      const submitPath = prefix + '/submit';
      const submitUrl = this.baseUrl + submitPath;
      try {
        return await this._withWindow(jsessionid, async (win) => {
          const state = await this._loadAndWait(win, submitUrl, {
            expectSubmitForm: true,
            openingMessage: '正在打开 Codeforces 提交页…'
          });
          if (/\/enter(?:\/|$)/i.test(state.path || '') || !state.handle) {
            return { ok: false, error: '未检测到登录状态，JSESSIONID 可能已经失效' };
          }
          if (!state.hasSubmitForm) {
            return { ok: false, error: state.error || '无法打开提交表单，请确认比赛允许提交' };
          }

          const form = await this._readSubmitForm(win);
          if (!form.ok) return form;
          if (!form.hasProblemField || !form.hasSourceField) {
            return { ok: false, error: 'Codeforces 提交页结构发生变化，无法安全提交' };
          }
          const language = pickLanguageOption(form.languages, stdHint);
          if (!language) return { ok: false, error: '提交页没有可用的 C++ 语言' };
          if (dryRun) {
            return {
              ok: true,
              dryRun: true,
              handle: state.handle || form.handle,
              language: language.text,
              contestId: safeContestId,
              index: safeIndex,
              routePrefix: prefix
            };
          }

          this._emit('submitting', '正在提交 ' + safeContestId + safeIndex + '（' + language.text + '）…');
          const submittedAt = Math.floor(Date.now() / 1000);
          const requestWatcher = await this._watchSubmitRequest(win, submitPath);
          try {
            const triggered = await this._triggerSubmit(win, {
              index: safeIndex,
              languageId: language.id,
              code: String(code)
            });
            if (!triggered.ok) return triggered;
            const result = await this._waitForSubmitResult(
              win,
              submitPath,
              state.timeOrigin,
              requestWatcher
            );
            if (!result.ok) return result;
            return {
              ok: true,
              handle: state.handle || form.handle,
              language: language.text,
              redirect: result.redirect,
              myUrl: this.baseUrl + prefix + '/my',
              contestId: safeContestId,
              index: safeIndex,
              routePrefix: prefix,
              submittedAt: result.serverTimeSeconds || submittedAt,
              submissionId: result.submissionId || null,
              confirmationPending: !!result.confirmationPending,
              requestStatus: result.requestStatus || null
            };
          } finally {
            requestWatcher.stop();
          }
        });
      } catch (err) {
        return { ok: false, error: err.message || String(err) };
      }
    });
  }

  async fetchJson(jsessionid, url) {
    const ses = await this._prepareSession(jsessionid);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await ses.fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      const text = await response.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(/Just a moment|cf-chl/i.test(text)
          ? 'Codeforces API 暂时要求安全验证'
          : 'Codeforces API 返回了无法识别的内容');
      }
      if (!response.ok) throw new Error('Codeforces API 请求失败（HTTP ' + response.status + '）');
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
}

module.exports = {
  CodeforcesBrowserClient,
  cleanUserAgent,
  isPlausibleJsessionid,
  isMatchingSubmitRequest,
  pickLanguageOption,
  submissionIdFromUrl
};
