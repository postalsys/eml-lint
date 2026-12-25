// The decoded view of a header or a body part

import { decoderFor } from '../src/data/decoder.js';
import { parseAddresses, type Mailbox } from '../src/grammar/address.js';
import { dateToTime, parseDate } from '../src/grammar/date.js';
import { displayValue } from '../src/grammar/encoded-word.js';
import { parseMessageIds } from '../src/grammar/msg-id.js';
import { blankComments } from '../src/grammar/tokens.js';
import type { Field } from '../src/reader/header.js';
import { findField, findFields, walk, type Entity } from '../src/reader/message.js';
import { binaryToBytes, displayText, trim } from '../src/reader/source.js';
import { charsetOf, decodeBody } from '../src/rules/body.js';
import { fieldKind } from '../src/rules/fields.js';
import type { Address, HeaderField, HeaderView, Hop, PartView } from './protocol.js';

const MAX_TEXT = 500000;
const MAX_IMAGES = 10000000;

function describeAddress(mailbox: Mailbox, text: string): Address {
    if (!mailbox.valid) {
        return { text: displayValue(text.slice(mailbox.start, mailbox.end)), valid: false };
    }
    const address = displayText(`${mailbox.local}@${mailbox.domain}`);
    const name = displayValue(mailbox.name);
    return { text: name ? `${name} <${address}>` : address, valid: true };
}

function describeField(field: Field, text: string): HeaderField {
    const value = text.slice(field.valueStart, field.valueEnd);
    const result: HeaderField = { name: displayText(field.name), text: displayValue(value) };
    if (fieldKind(field.key) === 'address' && trim(value)) {
        result.addresses = parseAddresses(text, field.valueStart, field.valueEnd).mailboxes.map(mailbox => describeAddress(mailbox, text));
    }
    return result;
}

function timeOf(text: string, start: number, end: number): number {
    const date = parseDate(text, start, end);
    return date ? dateToTime(date) : NaN;
}

function readHop(field: Field, text: string): Hop {
    const raw = text.slice(field.valueStart, field.valueEnd);
    const value = blankComments(text, field.valueStart, field.valueEnd);
    const word = (name: string): string => displayText(new RegExp(`(?:^|[ \\t\\r\\n])${name}[ \\t\\r\\n]+([^ \\t\\r\\n;]+)`, 'i').exec(value)?.[1] ?? '');
    const separator = value.lastIndexOf(';');
    return {
        from: word('from'),
        by: word('by'),
        protocol: word('with'),
        ip: /\[(?:IPv6:)?([0-9a-f.:]+)\]/i.exec(raw)?.[1] ?? '',
        time: separator === -1 ? NaN : timeOf(text, field.valueStart + separator + 1, field.valueEnd)
    };
}

export function inspectHeader(entity: Entity, text: string): HeaderView {
    const date = findField(entity, 'date');
    return {
        kind: 'header',
        fields: entity.header.fields.map(field => describeField(field, text)),
        hops: findFields(entity, 'received')
            .map(field => readHop(field, text))
            .reverse(),
        time: date ? timeOf(text, date.valueStart, date.valueEnd) : NaN
    };
}

function readImages(root: Entity, text: string): Record<string, string> {
    const images: Record<string, string> = {};
    let size = 0;
    for (const entity of walk(root)) {
        const id = findField(entity, 'content-id');
        // no SVG, it is a document and not only a picture
        if (!id || !/^image\/(?:png|jpeg|gif|webp|bmp|avif)$/.test(entity.type) || (size += entity.bodyEnd - entity.bodyStart) > MAX_IMAGES) {
            continue;
        }
        const [name] = parseMessageIds(text, id.valueStart, id.valueEnd).ids;
        if (!name) {
            continue;
        }
        images[name.text.slice(1, -1)] = `data:${entity.type};base64,${btoa(decodeBody(text, entity) ?? '')}`;
    }
    return images;
}

export function inspectPart(entity: Entity, root: Entity, text: string): PartView {
    const body = decodeBody(text, entity);
    const view: PartView = { kind: 'part', bytes: body === null ? null : binaryToBytes(body) };
    if (body !== null && entity.type.startsWith('text/')) {
        const charset = charsetOf(entity);
        const cut = body.slice(0, MAX_TEXT);
        const decoder = charset ? decoderFor(charset) : null;
        view.text = decoder ? decoder.decode(binaryToBytes(cut)) : displayText(cut);
        view.isCut = body.length > MAX_TEXT;
        if (entity.type === 'text/html') {
            view.images = readImages(root, text);
        }
    }
    return view;
}
