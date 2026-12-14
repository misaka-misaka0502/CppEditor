'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const {spawnSync} = require('child_process');

const root = fs.mkdtempSync(path.join(process.env.EDITOR_TEST_DIR || os.tmpdir(),'ps-test-'));
console.log('Terminal test profile',root);
const env = {...process.env,EDITOR_TERMINAL_TEST_ROOT:root};
delete env.ELECTRON_RUN_AS_NODE;
const run = spawnSync(require('electron'),
  ['.', '--user-data-dir='+root, '--terminal-test','--force-device-scale-factor=1'],
  {env,cwd:path.resolve(__dirname,'..'),windowsHide:true,encoding:'utf8',timeout:120000});
console.log((run.stdout || '').split('\n').filter(s => !s.startsWith('[pyright]') &&
  !s.startsWith('[clangd]')).join('\n'));
if (run.stderr) console.error(run.stderr);
if (run.error) throw run.error;
if (run.status || !run.stdout.includes('TERMINAL_TESTS_OK')) process.exitCode=1;
