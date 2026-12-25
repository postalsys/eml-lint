// Transfer encodings

import { hasHighBytes, trimEnd } from '../reader/source.js';
import { IDENTITY_ENCODINGS, isMultipart, type Entity } from '../reader/message.js';
import { excerpt, type Context, type Span } from './context.js';

const MAX_LINE = 76;

export function checkEncodings(context: Context): void {
    for (const entity of context.entities) {
        checkLabel(context, entity);
        if (entity.children.length) {
            continue;
        }
        if (entity.encoding === 'quoted-printable') {
            checkQuotedPrintable(context, entity);
        } else if (entity.encoding === 'base64') {
            checkBase64(context, entity);
        }
    }
}

function checkLabel(context: Context, entity: Entity): void {
    const { encoding, encodingField } = entity;
    const isKnown = IDENTITY_ENCODINGS.has(encoding) || encoding === 'base64' || encoding === 'quoted-printable';
    if (encodingField && !isKnown && !encoding.startsWith('x-')) {
        const expected = '7bit, 8bit, binary, quoted-printable or base64';
        context.report('encoding/unknown', context.valueSpan(encodingField), `"${excerpt(encoding)}" is not a known transfer encoding`, {
            found: excerpt(encoding),
            expected
        });
    }
    const isComposite = isMultipart(entity) || entity.type === 'message/rfc822' || entity.type === 'message/partial' || entity.type === 'message/external-body';
    if (encodingField && isComposite && !IDENTITY_ENCODINGS.has(encoding)) {
        const message = `A ${entity.type} must not be encoded, only the parts inside it`;
        context.report('encoding/on-composite', context.valueSpan(encodingField), message, { found: excerpt(encoding), expected: '7bit, 8bit or binary' });
    }
    if (encoding === '7bit') {
        check7bit(context, entity);
    }
}

function check7bit(context: Context, entity: Entity): void {
    const body = context.text.slice(entity.bodyStart, entity.bodyEnd);
    // Data inside a part that is labelled correctly is the fault of the containers around it
    const isLabelledInside = entity.children.some(child => hasEightBitPart(context, child));
    // When containers are nested, the outermost one stands for all of them
    const isReportedOutside = entity.children.length > 0 && entity.parent?.encoding === '7bit';
    if (!hasHighBytes(body) || (entity.children.length > 0 && !isLabelledInside) || isReportedOutside) {
        return;
    }
    const run = /[\x80-\xff]+/.exec(body) as RegExpExecArray;
    const start = entity.bodyStart + run.index;
    const label = entity.encodingField ? 'is labelled 7bit' : 'has no Content-Transfer-Encoding, which means 7bit';
    const subject = entity.children.length ? `The ${entity.type}` : 'The part';
    const span = entity.children.length && entity.encodingField ? context.valueSpan(entity.encodingField) : { start, end: start + run[0].length };
    context.report('encoding/8bit-as-7bit', span, `${subject} ${label}, but it has 8-bit data`, { expected: 'Content-Transfer-Encoding: 8bit' });
}

const hasEightBitPart = (context: Context, entity: Entity): boolean =>
    entity.encoding === '7bit'
        ? entity.children.some(child => hasEightBitPart(context, child))
        : IDENTITY_ENCODINGS.has(entity.encoding) && hasHighBytes(context.text.slice(entity.bodyStart, entity.bodyEnd));

const bodyOf = (entity: Entity): Span => ({ start: entity.bodyStart, end: entity.bodyEnd });

function checkLineLength(context: Context, entity: Entity, rule: 'encoding/qp-line-length' | 'encoding/base64-line-length'): void {
    const long = function* (): Generator<Span> {
        for (const line of context.source.lines(entity.bodyStart, entity.bodyEnd)) {
            if (line.end - line.start > MAX_LINE) {
                yield line;
            }
        }
    };
    context.reportRepeated(rule, long(), ({ start, end }) => ({
        message: `The ${entity.encoding} line is ${end - start} characters long{more}`,
        expected: `at most ${MAX_LINE} characters`
    }));
}

// A soft line break may not have white space after it either
function* trailingSpaces(context: Context, entity: Entity): Generator<Span> {
    for (const { start, end } of context.source.lines(entity.bodyStart, entity.bodyEnd)) {
        if (/[ \t]$/.test(context.text.slice(Math.max(start, end - 1), end))) {
            yield { start: start + trimEnd(context.text.slice(start, end)).length, end };
        }
    }
}

function checkQuotedPrintable(context: Context, entity: Entity): void {
    const body = bodyOf(entity);
    checkLineLength(context, entity, 'encoding/qp-line-length');
    context.reportRepeated('encoding/qp-lowercase-hex', context.matches(body, /=(?=[0-9A-Fa-f]{2})(?:[a-f][0-9A-Fa-f]|[0-9A-F][a-f])/g), first => ({
        message: 'The escape has lowercase letters{more}',
        found: context.slice(first),
        expected: context.slice(first).toUpperCase()
    }));
    context.reportRepeated('encoding/qp-invalid-escape', context.matches(body, /=(?![0-9A-Fa-f]{2}|[ \t]*(?:\r?\n|\r(?!\n)))[^\r\n]{0,2}/g), first => ({
        message: 'The = is not followed by two hexadecimal digits{more}',
        found: excerpt(context.slice(first)),
        expected: '=3D for the character ='
    }));
    context.reportRepeated('encoding/qp-trailing-space', trailingSpaces(context, entity), () => ({
        message: 'The line ends with white space, which may get lost{more}',
        expected: '=20 at the end of the line'
    }));
    context.reportRepeated('encoding/qp-raw-octets', context.matches(body, /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\xff]+/g), first => ({
        message: 'The quoted-printable data has characters that are not encoded{more}',
        found: excerpt(context.slice(first))
    }));
}

function checkBase64(context: Context, entity: Entity): void {
    checkLineLength(context, entity, 'encoding/base64-line-length');
    let isClean = true;
    context.reportRepeated('encoding/base64-chars', context.matches(bodyOf(entity), /[^A-Za-z0-9+/= \t\r\n]+/g), first => {
        isClean = false;
        return { message: 'The base64 data has characters that do not belong in it{more}', found: excerpt(context.slice(first)) };
    });
    if (!isClean) {
        return;
    }
    const data = context.text.slice(entity.bodyStart, entity.bodyEnd);
    const padding = data.indexOf('=');
    const afterPadding = padding === -1 ? null : /[^= \t\r\n]/.exec(data.slice(padding));
    if (afterPadding) {
        const start = entity.bodyStart + padding;
        context.report('encoding/base64-chars', { start, end: start + 1 }, 'There is more data after the padding, which ends base64 data', { found: '=' });
        return;
    }
    const length = data.replace(/[ \t\r\n]+/g, '').length;
    if (length % 4) {
        const end = entity.bodyStart + trimEnd(data).length;
        context.report(
            'encoding/base64-chars',
            { start: Math.max(entity.bodyStart, end - (length % 4)), end },
            'The base64 data is cut off, its length is not a multiple of four',
            { cite: 'quantum' }
        );
    }
}
