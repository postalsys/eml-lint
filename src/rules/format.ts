// Bytes and lines

import { IDENTITY_ENCODINGS, isMultipart, type Entity } from '../reader/message.js';
import { decodeUtf8, displayText, type Line } from '../reader/source.js';
import { isStateful } from '../data/decoder.js';
import { charsetOf } from './body.js';
import { plural, type Context, type Span } from './context.js';

const MAX_LINE = 998;
const RECOMMENDED_LINE = 78;

export function checkFormat(context: Context): void {
    checkLineEndings(context);
    for (const entity of context.entities) {
        checkHeaderLines(context, entity);
        checkSeparator(context, entity);
        if (entity.delimiters.length) {
            const { start } = entity.delimiters[0] as Span;
            const { next } = entity.delimiters[entity.delimiters.length - 1] as Line;
            checkControlCharacters(context, [
                { start: entity.bodyStart, end: start },
                ...(entity.children.length ? [{ start: next, end: entity.bodyEnd }] : [])
            ]);
        } else if (!entity.children.length) {
            checkBodyLines(context, entity);
            if (entity.type.startsWith('text/') && IDENTITY_ENCODINGS.has(entity.encoding) && entity.encoding !== 'binary') {
                checkControlCharacters(context, [{ start: entity.bodyStart, end: entity.bodyEnd }], charsetOf(entity));
            }
        }
    }
}

function checkLineEndings(context: Context): void {
    const { source, root } = context;
    if (source.usesLf) {
        if (!context.allowLf) {
            const { end, next } = source.line(0);
            const message = `The file uses LF line endings instead of CRLF on ${plural(source.endings.lf, 'line')}`;
            context.report('format/bare-cr-lf', { start: end, end: next }, message, { found: 'LF', expected: 'CRLF' });
        }
        return;
    }
    if (!source.endings.lf && !source.endings.cr) {
        return;
    }
    const { end } = root.header;
    for (const area of [
        { start: 0, end },
        { start: end, end: context.text.length }
    ]) {
        context.reportRepeated('format/bare-cr-lf', context.matches(area, /\r(?!\n)|(?<!\r)\n/g), ({ start }) => ({
            message: `There is a ${context.text[start] === '\r' ? 'CR without LF' : 'LF without CR'} here{more}`,
            cite: area.start === 0 ? 'header' : 'default',
            expected: 'CRLF'
        }));
    }
}

const characters = (context: Context, line: Span): number => displayText(context.slice(line)).length;

function checkHeaderLines(context: Context, entity: Entity): void {
    // Servers on the way add many long lines, so all fields together give one finding
    const wide: (Line & { name: string })[] = [];
    for (const { lines, name } of entity.header.fields) {
        const long = lines.filter(({ start, end }) => end - start > RECOMMENDED_LINE && !context.longLines.has(start));
        if (!reportTooLong(context, long, `${name} has a line of`)) {
            wide.push(...long.filter(line => characters(context, line) > RECOMMENDED_LINE).map(line => ({ ...line, name })));
        }
    }
    reportWide(context, wide, `${wide[0]?.name} has a line of`, ', it should be folded');
}

function reportTooLong(context: Context, long: Line[], subject: string): boolean {
    const tooLong = long.filter(({ start, end }) => end - start > MAX_LINE);
    context.reportRepeated('format/line-length-max', tooLong, ({ start, end }) => ({
        message: `${subject} ${end - start} octets{more}`,
        expected: `at most ${MAX_LINE} octets`
    }));
    return tooLong.length > 0;
}

function reportWide(context: Context, wide: Line[], subject: string, hint = ''): void {
    context.reportRepeated('format/line-length-recommended', wide, first => ({
        message: `${subject} ${characters(context, first)} characters{more}${hint}`,
        expected: `at most ${RECOMMENDED_LINE} characters`
    }));
}

// Lines of base64 and quoted-printable data have limits of their own
function checkBodyLines(context: Context, entity: Entity): void {
    if (entity.encoding === 'binary' || entity.encoding === 'base64' || entity.encoding === 'quoted-printable') {
        return;
    }
    const long: Line[] = [];
    for (const line of context.source.lines(entity.bodyStart, entity.bodyEnd)) {
        if (line.end - line.start > RECOMMENDED_LINE) {
            long.push(line);
        }
    }
    const subject = 'The body has a line of';
    if (!reportTooLong(context, long, subject)) {
        const wide = long.filter(line => characters(context, line) > RECOMMENDED_LINE);
        reportWide(context, wide, subject);
    }
}

function checkSeparator(context: Context, entity: Entity): void {
    const hasFields = entity.header.fields.length > 0;
    const isPart = entity.parent !== null && isMultipart(entity.parent);
    // an embedded message without any field has a rule of its own
    if (entity.header.separated || entity.bodyEnd === entity.bodyStart || (!hasFields && entity.parent && !isPart)) {
        return;
    }
    const missing = isPart ? 'This part does not start with header fields or an empty line' : 'The header is missing, and so is the empty line that ends it';
    context.report('format/header-body-separator', context.bodySpan(entity), hasFields ? 'There is no empty line between the header and this text' : missing, {
        cite: isPart ? 'part' : 'default'
    });
}

function checkControlCharacters(context: Context, areas: Span[], charset = ''): void {
    // Form feed has an accepted meaning, RFC 2046 section 4.1.2. Stateful character sets switch with SO, SI and ESC.
    const pattern = isStateful(charset) ? /[\x00-\x08\x0b\x10-\x1a\x1c-\x1f\x7f]/g : /[\x00-\x08\x0b\x0e-\x1f\x7f]/g;
    const spans = function* (): Generator<Span> {
        for (const area of areas) {
            yield* context.matches(area, pattern);
        }
    };
    context.reportRepeated('format/control-chars', spans(), ({ start }) => ({
        message: `The text has the control character 0x${context.text.charCodeAt(start).toString(16).padStart(2, '0')}{more}`
    }));
}

/** UTF-8 text in the header section of a message, when all of it is valid */
export function hasUtf8Header(context: Context, entity: Entity): boolean {
    const raw = entity.header.fields.filter(field => context.hasRawText(field));
    return raw.length > 0 && raw.every(field => decodeUtf8(context.value(field)) !== null);
}
