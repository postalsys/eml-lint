// Builds the MIME tree. Nothing is repaired: every entity keeps the byte range it was read from, and
// whatever does not fit is left for the rules to report.

import { parameterText, parseParameterized, plainParameter, type ParameterizedValue } from '../grammar/parameters.js';
import { readHeader, type Field, type HeaderSection } from './header.js';
import type { Source } from './source.js';
import { trim } from './source.js';

export interface Delimiter {
    start: number;
    /** End of the line, before the line ending */
    end: number;
    next: number;
    /** This is the closing delimiter */
    closing: boolean;
}

export interface Entity {
    /** Number of the part as IMAP counts them. Null for a message and for the multipart at its root. */
    number: string | null;
    /** The entity is a whole message, not a body part */
    isMessage: boolean;
    parent: Entity | null;
    header: HeaderSection;
    start: number;
    bodyStart: number;
    bodyEnd: number;
    contentType: ParameterizedValue | null;
    /** The media type in effect, with the default applied */
    type: string;
    /** Value of Content-Transfer-Encoding in lowercase, 7bit when there is none */
    encoding: string;
    encodingField: Field | undefined;
    boundary: string | undefined;
    delimiters: Delimiter[];
    children: Entity[];
}

export interface Limits {
    maxDepth: number;
    maxParts: number;
}

export interface Tree {
    root: Entity;
    /** The message has more parts, or is nested deeper, than the limits allow */
    truncated: boolean;
}

const ENCAPSULATED = new Set(['message/rfc822', 'message/global']);
export const IDENTITY_ENCODINGS: ReadonlySet<string> = new Set(['7bit', '8bit', 'binary']);

export const findField = (entity: { header: HeaderSection }, key: string): Field | undefined => entity.header.fields.find(field => field.key === key);
export const findFields = (entity: { header: HeaderSection }, key: string): Field[] => entity.header.fields.filter(field => field.key === key);

/** The entity and everything below it, in document order */
export function* walk(entity: Entity): Generator<Entity> {
    yield entity;
    for (const child of entity.children) {
        yield* walk(child);
    }
}

export const isMultipart = (entity: Entity): boolean => entity.type.startsWith('multipart/');

function findDelimiters(source: Source, start: number, end: number, boundary: string): Delimiter[] {
    const { text } = source;
    const marker = `--${boundary}`;
    const delimiters: Delimiter[] = [];
    // A slice, because a search in the whole file would not stop at the end of the part
    const body = text.slice(start, end);
    for (let index = body.indexOf(marker); index !== -1; index = body.indexOf(marker, index + marker.length)) {
        const offset = start + index;
        const line = source.line(source.lineIndex(offset));
        if (line.start !== offset && offset !== start) {
            continue;
        }
        const rest = text.slice(offset + marker.length, Math.min(line.end, end));
        const closing = rest.startsWith('--');
        // more characters after the boundary make it the boundary of another multipart
        if (!closing && trim(rest)) {
            continue;
        }
        delimiters.push({ start: offset, end: Math.min(line.end, end), next: Math.min(line.next, end), closing });
        if (closing) {
            break;
        }
    }
    return delimiters;
}

export const DEFAULT_LIMITS: Limits = { maxDepth: 50, maxParts: 10000 };

class TreeReader {
    truncated = false;
    private parts = 0;
    private readonly source: Source;
    private readonly limits: Limits;

    constructor(source: Source, limits: Limits) {
        this.source = source;
        this.limits = limits;
    }

    read(start: number, end: number, depth: number, parent: Entity | null, isMessage: boolean, defaultType: string): Entity {
        this.parts++;
        const { text } = this.source;
        const header = readHeader(this.source, start, end);
        const typeField = findField({ header }, 'content-type');
        const encodingField = findField({ header }, 'content-transfer-encoding');
        const contentType = typeField ? parseParameterized(text, typeField.valueStart, typeField.valueEnd) : null;
        const encoding = encodingField ? parseParameterized(text, encodingField.valueStart, encodingField.valueEnd).value : '';
        const entity: Entity = {
            number: null,
            isMessage,
            parent,
            header,
            start,
            bodyStart: header.bodyStart,
            bodyEnd: end,
            contentType,
            type: contentType && /^[^/ \t\r\n]+\/[^/ \t\r\n]+$/.test(contentType.value) ? contentType.value : contentType ? 'text/plain' : defaultType,
            encoding: encoding || '7bit',
            encodingField,
            boundary: plainParameter(contentType, 'boundary')?.value,
            delimiters: [],
            children: []
        };
        this.readBody(entity, depth);
        return entity;
    }

    private readBody(entity: Entity, depth: number): void {
        const isMessagePart = ENCAPSULATED.has(entity.type);
        if (!isMultipart(entity) && !isMessagePart) {
            return;
        }
        if (depth >= this.limits.maxDepth) {
            this.truncated = true;
            return;
        }
        if (isMessagePart) {
            // an encoded message is an error of its own, its content is not readable as it stands
            if (IDENTITY_ENCODINGS.has(entity.encoding) && entity.bodyStart < entity.bodyEnd) {
                entity.children.push(this.read(entity.bodyStart, entity.bodyEnd, depth + 1, entity, true, 'text/plain'));
            }
            return;
        }
        if (!entity.boundary) {
            return;
        }
        entity.delimiters = findDelimiters(this.source, entity.bodyStart, entity.bodyEnd, entity.boundary);
        const childType = entity.type === 'multipart/digest' ? 'message/rfc822' : 'text/plain';
        entity.delimiters.forEach((delimiter, index) => {
            if (delimiter.closing) {
                return;
            }
            if (this.parts >= this.limits.maxParts) {
                this.truncated = true;
                return;
            }
            const following = entity.delimiters[index + 1];
            const end = following ? this.beforeLineBreak(following.start, delimiter.next) : entity.bodyEnd;
            entity.children.push(this.read(delimiter.next, end, depth + 1, entity, false, childType));
        });
    }

    // The line break in front of a delimiter belongs to the delimiter
    private beforeLineBreak(offset: number, limit: number): number {
        const { text } = this.source;
        let end = offset;
        if (end > limit && text[end - 1] === '\n') {
            end--;
        }
        if (end > limit && text[end - 1] === '\r') {
            end--;
        }
        return end;
    }
}

// Part numbers the way IMAP counts them (RFC 9051 section 6.4.5): the parts of a multipart at the
// root of a message continue the number of the part the message is in
function numberParts(message: Entity, prefix: string): void {
    const numberChildren = (entity: Entity, path: string): void => {
        entity.children.forEach((child, index) => {
            child.number = path ? `${path}.${index + 1}` : String(index + 1);
            numberContent(child, child.number);
        });
    };
    const numberContent = (entity: Entity, path: string): void => {
        if (isMultipart(entity)) {
            numberChildren(entity, path);
        } else if (entity.children[0]) {
            numberParts(entity.children[0], path);
        }
    };
    if (isMultipart(message)) {
        message.number = prefix || null;
        numberChildren(message, prefix);
    } else {
        message.number = prefix ? `${prefix}.1` : '1';
        numberContent(message, message.number);
    }
}

export function readMessage(source: Source, limits: Limits): Tree {
    const reader = new TreeReader(source, limits);
    const root = reader.read(0, source.text.length, 0, null, true, 'text/plain');
    numberParts(root, '');
    return { root, truncated: reader.truncated };
}

export function filenameOf(entity: Entity, text: string): string | undefined {
    const field = findField(entity, 'content-disposition');
    const disposition = field ? parseParameterized(text, field.valueStart, field.valueEnd) : null;
    return parameterText(disposition, 'filename') ?? parameterText(entity.contentType, 'name');
}
