import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';
import { parseKeyRecord } from '../src/dkim/key.js';

const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
const der = (type: 'spki' | 'pkcs1'): string => (publicKey.export({ type, format: 'der' }) as Buffer).toString('base64');
const base64 = (...bytes: number[]): string => Buffer.from(bytes).toString('base64');

const problem = (record: string, algorithm = 'rsa-sha256'): string => {
    const result = parseKeyRecord(record, algorithm);
    return 'problem' in result ? `${result.problem}: ${result.reason}` : 'none';
};

describe('key records', () => {
    it('hold an RSA key in either of two formats', () => {
        const [wrapped, bare] = [parseKeyRecord(`p=${der('spki')}`, 'rsa-sha256'), parseKeyRecord(`p=${der('pkcs1')}`, 'rsa-sha256')];
        assert.ok('key' in wrapped && 'key' in bare);
        assert.equal(wrapped.key.bits, 1024);
        // the bare key is wrapped the same way, so that WebCrypto can import it
        assert.deepEqual(bare.key, wrapped.key);
    });

    it('can have white space and unknown tags', () => {
        assert.equal(problem(`v=DKIM1; n=a note; t=y:s; h=sha1:sha256; s=email; p=${der('spki').replace(/(.{40})/g, '$1 ')};`), 'none');
    });

    it('are refused with a reason', () => {
        const key = der('spki');
        const cases: [string, RegExp, string?][] = [
            ['', /^syntax: .* tag/],
            ['v=DKIM1', /^syntax: .* p= tag/],
            ['text', /^syntax: .* tag list/],
            ['p=AAAA; p=AAAA', /^syntax: .* tag list/],
            [`p=${key}; v=DKIM1`, /^syntax: .* v=DKIM1/],
            [`p=${key}; s=tlsrpt`, /^syntax: .* not for email/],
            ['p=A', /^syntax: .* base64/],
            ['p=!!!!', /^syntax: .* base64/],
            ['p=AAAA', /^syntax: .* RSA key/],
            [`p=${base64(0x30)}`, /^syntax: .* RSA key/],
            [`p=${base64(0x30, 0x84, 0xff)}`, /^syntax: .* RSA key/],
            [`p=${base64(0x30, 0x03, 0x30, 0x01, 0x00)}`, /^syntax: .* RSA key/],
            [`p=${base64(0x30, 0x06, 0x30, 0x00, 0x03, 0x02, 0x00, 0x30)}`, /^syntax: .* RSA key/],
            ['k=ed25519; p=AAAA', /^syntax: .* 32 bytes/, 'ed25519-sha256']
        ];
        for (const [record, expected, algorithm] of cases) {
            assert.match(problem(record, algorithm), expected, record);
        }
    });
});
