'use strict';

// Run against a loopback site with a fresh Electron profile, never a live account.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(process.env.EDITOR_TEST_DIR || require('node:os').tmpdir(), 'cf-browser-'));
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const result = require('node:child_process').spawnSync(require('electron'), [
      __filename, '--user-data-dir=' + dir
    ], {env, stdio:'inherit', windowsHide:true, timeout:60000});
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Codeforces browser regression failed');
  } finally {
    fs.rmSync(dir, {recursive:true, force:true, maxRetries:4});
  }
} else {
  const {app} = require('electron');
  app.on('window-all-closed', () => {});
  app.whenReady().then(verify).then(() => app.exit(0), err => {
    console.error(err);
    app.exit(1);
  });
}

async function verify() {
  const {CodeforcesBrowserClient} = require('../codeforces-browser');
  const {createCodeforcesAccount} = require('../codeforces-account');
  const py = require('../package.json').name === 'py-editor';
  const stdHint = py ? 'pypy3' : 'c++20';
  const code = py ? 'print("本地测试")\n' : '// 本地测试\nint main() {}\n';
  const profile = '<div class="lang-chooser"><a href="/profile/tester">tester</a></div>';
  const requests = [];
  const site = http.createServer((req,res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8').on('data', part => { body += part; });
      req.on('end', () => {
        requests.push({path:req.url, fields:Object.fromEntries(new URLSearchParams(body))});
        res.writeHead(303, {Location:'/contest/59/submission/987'});
        res.end();
      });
    } else if (req.url === '/enter') {
      res.writeHead(302, {Location:'/'});
      res.end();
    } else if (req.url === '/contest/1/submit') {
      res.end('<div class="lang-chooser"><a href="/enter">Enter</a></div><a href="/profile/other">other</a>');
    } else if (req.url === '/contest/59/submit') {
      res.end(profile + `<form class="submit-form" method="post">
        <input type="hidden" name="action" value="submitSolutionFormSubmitted">
        <select name="submittedProblemIndex">
          <option value="">Choose</option><option>E</option><option>B</option><option>C</option>
        </select>
        <select name="programTypeId">
          <option value="0">Other</option><option value="42">GNU G++20 13.2</option>
          <option value="43">PyPy 3.10 (64bit)</option><option value="44">Python 3.13</option>
        </select>
        <div class="ace_editor" id="editor">source</div>
        <textarea name="source" hidden></textarea>
        <input type="hidden" name="changes" value="0">
        <div class="error"></div>
        <input id="singlePageSubmitButton" type="submit" disabled>
        <script>
          const form = document.forms[0], fields = form.elements;
          const problem = fields.submittedProblemIndex;
          const button = document.querySelector('#singlePageSubmitButton');
          let text = '';
          document.querySelector('#editor').env = { editor: {
            getValue() { return text; },
            setValue(value) {
              text = value;
              if (problem.value === 'C') setTimeout(() => { text = ''; }, 30);
            }
          }};
          const select = () => {
            fields.changes.value++;
            button.disabled = true;
            setTimeout(() => {
              if (problem.value === 'B') document.querySelector('.error').textContent = 'Problem is locked';
              else button.disabled = false;
            }, 550);
          };
          problem.addEventListener('input', select);
          problem.addEventListener('change', select);
          fields.programTypeId.addEventListener('change', () => { text = ''; });
          form.addEventListener('submit', () => { fields.source.value = text; });
        </script></form>`);
    } else res.end(profile);
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  try {
    const client = new CodeforcesBrowserClient({
      baseUrl:'http://127.0.0.1:' + site.address().port,
      partition:'cf-browser-tests'
    });
    const makeWindow = client._createWindow.bind(client);
    client._createWindow = ses => {
      const win = makeWindow(ses);
      win.show = win.focus = () => {};
      return win;
    };
    const saved = {workspace:'test', problems:{one:{path:'one'}}};
    const token = 'legacy-test-session';
    let settings = {codeforces:{...saved, jsessionid:token}};
    const account = createCodeforcesAccount(() => settings, value => { settings = value; }, () => client);
    assert.equal(account.get().jsessionid, token);
    assert.equal(account.status().configured, true);
    assert.equal(JSON.stringify(account.status()).includes(token), false);
    assert.equal((await account.save({jsessionid:'invalid'})).ok, false);
    assert.equal(account.get().jsessionid, token);
    assert.deepEqual(await account.login(), {ok:true, handle:'tester'});
    assert.equal(account.get().jsessionid, null);
    assert.equal(account.status().browserHandle, 'tester');
    assert.deepEqual(settings.codeforces, {...saved, browserHandle:'tester'});
    const params = {contestId:59, index:'e', stdHint, jsessionid:null, expectedHandle:'tester'};
    const steps = [];
    const step = client._formStep.bind(client);
    client._formStep = (win, data) => { steps.push(data.step); return step(win, data); };
    const check = await client.submit({...params, dryRun:true});
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.equal(check.buttonEnabled, true);
    assert.equal(check.usesAce, true);
    assert.ok(steps.filter(s => s === 'ready').length >= 2);
    assert.ok(!steps.includes('click') && !steps.includes('fill'));
    assert.equal((await client.submit({...params, code, contestId:1})).loginRequired, true);
    assert.equal((await client.submit({...params, code, expectedHandle:'other'})).loginRequired, true);
    assert.match((await client.submit({...params, code, index:'B'})).error, /locked/);
    assert.match((await client.submit({...params, code, index:'C'})).error, /重置了源码/);
    assert.match((await client.submit({...params, code, index:'F'})).error, /题号/);
    assert.equal(requests.length, 0);
    const result = await client.submit({...params, code});
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.submissionId, 987);
    assert.equal(steps.filter(s => s === 'select').length, 5);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].path, '/contest/59/submit');
    const fields = requests[0].fields;
    assert.equal(fields.changes, '1');
    assert.equal(fields.submittedProblemIndex, 'E');
    assert.equal(fields.programTypeId, py ? '43' : '42');
    assert.equal(fields.source.replace(/\r\n/g, '\n'), code);
    assert.equal((await account.save({jsessionid:''})).ok, true);
    assert.deepEqual(settings.codeforces, saved);
    assert.equal(account.status().configured, false);
    console.log('PASS CF delayed eligibility, dry run, locked/changed form, login, Ace source and single POST for ' + stdHint);
  } finally {
    site.close();
  }
}
