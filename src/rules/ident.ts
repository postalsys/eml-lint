// Message identifiers

import { parseMessageIds } from '../grammar/msg-id.js';
import type { Field } from '../reader/header.js';
import { findField, findFields } from '../reader/message.js';
import { excerpt, type Context, type Span } from './context.js';
import { fieldKind } from './fields.js';
import { trim } from '../reader/source.js';

export function checkIdentifiers(context: Context): void {
    const { root } = context;
    if (root.header.fields.length && !findField(root, 'message-id')) {
        context.report('ident/message-id-missing', context.headerSpan(root), 'The message has no Message-ID field', {
            expected: 'Message-ID: <unique@example.com>'
        });
    }
    for (const entity of context.entities) {
        for (const field of entity.header.fields) {
            const kind = fieldKind(field.key);
            if (kind === 'msg-id') {
                checkSingle(context, field);
            } else if (kind === 'msg-ids' && entity.isMessage) {
                checkList(context, field);
            }
        }
    }
    for (const message of context.messages) {
        const replyTo = findField(message, 'in-reply-to');
        const references = findField(message, 'references');
        const present = replyTo ?? references;
        if (present && !(replyTo && references)) {
            const missing = replyTo ? 'References' : 'In-Reply-To';
            context.report('ident/reply-headers', context.nameSpan(present), `The message has ${present.name} but no ${missing}`, { expected: `${missing}:` });
        }
    }
    checkDuplicates(context);
}

function checkSingle(context: Context, field: Field): void {
    const { ids, extra } = parseMessageIds(context.text, field.valueStart, field.valueEnd);
    const [id] = ids;
    const span = context.valueSpan(field);
    const rule = field.key === 'content-id' ? 'ident/content-id-syntax' : 'ident/message-id-syntax';
    const found = excerpt(trim(context.value(field)));
    if (id?.form === 'obsolete' && ids.length === 1 && !extra.length) {
        context.report('header/obsolete-syntax', id, `${field.name} has quotes, spaces or comments inside the angle brackets`, { found });
    } else if (!id || ids.length > 1 || extra.length || id.form === 'invalid') {
        context.report(rule, span, describe(field, ids.length, extra, id?.text), { found, expected: '<unique@example.com>' });
    }
}

function describe(field: Field, count: number, extra: Span[], id: string | undefined): string {
    if (!count) {
        return `${field.name} has no identifier in angle brackets`;
    }
    if (count > 1) {
        return `${field.name} has more than one identifier`;
    }
    if (extra.length) {
        return `${field.name} has text outside of the angle brackets`;
    }
    return id?.includes('@') ? `${field.name} has characters that are not allowed` : `${field.name} has no @ in it`;
}

function checkList(context: Context, field: Field): void {
    const { ids, extra } = parseMessageIds(context.text, field.valueStart, field.valueEnd);
    const report = (span: Span, message: string): void =>
        context.report('ident/references-syntax', span, message, { found: excerpt(context.slice(span)), expected: '<id@example.com>' });
    if (!ids.length) {
        report(context.valueSpan(field), `${field.name} has no message identifier`);
        return;
    }
    const wrong = [...extra, ...ids.filter(({ form }) => form === 'invalid')];
    if (wrong[0]) {
        report(wrong[0], extra.length ? `${field.name} has something between the identifiers` : `${field.name} has an identifier that is not valid`);
    }
    const obsolete = ids.find(({ form }) => form === 'obsolete');
    if (obsolete) {
        context.report('header/obsolete-syntax', obsolete, `${field.name} has quotes, spaces or comments inside the angle brackets`, {
            found: excerpt(obsolete.text)
        });
    }
}

// Duplicates in a multipart/related have a rule of their own
function checkDuplicates(context: Context): void {
    const seen = new Map<string, unknown>();
    for (const entity of context.entities) {
        for (const field of findFields(entity, 'content-id')) {
            const id = trim(context.value(field));
            const isRelated = entity.parent?.type === 'multipart/related' && seen.get(id) === entity.parent;
            if (id && seen.has(id) && !isRelated) {
                context.report('ident/content-id-duplicate', context.valueSpan(field), 'Another part has the same Content-ID', { found: excerpt(id) });
            }
            seen.set(id, entity.parent);
        }
    }
}
