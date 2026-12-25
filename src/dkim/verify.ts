// Hashes and signatures, RFC 6376 section 3.7, on WebCrypto

import { decodeBase64 } from '../rules/body.js';
import type { TagList } from '../grammar/tag-list.js';
import { compactTag } from '../grammar/tag-list.js';
import type { Field } from '../reader/header.js';
import type { Entity } from '../reader/message.js';
import { binaryToBytes, bytesToBinary, type Source } from '../reader/source.js';
import { canonicalBody, canonicalHeader, withoutSignature, type Algorithm } from './canonicalize.js';
import type { Span } from '../rules/context.js';
import type { KeyRecord } from './key.js';

const HASHES: Record<string, string> = { sha1: 'SHA-1', sha256: 'SHA-256' };

export const isKnownAlgorithm = (algorithm: string): boolean => /^(?:rsa-sha1|rsa-sha256|ed25519-sha256)$/.test(algorithm);

const hashOf = (algorithm: string): string => HASHES[algorithm.split('-')[1] as string] as string;

// A bare LF comes from the way the file was stored. Signers convert it to CRLF, RFC 6376 section 5.3.
const toCrlf = (value: string): string => value.replace(/\r?\n/g, '\r\n');

/** The message the way it was signed */
export class SignedMessage {
    private readonly text: string;
    private readonly fields: Field[];
    private readonly source: Span;
    private readonly bodies = new Map<Algorithm, Uint8Array<ArrayBuffer>>();
    private readonly headers = new Map<string, string>();
    private readonly hashes = new Map<string, Promise<string>>();

    constructor(source: Source, message: Entity) {
        this.text = source.text;
        this.fields = message.header.fields;
        this.source = { start: message.bodyStart, end: message.bodyEnd };
    }

    private raw(field: Field): string {
        return toCrlf(this.text.slice(field.start, field.valueEnd));
    }

    canonicalBody(algorithm: Algorithm): Uint8Array<ArrayBuffer> {
        let body = this.bodies.get(algorithm);
        if (body === undefined) {
            body = binaryToBytes(canonicalBody(toCrlf(this.text.slice(this.source.start, this.source.end)), algorithm));
            this.bodies.set(algorithm, body);
        }
        return body;
    }

    /** A field in the form that is signed. Every signature of a message covers mostly the same fields. */
    canonicalField(field: Field, algorithm: Algorithm): string {
        const key = `${field.start} ${algorithm}`;
        let value = this.headers.get(key);
        if (value === undefined) {
            value = `${canonicalHeader(this.raw(field), algorithm)}\r\n`;
            this.headers.set(key, value);
        }
        return value;
    }

    /** Base64 hash of the body. A message often has several signatures over the same body. */
    bodyHash(algorithm: string, canonicalization: Algorithm, length?: number): Promise<string> {
        const key = `${hashOf(algorithm)} ${canonicalization} ${length}`;
        let hash = this.hashes.get(key);
        if (!hash) {
            const data = this.canonicalBody(canonicalization).subarray(0, length);
            hash = crypto.subtle.digest(hashOf(algorithm), data).then(digest => btoa(bytesToBinary(new Uint8Array(digest))));
            this.hashes.set(key, hash);
        }
        return hash;
    }

    /** The header data that a DKIM-Signature or ARC-Message-Signature covers */
    signedHeader(signature: Field, names: string[], algorithm: Algorithm): string {
        const remaining = new Map<string, Field[]>();
        for (const field of this.fields) {
            const same = remaining.get(field.key);
            if (field !== signature && same) {
                same.push(field);
            } else if (field !== signature) {
                remaining.set(field.key, [field]);
            }
        }
        // Fields with the same name are signed from the bottom up, section 5.4.2
        const signed = names.map(name => remaining.get(name.toLowerCase())?.pop()).filter(field => field !== undefined);
        return signed.map(field => this.canonicalField(field, algorithm)).join('') + this.withoutSignature(signature, algorithm);
    }

    withoutSignature(field: Field, algorithm: Algorithm): string {
        return canonicalHeader(withoutSignature(this.raw(field)), algorithm);
    }
}

export interface Canonicalization {
    header: Algorithm;
    body: Algorithm;
}

export function canonicalizationOf(tags: TagList): Canonicalization | null {
    const [header = '', body = 'simple', ...rest] = (compactTag(tags, 'c') ?? 'simple/simple').toLowerCase().split('/');
    const isKnown = (name: string): name is Algorithm => name === 'simple' || name === 'relaxed';
    return isKnown(header) && isKnown(body) && !rest.length ? { header, body } : null;
}

/** Returns null when this platform cannot check the signature */
export async function verifySignature(key: KeyRecord, algorithm: string, signature: string, data: string): Promise<boolean | null> {
    const bytes = binaryToBytes(data);
    const signatureBytes = binaryToBytes(decodeBase64(signature));
    try {
        if (key.type === 'rsa') {
            const parameters = { name: 'RSASSA-PKCS1-v1_5', hash: hashOf(algorithm) };
            const rsa = await crypto.subtle.importKey('spki', key.data, parameters, false, ['verify']);
            return await crypto.subtle.verify(parameters.name, rsa, signatureBytes, bytes);
        }
        const ed25519 = await crypto.subtle.importKey('raw', key.data, { name: 'Ed25519' }, false, ['verify']);
        // Ed25519 signs the hash, not the data itself, RFC 8463 section 3
        return await crypto.subtle.verify('Ed25519', ed25519, signatureBytes, await crypto.subtle.digest('SHA-256', bytes));
    } catch {
        return null;
    }
}
