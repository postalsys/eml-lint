// Builds single-file executables the way build-dist does, and runs the one for this system.
// The Windows one gets its icon and version from winconf.cjs, which fails when that would break it.
'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const { version } = require(path.join(root, 'package.json'));
const pkg = require.resolve('@yao-pkg/pkg/lib-es5/bin.js');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'eml-lint-pkg-'));

function build(target, name) {
    const output = path.join(folder, name);
    execFileSync(process.execPath, [pkg, path.join(root, 'package.json'), '--targets', target, '--output', output], { cwd: root, stdio: 'inherit' });
    return output;
}

try {
    const command = build(`node24-${process.platform === 'darwin' ? 'macos' : process.platform}-${process.arch}`, 'eml-lint');
    const run = (args, input) => spawnSync(command, args, { cwd: folder, input, encoding: 'utf8' });

    assert.equal(run(['--version']).stdout.trim(), version);

    const signed = path.join(root, 'test', 'fixtures', 'rfc8463.eml');
    const report = run(['--format', 'json', signed]);
    assert.equal(report.stderr, '');
    assert.equal(JSON.parse(report.stdout).files.length, 1);

    const piped = run([], 'Date: x\r\n\r\n');
    assert.equal(piped.status, 1);
    assert.match(piped.stdout, /RFC 5322 section/);

    const windows = build('node24-win-x64', 'eml-lint-win.exe');
    execFileSync(process.execPath, [path.join(root, 'winconf.cjs'), windows], { stdio: 'inherit' });
    console.log('The executables work');
} finally {
    fs.rmSync(folder, { recursive: true, force: true });
}
