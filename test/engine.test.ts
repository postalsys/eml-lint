import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { describeRule, formatJson, formatReference, formatText, isRuleId, lint, listRules, ruleGroups } from '../src/index.js';
import { crlf, mail, mime, multipart, part, run, textAt, toBytes, utf8 } from './helpers.js';

describe('rules', () => {
    it('all have a test', () => {
        const folder = new URL('rules/', import.meta.url);
        const tested = new Set(
            readdirSync(folder).flatMap(file => [...readFileSync(new URL(file, folder), 'utf8').matchAll(/rule: '([^']+)'/g)].map(match => match[1]))
        );
        assert.deepEqual(
            listRules()
                .map(({ id }) => id)
                .filter(id => !tested.has(id)),
            []
        );
    });

    it('all cite a paragraph that has the quote in it', () => {
        const flat = (text: string): string => text.replace(/\s+/g, ' ');
        for (const { id, title, group, citations } of listRules()) {
            assert.ok(isRuleId(id) && title, id);
            assert.ok(
                ruleGroups.some(entry => entry.id === group),
                id
            );
            assert.ok(citations.length > 0, id);
            for (const { url, section, number, paragraph, quote, text } of citations) {
                assert.equal(url, `https://www.rfc-editor.org/rfc/rfc${number}.html#section-${section}`);
                assert.ok(paragraph > 0);
                assert.ok(
                    quote.split(' ; ').every(piece => flat(text).includes(flat(piece).slice(0, 20))),
                    `${id}: ${quote}`
                );
            }
        }
    });

    it('are counted right in the documentation', () => {
        const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
        const rules = listRules();
        const rfcs = new Set(rules.flatMap(({ citations }) => citations.map(({ number }) => number)));
        assert.ok(readme.includes(`There are ${rules.length} rules from ${rfcs.size} RFCs.`));
    });

    it('are described with their reference', () => {
        const { severity, citations } = describeRule('header/max-occurrences');
        assert.equal(severity, 'error');
        assert.match(formatReference(citations[0] as never), /^RFC 5322 section 3\.6, paragraph \d+$/);
        assert.equal(isRuleId('toString'), false);
    });
});

describe('lint', () => {
    it('accepts bytes, buffers and strings', async () => {
        const message = mail();
        const bytes = new Uint8Array(toBytes(message));
        for (const input of [message, bytes, bytes.buffer]) {
            assert.deepEqual((await lint(input)).findings, []);
        }
        await assert.rejects(lint(5 as never), TypeError);
        await assert.rejects(lint(message, { curTime: 'yesterday' }), TypeError);
    });

    it('reads a string as UTF-8', async () => {
        const { findings } = await lint(mail(['Subject: Tänan']));
        assert.deepEqual(
            findings.map(({ rule, length }) => [rule, length]),
            [['header/utf8-needs-smtputf8', 6]]
        );
    });

    it('handles messages without any content', async () => {
        for (const message of ['', '\r\n', '\n', ' ', ':', '\0', 'a', '--\r\n--', '\r\n\r\n']) {
            const { findings, structure } = await run(message);
            assert.ok(findings.length > 0, JSON.stringify(message));
            assert.equal(structure.type, 'text/plain');
            assert.ok(findings.every(({ offset, length, line, column }) => offset >= 0 && offset + length <= message.length && line > 0 && column > 0));
        }
    });

    it('counts lines and columns in bytes from one', async () => {
        const message = mail([utf8('Comments: õ \x01')]);
        const finding = (await run(message)).findings.find(({ rule }) => rule === 'header/obsolete-syntax');
        assert.ok(finding);
        assert.deepEqual([finding.line, finding.column], [6, 14]);
        assert.equal(textAt(message, finding), '\x01');
    });

    it('keeps the totals when it lists only some findings', async () => {
        const message = mail(Array.from({ length: 5 }, () => 'X Test: 1').map((field, index) => field.replace('X Test', `X-${index}`) + '\x01'));
        const all = await run(message);
        const { findings, totals, errors } = await run(message, { maxPerRule: 2 });
        assert.equal(findings.length, 2);
        assert.equal(totals['header/obsolete-syntax'], 5);
        assert.equal(errors, all.errors);
    });

    it('leaves optional rules off until they are turned on', async () => {
        const stamp = (address: string) =>
            mail().replace(/^/, `Received: from a.example by ${address} with ESMTP id 1;\r\n Fri, 21 Nov 1997 09:55:06 -0600\r\n`);
        const rules = async (address: string, options = {}) => (await run(stamp(address), options)).findings.map(({ rule }) => rule);
        for (const address of ['2001:db8::1', '2002:a05:6512:3d0b:0:0:0:1', '::1', 'IPv6:2001:db8::1', '::ffff:192.0.2.1']) {
            assert.deepEqual(await rules(address), [], address);
            assert.deepEqual(await rules(address, { on: ['trace/received-ipv6'] }), ['trace/received-ipv6'], address);
        }
        assert.deepEqual(await rules('2001:db8::1', { on: ['trace'], off: ['trace/received-ipv6'] }), []);
        assert.deepEqual(await rules('10:20:30'), ['trace/received-syntax']);
        await assert.rejects(run(mail(), { on: ['nothing'] }), /Unknown rule: nothing/);
    });

    it('turns off rules and groups', async () => {
        const message = mail(['Date:', 'To: nobody']);
        const rules = async (...off: string[]) => (await run(message, { off })).findings.map(({ rule }) => rule);
        assert.deepEqual(await rules(), ['header/required-fields', 'address/syntax']);
        assert.deepEqual(await rules('address'), ['header/required-fields']);
        assert.deepEqual(await rules('header/required-fields'), ['address/syntax']);
    });

    it('accepts LF files on request, but not mixed line endings', async () => {
        const message = mail().replace(/\r\n/g, '\n');
        assert.deepEqual((await run(message, { allowLf: true })).findings, []);
        assert.equal((await run(message.replace('\n', '\r\n'), { allowLf: true })).findings[0]?.rule, 'format/bare-cr-lf');
    });

    it('describes the structure', async () => {
        const inner = mail(['Subject: =?utf-8?Q?T=C3=A4nan?=']);
        const message = multipart(
            'mixed',
            part(['Content-Type: text/plain; charset=utf-8'], 'a'),
            part(['Content-Type: message/rfc822', 'Content-Disposition: attachment; filename="a.eml"'], inner)
        );
        const { structure } = await run(message);
        assert.equal(structure.type, 'multipart/mixed');
        assert.equal(structure.subject, 'Saying Hello');
        const [text, attached] = structure.children;
        assert.deepEqual([text?.number, text?.charset, message.slice(text?.bodyOffset, text?.end)], ['1', 'utf-8', 'a']);
        assert.deepEqual([attached?.number, attached?.filename, attached?.children[0]?.subject], ['2', 'a.eml', 'Tänan']);
    });

    it('stops at the limits', async () => {
        let message = crlf('Content-Type: text/plain', '', 'x');
        for (let i = 0; i < 30; i++) {
            message = `Content-Type: multipart/mixed; boundary="b${i}x"\r\n\r\n--b${i}x\r\n${message}\r\n--b${i}x--\r\n`;
        }
        assert.equal((await run(message)).truncated, false);
        assert.equal((await run(message, { maxDepth: 10 })).truncated, true);
        assert.equal((await run(message, { maxParts: 5 })).truncated, true);
    });

    it('does not slow down on hostile input', async () => {
        const n = 200000;
        const hostile = [
            mail([`To: ${'('.repeat(n)}`]),
            mail([`To: ${'"'.repeat(n + 1)}`]),
            mail([`To: ${'a,'.repeat(n)}`]),
            mail([`To: ${'<'.repeat(n)}`]),
            mail([`Subject: ${'=?'.repeat(n)}`]),
            mail([`Subject: ${'=?utf-8?Q?'.repeat(n / 10)}`]),
            mail([`Subject:${' '.repeat(n)}x`]),
            mail([`Received: ${': '.repeat(n / 2)}`]),
            mail([`References: ${'<'.repeat(n)}`]),
            mail([`Authentication-Results: a; ${'a=b '.repeat(n / 4)}`]),
            mail([`DKIM-Signature: ${'a='.repeat(n / 2)}`]),
            mail([`List-Help: ${'<a '.repeat(n / 3)}`]),
            mime(`text/plain; ${'a="'.repeat(n / 3)}`, ''),
            mime('multipart/mixed; boundary=b', '--b\r\n'.repeat(n / 5)),
            mime('text/plain; charset=utf-8', '= '.repeat(n / 2), 'Content-Transfer-Encoding: quoted-printable'),
            mail([], '\n'.repeat(n)),
            '\r'.repeat(n),
            ' '.repeat(n),
            ':\n'.repeat(n / 2),
            mail(new Array<string>(n / 4).fill('X: a'), 'a'.repeat(n * 10)),
            mail(new Array<string>(n / 4).fill('References: a')),
            mail([`To: ${'=?utf-8?Q?a?= <a@b.c>,\r\n '.repeat(n / 20)}`]),
            mail([`To: ${'=?utf-8?Q?a?='.repeat(n / 20)}`]),
            mail([`Subject: ${'=?utf-8?Q?a?=\r\n '.repeat(n / 10)}`]),
            mail([`To: ${'a '.repeat(n / 4)}@${':'.repeat(n / 4)}`]),
            `X:1\r\n--\r\n`.repeat(n / 5),
            mail([`List-Help: ${Array.from({ length: n / 10 }, (_, i) => `< a${i}>`).join(',')}`]),
            mime(`text/plain; a="${'\\"'.repeat(n / 4)}`, ''),
            mime(`text/plain${';a'.repeat(n / 2)}`, ''),
            `Date: (${'a'.repeat(n / 4)})x\r\n\r\n`,
            mail([`Authentication-Results: a; "${'\\"'.repeat(n / 4)}`]),
            mime('multipart/mixed; boundary=b', '--b\r\nContent-Type: multipart/mixed; boundary=none\r\n\r\n'.repeat(n / 40) + 'a'.repeat(n * 10)),
            mime('text/plain; format=flowed', '\n'.repeat(n), 'Content-Transfer-Encoding: base64')
        ];
        for (const [index, message] of hostile.entries()) {
            const start = performance.now();
            await run(message);
            const took = performance.now() - start;
            assert.ok(took < 2000, `message ${index} took ${Math.round(took)} ms`);
        }
    });
});

describe('repairs of earlier mistakes', () => {
    it('does not decode the text of an encoded-word twice', async () => {
        const subject = async (value: string) => (await run(mail([`Subject: ${value}`]))).structure.subject;
        assert.equal(await subject('=?utf-8?Q?=C3=83=C2=A9?='), '\u00c3\u00a9');
        assert.equal(await subject('J\xc3\xb6rg =?utf-8?Q?M=C3=BCller?='), 'J\u00f6rg M\u00fcller');
    });

    it('keeps characters whose last byte is 0xa0', async () => {
        const fields = ['Subject: voil\xc3\xa0', 'MIME-Version: 1.0', 'Content-Type: text/plain; name=citt\xc3\xa0'];
        const { structure, findings } = await run(mail(fields));
        assert.equal(structure.subject, 'voil\u00e0');
        assert.equal(structure.filename, 'citt\u00e0');
        assert.equal(findings[0]?.found, 'voil\u00e0');
    });

    it('still reports a line that is too long when the rule for encoded-words is off', async () => {
        const message = mail([`X-Test: =?utf-8?Q?a?= ${'a'.repeat(1100)}`]);
        assert.deepEqual(
            (await run(message, { off: ['encword'] })).findings.map(({ rule }) => rule),
            ['format/line-length-max']
        );
    });

    it('looks for the Content-ID of an external body in its header only', async () => {
        const inner = (text: string) => mime('message/external-body; access-type=x-test', `Content-Type: text/plain\r\n${text}`);
        assert.ok(!(await run(inner('Content-ID: <a@b.example>\r\n\r\n'))).totals['mime/external-body-id']);
        assert.ok((await run(inner('\r\nContent-ID: <a@b.example>\r\n'))).totals['mime/external-body-id']);
    });

    it('points at each of two equal addresses', async () => {
        const { findings } = await run(mail(['List-Help: < http://a.example>, < http://a.example>']));
        assert.equal(new Set(findings.filter(({ rule }) => rule === 'list/whitespace-in-url').map(({ offset }) => offset)).size, 2);
    });
});

describe('reports', () => {
    it('prints findings with their paragraph', async () => {
        const result = await run(mail(['To: nobody']));
        assert.equal(
            formatText('a.eml', result),
            [
                'a.eml',
                '  5:5  error    To: there is no address here',
                '       found:    nobody',
                '       expected: Name <user@example.com>',
                `       ${formatReference(describeRule('address/syntax').citations[0] as never)}: "${describeRule('address/syntax').citations[0]?.quote}"`,
                '       address/syntax  https://www.rfc-editor.org/rfc/rfc5322.html#section-3.4',
                '  1 error, 0 warnings'
            ].join('\n')
        );
    });

    it('never prints control characters of the message', async () => {
        const text = formatText('\x1b[2Ja.eml', await run(mail(['To: \x1b]0;title\x07', 'Subject: =?\x1b[1m?Q?a?='])));
        assert.doesNotMatch(text, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
    });

    it('colors, hides warnings and says what is missing', async () => {
        const result = await run(mail(['X-Long: ' + 'a'.repeat(90), 'To: a\x01', 'Cc: b\x01']), { maxPerRule: 1 });
        assert.match(formatText('a', result, { color: true }), /\x1b\[31merror/);
        assert.doesNotMatch(formatText('a', result, { quiet: true }), /line-length-recommended/);
        assert.match(formatText('a', result), /more of the same kinds are not listed/);
        assert.match(formatText('a', await run(mail())), /No problems found/);
    });

    it('has a versioned JSON format', async () => {
        const result = await run(mail());
        assert.deepEqual(formatJson([{ path: 'a.eml', result }]), { version: 1, files: [{ path: 'a.eml', ...result }] });
    });
});
