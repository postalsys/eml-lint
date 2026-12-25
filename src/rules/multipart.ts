// Multipart structure

import { plainParameter } from '../grammar/parameters.js';
import type { Field } from '../reader/header.js';
import { findField, isMultipart, type Delimiter, type Entity } from '../reader/message.js';
import { trimSpan, trim } from '../reader/source.js';
import { excerpt, type Context, type Span } from './context.js';

export function checkMultipart(context: Context): void {
    for (const entity of context.entities) {
        if (isMultipart(entity)) {
            checkContainer(context, entity);
        }
        if (entity.isMessage && entity.parent) {
            const { fields } = entity.header;
            if (!fields.some(({ key }) => key === 'from' || key === 'subject' || key === 'date')) {
                context.report('multipart/rfc822-headers', context.bodySpan(entity.parent), 'The embedded message has no From, no Subject and no Date field');
            }
        }
    }
}

function checkContainer(context: Context, entity: Entity): void {
    const field = findField(entity, 'content-type') as Field;
    if (entity.boundary === undefined) {
        context.report('multipart/boundary-missing', context.valueSpan(field), `The ${entity.type} has no boundary parameter`, { expected: 'boundary="..."' });
        return;
    }
    checkBoundary(context, entity, entity.boundary);
    checkDelimiters(context, entity, entity.boundary);
    if (entity.type === 'multipart/alternative') {
        checkAlternative(context, entity);
    }
    if (entity.type === 'multipart/related') {
        checkRelated(context, entity, field);
    }
}

function checkBoundary(context: Context, entity: Entity, boundary: string): void {
    const parameter = plainParameter(entity.contentType, 'boundary') as Span;
    if (boundary.length > 70) {
        context.report('multipart/boundary-length', parameter, `The boundary is ${boundary.length} characters long`, { expected: 'at most 70 characters' });
    }
    const wrong = /[^0-9A-Za-z'()+_,\-./:=? ]| $|^$/.exec(boundary);
    if (wrong) {
        const problem = !boundary ? 'is empty' : wrong[0] === ' ' ? 'ends with a space' : `has the character ${excerpt(wrong[0])} in it, which is not allowed`;
        context.report('multipart/boundary-chars', parameter, `The boundary ${problem}`, { found: excerpt(boundary) });
    }
    for (let outer = entity.parent; outer; outer = outer.parent) {
        if (outer.boundary && boundary.startsWith(outer.boundary)) {
            const same = boundary === outer.boundary;
            const message = same
                ? 'The multipart around this one has the same boundary'
                : 'The boundary starts with the boundary of the multipart around this one';
            context.report('multipart/boundary-collision', parameter, message, { found: excerpt(boundary) });
            return;
        }
    }
}

function checkDelimiters(context: Context, entity: Entity, boundary: string): void {
    const { delimiters } = entity;
    const first = delimiters[0];
    if (!first || first.closing) {
        const message = first ? 'The multipart ends before its first part' : 'The boundary does not appear in the body';
        const span = first ?? (plainParameter(entity.contentType, 'boundary') as Span);
        context.report('multipart/no-parts', span, message, { expected: excerpt(`--${boundary}`) });
        return;
    }
    const last = delimiters[delimiters.length - 1] as Delimiter;
    if (!last.closing) {
        context.report('multipart/close-delimiter', last, 'The part that starts here is not closed, the multipart has no end', {
            expected: excerpt(`--${boundary}--`)
        });
    }
    reportIgnoredText(context, { start: entity.bodyStart, end: first.start }, 'before the first part');
    if (last.closing) {
        reportIgnoredText(context, { start: last.next, end: entity.bodyEnd }, 'after the last part');
    }
}

function reportIgnoredText(context: Context, area: Span, place: string): void {
    const { start } = trimSpan(context.text, area.start, area.end);
    if (start < area.end) {
        const { end } = context.source.line(context.source.lineIndex(start));
        context.report('multipart/preamble-epilogue', { start, end: Math.min(end, area.end) }, `There is text ${place}, mail programs do not show it`);
    }
}

function checkAlternative(context: Context, entity: Entity): void {
    const plain = entity.children.findIndex(({ type }) => type === 'text/plain');
    const rich = entity.children.slice(0, Math.max(0, plain)).find(({ type }) => type !== 'text/plain');
    if (rich) {
        const part = entity.children[plain] as Entity;
        const message = `The plain text comes after ${rich.type}, so mail programs prefer the plain text`;
        context.report('multipart/alternative-order', context.headerSpan(part, findField(part, 'content-type')), message, {
            expected: `text/plain before ${rich.type}`
        });
    }
}

function checkRelated(context: Context, entity: Entity, field: Field): void {
    if (!plainParameter(entity.contentType, 'type')) {
        const type = entity.children[0]?.type ?? 'text/html';
        context.report('multipart/related-type', context.valueSpan(field), 'The multipart/related has no type parameter', {
            expected: `type="${excerpt(type)}"`
        });
    }
    for (const key of ['content-id', 'content-location']) {
        const seen = new Set<string>();
        for (const child of entity.children) {
            const label = findField(child, key);
            const value = label && trim(context.value(label));
            if (label && value && seen.has(value)) {
                context.report('multipart/related-duplicate-id', context.valueSpan(label), `Another part of the multipart/related has the same ${label.name}`, {
                    found: excerpt(value)
                });
            }
            if (value) {
                seen.add(value);
            }
        }
    }
}
