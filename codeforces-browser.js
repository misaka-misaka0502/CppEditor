'use strict';

const { BrowserWindow, session, shell } = require('electron');

const { operateSubmitForm } = require('./codeforces-form');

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
  const title = document.title || '';
  const chooser = document.querySelector('.lang-chooser');
  // Source text or a blog post can contain the same words as the verification page.
  const challenge = !!document.querySelector('#challenge-form, .cf-challenge, iframe[title*="challenge" i]') ||
    (!chooser && /Just a moment|Performing security verification|Checking your browser|请稍候|請稍候|正在验证您|正在驗證您/i
      .test(title + '\n' + (document.body?.innerText || '').slice(0, 2000)));
  const profile = chooser && Array.from(chooser.querySelectorAll('a[href*="/profile/"]'))
    .find((link) => !/\/profile\/(?:register|settings)/i.test(link.href || ''));
  const loggedOut = !!(chooser && chooser.querySelector('a[href*="/enter"], a[href*="/register"]'));
  const form = document.querySelector('form.submit-form, form[action*="/submit"]');
  const errorNode = [...document.querySelectorAll('form .error, .alert-danger, .error__message, .errorMessage')]
    .find(node => node.getClientRects().length && node.textContent.trim());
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

class CodeforcesBrowserClient {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl || DEFAULT_BASE_URL;
    this.partition = options.partition || DEFAULT_PARTITION;
    this.icon = options.icon || null;
    this.getParentWindow = options.getParentWindow || (() => null);
    this.onStatus = options.onStatus || (() => {});
    this.onDebug = options.onDebug || (() => {});
    this.queue = Promise.resolve();
    this._lastSessionValue = null;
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
      if (host !== 'codeforces.com' && !host.endsWith('.codeforces.com')) continue;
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
    if (jsessionid === null) return this._getSession(); // Native website login in this partition.
    if (!isPlausibleJsessionid(jsessionid)) {
      throw new Error('JSESSIONID 格式不正确，请重新复制完整的 Cookie 值');
    }
    const ses = this._getSession();
    const current = await ses.cookies.get({ url: this.baseUrl, name: 'JSESSIONID' });
    // A successful sign-in may rotate the session. Never replace it during verdict polling.
    if (current.length && this._lastSessionValue === jsessionid) return ses;
    if (!current.some(cookie => cookie.value === String(jsessionid).trim()))
      await this._installJsessionid(ses, jsessionid);
    this._lastSessionValue = jsessionid;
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
        backgroundThrottling: false,
        spellcheck: false
      }
    });
    win.setMenu(null);
    win.__cfDomReady = false;
    win.__cfNavigation = 0;
    win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        win.__cfDomReady = false;
        win.__cfNavigation++;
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
      challenge: /Just a moment|Performing security verification|Checking your browser|请稍候|請稍候|正在验证您|正在驗證您/i.test(win.webContents.getTitle() || '') ||
        /\/cdn-cgi\/challenge-platform\//i.test(win.webContents.getURL() || ''),
      loading: win.webContents.isLoadingMainFrame()
    };
    try {
      fallback.path = new URL(fallback.url).pathname;
    } catch {
      /* 首次导航前可能还是空 URL。 */
    }
    if (fallback.challenge || !win.__cfDomReady) return fallback;
    if (new URL(fallback.url || 'about:blank').origin !== this.baseUrl)
      return {...fallback, foreignPage:true};
    const navigation = win.__cfNavigation;
    try {
      const result = await Promise.race([
        this._evaluate(win,'(' + collectPageState.toString() + ')()'),
        sleep(2000).then(() => ({...fallback,probeTimedOut:true}))
      ]);
      if (win.isDestroyed()) return {closed:true};
      return navigation === win.__cfNavigation ? (result || fallback) : {...fallback,ready:false};
    } catch (err) {
      return {...fallback,transientError:err.message};
    }
  }

  async _loadAndWait(win, url, options = {}) {
    const expectSubmitForm = !!options.expectSubmitForm;
    const expectLoginState = !!options.expectLoginState;
    const startedAt = Date.now();
    const autoWaitMs = options.autoWaitMs ?? 1800;
    const timeoutMs = options.timeoutMs || 180000;
    let verificationShown = false;
    let loadError = null;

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

      if (loadError && !win.webContents.isLoadingMainFrame() && !state.ready) throw loadError;
      if (state.foreignPage) throw Error('Codeforces 跳转到了其他网站，已停止操作。');
      if (!state.ready) { await sleep(200); continue; }
      if (expectLoginState && (state.handle || state.loggedOut || /\/enter(?:\/|$)/i.test(state.path || ''))) {
        if (verificationShown && win.isVisible()) win.hide();
        return state;
      }
      if (expectSubmitForm && (state.hasSubmitForm || state.loggedOut || /\/enter(?:\/|$)/i.test(state.path || ''))) {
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

  async clearLogin() {
    return this._exclusive(async () => {
      this._lastSessionValue = null;
      await this._getSession().clearStorageData({storages:['cookies']});
    });
  }

  async login() {
    return this._exclusive(async () => {
      try {
        return await this._withWindow(null, async (win,ses) => {
          let failed = false;
          this._emit('login','请在官网窗口中完成登录，关闭窗口可取消。');
          win.loadURL(this.baseUrl + '/enter').catch(error => {
            if (!/ERR_ABORTED/.test(error.message)) failed = true;
          });
          win.show();
          win.focus();
          const start = Date.now();
          while (Date.now() - start < 300000) {
            if (win.isDestroyed()) return {ok:false,error:'已取消登录。'};
            if (failed) return {ok:false,error:'无法加载 Codeforces 登录页，请检查网络。'};
            const url = new URL(win.webContents.getURL() || 'about:blank');
            // Leave sign-in and any manual verification entirely to the user and the website.
            if (url.origin === this.baseUrl && win.__cfDomReady && !/^\/enter\/?$/.test(url.pathname)) {
              const check = win.webContents.executeJavaScript(
                'location.origin === ' + JSON.stringify(this.baseUrl) +
                ' && document.querySelector(\'.lang-chooser a[href*="/profile/"]\')?.textContent.trim()'
              ).catch(() => '');
              const handle = await Promise.race([check,sleep(1500).then(() => '')]);
              if (handle && !win.isDestroyed()) {
                await ses.cookies.flushStore();
                this._lastSessionValue = null;
                return {ok:true,handle};
              }
            }
            await sleep(500);
          }
          return {ok:false,error:'登录等待超时，请重新打开官网窗口。'};
        });
      } catch { return {ok:false,error:'未能完成官网登录，请重试。'}; }
    });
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
          return {ok:false,loginRequired:true,error:state.loggedOut ? '官网显示未登录，请点击「打开官网登录」。' : '未能确认登录状态，请打开官网登录。'};
        });
      } catch (err) {
        return { ok: false, error: err.message || String(err) };
      }
    });
  }

  async _readSubmitForm(win) {
    return this._evaluate(win, '(' + collectSubmitForm.toString() + ')()');
  }

  async _formStep(win, payload) {
    const expression = '(' + operateSubmitForm.toString() + ')(' +
      JSON.stringify({...payload,origin:this.baseUrl}) + ')';
    return this._evaluate(win,expression,payload.step === 'click');
  }

  async _waitForFormStep(win, payload) {
    const start = Date.now();
    let reason = '';
    while (Date.now() - start < 25000) {
      if (win.isDestroyed()) return {ok:false,error:'提交窗口已关闭，未发送代码。'};
      const result = await this._formStep(win,payload);
      if (!result.waiting) return result;
      if (reason !== result.reason) {
        reason = result.reason;
        this._emit('preparing',reason + '…');
      }
      await sleep(200);
    }
    return {ok:false,error:(reason || '等待官网响应') + '超时，未发送代码。请在官网检查该题是否允许提交。'};
  }

  async _triggerSubmit(win, payload) {
    const fill = await this._waitForFormStep(win,{...payload,step:'fill'});
    if (!fill.ok) return fill;
    // Let the editor and the site's change handlers settle before the final comparison.
    await sleep(160);
    return this._waitForFormStep(win,{...payload,step:'click'});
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
      if (state.foreignPage) return {ok:false,error:'提交后网页跳转到其他网站，请在官网核对提交记录。'};
      if (state.ready && state.loggedOut) return {ok:false,loginRequired:true,error:'官网会话已退出，请检查提交记录后重新登录。'};
      if (state.ready && (request.sent || request.supported === false) && path !== submitPath && !/\/submit\/?$/i.test(path)) {
        if (/\/enter(?:\/|$)/i.test(path)) {
          return {ok:false,loginRequired:true,error:'登录已失效，请检查提交记录并重新登录。'};
        }
        if (verificationShown && win.isVisible()) win.hide();
        return {
          ok: true,
          redirect: state.url,
          submissionId: submissionIdFromUrl(state.url),
          confirmationPending: !submissionIdFromUrl(state.url),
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
            : '官网没有发出提交请求。请检查比赛状态和官网提示，程序未自动重试。'
        };
      }
      await sleep(300);
    }
    return { ok: false, error: '提交后长时间没有收到 Codeforces 响应，请到提交记录确认' };
  }

  async submit({ jsessionid, contestId, index, code, stdHint, routePrefix, expectedHandle, dryRun = false }) {
    return this._exclusive(async () => {
      if (!contestId || !index) return { ok: false, error: '无法确定题目编号' };
      if (!dryRun && !String(code || '').trim()) return { ok: false, error: '源代码为空' };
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
          if (state.loggedOut || /\/enter(?:\/|$)/i.test(state.path || '')) {
            return {ok:false,loginRequired:true,error:'当前 Codeforces 会话已退出，请在提交设置里重新登录。'};
          }
          if (!state.handle) {
            return {ok:false,loginRequired:true,error:'无法确认当前 Codeforces 账号，请在提交设置里测试登录。'};
          }
          if (expectedHandle && expectedHandle.toLowerCase() !== state.handle.toLowerCase())
            return {ok:false,loginRequired:true,error:'当前官网账号已变更，请重新确认登录账号。'};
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
          const target = {path:submitPath,timeOrigin:state.timeOrigin,index:safeIndex,languageId:language.id};
          this._emit('preparing','正在确认 ' + safeContestId + safeIndex + ' 的可提交状态…');
          const selected = await this._waitForFormStep(win,{...target,step:'select'});
          if (!selected.ok) return selected;
          const ready = await this._waitForFormStep(win,{...target,step:'ready'});
          if (!ready.ok) return ready;
          if (dryRun) {
            return {
              ok: true,
              dryRun: true,
              buttonEnabled:ready.enabled,
              usesAce:ready.ace,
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
              ...target,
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
        throw new Error(/Just a moment|cf-chl|请稍候|請稍候/i.test(text)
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
