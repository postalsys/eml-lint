// Mailing list fields

import { blankComments } from '../grammar/tokens.js';
import { compactTag, parseTagList } from '../grammar/tag-list.js';
import type { Field } from '../reader/header.js';
import { findField, findFields, type Entity } from '../reader/message.js';
import { excerpt, type Context } from './context.js';
import { fieldKind } from './fields.js';
import { trim } from '../reader/source.js';

export function checkLists(context: Context): void {
    for (const message of context.messages) {
        const urlFields = message.header.fields.filter(field => fieldKind(field.key) === 'list-urls');
        for (const field of urlFields) {
            checkUrls(context, field);
        }
        checkRepeated(context, urlFields);
        checkListId(context, message);
    }
    checkOneClick(context, context.root);
}

function checkUrls(context: Context, field: Field): void {
    const value = blankComments(context.text, field.valueStart, field.valueEnd);
    if (field.key === 'list-post' && trim(value).toUpperCase() === 'NO') {
        return;
    }
    for (const { 0: url, index } of value.matchAll(/<[^<>]*>/g)) {
        if (/[ \t\r\n]/.test(trim(url.slice(1, -1))) || /^<[ \t\r\n]|[ \t\r\n]>$/.test(url)) {
            const start = field.valueStart + index;
            context.report('list/whitespace-in-url', { start, end: start + url.length }, `${field.name} has white space inside the angle brackets`, {
                found: excerpt(url)
            });
        }
    }
    const rest = value.replace(/<[^<> \t\r\n][^<>]*>/g, '<>');
    if (!/^[ \t\r\n]*<>(?:[ \t\r\n]*,[ \t\r\n]*<>)*[ \t\r\n]*$/.test(rest)) {
        const message = `${field.name} is not a list of addresses in angle brackets`;
        context.report('list/url-syntax', context.valueSpan(field), message, { found: excerpt(trim(value)), expected: '<https://example.com/list>' });
    }
}

function checkRepeated(context: Context, fields: Field[]): void {
    for (const key of new Set(fields.map(field => field.key))) {
        const [, ...repeated] = fields.filter(field => field.key === key);
        const spans = repeated.map(field => ({ start: field.start, end: field.valueEnd }));
        context.reportRepeated('list/field-duplicate', spans, () => ({
            message: `${repeated[0]?.name} appears more than once{more}`,
            expected: 'one field with the addresses separated by commas'
        }));
    }
}

function checkListId(context: Context, message: Entity): void {
    const [field, second] = findFields(message, 'list-id');
    if (second) {
        context.report('list/id-duplicate', { start: second.start, end: second.valueEnd }, 'List-Id appears more than once');
    }
    const id = field && /<([^<>]*)>/.exec(context.value(field))?.[1];
    if (field && id && id.length > 255) {
        context.report('list/id-length', context.valueSpan(field), `The list identifier is ${id.length} octets long`, { expected: 'at most 255 octets' });
    }
}

function checkOneClick(context: Context, message: Entity): void {
    const post = findField(message, 'list-unsubscribe-post');
    if (!post) {
        return;
    }
    const value = blankComments(context.text, post.valueStart, post.valueEnd).replace(/[ \t\r\n]+/g, '');
    if (value !== 'List-Unsubscribe=One-Click') {
        context.report('list/one-click-value', context.valueSpan(post), 'List-Unsubscribe-Post has the wrong value', {
            found: excerpt(value),
            expected: 'List-Unsubscribe=One-Click'
        });
    }
    const unsubscribe = findField(message, 'list-unsubscribe');
    if (!unsubscribe || !/<[ \t\r\n]*https:/i.test(context.value(unsubscribe))) {
        const span = unsubscribe ? context.valueSpan(unsubscribe) : context.nameSpan(post);
        context.report(
            'list/one-click-https',
            span,
            unsubscribe ? 'List-Unsubscribe has no HTTPS address for one-click unsubscribing' : 'The message has List-Unsubscribe-Post but no List-Unsubscribe',
            {
                expected: '<https://example.com/unsubscribe>'
            }
        );
    }
    checkSigned(context, message, post);
}

function checkSigned(context: Context, message: Entity, post: Field): void {
    const signatures = findFields(message, 'dkim-signature');
    const [first] = signatures;
    if (!first) {
        context.report('list/one-click-signed', context.nameSpan(post), 'The message offers one-click unsubscribing, but it has no DKIM signature', {
            cite: 'missing'
        });
        return;
    }
    const isCovered = signatures.some(field => {
        const signed = (compactTag(parseTagList(context.text, field.valueStart, field.valueEnd), 'h') ?? '').toLowerCase().split(':');
        return signed.includes('list-unsubscribe') && signed.includes('list-unsubscribe-post');
    });
    if (!isCovered) {
        const problem = 'No DKIM signature covers both List-Unsubscribe and List-Unsubscribe-Post';
        context.report('list/one-click-signed', context.nameSpan(first), problem, { expected: 'h=...:List-Unsubscribe:List-Unsubscribe-Post' });
    }
}
