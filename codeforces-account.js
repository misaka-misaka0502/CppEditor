'use strict';

const {safeStorage} = require('electron');
const {isPlausibleJsessionid} = require('./codeforces-browser');
const {extractJsessionid} = require('./cf-utils');

// The renderer gets only presence/identity, never the stored credential. A browser login
// uses the Codeforces partition itself; do not reinstall a previously pasted cookie over it.
function createCodeforcesAccount(readSettings,writeSettings,getClient) {
  function get() {
    const saved = readSettings().codeforces || {};
    if (saved.browserHandle) return {jsessionid:null, browserHandle:saved.browserHandle};
    if (saved.session) {
      try { return {jsessionid:safeStorage.decryptString(Buffer.from(saved.session,'base64'))}; }
      catch { return {jsessionid:'', error:'无法解密原有登录信息，请重新登录。'}; }
    }
    const value = saved.jsessionid || '';
    return {jsessionid:extractJsessionid(value) || value || extractJsessionid(saved.cookies)};
  }

  function status() {
    const s = get();
    return {configured:!!(s.browserHandle || s.jsessionid), browserHandle:s.browserHandle || '', error:s.error || ''};
  }

  function replace(auth) {
    const settings = readSettings();
    const cf = {...settings.codeforces};
    for (const key of ['jsessionid','cookies','session','browserHandle']) delete cf[key];
    writeSettings({...settings,codeforces:{...cf,...auth}});
    return {ok:true};
  }

  async function save({jsessionid} = {}) {
    if (typeof jsessionid !== 'string') return {ok:false,error:'未提供登录信息，原设置已保留。'};
    try {
      const raw = jsessionid.trim();
      const normalized = extractJsessionid(raw) || raw;
      if (!normalized) {
        await getClient().clearLogin();
        return replace({});
      }
      if (!isPlausibleJsessionid(normalized)) return {ok:false,error:'登录信息格式不正确，原设置已保留。'};
      if (!safeStorage.isEncryptionAvailable()) return {ok:false,error:'本机加密不可用，请用官网登录。'};
      return replace({session:safeStorage.encryptString(normalized).toString('base64')});
    } catch { return {ok:false,error:'未能保存登录设置，请重试。'}; }
  }

  async function login() {
    const result = await getClient().login();
    if (!result.ok) return result;
    try { replace({browserHandle:result.handle}); }
    catch { return {ok:false,error:'官网已登录，但本机设置未能保存。'}; }
    return result;
  }

  return {get,status,save,login};
}

module.exports = {createCodeforcesAccount};
