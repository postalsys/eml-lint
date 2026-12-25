// Text and character sets

import { plainParameter } from '../grammar/parameters.js';
import { isAsciiName, isRegistered, isValidText } from '../data/decoder.js';
import { findField, type Entity } from '../reader/message.js';
import { binaryToBytes, hasHighBytes, trim } from '../reader/source.js';
import { charsetOf, decodeBody, encodedOffset } from './body.js';
import { excerpt, type Context, type Span } from './context.js';

// Subtypes whose own definition says what a missing charset means
const OWN_DEFAULT = new Set(['text/calendar', 'text/csv', 'text/javascript', 'text/vcard', 'text/xml']);

export function checkText(context: Context): void {
    for (const entity of context.entities) {
        if (entity.type.startsWith('text/') && !entity.children.length) {
            checkEntity(context, entity);
        } else {
            checkCharsetName(context, entity);
        }
    }
}

function checkCharsetName(context: Context, entity: Entity): boolean {
    const parameter = plainParameter(entity.contentType, 'charset');
    const charset = charsetOf(entity);
    if (!parameter || !charset || isRegistered(charset)) {
        return true;
    }
    context.report('charset/unregistered', parameter, `"${excerpt(charset)}" is not a registered character set`, { found: excerpt(charset) });
    return false;
}

function checkEntity(context: Context, entity: Entity): void {
    const text = decodeBody(context.text, entity);
    if (!checkCharsetName(context, entity) || text === null) {
        return;
    }
    const charset = charsetOf(entity);
    const firstHigh = text.search(/[\x80-\xff]/);
    if (!charset) {
        if (firstHigh !== -1 && !OWN_DEFAULT.has(entity.type)) {
            const field = findField(entity, 'content-type');
            const span = field ? context.valueSpan(field) : at(context, entity, firstHigh);
            context.report('charset/undeclared', span, 'The text has non-ASCII characters, but no character set is declared', { expected: 'charset=utf-8' });
        }
    } else {
        checkBytes(context, entity, text, charset, firstHigh);
    }
    checkLineBreaks(context, entity, text);
    checkFlowed(context, entity, text);
}

const at = (context: Context, entity: Entity, index: number, length = 1): Span => {
    const start = encodedOffset(context.text, entity, index);
    return { start, end: entity.encoding === 'quoted-printable' && context.text[start] === '=' ? start + 3 : start + length };
};

function checkBytes(context: Context, entity: Entity, text: string, charset: string, firstHigh: number): void {
    if (isValidText(binaryToBytes(text), charset) === false) {
        const index = charset === 'utf-8' ? firstInvalidUtf8(text) : isAsciiName(charset) ? firstHigh : 0;
        const message = isAsciiName(charset) ? 'The text is declared as US-ASCII, but it has other characters' : `The text is not valid ${excerpt(charset)}`;
        context.report('charset/invalid-bytes', at(context, entity, Math.max(0, index)), message, { expected: excerpt(charset) });
        return;
    }
    // By the letter this applies to UTF-8 too, but UTF-8 is what every mail program sends today
    if (firstHigh === -1 && /^(?:iso-8859-|windows-125|koi8-)/.test(charset) && trim(text)) {
        const parameter = plainParameter(entity.contentType, 'charset') as Span;
        context.report('charset/overlabelled', parameter, `The text is plain ASCII, but it is declared as ${excerpt(charset)}`, {
            found: excerpt(charset),
            expected: 'us-ascii'
        });
    }
}

const UTF8_SEQUENCE =
    /[\xc2-\xdf][\x80-\xbf]|\xe0[\xa0-\xbf][\x80-\xbf]|[\xe1-\xec\xee\xef][\x80-\xbf]{2}|\xed[\x80-\x9f][\x80-\xbf]|\xf0[\x90-\xbf][\x80-\xbf]{2}|[\xf1-\xf3][\x80-\xbf]{3}|\xf4[\x80-\x8f][\x80-\xbf]{2}/y;

function firstInvalidUtf8(text: string): number {
    for (const run of text.matchAll(/[\x80-\xff]+/g)) {
        const end = run.index + run[0].length;
        for (let i = run.index; i < end; i = UTF8_SEQUENCE.lastIndex) {
            UTF8_SEQUENCE.lastIndex = i;
            if (!UTF8_SEQUENCE.test(text)) {
                return i;
            }
        }
    }
    return -1;
}

// In 7bit and 8bit bodies a bare CR or LF is a problem of the message, not of the text
function checkLineBreaks(context: Context, entity: Entity, text: string): void {
    if (/^utf-(?:16|32)/.test(charsetOf(entity) ?? '')) {
        return;
    }
    const message = 'The encoded text has a line break that is not CRLF{more}';
    if (entity.encoding === 'base64') {
        const breaks = decodedMatches(text, /\r(?!\n)|(?<!\r)\n/g);
        context.reportRepeated('charset/text-line-breaks', breaks, ({ start }) => ({ message, span: at(context, entity, start), expected: 'CRLF' }));
    } else if (entity.encoding === 'quoted-printable') {
        // only the encoded ones, the others are line endings of the message
        const breaks = context.matches({ start: entity.bodyStart, end: entity.bodyEnd }, /=0D(?!(?:=\r?\n)?=0A)|(?<!=0D(?:=\r?\n)?)=0A/gi);
        context.reportRepeated('charset/text-line-breaks', breaks, () => ({ message, expected: 'CRLF' }));
    }
}

// Places in the decoded text. Only the first one is looked up in the encoded data, which takes time.
function* decodedMatches(text: string, pattern: RegExp): Generator<Span> {
    for (const { index } of text.matchAll(pattern)) {
        yield { start: index, end: index + 1 };
    }
}

interface FlowedLine {
    index: number;
    text: string;
    depth: number;
    isFlowed: boolean;
}

function checkFlowed(context: Context, entity: Entity, text: string): void {
    const parameters = entity.contentType;
    const isFlowed = entity.type === 'text/plain' && plainParameter(parameters, 'format')?.value.toLowerCase() === 'flowed';
    const delSp = plainParameter(parameters, 'delsp');
    if (!isFlowed) {
        if (delSp) {
            context.report('flowed/delsp-context', delSp, 'DelSp has no meaning without format=flowed', { found: excerpt(context.slice(delSp)) });
        }
        return;
    }
    if (hasHighBytes(text) && /^utf-(?:16|32)/.test(charsetOf(entity) ?? '')) {
        return;
    }
    const unstuffed = function* (): Generator<Span> {
        for (const { index, text: line } of readFlowedLines(text)) {
            if (line.startsWith('From ')) {
                yield { start: index, end: index + 5 };
            }
        }
    };
    context.reportRepeated('flowed/space-stuffing', unstuffed(), ({ start }) => ({
        message: 'The line starts with "From " and has no space in front of it{more}',
        span: at(context, entity, start, 5),
        expected: '" From "'
    }));
    context.reportRepeated('flowed/quote-depth', findCrossings(text), ({ start }) => ({
        message: 'The line ends with a space, so it continues on the next line, which has another quote depth{more}',
        span: at(context, entity, start)
    }));
}

// The spaces that join lines of different quote depths
function* findCrossings(text: string): Generator<Span> {
    let previous: FlowedLine | undefined;
    for (const line of readFlowedLines(text)) {
        if (previous?.isFlowed && previous.depth !== line.depth) {
            const end = previous.index + previous.text.length;
            yield { start: end - 1, end };
        }
        previous = line;
    }
}

function* readFlowedLines(text: string): Generator<FlowedLine> {
    // what follows the last line break is only a line when it is not empty
    for (let index = 0, next = 0; index < text.length; index = next) {
        const lineBreak = text.indexOf('\n', index);
        next = lineBreak === -1 ? text.length : lineBreak + 1;
        const line = text.slice(index, lineBreak === -1 ? next : lineBreak).replace(/\r$/, '');
        const depth = (/^>*/.exec(line) as RegExpExecArray)[0].length;
        const content = line.slice(depth).replace(/^ /, '');
        yield { index, text: line, depth, isFlowed: content.endsWith(' ') && content !== '-- ' };
    }
}
