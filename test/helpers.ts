import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lint, type Finding, type LintOptions, type RuleId } from '../src/index.js';

// RFC 5322 appendix A.1.1, the message without any problems that all others are made of
const BASE = [
    'Date: Fri, 21 Nov 1997 09:55:06 -0600',
    'From: John Doe <jdoe@machine.example>',
    'To: Mary Smith <mary@example.net>',
    'Subject: Saying Hello',
    'Message-ID: <1234@local.machine.example>'
];

const nameOf = (field: string): string => field.slice(0, field.indexOf(':')).trim().toLowerCase();

/** Joins lines with CRLF. Characters are bytes, use utf8() for text outside of ASCII. */
export const crlf = (...lines: string[]): string => lines.map(line => `${line}\r\n`).join('');

/** The base message with fields replaced or added. A field without a value, "Date:", is left out. */
export function mail(fields: string[] = [], body: string = crlf('This is a message just to say hello.')): string {
    const own = new Set(fields.map(nameOf));
    const kept = BASE.filter(field => !own.has(nameOf(field)));
    return crlf(...kept, ...fields.filter(field => !/^[^:]+:$/.test(field)), '') + body;
}

/** The base message with MIME fields */
export const mime = (type: string, body: string, ...fields: string[]): string => mail(['MIME-Version: 1.0', `Content-Type: ${type}`, ...fields], body);

/** A multipart with the boundary "b" */
export const multipart = (subtype: string, ...parts: string[]): string =>
    mime(`multipart/${subtype}; boundary=b`, `${parts.map(part => `--b\r\n${part}\r\n`).join('')}--b--\r\n`);

/** A body part: fields, an empty line and the text */
export const part = (fields: string[], ...lines: string[]): string => crlf(...fields, '') + lines.join('\r\n');

export const utf8 = (text: string): string => Buffer.from(text).toString('latin1');

export const toBytes = (message: string): Buffer => Buffer.from(message, 'latin1');

export const run = (message: string, options?: LintOptions) => lint(toBytes(message), options);

export const textAt = (message: string, { offset, length }: Finding): string => message.slice(offset, offset + length);

export interface RuleCase {
    rule: RuleId;
    /** What is different about this case, when a rule has several */
    about?: string;
    /** A message with this problem and no other */
    bad: string;
    /** What the finding points at */
    at: string;
    /** A similar message without any problem */
    good?: string;
    /** Section and paragraph the finding has to cite, such as "5322 3.6 4" */
    cites?: string;
    message?: RegExp;
    expected?: string;
    count?: number;
    /** Other rules that a message with this problem breaks by its nature */
    also?: RuleId[];
    options?: LintOptions;
}

const summary = (findings: Finding[]): string[] => findings.map(({ rule, message, found }) => `${rule}: ${message} [${found ?? ''}]`);

async function checkCase({ rule, bad, at, good, cites, message, expected, count, also = [], options }: RuleCase): Promise<void> {
    const { findings } = await run(bad, options);
    const matching = findings.filter(finding => finding.rule === rule);
    assert.equal(matching.length, 1, `one finding of ${rule}, got: ${summary(findings).join('; ')}`);
    const others = findings.filter(finding => finding.rule !== rule && !also.includes(finding.rule));
    assert.deepEqual(summary(others), [], 'no other findings');
    const [finding] = matching as [Finding];
    assert.equal(textAt(bad, finding), at);
    if (cites) {
        assert.equal(`${finding.rfc.number} ${finding.rfc.section} ${finding.rfc.paragraph}`, cites);
    }
    if (message) {
        assert.match(finding.message, message);
    }
    assert.doesNotMatch(finding.message, /\{|undefined|NaN/);
    if (expected !== undefined) {
        assert.equal(finding.expected, expected);
    }
    assert.equal(finding.count, count);
    if (good !== undefined) {
        assert.deepEqual(summary((await run(good, options)).findings), [], 'the near miss is clean');
    }
}

export function testRules(name: string, cases: RuleCase[]): void {
    describe(name, () => {
        for (const entry of cases) {
            it(`${entry.rule}${entry.about ? `, ${entry.about}` : ''}`, () => checkCase(entry));
        }
    });
}
