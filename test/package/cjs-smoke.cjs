// Installs the packed module in an empty folder and uses it the three ways it can be used
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'eml-lint-package-'));
const run = (command, args, cwd = folder) => execFileSync(command, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });

try {
    const [{ filename, files }] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', folder], root));
    const unexpected = files
        .map(file => file.path)
        .filter(name => !/^(?:dist\/|package\.json|schema\.json|README\.md|LICENSE|CHANGELOG\.md|SECURITY\.md)/.test(name));
    assert.deepEqual(unexpected, []);
    fs.writeFileSync(path.join(folder, 'package.json'), '{"private": true}');
    run('npm', ['install', '--no-audit', '--no-fund', '--offline', `./${filename}`]);
    assert.deepEqual(
        fs.readdirSync(path.join(folder, 'node_modules')).filter(name => !name.startsWith('.')),
        ['@postalsys']
    );

    const use = "lint('Date: x').then(({ findings }) => console.log(typeof formatText, findings.length > 0))";
    fs.writeFileSync(path.join(folder, 'use.cjs'), `const { lint, formatText } = require('@postalsys/eml-lint');\n${use}`);
    fs.writeFileSync(path.join(folder, 'use.mjs'), `import { lint, formatText } from '@postalsys/eml-lint';\n${use}`);
    for (const file of ['use.cjs', 'use.mjs']) {
        assert.equal(run(process.execPath, [file]).trim(), 'function true', file);
    }
    const { version } = require(path.join(root, 'package.json'));
    assert.equal(run('npx', ['--no-install', 'eml-lint', '--version']).trim(), version);
    console.log(`${filename}: require, import and the command work`);
} finally {
    fs.rmSync(folder, { recursive: true, force: true });
}
