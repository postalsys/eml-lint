// The engine. It runs in any JavaScript environment that has WebCrypto and TextDecoder.

import { displayValue } from './grammar/encoded-word.js';
import { DEFAULT_LIMITS, filenameOf, findField, readMessage, type Entity } from './reader/message.js';
import { bytesToBinary, displayText, Source } from './reader/source.js';
import { checkAddresses } from './rules/address.js';
import { checkAuthentication } from './rules/auth.js';
import { charsetOf } from './rules/body.js';
import { checkText } from './rules/charset.js';
import { Context } from './rules/context.js';
import { checkDates } from './rules/dates.js';
import { checkEncodings } from './rules/encoding.js';
import { checkEncodedWords } from './rules/encword.js';
import { checkFormat } from './rules/format.js';
import { checkHeader } from './rules/header.js';
import { checkIdentifiers } from './rules/ident.js';
import { checkLists } from './rules/list.js';
import { checkMime } from './rules/mime.js';
import { checkMultipart } from './rules/multipart.js';
import { checkReports } from './rules/report.js';
import { checkSecure } from './rules/secure.js';
import type { LintOptions, LintResult, MessagePart } from './types.js';

// Encoded-words come before the line lengths, which leave out the lines they reported
const CHECKS = [
    checkEncodedWords,
    checkFormat,
    checkHeader,
    checkDates,
    checkAddresses,
    checkIdentifiers,
    checkMime,
    checkMultipart,
    checkEncodings,
    checkText,
    checkLists,
    checkSecure,
    checkReports
];

function toBinary(input: Uint8Array | ArrayBuffer | string): string {
    if (typeof input === 'string') {
        return bytesToBinary(new TextEncoder().encode(input));
    }
    if (input instanceof ArrayBuffer || input instanceof Uint8Array) {
        return bytesToBinary(input instanceof ArrayBuffer ? new Uint8Array(input) : input);
    }
    throw new TypeError('The message must be a Uint8Array, an ArrayBuffer or a string');
}

function readTime(value: LintOptions['curTime']): Date {
    const time = value === undefined ? new Date() : new Date(value);
    if (Number.isNaN(time.getTime())) {
        throw new TypeError('curTime is not a valid time');
    }
    return time;
}

function describePart(entity: Entity, text: string): MessagePart {
    const subject = entity.isMessage ? findField(entity, 'subject') : undefined;
    return {
        number: entity.number,
        isMessage: entity.isMessage,
        type: displayText(entity.type),
        charset: charsetOf(entity),
        encoding: displayText(entity.encoding),
        filename: filenameOf(entity, text),
        subject: subject && displayValue(text.slice(subject.valueStart, subject.valueEnd)),
        offset: entity.start,
        bodyOffset: entity.bodyStart,
        end: entity.bodyEnd,
        children: entity.children.map(child => describePart(child, text))
    };
}

/**
 * Checks a message against the RFCs. Whatever the message has in it, the promise is only rejected for
 * invalid options.
 */
export async function lint(input: Uint8Array | ArrayBuffer | string, options: LintOptions = {}): Promise<LintResult> {
    if (options.dns && !options.resolver) {
        throw new TypeError('DNS lookups need a resolver in this environment');
    }
    const now = readTime(options.curTime);
    const source = new Source(toBinary(input));
    const tree = readMessage(source, { maxDepth: options.maxDepth ?? DEFAULT_LIMITS.maxDepth, maxParts: options.maxParts ?? DEFAULT_LIMITS.maxParts });
    const context = new Context(source, tree, options);

    CHECKS.forEach(check => check(context));
    const signatures = await checkAuthentication(context, options.resolver, now);

    const { findings, totals } = context;
    findings.sort((a, b) => a.offset - b.offset || b.length - a.length);
    return {
        errors: context.countOf('error'),
        warnings: context.countOf('warning'),
        notes: context.countOf('note'),
        findings,
        totals,
        structure: describePart(tree.root, source.text),
        signatures: signatures.results,
        truncated: tree.truncated || signatures.truncated
    };
}
