'use strict';

// Exercise the real renderer, PowerShell, ConPTY and native programs inside a fresh profile.
const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
const json = JSON.stringify;
module.exports = async ({win,app,terminals}) => {
  const py = require('../package.json').productName === 'PyEditor';
  const root = app.getPath('userData');
  assert.equal(path.resolve(root),path.resolve(process.env.EDITOR_TERMINAL_TEST_ROOT));
  const folder = path.join(root,'workspace & samples');
  fs.mkdirSync(folder);
  const file = path.join(folder, py ? "sum 'test'.py" : "sum 'test'.cpp");
  fs.writeFileSync(file,py ?
    'import sys\nprint("ready", sys.stdin.isatty(), sys.stdout.isatty())\na, b = map(int, input().split())\nprint("结果 =", a + b)\n' :
    '#include <iostream>\n#include <io.h>\nusing namespace std;\nint main() {\n  cout << "ready " << !!_isatty(0) << " " << !!_isatty(1) << endl;\n  int a,b;\n  if(cin >> a >> b) cout << "结果 = " << a+b << endl;\n}\n');
  const js = code => win.webContents.executeJavaScript(code,true);
  const call = (method,...args) => js('window.'+method+'(...'+json(args)+')');
  const click = id => js('document.getElementById('+json(id)+').click()');
  const input = data => call('__terminalInput',data);
  const dump = () => call('__terminalText');
  const shot = async name => {
    await delay(200);
    fs.writeFileSync(path.join(root,name+'.png'),(await win.webContents.capturePage()).toPNG());
  };
  const until = async (match,desc,timeout=13000) => {
    const start=Date.now();
    while (Date.now()-start < timeout) {
      if (await match(await dump())) return;
      await delay(70);
    }
    await shot('timeout');
    throw Error('Timeout '+desc+' '+json((await dump()).slice(-900))+' '+
      await js("document.querySelector('#op-status').textContent+' '+document.querySelector('#output-content').textContent.slice(-300)+' '+document.querySelector('#term-state').textContent"));
  };
  const ps = text => /PS [^\n]*>\s*$/.test(text);
  const key = (code,modifiers=[]) => {
    for (const type of ['keyDown','keyUp'])
      win.webContents.sendInputEvent({type,keyCode:code,modifiers});
  };
  await call('__openFolder',folder);
  await call('__openPath',file);

  // Exercise the actual shortcut with Monaco focused and a fresh, logged-out profile.
  win.webContents.focus();
  await call('__editor.focus');
  assert.ok(await js('document.activeElement.closest(".monaco-editor") !== null'));
  key('F8', ['shift']);
  await delay(150);
  assert.ok(!await js('document.getElementById("cf-close-settings") !== null'));
  key('F8');
  await until(() => js('!!document.getElementById("cf-close-settings")'), 'F8 with Monaco focused');
  await js('document.getElementById("cf-close-settings").dataset.testId="initial"');
  key('F8');
  await delay(150);
  assert.equal(await js('document.getElementById("cf-close-settings")?.dataset.testId'), 'initial');
  await click('cf-close-settings');
  await call('__editor.focus');
  console.log('PASS F8 in Monaco, Shift+F8 preserved and repeated press keeps the dialog');
  key('`',['control']);
  await until(ps,'PowerShell start');
  assert.equal(terminals.sessions.size,1);
  assert.ok((await dump()).includes('workspace & samples'));
  assert.equal(await js('document.activeElement.classList.contains("xterm-helper-textarea")'),true);
  assert.ok(!await js("document.querySelector('#term-input-row')"));
  await input('$n=23; $n*13; Write-Host -ForegroundColor Green (\'算法\'+\'竞赛\')\r');
  await until(t => t.includes('299') && t.includes('算法竞赛') && ps(t),'UTF-8 PowerShell');
  await input('$n+107\r');
  await until(t => t.includes('130') && ps(t),'expression');
  await input('\x1b[A\r');
  await until(t => t.split('130').length >= 3 && ps(t),'history');
  await input('Get-Locat');
  key('Tab');
  await delay(350);
  key('Enter');
  await until(t => t.includes('Get-Location') && ps(t),'tab completion');
  await input('Start-Sleep -Seconds 45\r');
  await delay(450);
  key('C',['control']);
  await until(ps,'interrupt',4000);
  await input('cmd.exe /d /c "echo native-command&&echo %CD%"\r');
  await until(t => t.includes('native-command\n') && ps(t),'native command');
  key('`',['control','shift']);
  await until(ps,'second terminal');
  assert.equal(terminals.sessions.size,2);
  await input('if (!$n) { 31 * 29 }\r');
  await until(t => t.includes('899') && ps(t),'isolated shells');
  await click('term-kill');
  await until(t => t.includes('299') && ps(t),'reveal previous tab');
  await click('btn-op-close');
  await click('btn-terminal');
  await input('$n+401\r');
  await until(t => t.includes('424') && ps(t),'persist shell when hidden');
  await shot('powershell');
  console.log('PASS interactive shell, Chinese, variables, Tab, history, Ctrl+C, simultaneous terminals, hide/restore');
  await click('btn-run');
  await until(t => t.includes(py ? 'ready True True' : 'ready 1 1'),'F5 console TTY',30000);
  await js("document.getElementById('output-panel').style.setProperty('--bottom-height','340px')");
  await delay(240);
  assert.ok(terminals.task.pty.rows >= 14);
  await js("const dt = new DataTransfer(); dt.setData('text/plain','13 29\\n'); document.activeElement.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));");
  await until(t => t.includes('结果 = 42') && t.includes('退出码 0') && ps(t) && !terminals.task,'console return');
  win.webContents.insertText('19 * 73');
  await delay(120);
  key('Enter');
  await until(t => t.includes('1387') && ps(t),'PowerShell after F5');
  await shot('run');
  console.log('PASS F5, special paths, isatty, Chinese output, resize, input, exit and return to PowerShell');
  await click('btn-run');
  await until(t => t.includes('ready') && !!terminals.task,'F5 second');
  await click('btn-term-stop');
  await until(() => !terminals.task,'stop');
  await click('btn-run');
  await until(t => t.includes('ready') && !!terminals.task,'F5 third');
  key('C',['control']);
  await until(() => !terminals.task,'Ctrl+C program',6000);
  await call('__setTestCases',[{name:'sum',input:'22 31\n',
    expected:(py ? 'ready False False' : 'ready 0 0')+'\n结果 = 53\n'}]);
  await call('__runTests');
  assert.deepEqual(await call('__testStatuses'),['AC']);
  console.log('PASS repeated run, toolbar stop, Ctrl+C program, F6 batch tests');
  await js("document.querySelector('[data-panel=term]').click()");
  await js("document.getElementById('term-sessions').selectedIndex=0;document.getElementById('term-sessions').dispatchEvent(new Event('change'))");
  await input('$n+700\r');
  await until(t => t.includes('723') && ps(t),'original shell unmodified');
  await input('exit\r');
  await until(t => t.includes('终端已结束'),'exit');
  await input('\r');
  await until(ps,'new prompt on Enter');
  const pids = [...terminals.sessions.values()].map(s => s.pty.pid);
  terminals.dispose();
  await delay(1000);
  for (const pid of pids) assert.throws(() => process.kill(pid,0),'leftover terminal '+pid);
  console.log('PASS shell recovery after exit, termination and cleanup');
};
