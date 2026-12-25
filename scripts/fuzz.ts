// Damages messages at random and checks that the linter still gives a sensible answer.
//
//   npm run fuzz                      10 seconds, with the messages of the tests
//   npm run fuzz -- --seconds 60 --seed 7 [file.eml...]

import { readdirSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { lint, resolverFromCache } from '../src/index.js';

const { values, positionals } = parseArgs({
    options: { seconds: { type: 'string', default: '10' }, seed: { type: 'string', default: String(Date.now() % 1e6) } },
    allowPositionals: true
});
const fixtures = new URL('../test/fixtures/', import.meta.url);
const files = positionals.length ? positionals : [new URL('../web/sample.eml', import.meta.url), ...readdirSync(fixtures).map(name => new URL(name, fixtures))];
const seeds = files.map(file => readFileSync(file).toString('latin1'));

// mulberry32, so that a seed always gives the same messages
let state = Number(values.seed);
function random(limit: number): number {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % limit;
}

const PIECES = [
    '\r\n',
    '\n',
    '\r',
    '\0',
    ' ',
    '\t',
    '"',
    '\\',
    '(',
    ')',
    '<',
    '>',
    ',',
    ';',
    ':',
    '@',
    '=',
    '=?',
    '?=',
    '=?utf-8?Q?',
    '--',
    '[',
    ']',
    '*0*=',
    "''",
    '%',
    '\xff',
    '\xc3'
];
const MIME = [
    'Content-Type: multipart/mixed; boundary=a\r\n',
    '\r\n--a\r\n',
    '\r\n--a--\r\n',
    'Content-Type: message/rfc822\r\n\r\n',
    'Content-Transfer-Encoding: base64\r\n',
    'ARC-Seal: i=1; cv=none; ',
    'DKIM-Signature: v=1; '
];
const pieces = [...PIECES, ...MIME];

function mutate(text: string): string {
    const from = random(text.length + 1);
    const to = Math.min(text.length, from + random(random(4) ? 8 : 400));
    switch (random(4)) {
        case 0:
            return text.slice(0, from) + text.slice(to);
        case 1:
            return text.slice(0, to) + text.slice(from);
        case 2:
            return text.slice(0, from) + (pieces[random(pieces.length)] as string).repeat(1 + random(3)) + text.slice(from);
        default:
            return text.slice(0, from) + String.fromCharCode(random(256)) + text.slice(from + 1);
    }
}

async function check(message: string): Promise<string | null> {
    const start = performance.now();
    const { findings, errors, warnings, notes, totals } = await lint(Buffer.from(message, 'latin1'), { resolver: resolverFromCache({}), curTime: 0 });
    if (performance.now() - start > 1000) {
        return 'it took longer than a second';
    }
    const outside = findings.find(({ offset, length }) => offset < 0 || length < 0 || offset + length > message.length);
    if (outside) {
        return `${outside.rule} points outside of the file`;
    }
    if (findings.some(({ message: text, line, column }) => /undefined|NaN|\{more\}/.test(text) || !(line > 0) || !(column > 0))) {
        return 'a finding has a broken message or position';
    }
    return Object.values(totals).reduce((sum, count) => sum + count, 0) === errors + warnings + notes ? null : 'the totals do not add up';
}

const end = Date.now() + Number(values.seconds) * 1000;
let runs = 0;
while (Date.now() < end) {
    let message = seeds[random(seeds.length)] as string;
    for (let i = random(12); i >= 0; i--) {
        message = mutate(message);
    }
    const problem = await check(message).catch((error: Error) => error.stack ?? String(error));
    if (problem) {
        console.error(`${problem}\nseed ${values.seed}, run ${runs}, the message:\n${JSON.stringify(message)}`);
        process.exit(1);
    }
    runs++;
}
console.log(`${runs} messages, seed ${values.seed}`);
