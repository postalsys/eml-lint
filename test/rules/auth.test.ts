import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { sealMessage } from 'mailauth';
import { dkimSign } from 'mailauth/lib/dkim/sign.js';
import { lint, resolverFromCache, type Resolver } from '../../src/index.js';
import { crlf, mail, testRules, toBytes } from '../helpers.js';

const BODY = crlf('This is a message just to say hello.');
const BODY_HASH = createHash('sha256').update(BODY).digest('base64');
const SIGNED_AT = 880127706;
const curTime = SIGNED_AT * 1000;
const FIELDS = 'From:To:Subject:Date:Message-ID';

const newKey = (modulusLength: number) => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength });
    return {
        pem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
        record: `v=DKIM1; k=rsa; p=${(publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64')}`
    };
};
const KEYS = { strong: newKey(2048), medium: newKey(1024), weak: newKey(512) };

interface SignOptions {
    key?: keyof typeof KEYS;
    message?: string;
    signingDomain?: string;
    identity?: string;
    headerList?: string;
    expires?: Date;
    canonicalization?: string;
}

async function sign({
    key = 'strong',
    message = mail(),
    signingDomain = 'machine.example',
    headerList = FIELDS,
    identity,
    ...rest
}: SignOptions = {}): Promise<string> {
    const { signatures, errors } = await dkimSign(toBytes(message), {
        signTime: new Date(curTime),
        headerList,
        ...rest,
        signatureData: [{ signingDomain, selector: key, privateKey: KEYS[key].pem, ...(identity ? { identity } : {}) }]
    });
    assert.deepEqual(errors, []);
    return `${signatures}${message}`;
}

const keys = (records: Record<string, string>): Resolver =>
    resolverFromCache(Object.fromEntries(Object.entries(records).map(([name, record]) => [`${name}._domainkey.machine.example`, { TXT: [[record]] }])));

const resolver = keys({ strong: KEYS.strong.record, medium: KEYS.medium.record, weak: KEYS.weak.record });
const withRecord = (record: string) => ({ resolver: keys({ strong: record }), curTime });
const checked = { resolver, curTime };

/** A signature that is right except for its b= value, which nobody checks without a key */
const unchecked = (changes: Record<string, string | null> = {}, extra = ''): string => {
    const tags = { v: '1', a: 'rsa-sha256', c: 'simple/simple', d: 'a.example', s: 's', t: String(SIGNED_AT), h: FIELDS, bh: BODY_HASH, b: 'AAAA', ...changes };
    const list = Object.entries(tags).filter(([, value]) => value !== null);
    return `DKIM-Signature: ${list.map(([name, value]) => `${name}=${value}`).join(';\r\n ')}${extra}\r\n${mail()}`;
};

const valid = await sign();
const oneClick = (url = '<https://a.example/u>', value = 'List-Unsubscribe=One-Click'): string =>
    mail([`List-Unsubscribe: ${url}`, `List-Unsubscribe-Post: ${value}`]);
const signOneClick = (message = oneClick(), headerList = `${FIELDS}:List-Unsubscribe:List-Unsubscribe-Post`): Promise<string> => sign({ message, headerList });

testRules('list fields', [
    {
        rule: 'list/url-syntax',
        bad: mail(['List-Help: https://a.example/']),
        at: 'https://a.example/',
        good: mail(['List-Help: <https://a.example/> (help), <mailto:a@a.example>', 'List-Post: NO (closed)'])
    },
    { rule: 'list/whitespace-in-url', bad: mail(['List-Help: <https://a.example/ help>']), at: '<https://a.example/ help>' },
    {
        rule: 'list/field-duplicate',
        bad: mail(['List-Help: <https://a.example/>', 'List-Help: <mailto:a@a.example>']),
        at: 'List-Help: <mailto:a@a.example>',
        good: mail(['List-Help: <https://a.example/>, <mailto:a@a.example>', 'List-Post: <mailto:a@a.example>'])
    },
    {
        rule: 'list/id-length',
        bad: mail([`List-Id:\r\n <${`${'a'.repeat(50)}.\r\n `.repeat(5).replace(/\s/g, '')}example.com>`]),
        at: `<${`${'a'.repeat(50)}.`.repeat(5)}example.com>`,
        also: ['format/line-length-recommended']
    },
    {
        rule: 'list/id-duplicate',
        bad: mail(['List-Id: <a.example.com>', 'List-Id: <b.example.com>']),
        at: 'List-Id: <b.example.com>',
        good: mail(['List-Id: <a.example.com>'])
    },
    {
        rule: 'list/one-click-https',
        bad: await signOneClick(oneClick('<mailto:a@a.example>')),
        at: '<mailto:a@a.example>',
        options: checked,
        good: await signOneClick()
    },
    { rule: 'list/one-click-value', bad: await signOneClick(oneClick(undefined, 'One-Click')), at: 'One-Click', options: checked },
    { rule: 'list/one-click-signed', bad: oneClick(), at: 'List-Unsubscribe-Post', cites: '8058 4 1' },
    { rule: 'list/one-click-signed', about: 'not in h=', bad: await sign({ message: oneClick() }), at: 'DKIM-Signature', options: checked }
]);

const broken = valid.replace('Subject: Saying Hello', 'Subject: Saying Goodbye');
const SIGNATURE = (/ b=([^;]+?)\r\n(?=[^ ])/.exec(valid) as RegExpExecArray)[0].trim();

testRules('DKIM', [
    { rule: 'dkim/tag-syntax', bad: unchecked({}, '; s=other'), at: 's=other', cites: '6376 3.2 8' },
    { rule: 'dkim/tag-syntax', about: 'malformed', bad: unchecked({}, '; nothing'), at: 'nothing', message: /not a tag/, good: unchecked({}, ';') },
    { rule: 'dkim/version', bad: unchecked({ v: '2' }), at: 'v=2' },
    { rule: 'dkim/required-tags', bad: unchecked({ s: null }), at: 'DKIM-Signature', message: /no s= tag/, good: unchecked() },
    { rule: 'dkim/from-not-signed', bad: unchecked({ h: 'To:Subject' }), at: 'h=To:Subject', good: unchecked({ h: 'from : To' }) },
    { rule: 'dkim/sha1', bad: unchecked({ a: 'rsa-sha1', bh: createHash('sha1').update(BODY).digest('base64') }), at: 'a=rsa-sha1' },
    { rule: 'dkim/identity-domain', bad: unchecked({ i: '@b.example' }), at: 'i=@b.example', good: unchecked({ i: 'x@mail.a.example' }) },
    {
        rule: 'dkim/identity-domain',
        about: 'strict key',
        bad: await sign({ identity: 'a@sub.machine.example' }),
        at: 'i=a@sub.machine.example',
        options: withRecord(`${KEYS.strong.record}; t=s`),
        good: await sign({ identity: 'a@machine.example' })
    },
    { rule: 'dkim/expiration', bad: unchecked({ x: String(SIGNED_AT) }), at: `x=${SIGNED_AT}`, options: { curTime } },
    {
        rule: 'dkim/expired',
        bad: unchecked({ x: String(SIGNED_AT + 60) }),
        at: `x=${SIGNED_AT + 60}`,
        message: /1997-11-21 15:56:06 UTC/,
        options: { curTime: curTime + 61000 }
    },
    { rule: 'dkim/future', bad: unchecked(), at: `t=${SIGNED_AT}`, options: { curTime: curTime - 301000 } },
    { rule: 'dkim/body-length', bad: unchecked({ l: String(BODY.length + 1) }), at: `l=${BODY.length + 1}`, good: unchecked({ l: String(BODY.length) }) },
    { rule: 'dkim/body-hash', bad: unchecked().replace('hello', 'bye'), at: `bh=${BODY_HASH}`, message: /a\.example/, good: `${unchecked()}\r\n\r\n` },
    { rule: 'dkim/signature', bad: broken, at: SIGNATURE, options: checked, good: valid },
    { rule: 'dkim/key-missing', bad: valid, at: 's=strong', options: { resolver: keys({}), curTime }, message: /strong\._domainkey\.machine\.example/ },
    { rule: 'dkim/key-syntax', bad: valid, at: 's=strong', options: withRecord('v=DKIM2; p=AAAA') },
    { rule: 'dkim/key-syntax', about: 'hash', bad: valid, at: 's=strong', options: withRecord(`${KEYS.strong.record}; h=sha1`), message: /sha256/ },
    { rule: 'dkim/key-syntax', about: 'type', bad: valid, at: 's=strong', options: withRecord('k=ed25519; p=11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=') },
    { rule: 'dkim/key-revoked', bad: valid, at: 's=strong', options: withRecord('v=DKIM1; p=') },
    { rule: 'dkim/key-size', bad: await signWeak(), at: 's=weak', message: /512 bits/, options: checked },
    { rule: 'dkim/key-size-recommended', bad: await sign({ key: 'medium' }), at: 's=medium', message: /1024 bits/, options: checked },
    {
        rule: 'dkim/key-unavailable',
        bad: valid,
        at: 's=strong',
        options: { resolver: () => Promise.reject(Object.assign(new Error('x'), { code: 'ETIMEOUT' })), curTime },
        message: /ETIMEOUT/
    }
]);

// mailauth signs with a short key too, it only warns about it
function signWeak(): Promise<string> {
    return sign({ key: 'weak' });
}

async function seal(message: string, authResults = 'mx.example; spf=pass', cv: 'none' | 'pass' | 'fail' = 'none'): Promise<string> {
    const headers = await sealMessage(toBytes(message), {
        signingDomain: 'machine.example',
        selector: 'strong',
        privateKey: KEYS.strong.pem,
        authResults,
        cv,
        signTime: new Date(curTime)
    });
    return `${String(headers)}${message}`;
}

const sealed = await seal(mail());
const twice = await sealAgain(sealed);

// The second set as a relay would add it, i=2 and cv=pass
async function sealAgain(message: string): Promise<string> {
    const { arc } = await (
        await import('mailauth')
    ).authenticate(toBytes(message), {
        resolver: resolver as never,
        trustReceived: false,
        ip: '192.0.2.1',
        sender: 'a@machine.example',
        helo: 'a.example',
        mta: 'mx.example'
    });
    const headers = await sealMessage(toBytes(message), {
        signingDomain: 'machine.example',
        selector: 'strong',
        privateKey: KEYS.strong.pem,
        authResults: 'mx.example; spf=pass',
        cv: 'pass',
        i: 2,
        arc,
        signTime: new Date(curTime)
    } as Parameters<typeof sealMessage>[1]);
    return `${String(headers)}${message}`;
}

const field = (message: string, name: string): string => (new RegExp(`^${name}:.*\\r\\n(?:[ \\t].*\\r\\n)*`, 'im').exec(message) as RegExpExecArray)[0];
const without = (message: string, name: string): string => message.replace(field(message, name), '');
const bTag = (name: string): string => (/(?<=[;\s])b=[^;]*/.exec(field(sealed, name)) as RegExpExecArray)[0].trim();

testRules('ARC', [
    { rule: 'arc/set-complete', bad: without(sealed, 'ARC-Seal'), at: 'ARC-Message-Signature', message: /no ARC-Seal/, options: checked, good: sealed },
    {
        rule: 'arc/set-complete',
        about: 'twice',
        bad: `${field(sealed, 'ARC-Authentication-Results')}${sealed}`,
        at: 'ARC-Authentication-Results',
        message: /more than one/,
        options: checked
    },
    { rule: 'arc/seal-h-tag', bad: sealed.replace(/ARC-Seal: /i, 'ARC-Seal: h=From; '), at: 'h=From', options: checked },
    { rule: 'arc/chain-value', bad: sealed.replace('cv=none', 'cv=pass'), at: 'cv=pass', expected: 'cv=none', options: checked },
    { rule: 'arc/chain-value', about: 'failed', bad: sealed.replace('cv=none', 'cv=fail'), at: 'cv=fail', message: /already broken/, options: checked },
    {
        rule: 'arc/chain-value',
        about: 'later set',
        bad: twice.replace('cv=pass', 'cv=none'),
        at: 'cv=none',
        expected: 'cv=pass',
        options: checked,
        good: twice
    },
    {
        rule: 'arc/instance-gap',
        bad: sealed.replace(/i=1;/g, 'i=2;').replace('cv=none', 'cv=pass'),
        at: 'ARC-Seal',
        message: /set 1 is missing/,
        options: checked
    },
    { rule: 'arc/max-sets', bad: Array.from({ length: 51 }, (_, i) => `ARC-Seal: i=${51 - i}; cv=none\r\n`).join('') + mail(), at: 'ARC-Seal' },
    { rule: 'arc/message-signature', bad: sealed.replace('Saying Hello', 'Saying Goodbye'), at: bTag('ARC-Message-Signature'), options: checked },
    { rule: 'arc/seal', bad: sealed.replace('spf=pass', 'spf=fail'), at: bTag('ARC-Seal'), options: checked }
]);

const results = (value: string): string => `Authentication-Results: ${value}\r\n${mail()}`;

testRules('Authentication-Results', [
    {
        rule: 'auth/results-syntax',
        bad: results('spf=pass'),
        at: 'spf=pass',
        message: /name of the server/,
        good: results('a.example 1; spf=pass (ok) smtp.mailfrom=a@a.example;\r\n dkim=pass reason="good key" header.b=ab/c=')
    },
    { rule: 'auth/results-syntax', about: 'no results', bad: results('a.example'), at: 'a.example', good: results('a.example; none') },
    { rule: 'auth/results-syntax', about: 'invalid result', bad: results('a.example; spf pass'), at: 'spf pass' },
    { rule: 'auth/results-syntax', about: 'last semicolon', bad: results('a.example; spf=pass;'), at: 'a.example; spf=pass;', message: /last semicolon/ }
]);

describe('signature results', () => {
    it('verifies the example of RFC 8463 with both of its keys', async () => {
        const message = readFileSync(new URL('../fixtures/rfc8463.eml', import.meta.url));
        const domain = '_domainkey.football.example.com';
        const cache = {
            [`brisbane.${domain}`]: { TXT: [['v=DKIM1; k=ed25519; p=11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=']] },
            [`test.${domain}`]: {
                TXT: [
                    [
                        'v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDkHlOQoBTzWR',
                        'iGs5V6NpP3idY6Wk08a5qhdR6wy5bdOKb2jLQiY/J16JYi0Qvx/byYzCNb3W91y3FutAC',
                        'DfzwQ/BC/e/8uBsCR+yz1Lxj+PL6lHvqMKrM3rG4hstT5QjvHO9PzoxZyVYLzBfO2EeC3',
                        'Ip3G+2kryOTIKT+l/K4w3QIDAQAB'
                    ]
                ]
            }
        };
        const { signatures, findings } = await lint(message, { resolver: resolverFromCache(cache) });
        assert.deepEqual(
            signatures.map(({ algorithm, status, bodyHash }) => ({ algorithm, status, bodyHash })),
            [
                { algorithm: 'ed25519-sha256', status: 'pass', bodyHash: 'match' },
                { algorithm: 'rsa-sha256', status: 'pass', bodyHash: 'match' }
            ]
        );
        assert.deepEqual(
            findings.map(({ rule }) => rule),
            ['dkim/key-size-recommended']
        );
    });

    for (const canonicalization of ['simple/simple', 'simple/relaxed', 'relaxed/simple', 'relaxed/relaxed']) {
        it(`verifies ${canonicalization}, and with LF line endings`, async () => {
            const message = await sign({ canonicalization, message: mail(['X-Folded: a  b\r\n\tc '], crlf('a  b ', '', ' c\t', '', '')) });
            for (const text of [message, message.replace(/\r\n/g, '\n')]) {
                const { signatures } = await lint(toBytes(text), checked);
                assert.equal(signatures[0]?.status, 'pass');
            }
        });
    }

    it('says why a signature was not checked', async () => {
        const { signatures, findings } = await lint(toBytes(valid));
        assert.deepEqual(findings, []);
        assert.equal(signatures[0]?.status, 'unchecked');
        assert.equal(signatures[0]?.bodyHash, 'match');
        assert.match(signatures[0]?.reason ?? '', /no key/);
        const unknown = await lint(toBytes(unchecked({ a: 'rsa-md5' })));
        assert.match(unknown.signatures[0]?.reason ?? '', /rsa-md5 is not known/);
    });

    it('verifies every set of an ARC chain', async () => {
        const { signatures } = await lint(toBytes(twice), checked);
        assert.deepEqual(
            signatures.map(({ kind, instance, status }) => `${kind} ${instance} ${status}`),
            ['arc-seal 1 pass', 'arc-seal 2 pass', 'arc-message-signature 2 pass']
        );
    });

    it('asks for each key once and survives any answer', async () => {
        const message = toBytes(`${valid.slice(0, valid.indexOf('Date:'))}${valid}`);
        let queries = 0;
        for (const answer of [null, 'text', [null], [[]], [['p=']], 5, { a: 1 }]) {
            queries = 0;
            const { signatures } = await lint(message, {
                resolver: async () => {
                    queries++;
                    return answer;
                },
                curTime
            });
            assert.equal(signatures.length, 2);
            assert.notEqual(signatures[0]?.status, 'pass');
            assert.equal(queries, 1);
        }
        const { signatures } = await lint(message, {
            resolver: () => {
                throw new Error('broken');
            }
        });
        assert.equal(signatures[0]?.status, 'unchecked');
    });
});

describe('names of keys', () => {
    // Every answer is a key that fits, so only the name decides
    const trustAll = async (value: string, tag: 'd' | 's') => {
        const asked: string[] = [];
        const message = valid.replace(tag === 'd' ? 'd=machine.example' : 's=strong', `${tag}=${value}`);
        assert.notEqual(message, valid);
        const { signatures, findings } = await lint(toBytes(message), {
            curTime,
            resolver: async name => {
                asked.push(name);
                return [[KEYS.strong.record]];
            }
        });
        return { asked, signature: signatures[0], rules: findings.map(({ rule }) => rule) };
    };

    for (const end of [
        '/\xc3\xa9',
        '?\xc3\xa9',
        '#\xc3\xa9',
        '\\\xc3\xa9',
        ':1\xc3\xa9',
        '%00\xc3\xa9',
        '\0',
        '\0\xc3\xa9',
        '/',
        '.',
        '..a',
        ' /\xc3\xa9',
        '\xe3\x80\x82/a'
    ]) {
        it(`does not look up a selector that ends with ${JSON.stringify(end)}`, async () => {
            const { asked, signature, rules } = await trustAll(`x._domainkey.other.example${end}`, 's');
            assert.deepEqual(asked, []);
            assert.equal(signature?.status, 'fail');
            assert.ok(rules.includes('dkim/tag-syntax'));
        });
    }

    for (const domain of [
        'a@other.example',
        'other.example/\xc3\xa9',
        'other.example\0.machine.example',
        'example',
        '.example',
        `${'a'.repeat(64)}.example`,
        `${'a.'.repeat(130)}example`
    ]) {
        it(`does not look up the domain ${JSON.stringify(domain.slice(0, 40))}`, async () => {
            const { asked, signature } = await trustAll(domain, 'd');
            assert.deepEqual(asked, []);
            assert.equal(signature?.status, 'fail');
        });
    }

    it('takes names whose last byte is 0xa0', async () => {
        const { asked } = await trustAll('a.\xe3\x82\xb3\xe3\x83\xa0', 'd');
        assert.deepEqual(asked, ['strong._domainkey.a.xn--tckwe']);
    });

    it('converts internationalized names label by label', async () => {
        const { asked, signature } = await trustAll('b\xc3\xbccher.example', 'd');
        assert.deepEqual(asked, ['strong._domainkey.xn--bcher-kva.example']);
        assert.equal(signature?.keyName, asked[0]);
    });
});

describe('results of signatures', () => {
    it('say when a valid signature has expired', async () => {
        const message = toBytes(await sign({ expires: new Date(curTime + 60000) }));
        const [before] = (await lint(message, checked)).signatures;
        const [after] = (await lint(message, { resolver, curTime: curTime + 120000 })).signatures;
        assert.deepEqual([before?.status, before?.expired], ['pass', undefined]);
        assert.deepEqual([after?.status, after?.expired], ['pass', true]);
    });

    it('stay unchecked without a finding when the resolver does not know the name', async () => {
        const { signatures, findings } = await lint(toBytes(valid), { curTime, resolver: async () => undefined });
        assert.equal(signatures[0]?.status, 'unchecked');
        assert.equal(signatures[0]?.reason, 'There is no key to check the signature with');
        assert.deepEqual(findings, []);
    });
});
