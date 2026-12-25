// The header section as a whole

import { findEncodedWords } from '../grammar/encoded-word.js';
import type { Field } from '../reader/header.js';
import type { Entity } from '../reader/message.js';
import { decodeUtf8, displayText, trim } from '../reader/source.js';
import { excerpt, type Context, type Span } from './context.js';
import { hasUtf8Header } from './format.js';

// RFC 5322 section 3.6
const ONCE = new Set(['date', 'from', 'sender', 'reply-to', 'to', 'cc', 'bcc', 'message-id', 'in-reply-to', 'references', 'subject']);
const ORIGINAL = new Set([...ONCE, 'comments', 'keywords']);
const isPrepended = (key: string): boolean => key === 'received' || key === 'return-path' || key.startsWith('resent-');

export function checkHeader(context: Context): void {
    for (const entity of context.entities) {
        checkStrayLines(context, entity);
        entity.header.fields.forEach(field => checkField(context, field));
        if (entity.isMessage) {
            checkOccurrences(context, entity);
            checkTraceOrder(context, entity);
        }
        if (hasUtf8Header(context, entity)) {
            checkUtf8Header(context, entity);
        }
    }
    checkRequired(context, context.root);
}

function checkStrayLines(context: Context, entity: Entity): void {
    for (const line of entity.header.strayLines) {
        const text = context.slice(line);
        const isMbox = line.start === 0 && /^>?From /.test(text);
        const message = isMbox
            ? 'This line separates messages in an mbox file, it is not part of the message'
            : 'This line is neither a header field nor a continuation of one';
        context.report('header/unparsable-line', line, message, { found: excerpt(text), expected: isMbox ? undefined : 'Name: value' });
    }
}

function checkField(context: Context, field: Field): void {
    const { text } = context;
    if (/[^\x21-\x7e]/.test(field.name)) {
        const isMark = field.start === 0 && field.name.startsWith('\xef\xbb\xbf');
        const message = isMark
            ? 'The file starts with a byte order mark, which becomes part of the first field name'
            : 'The field name has a character that is not allowed';
        context.report('header/name-chars', context.nameSpan(field), message, { found: excerpt(field.name) });
    }
    const gap: Span = { start: field.nameEnd, end: field.valueStart - 1 };
    if (gap.end > gap.start) {
        context.report('header/space-before-colon', gap, `There is white space between ${excerpt(field.name)} and the colon`, {
            expected: `${excerpt(field.name)}:`
        });
    }
    const empty = field.lines.find(({ start, end }) => end > start && !trim(text.slice(start, end)));
    if (empty) {
        const message =
            empty.next === field.end
                ? `The last line of ${field.name} is only white space, an empty line was probably meant`
                : `${field.name} has a line of only white space`;
        context.report('header/whitespace-only-fold', empty, message);
    }
    checkCharacters(context, field);
}

function checkCharacters(context: Context, field: Field): void {
    const value = context.value(field);
    const control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.exec(value);
    if (control) {
        const start = field.valueStart + control.index;
        context.report('header/obsolete-syntax', { start, end: start + 1 }, `${field.name} has a control character in it`, { found: excerpt(control[0]) });
    }
    if (context.hasRawText(field) && decodeUtf8(value) === null) {
        const run = /[\x80-\xff]+/.exec(value) as RegExpExecArray;
        const start = field.valueStart + run.index;
        const message = `${field.name} has 8-bit characters that are not UTF-8, so their character set is unknown`;
        context.report('header/raw-8bit', { start, end: start + run[0].length }, message, {
            found: excerpt(trim(value)),
            expected: 'an encoded-word such as =?utf-8?Q?...?='
        });
    }
}

function checkOccurrences(context: Context, entity: Entity): void {
    const seen = new Set<string>();
    for (const field of entity.header.fields) {
        if (ONCE.has(field.key) && seen.has(field.key)) {
            context.report('header/max-occurrences', { start: field.start, end: field.valueEnd }, `${field.name} appears more than once`, {
                expected: 'at most 1'
            });
        }
        seen.add(field.key);
    }
}

function checkTraceOrder(context: Context, entity: Entity): void {
    const { fields } = entity.header;
    const first = fields.findIndex(({ key }) => ORIGINAL.has(key));
    const late = first === -1 ? undefined : fields.slice(first).find(({ key }) => isPrepended(key));
    if (late) {
        const before = (fields[first] as Field).name;
        context.report('header/trace-order', context.nameSpan(late), `${late.name} comes after ${before}, it belongs above the fields of the original message`);
    }
}

function checkUtf8Header(context: Context, entity: Entity): void {
    const raw = entity.header.fields.find(field => context.hasRawText(field)) as Field;
    context.report(
        'header/utf8-needs-smtputf8',
        context.valueSpan(raw),
        `${raw.name} has UTF-8 text, so the message can only be sent through servers with SMTPUTF8`,
        {
            found: excerpt(trim(context.value(raw))),
            expected: 'an encoded-word such as =?utf-8?Q?...?='
        }
    );
    const mixed = entity.header.fields.find(field => findEncodedWords(context.text, field.valueStart, field.valueEnd).length);
    if (mixed) {
        const message = `${mixed.name} has encoded-words, but other fields in the header are plain UTF-8`;
        context.report('header/utf8-with-encoded-word', context.valueSpan(mixed), message, { expected: 'plain UTF-8 in every field' });
    }
    for (const field of entity.header.fields) {
        const value = displayText(context.value(field));
        if (context.hasRawText(field) && value.normalize('NFC') !== value) {
            context.report('header/utf8-nfc', context.valueSpan(field), `The text of ${field.name} is not in the composed form NFC`);
        }
    }
}

function checkRequired(context: Context, message: Entity): void {
    const { fields, separated } = message.header;
    // text without any header has a rule of its own, and so has an embedded message
    if (!fields.length && (message.parent || (!separated && message.bodyEnd > message.bodyStart))) {
        return;
    }
    const missing = ['Date', 'From'].filter(name => !fields.some(({ key }) => key === name.toLowerCase()));
    if (missing.length) {
        const text = missing.length > 1 ? 'The message has no Date and no From field' : `The message has no ${missing[0]} field`;
        context.report('header/required-fields', context.headerSpan(message), text, { expected: missing.map(name => `${name}:`).join(' and ') });
    }
}
