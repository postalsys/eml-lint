// Signatures and authentication fields

import { SignatureChecker, type Signature } from '../dkim/checker.js';
import { canonicalizationOf } from '../dkim/verify.js';
import { splitSegments } from '../grammar/parameters.js';
import { compactTag } from '../grammar/tag-list.js';
import { blankComments } from '../grammar/tokens.js';
import type { Field } from '../reader/header.js';
import { findFields, type Entity } from '../reader/message.js';
import { trimSpan, trim } from '../reader/source.js';
import type { Resolver, SignatureResult } from '../types.js';
import { excerpt, type Context } from './context.js';

const MAX_ARC_SETS = 50;
// Every signature costs a hash of the body and a DNS query
const MAX_SIGNATURES = 50;

export async function checkAuthentication(
    context: Context,
    resolver: Resolver | undefined,
    now: Date
): Promise<{ results: SignatureResult[]; truncated: boolean }> {
    const { root } = context;
    const checker = new SignatureChecker(context, root, resolver, now);
    for (const field of root.header.fields) {
        if (field.key === 'authentication-results') {
            checkResults(context, field, field.valueStart);
        } else if (field.key === 'arc-authentication-results') {
            const separator = context.value(field).indexOf(';');
            checkResults(context, field, separator === -1 ? field.valueEnd : field.valueStart + separator + 1);
        }
    }
    const signatures = findFields(root, 'dkim-signature');
    for (const field of signatures.slice(0, MAX_SIGNATURES)) {
        await checkDkim(checker, field);
    }
    await checkArc(checker, root);
    return { results: checker.results, truncated: signatures.length > MAX_SIGNATURES };
}

const signedNames = (signature: Signature): string[] => (compactTag(signature.tags, 'h') ?? '').split(':');

const signedHeader = (checker: SignatureChecker, signature: Signature): string =>
    checker.message.signedHeader(signature.field, signedNames(signature), canonicalizationOf(signature.tags)?.header ?? 'simple');

async function checkDkim(checker: SignatureChecker, field: Field): Promise<void> {
    const signature = checker.open(field, 'dkim', ['v', 'a', 'b', 'bh', 'd', 'h', 's']);
    const version = compactTag(signature.tags, 'v');
    if (version && version !== '1') {
        checker.fail(signature, 'dkim/version', checker.tagSpan(signature, 'v'), 'The DKIM version is not 1', { found: excerpt(version), expected: '1' });
        signature.isUsable = false;
    }
    if (compactTag(signature.tags, 'h') && !signedNames(signature).some(name => name.toLowerCase() === 'from')) {
        checker.fail(signature, 'dkim/from-not-signed', checker.tagSpan(signature, 'h'), 'The signature does not cover the From field', {
            expected: 'h=From:...'
        });
    }
    checkIdentity(checker, signature);
    await checker.checkBody(signature, 'dkim/body-hash');
    await checker.checkSignature(signature, 'dkim/signature', () => signedHeader(checker, signature));
}

function checkIdentity(checker: SignatureChecker, signature: Signature): void {
    const identity = compactTag(signature.tags, 'i')?.toLowerCase();
    const domain = compactTag(signature.tags, 'd')?.toLowerCase();
    if (!identity || !domain) {
        return;
    }
    const identityDomain = identity.slice(identity.lastIndexOf('@') + 1);
    if (!identity.includes('@') || (identityDomain !== domain && !identityDomain.endsWith(`.${domain}`))) {
        const message = `The i= tag is not in the domain ${excerpt(domain)}`;
        checker.fail(signature, 'dkim/identity-domain', checker.tagSpan(signature, 'i'), message, {
            found: excerpt(identity),
            expected: `@${excerpt(domain)}`
        });
    }
}

interface ArcSet {
    instance: number;
    results: Field[];
    message: Field[];
    seal: Field[];
}

const ARC_FIELDS = [
    { slot: 'results', name: 'ARC-Authentication-Results' },
    { slot: 'message', name: 'ARC-Message-Signature' },
    { slot: 'seal', name: 'ARC-Seal' }
] as const;

const firstField = (set: ArcSet): Field => (set.seal[0] ?? set.message[0] ?? set.results[0]) as Field;

function readArcSets(context: Context, root: Entity): { sets: ArcSet[]; isComplete: boolean } {
    const sets = new Map<number, ArcSet>();
    let isComplete = true;
    for (const { slot, name } of ARC_FIELDS) {
        for (const field of findFields(root, name.toLowerCase())) {
            const value = blankComments(context.text, field.valueStart, field.valueEnd);
            const instance = Number(/(?:^|;)[ \t\r\n]*i[ \t\r\n]*=[ \t\r\n]*(\d{1,9})[ \t\r\n]*(?:;|$)/.exec(value)?.[1] ?? 0);
            if (!instance) {
                context.report('arc/set-complete', context.nameSpan(field), `${field.name} has no instance number`, { expected: 'i=1' });
                isComplete = false;
                continue;
            }
            const set = sets.get(instance) ?? { instance, results: [], message: [], seal: [] };
            set[slot].push(field);
            sets.set(instance, set);
        }
    }
    return { sets: [...sets.values()].sort((a, b) => a.instance - b.instance), isComplete };
}

// RFC 8617 section 5.2
async function checkArc(checker: SignatureChecker, root: Entity): Promise<void> {
    const { context } = checker;
    const { sets, isComplete } = readArcSets(context, root);
    const newest = sets[sets.length - 1];
    if (!newest) {
        return;
    }
    if (sets.length > MAX_ARC_SETS) {
        context.report('arc/max-sets', context.nameSpan(firstField(newest)), `The message has ${sets.length} ARC sets`, {
            expected: `at most ${MAX_ARC_SETS}`
        });
        return;
    }
    const isWhole = checkArcStructure(context, sets) && isComplete;
    const seals = sets.flatMap(({ seal, instance }) => seal.map(field => openArc(checker, field, 'arc-seal', instance)));
    const isValidChain = checkChainValues(checker, seals);
    const [field] = newest.message;
    const signature = field && openArc(checker, field, 'arc-message-signature', newest.instance);
    if (signature) {
        await checker.checkBody(signature, 'arc/message-signature');
    }
    if (!isWhole || !isValidChain || !signature) {
        for (const { result } of signature ? [...seals, signature] : seals) {
            result.reason ??= 'The ARC chain is not valid, so its signatures were not checked';
        }
        return;
    }
    await checker.checkSignature(signature, 'arc/message-signature', () => signedHeader(checker, signature));
    for (const seal of seals.reverse()) {
        await checker.checkSignature(seal, 'arc/seal', () => sealedHeader(checker, sets, seal));
    }
}

function openArc(checker: SignatureChecker, field: Field, kind: 'arc-seal' | 'arc-message-signature', instance: number): Signature {
    const signature = checker.open(field, kind, kind === 'arc-seal' ? ['a', 'b', 'd', 's'] : ['a', 'b', 'bh', 'd', 'h', 's']);
    signature.result.instance = instance;
    return signature;
}

function checkArcStructure(context: Context, sets: ArcSet[]): boolean {
    let isValid = true;
    for (const set of sets) {
        for (const { slot, name } of ARC_FIELDS) {
            const { length } = set[slot];
            if (length !== 1) {
                const field = set[slot][1] ?? firstField(set);
                context.report('arc/set-complete', context.nameSpan(field), `ARC set ${set.instance} has ${length ? 'more than one' : 'no'} ${name}`, {
                    expected: `one ${name}`
                });
                isValid = false;
            }
        }
    }
    const gap = sets.findIndex(({ instance }, index) => instance !== index + 1);
    if (gap !== -1) {
        const set = sets[gap] as ArcSet;
        const details = { found: `i=${set.instance}`, expected: `i=${gap + 1}` };
        context.report('arc/instance-gap', context.nameSpan(firstField(set)), `ARC set ${gap + 1} is missing`, details);
        isValid = false;
    }
    return isValid;
}

function checkChainValues(checker: SignatureChecker, seals: Signature[]): boolean {
    let isValid = true;
    for (const seal of seals) {
        if (seal.tags.tags.has('h')) {
            checker.fail(seal, 'arc/seal-h-tag', checker.tagSpan(seal, 'h'), 'ARC-Seal must not have an h= tag');
            isValid = false;
        }
        isValid = checkChainValue(checker, seal) && isValid;
    }
    return isValid;
}

function checkChainValue(checker: SignatureChecker, seal: Signature): boolean {
    const { instance, domain } = seal.result;
    const value = (compactTag(seal.tags, 'cv') ?? '').toLowerCase();
    const expected = instance === 1 ? 'none' : 'pass';
    if (value === expected) {
        return true;
    }
    const span = checker.tagSpan(seal, 'cv');
    if (value === 'fail') {
        checker.fail(seal, 'arc/chain-value', span, `${excerpt(domain) || 'A relay'} found that the ARC chain was already broken`, {
            cite: 'fail',
            found: 'cv=fail'
        });
        return false;
    }
    const found = value && `cv=${excerpt(value)}`;
    const details = { cite: instance === 1 ? 'default' : 'later', found, expected: `cv=${expected}` } as const;
    checker.fail(seal, 'arc/chain-value', span, `ARC-Seal ${instance} has ${found || 'no cv= tag'}`, details);
    return false;
}

// RFC 8617 section 5.1.1
function sealedHeader(checker: SignatureChecker, sets: ArcSet[], seal: Signature): string {
    const covered = sets.slice(0, seal.result.instance);
    const fields = covered.flatMap(({ results, message, seal: seals }) => [...results, ...message, ...seals]).slice(0, -1);
    return fields.map(field => checker.message.canonicalField(field, 'relaxed')).join('') + checker.message.withoutSignature(seal.field, 'relaxed');
}

const QUOTED = '"(?:[^"\\\\]|\\\\[\\s\\S])*"';
const VALUE = `(?:${QUOTED}|[^ \\t\\r\\n;"=()<>@,\\\\[\\]?]+)`;
const KEYWORD = '[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?';
const SERVICE = new RegExp(`^[ \\t\\r\\n]*${VALUE}(?:[ \\t\\r\\n]+\\d+)?[ \\t\\r\\n]*$`);
const RESULT = new RegExp(`^[ \\t\\r\\n]*${KEYWORD}(?:[ \\t\\r\\n]*/[ \\t\\r\\n]*\\d+)?[ \\t\\r\\n]*=[ \\t\\r\\n]*${KEYWORD}(?=[ \\t\\r\\n]|$)`);
const REASON = new RegExp(`^[ \\t\\r\\n]+reason[ \\t\\r\\n]*=[ \\t\\r\\n]*${VALUE}(?=[ \\t\\r\\n]|$)`);
// Values such as header.b=abc/def= are not tokens, but they are written without quotes everywhere
const PROPERTY = new RegExp(
    `^[ \\t\\r\\n]+${KEYWORD}[ \\t\\r\\n]*\\.[ \\t\\r\\n]*${KEYWORD}[ \\t\\r\\n]*=[ \\t\\r\\n]*(?:${QUOTED}[^ \\t\\r\\n;]*|[^ \\t\\r\\n;"]+)(?=[ \\t\\r\\n]|$)`
);

// RFC 8601 section 2.2, with comments replaced by spaces
function checkResults(context: Context, field: Field, start: number): void {
    const value = blankComments(context.text, start, field.valueEnd);
    const [service, ...results] = splitSegments(value).map(({ start: index, end }): Segment => ({ index, text: value.slice(index, end) }));
    const fail = ({ index, text }: Segment, message: string): void => {
        const span = trim(text) ? trimSpan(context.text, start + index, start + index + text.length) : context.valueSpan(field);
        const expected = `${field.key.startsWith('arc-') ? 'i=1; ' : ''}example.com; spf=pass`;
        context.report('auth/results-syntax', span, `${field.name}: ${message}`, { found: excerpt(trim(text)), expected });
    };
    if (!service || !SERVICE.test(service.text)) {
        fail(service ?? { index: 0, text: '' }, 'the name of the server that did the checks is missing');
        return;
    }
    if (!results.length) {
        fail(service, 'there are no results');
        return;
    }
    const isNone = results.length === 1 && trim(results[0]?.text ?? '').toLowerCase() === 'none';
    const wrong = isNone ? undefined : results.find(({ text }) => !isResult(text));
    if (wrong) {
        fail(wrong, trim(wrong.text) ? 'this is not a valid result' : 'there is no result after the last semicolon');
    }
}

function isResult(text: string): boolean {
    let rest = text.replace(RESULT, '');
    if (rest === text) {
        return false;
    }
    rest = rest.replace(REASON, '');
    while (trim(rest)) {
        const next = rest.replace(PROPERTY, '');
        if (next === rest) {
            return false;
        }
        rest = next;
    }
    return true;
}

interface Segment {
    index: number;
    text: string;
}
