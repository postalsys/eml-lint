// Key records, RFC 6376 section 3.6

import { compactTag, parseTagList } from '../grammar/tag-list.js';
import { binaryToBytes } from '../reader/source.js';
import type { Resolver } from '../types.js';

export type KeyProblem = 'missing' | 'unavailable' | 'syntax' | 'revoked' | 'hash' | 'type';

export interface KeyRecord {
    type: 'rsa' | 'ed25519';
    /** Key data in the format that WebCrypto imports */
    data: Uint8Array<ArrayBuffer>;
    format: 'spki' | 'raw';
    /** Length of an RSA modulus */
    bits: number;
    /** The i= domain must be the d= domain itself */
    isStrict: boolean;
}

export type KeyResult = { key: KeyRecord } | { problem: KeyProblem; reason: string };

const fail = (problem: KeyProblem, reason: string): KeyResult => ({ problem, reason });

/** Returns null when the resolver does not know whether there is a key */
export async function fetchKey(resolver: Resolver, name: string, algorithm: string): Promise<KeyResult | null> {
    let answer: unknown;
    try {
        answer = await resolver(name, 'TXT');
    } catch (error) {
        const code = String((error as { code?: unknown } | null)?.code ?? '');
        return code === 'ENOTFOUND' || code === 'ENODATA'
            ? fail('missing', 'There is no key record')
            : fail('unavailable', `The DNS query failed${code ? ` with ${code}` : ''}`);
    }
    if (answer === undefined) {
        return null;
    }
    // like dns.resolveTxt: records, each of them a list of strings to join
    const records = (Array.isArray(answer) ? answer : []).map(record => (Array.isArray(record) ? record.join('') : String(record)));
    if (!records.length) {
        return fail('missing', 'There is no key record');
    }
    const results = records.map(record => parseKeyRecord(record, algorithm));
    return results.find(result => 'key' in result) ?? (results[0] as KeyResult);
}

export function parseKeyRecord(record: string, algorithm: string): KeyResult {
    const list = parseTagList(record, 0, record.length);
    if (list.malformed.length || list.duplicates.length) {
        return fail('syntax', 'The key record is not a valid tag list');
    }
    const version = list.tags.get('v');
    if (version && (version.value !== 'DKIM1' || list.tags.keys().next().value !== 'v')) {
        return fail('syntax', 'The key record does not start with v=DKIM1');
    }
    const data = compactTag(list, 'p');
    if (data === undefined) {
        return fail('syntax', 'The key record has no p= tag');
    }
    if (!data) {
        return fail('revoked', 'The p= tag of the key record is empty');
    }
    const [keyType, hash] = algorithm.split('-') as [string, string];
    const hashes = compactTag(list, 'h');
    if (hashes !== undefined && !hashes.toLowerCase().split(':').includes(hash)) {
        return fail('hash', `The key record does not allow the hash algorithm ${hash}`);
    }
    const type = compactTag(list, 'k') ?? 'rsa';
    if (type.toLowerCase() !== keyType) {
        return fail('type', `The key is of the type ${type}, the signature uses ${keyType}`);
    }
    const services = compactTag(list, 's');
    if (services !== undefined && !/(?:^|:)(?:\*|email)(?::|$)/i.test(services)) {
        return fail('syntax', 'The key record is not for email');
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4) {
        return fail('syntax', 'The p= tag of the key record is not valid base64');
    }
    const bytes = binaryToBytes(atob(data));
    const isStrict = (compactTag(list, 't') ?? '').split(':').includes('s');
    if (keyType === 'ed25519') {
        return bytes.length === 32
            ? { key: { type: 'ed25519', data: bytes, format: 'raw', bits: 256, isStrict } }
            : fail('syntax', 'An Ed25519 key has 32 bytes');
    }
    const rsa = readRsaKey(bytes);
    return rsa ? { key: { type: 'rsa', ...rsa, format: 'spki', isStrict } } : fail('syntax', 'The p= tag does not hold an RSA key');
}

interface DerElement {
    tag: number;
    start: number;
    end: number;
}

function readElement(bytes: Uint8Array, offset: number): DerElement | null {
    const tag = bytes[offset];
    let length = bytes[offset + 1];
    if (tag === undefined || length === undefined) {
        return null;
    }
    let start = offset + 2;
    if (length & 0x80) {
        const size = length & 0x7f;
        length = 0;
        for (let i = 0; i < size; i++) {
            length = length * 256 + (bytes[start++] ?? NaN);
        }
    }
    // also false when the length is not a number
    return start + length <= bytes.length ? { tag, start, end: start + length } : null;
}

const SEQUENCE = 0x30;
const INTEGER = 0x02;
const BIT_STRING = 0x03;
// AlgorithmIdentifier of rsaEncryption
const RSA_ALGORITHM = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];

function encodeElement(tag: number, content: number[]): number[] {
    const { length } = content;
    const size = length < 0x80 ? [length] : length < 0x100 ? [0x81, length] : [0x82, length >> 8, length & 0xff];
    return [tag, ...size, ...content];
}

// Records hold either a SubjectPublicKeyInfo or, by the letter of RFC 6376, a bare RSAPublicKey
function readRsaKey(bytes: Uint8Array<ArrayBuffer>): { data: Uint8Array<ArrayBuffer>; bits: number } | null {
    const outer = readElement(bytes, 0);
    const first = outer?.tag === SEQUENCE ? readElement(bytes, outer.start) : null;
    if (!outer || !first) {
        return null;
    }
    if (first.tag === INTEGER) {
        const data = new Uint8Array(encodeElement(SEQUENCE, [...RSA_ALGORITHM, ...encodeElement(BIT_STRING, [0, ...bytes.subarray(0, outer.end)])]));
        return { data, bits: modulusBits(bytes, first) };
    }
    const wrapped = first.tag === SEQUENCE ? readElement(bytes, first.end) : null;
    const inner = wrapped?.tag === BIT_STRING ? readElement(bytes, wrapped.start + 1) : null;
    const modulus = inner?.tag === SEQUENCE ? readElement(bytes, inner.start) : null;
    return modulus?.tag === INTEGER ? { data: bytes, bits: modulusBits(bytes, modulus) } : null;
}

function modulusBits(bytes: Uint8Array, { start, end }: DerElement): number {
    let first = start;
    while (first < end && bytes[first] === 0) {
        first++;
    }
    return first === end ? 0 : (end - first - 1) * 8 + (32 - Math.clz32(bytes[first] as number));
}
