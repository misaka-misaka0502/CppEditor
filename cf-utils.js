'use strict';

// Codeforces 提交相关纯函数（不依赖 Electron，便于测试）

function cookieHeader(cookiesText) {
  const trimmed = String(cookiesText || '').trim();
  if (!trimmed) return '';
  const pairs = [];
  if (trimmed.startsWith('[')) {
    // Cookie-Editor 导出的 JSON 数组
    try {
      const arr = JSON.parse(trimmed);
      for (const c of arr) {
        if (c && c.name && typeof c.value === 'string' && String(c.domain || '').includes('codeforces.com')) {
          pairs.push(c.name + '=' + c.value);
        }
      }
    } catch {
      /* 解析失败 */
    }
  } else {
    // Netscape cookies.txt 格式: domain \t flag \t path \t secure \t expiry \t name \t value
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('#') || !line.trim()) continue;
      const parts = line.split('\t');
      if (parts.length >= 7 && String(parts[0]).includes('codeforces.com')) {
        pairs.push(parts[5] + '=' + parts[6]);
      }
    }
  }
  return pairs.join('; ');
}

function extractJsessionid(cookiesText) {
  const trimmed = String(cookiesText || '').trim();
  if (!trimmed) return '';
  // 直接是 JSESSIONID=xxx 形式
  const kv = /^JSESSIONID\s*=\s*([^\s;]+)/i.exec(trimmed);
  if (kv) return kv[1];
  // Cookie-Editor JSON
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      for (const c of arr) {
        if (c && c.name && c.name.toLowerCase() === 'jsessionid') return String(c.value);
      }
    } catch {
      /* 解析失败 */
    }
  }
  // Netscape cookies.txt
  for (const line of trimmed.split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts.length >= 7 && parts[5].toLowerCase() === 'jsessionid') return parts[6];
  }
  return '';
}

function randomToken(length) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < length; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function pickLanguage(html, stdHint) {
  const options = [];
  const re = /<option value="(\d+)"[^>]*>([^<]*(?:GNU G\+\+|MS C\+\+)[^<]*)<\/option>/g;
  let m;
  while ((m = re.exec(html))) options.push({ id: m[1], text: m[2].trim() });
  if (options.length === 0) return null;
  const hint = String(stdHint || '');
  const target = hint.includes('23') ? '23' : hint.includes('20') ? '20' : hint.includes('17') ? '17' : '';
  const gpp = options.filter((o) => o.text.includes('GNU G++'));
  const pool = gpp.length > 0 ? gpp : options;
  let pick = null;
  if (target) pick = pool.find((o) => o.text.includes(target)) || null;
  return pick || pool[0];
}

function extractCsrf(html) {
  const meta = /<meta name="X-Csrf-Token" content="([^"]+)"/.exec(html);
  if (meta) return meta[1];
  const input = /name="csrf_token" value="([^"]+)"/.exec(html);
  return input ? input[1] : null;
}

function parseProblemFromUrl(url) {
  if (!url) return null;
  const patterns = [
    /\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/,
    /\/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)\/?$/,
    /\/gym\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/,
    /\/group\/[^/]+\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/
  ];
  for (const re of patterns) {
    const m = re.exec(url);
    if (m) return { contestId: m[1], index: m[2] };
  }
  return null;
}

function parseProblemFromFileName(name) {
  const m = /^CF(\d+)([A-Za-z0-9]+)\.(?:cpp|cc|cxx|h|hpp)$/i.exec(String(name || ''));
  return m ? { contestId: m[1], index: m[2] } : null;
}

function isCloudflareChallenge(html) {
  return /Just a moment|cf-chl|cf_chl_opt/i.test(String(html || '').slice(0, 50000));
}

module.exports = {
  cookieHeader,
  extractJsessionid,
  randomToken,
  pickLanguage,
  extractCsrf,
  parseProblemFromUrl,
  parseProblemFromFileName,
  isCloudflareChallenge
};
