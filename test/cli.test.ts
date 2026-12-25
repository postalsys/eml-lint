import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { JsonReport } from '../src/index.js';
import { mail, mime, multipart, part, toBytes } from './helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = mkdtempSync(path.join(tmpdir(), 'eml-lint-'));
after(() => rmSync(folder, { recursive: true }));

const save = (name: string, content: string): string => {
    const file = path.join(folder, name);
    writeFileSync(file, toBytes(content));
    return file;
};

/** Runs the built command, as npx would */
function cli(args: string[], input?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(root, 'dist/esm/cli.js'), ...args], { env: { ...process.env, NO_COLOR: '1' } });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', chunk => (stdout += chunk));
        child.stderr.setEncoding('utf8').on('data', chunk => (stderr += chunk));
        child.on('error', reject).on('close', code => resolve({ code, stdout, stderr }));
        child.stdin.on('error', () => {}).end(input === undefined ? '' : toBytes(input));
    });
}

const clean = save('clean.eml', mail());
const bad = save('bad.eml', mail(['To: nobody']));
const warning = save('warning.eml', mail([`X-Long: ${'x'.repeat(80)}`]));
const signed = fileURLToPath(new URL('fixtures/rfc8463.eml', import.meta.url));

describe('command line', { concurrency: 4 }, () => {
    it('never prints control characters of file names, options or messages', async () => {
        const unsafe = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/;
        const missing = await cli([path.join(folder, 'a\x1b]0;b\x07.eml')]);
        assert.match(missing.stderr, /Cannot read .*a\?\]0;b\?\.eml/);
        const usage = await cli(['--a\x1b[31m']);
        assert.equal(usage.code, 2);
        const report = await cli(['--format', 'json', save('c1.eml', mail(['X-Test: =?utf-8?Q?=C2=9B31m?=', 'Subject: =?utf-8?Q?=C2=9B31m?=']))]);
        assert.equal((JSON.parse(report.stdout) as JsonReport).files[0]?.structure.subject, '\x9b31m');
        for (const output of [missing.stderr, usage.stderr, report.stdout]) {
            assert.doesNotMatch(output, unsafe);
        }
        const reversed = save('bidi.eml', mail(['Subject: =?utf-8?Q?a=E2=80=AEb=E2=80=8F?=', 'To: a\xe2\x80\xae\xe2\x80\xa8']));
        for (const format of ['text', 'json']) {
            assert.doesNotMatch((await cli(['--format', format, reversed])).stdout, /[\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/);
        }
        const cache = await cli(['--dns-cache', save('cache.json', '{"a":\n\nFAKE'), clean]);
        assert.doesNotMatch(cache.stderr, /^FAKE/m);
    });

    it('exits with 0 for clean files', async () => {
        const { code, stdout, stderr } = await cli([clean]);
        assert.deepEqual([code, stdout, stderr], [0, `${clean}\n  No problems found\n`, '']);
    });

    it('exits with 1 for errors', async () => {
        const { code, stdout } = await cli([clean, bad]);
        assert.equal(code, 1);
        assert.match(stdout, /5:5 {2}error {4}To: there is no address here\n/);
        assert.match(stdout, /RFC 5322 section 3\.4, paragraph 2: "/);
    });

    it('reads standard input', async () => {
        for (const args of [[], ['-']]) {
            const { code, stdout } = await cli(args, mail());
            assert.deepEqual([code, stdout], [0, '<stdin>\n  No problems found\n']);
        }
    });

    it('limits warnings', async () => {
        assert.equal((await cli([warning])).code, 0);
        assert.equal((await cli([warning, '--max-warnings', '0'])).code, 1);
        assert.equal((await cli([warning, '--max-warnings', '1'])).code, 0);
        assert.doesNotMatch((await cli([warning, '--quiet'])).stdout, /line-length/);
    });

    it('prints JSON that follows the schema', async () => {
        const structure = save(
            'structure.eml',
            multipart('mixed', part(['Content-Type: text/plain; charset=utf-9'], 'a'), part(['Content-Disposition: attachment; filename=a.txt'], 'b'))
        );
        const long = save('repeated.eml', mime('text/plain; charset=utf-8', `${'a'.repeat(80)}\r\n`.repeat(3)));
        const { code, stdout } = await cli(['--format', 'json', clean, bad, structure, long, signed]);
        assert.equal(code, 1);
        const report = JSON.parse(stdout) as JsonReport;
        const validate = new Ajv2020().compile(JSON.parse(readFileSync(path.join(root, 'schema.json'), 'utf8')) as object);
        assert.ok(validate(report), JSON.stringify(validate.errors));
        assert.deepEqual(
            report.files.map(({ errors }) => errors),
            [0, 1, 0, 0, 0]
        );
        assert.equal(report.files[3]?.findings[0]?.count, 3);
        assert.equal(report.files[4]?.signatures.length, 2);
    });

    it('verifies signatures with a DNS cache at a given time', async () => {
        const cache = path.join(folder, 'dns.json');
        const record = 'v=DKIM1; k=ed25519; p=11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=';
        writeFileSync(cache, JSON.stringify({ 'brisbane._domainkey.football.example.com': { TXT: [[record]] } }));
        const { code, stdout } = await cli(['--format', 'json', '--dns-cache', cache, '--time', '1528637000', signed]);
        assert.equal(code, 1);
        const [file] = (JSON.parse(stdout) as JsonReport).files;
        assert.deepEqual(
            file?.signatures.map(({ status }) => status),
            ['pass', 'fail']
        );
        assert.equal(file?.totals['dkim/key-missing'], 1);
        assert.equal(file?.totals['dkim/future'], 2);
    });

    it('turns on optional rules', async () => {
        const file = save('ipv6.eml', `Received: by 2001:db8::1 with ESMTP id 1; Fri, 21 Nov 1997 09:55:06 -0600\r\n${mail()}`);
        assert.equal((await cli([file])).code, 0);
        assert.match((await cli(['--on', 'trace/received-ipv6', file])).stdout, /expected: \[IPv6:2001:db8::1\]/);
        assert.match((await cli(['--explain', 'trace/received-ipv6'])).stdout, /off by default/);
        assert.equal((await cli(['--on', 'nothing', file])).code, 2);
    });

    it('turns off rules', async () => {
        assert.equal((await cli(['--off', 'address/syntax', bad])).code, 0);
        assert.equal((await cli(['--off', 'list', '--off', 'address', bad])).code, 0);
    });

    it('accepts LF files on request', async () => {
        const unix = save('unix.eml', mail().replace(/\r\n/g, '\n'));
        assert.equal((await cli([unix])).code, 1);
        assert.equal((await cli(['--allow-lf', unix])).code, 0);
    });

    it('explains rules', async () => {
        const { code, stdout } = await cli(['--explain', 'header/max-occurrences']);
        assert.equal(code, 0);
        assert.match(stdout, /^header\/max-occurrences \(error\)\n/);
        assert.match(stdout, /RFC 5322 section 3\.6, paragraph \d+ \(Field Definitions\)\nhttps:/);
        assert.match((await cli(['--list-rules'])).stdout, /\n {2}header\/max-occurrences +error +/);
    });

    it('prints its version and help', async () => {
        const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
        assert.equal((await cli(['--version'])).stdout, `${version}\n`);
        assert.match((await cli(['--help'])).stdout, /^Usage: eml-lint/);
    });

    it('exits with 2 for wrong usage', async () => {
        const text = save('text.json', '[]');
        const wrong: [string[], RegExp][] = [
            [['--nothing'], /Unknown option '--nothing'/],
            [['--format', 'xml', clean], /text or json/],
            [['--explain', 'a/b'], /There is no rule "a\/b"/],
            [['--off', 'nothing', clean], /There is no rule "nothing"/],
            [['--time', 'today', clean], /--time needs a whole number/],
            [['--max-warnings=-1', clean], /--max-warnings needs a whole number/],
            [['--dns-cache', path.join(folder, 'missing.json'), clean], /Cannot read the DNS cache/],
            [['--dns-cache', text, clean], /not a JSON object/]
        ];
        for (const [args, message] of wrong) {
            const { code, stdout, stderr } = await cli(args);
            assert.equal(code, 2);
            assert.equal(stdout, '');
            assert.match(stderr, message);
            assert.doesNotMatch(stderr, /\n {4}at /);
        }
    });

    it('goes on after a file that cannot be read', async () => {
        const { code, stdout, stderr } = await cli([path.join(folder, 'missing.eml'), folder, clean]);
        assert.equal(code, 2);
        assert.match(stderr, /missing\.eml: ENOENT/);
        assert.match(stderr, /it is a directory/);
        assert.match(stdout, /No problems found/);
    });
});
