// The checks that DKIM-Signature, ARC-Message-Signature and ARC-Seal have in common

import { compactTag, parseTagList, type TagList } from '../grammar/tag-list.js';
import type { Field } from '../reader/header.js';
import type { Entity } from '../reader/message.js';
import { displayText } from '../reader/source.js';
import type { RuleId } from '../rfc/citations.js';
import { excerpt, type Context, type Details, type Span } from '../rules/context.js';
import type { Resolver, SignatureResult } from '../types.js';
import { fetchKey, type KeyProblem, type KeyRecord, type KeyResult } from './key.js';
import { toDnsName } from './name.js';
import { canonicalizationOf, isKnownAlgorithm, SignedMessage, verifySignature } from './verify.js';

// Clocks differ, RFC 6376 section 3.5 lets receivers add a fudge factor
const CLOCK_DRIFT = 300;

const KEY_PROBLEMS: Record<KeyProblem, { rule: 'dkim/key-missing' | 'dkim/key-unavailable' | 'dkim/key-revoked' | 'dkim/key-syntax'; cite?: 'hash' | 'type' }> =
    {
        missing: { rule: 'dkim/key-missing' },
        unavailable: { rule: 'dkim/key-unavailable' },
        revoked: { rule: 'dkim/key-revoked' },
        syntax: { rule: 'dkim/key-syntax' },
        hash: { rule: 'dkim/key-syntax', cite: 'hash' },
        type: { rule: 'dkim/key-syntax', cite: 'type' }
    };

/** One signature field while it is checked */
export interface Signature {
    field: Field;
    tags: TagList;
    result: SignatureResult;
    /** Everything needed to verify it is there and makes sense */
    isUsable: boolean;
}

export class SignatureChecker {
    readonly context: Context;
    readonly message: SignedMessage;
    readonly results: SignatureResult[] = [];
    private readonly resolver: Resolver | undefined;
    /** Seconds since 1970 */
    private readonly now: number;
    private readonly answers = new Map<string, Promise<unknown>>();

    constructor(context: Context, root: Entity, resolver: Resolver | undefined, now: Date) {
        this.context = context;
        this.message = new SignedMessage(context.source, root);
        this.now = Math.floor(now.getTime() / 1000);
        this.resolver =
            resolver &&
            ((name, type) => {
                let answer = this.answers.get(name);
                if (!answer) {
                    // a resolver that throws instead of rejecting is treated the same
                    answer = Promise.resolve().then(() => resolver(name, type));
                    this.answers.set(name, answer);
                }
                return answer;
            });
    }

    /** Reports a problem that makes the signature fail */
    fail<R extends RuleId>(signature: Signature, rule: R, span: Span, message: string, details?: Details<R>): void {
        this.context.report(rule, span, message, details);
        signature.result.status = 'fail';
        signature.result.reason ??= message;
    }

    tagSpan({ tags, field }: Signature, name: string): Span {
        return tags.tags.get(name) ?? this.context.nameSpan(field);
    }

    open(field: Field, kind: SignatureResult['kind'], required: readonly string[]): Signature {
        const tags = parseTagList(this.context.text, field.valueStart, field.valueEnd);
        const domain = displayText(compactTag(tags, 'd') ?? '');
        const selector = displayText(compactTag(tags, 's') ?? '');
        const result: SignatureResult = {
            kind,
            domain,
            selector,
            algorithm: (compactTag(tags, 'a') ?? '').toLowerCase(),
            keyName: '',
            status: 'unchecked',
            offset: field.start
        };
        this.results.push(result);
        const signature: Signature = { field, tags, result, isUsable: false };
        const [duplicate] = tags.duplicates;
        const [malformed] = tags.malformed;
        if (duplicate) {
            this.fail(signature, 'dkim/tag-syntax', duplicate, `${field.name} has more than one ${duplicate.name}= tag`);
        }
        if (malformed) {
            const found = excerpt(this.context.slice(malformed));
            this.fail(signature, 'dkim/tag-syntax', malformed, `${field.name} has something that is not a tag`, {
                cite: 'syntax',
                found,
                expected: 'name=value'
            });
        }
        const missing = required.filter(name => !compactTag(tags, name));
        for (const name of missing) {
            this.fail(signature, 'dkim/required-tags', this.context.nameSpan(field), `${field.name} has no ${name}= tag`, {
                cite: name as 'v',
                expected: `${name}=`
            });
        }
        signature.isUsable = !duplicate && !malformed && !missing.length && this.readKeyName(signature);
        this.checkAlgorithm(signature);
        this.checkTimes(signature);
        return signature;
    }

    // The name decides whose key is trusted, so nothing but plain DNS names gets into it. A selector with a
    // NUL or a slash could end the name early, in front of the domain that the signature claims.
    private readKeyName(signature: Signature): boolean {
        const { result } = signature;
        const domain = toDnsName(result.domain);
        const selector = toDnsName(result.selector);
        if (domain?.includes('.') && selector) {
            result.keyName = `${selector}._domainkey.${domain}`;
            return true;
        }
        const [name, value, cite] = selector ? (['d', result.domain, 'domain'] as const) : (['s', result.selector, 'selector'] as const);
        this.fail(signature, 'dkim/tag-syntax', this.tagSpan(signature, name), `The ${name}= tag is not a domain name`, { cite, found: excerpt(value) });
        return false;
    }

    private checkAlgorithm(signature: Signature): void {
        const { algorithm } = signature.result;
        if (algorithm === 'rsa-sha1') {
            const span = this.tagSpan(signature, 'a');
            this.fail(signature, 'dkim/sha1', span, 'The signature uses SHA-1, which is no longer accepted', { found: algorithm, expected: 'rsa-sha256' });
        } else if (algorithm && !isKnownAlgorithm(algorithm)) {
            signature.isUsable = false;
            signature.result.reason ??= `The algorithm ${excerpt(algorithm)} is not known`;
        }
    }

    private checkTimes(signature: Signature): void {
        const { context } = this;
        const signed = Number(compactTag(signature.tags, 't') ?? NaN);
        const expires = Number(compactTag(signature.tags, 'x') ?? NaN);
        if (expires <= signed) {
            this.fail(signature, 'dkim/expiration', this.tagSpan(signature, 'x'), 'The signature expires before it was made', {
                found: `t=${signed}; x=${expires}`
            });
        } else if (expires < this.now) {
            signature.result.expired = true;
            context.report('dkim/expired', this.tagSpan(signature, 'x'), `The signature expired on ${formatTime(expires)}`, { found: `x=${expires}` });
        }
        if (signed > this.now + CLOCK_DRIFT) {
            context.report('dkim/future', this.tagSpan(signature, 't'), `The signature is dated ${formatTime(signed)}, which is in the future`, {
                found: `t=${signed}`
            });
        }
    }

    /** Compares the body with the bh= tag. Needs no key. */
    async checkBody(signature: Signature, rule: 'dkim/body-hash' | 'arc/message-signature'): Promise<void> {
        const { tags, result } = signature;
        const canonicalization = canonicalizationOf(tags);
        const expected = compactTag(tags, 'bh');
        if (!canonicalization) {
            signature.isUsable = false;
            result.reason ??= 'The canonicalization is not known';
        }
        if (!canonicalization || !expected || !isKnownAlgorithm(result.algorithm)) {
            return;
        }
        const limit = compactTag(tags, 'l');
        const size = this.message.canonicalBody(canonicalization.body).length;
        if (limit !== undefined && !(Number(limit) <= size)) {
            const message = `The l= tag says ${excerpt(limit)} octets, but the body has ${size}`;
            this.fail(signature, 'dkim/body-length', this.tagSpan(signature, 'l'), message, { found: excerpt(limit), expected: `at most ${size}` });
            return;
        }
        const actual = await this.message.bodyHash(result.algorithm, canonicalization.body, limit === undefined ? undefined : Number(limit));
        result.bodyHash = actual === expected ? 'match' : 'mismatch';
        if (actual !== expected) {
            const message = `The body was changed after ${excerpt(result.domain) || 'the sender'} signed it, its hash does not match`;
            this.fail(signature, rule, this.tagSpan(signature, 'bh'), message, { found: excerpt(expected), expected: actual });
        }
    }

    /** Fetches the key and verifies the signature over the data. Does nothing without a resolver. */
    async checkSignature(signature: Signature, rule: 'dkim/signature' | 'arc/message-signature' | 'arc/seal', data: () => string): Promise<void> {
        const { tags, result } = signature;
        if (!signature.isUsable) {
            return;
        }
        const answer = this.resolver ? await fetchKey(this.resolver, result.keyName, result.algorithm) : null;
        if (!answer) {
            result.reason ??= 'There is no key to check the signature with';
            return;
        }
        const key = this.acceptKey(signature, answer);
        if (!key) {
            return;
        }
        const isValid = await verifySignature(key, result.algorithm, compactTag(tags, 'b') as string, data());
        if (isValid === null) {
            result.reason ??= `This platform cannot check ${result.algorithm} signatures`;
        } else if (!isValid) {
            this.fail(signature, rule, this.tagSpan(signature, 'b'), `The signature of ${excerpt(result.domain)} does not match the header fields it covers`);
        } else if (result.status === 'unchecked') {
            result.status = 'pass';
        }
    }

    private acceptKey(signature: Signature, answer: KeyResult): KeyRecord | null {
        const { result } = signature;
        const span = this.tagSpan(signature, 's');
        const found = excerpt(result.keyName);
        if ('problem' in answer) {
            const { rule, cite } = KEY_PROBLEMS[answer.problem];
            const message = `${answer.reason} (${found})`;
            if (answer.problem === 'unavailable') {
                this.context.report(rule, span, message);
                result.reason ??= message;
            } else {
                this.fail(signature, rule as 'dkim/key-syntax', span, message, { cite: cite ?? 'default' });
            }
            return null;
        }
        const { key } = answer;
        if (key.type === 'rsa' && key.bits < 1024) {
            this.fail(signature, 'dkim/key-size', span, `The key at ${found} has only ${key.bits} bits`, { expected: 'at least 1024 bits' });
        } else if (key.type === 'rsa' && key.bits < 2048) {
            this.context.report('dkim/key-size-recommended', span, `The key at ${found} has ${key.bits} bits`, { expected: 'at least 2048 bits' });
        }
        const identity = result.kind === 'dkim' ? displayText(compactTag(signature.tags, 'i') ?? '') : '';
        if (key.isStrict && identity && !identity.toLowerCase().endsWith(`@${result.domain.toLowerCase()}`)) {
            const expected = `@${excerpt(result.domain)}`;
            const details = { cite: 'strict', found: excerpt(identity), expected } as const;
            this.fail(signature, 'dkim/identity-domain', this.tagSpan(signature, 'i'), 'The key does not allow a subdomain in the i= tag', details);
        }
        return key;
    }
}

function formatTime(seconds: number): string {
    const date = new Date(seconds * 1000);
    return Number.isNaN(date.getTime()) ? String(seconds) : `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}
