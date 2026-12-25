// Dates, trace fields and resent blocks

import { daysInMonth, isObsoleteZone, parseDate, weekdayName, type DatePart, type ParsedDate } from '../grammar/date.js';
import { parseAddresses } from '../grammar/address.js';
import { isFiller, tokenize, type Token } from '../grammar/tokens.js';
import type { Field } from '../reader/header.js';
import { trimSpan, trim } from '../reader/source.js';
import { excerpt, type Context, type Span } from './context.js';
import { fieldKind } from './fields.js';

const WEEKDAYS: Record<string, string> = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
const EXAMPLE = 'Fri, 21 Nov 1997 09:55:06 -0600';

export function checkDates(context: Context): void {
    for (const message of context.messages) {
        const { fields } = message.header;
        for (const field of fields) {
            const kind = fieldKind(field.key);
            if (kind === 'date') {
                checkDateField(context, field);
            } else if (kind === 'received') {
                checkReceived(context, field);
            } else if (kind === 'return-path') {
                checkReturnPath(context, field);
            }
        }
        const resent = fields.find(({ key }) => key.startsWith('resent-'));
        const missing = ['Resent-From', 'Resent-Date'].filter(name => !fields.some(({ key }) => key === name.toLowerCase()));
        if (resent && missing.length) {
            context.report('trace/resent-required', context.nameSpan(resent), `The message has ${resent.name} but no ${missing.join(' and no ')}`);
        }
    }
}

function checkDateField(context: Context, field: Field): void {
    const span = context.valueSpan(field);
    const date = parseDate(context.text, field.valueStart, field.valueEnd);
    if (!date) {
        context.report('date/syntax', span, trim(context.value(field)) ? `${field.name} is not a valid date` : `${field.name} is empty`, {
            found: excerpt(trim(context.value(field))),
            expected: EXAMPLE
        });
        return;
    }
    const { year, zone, hour } = date.parts as Required<ParsedDate['parts']>;
    if (year.text.length < 4) {
        context.report('date/two-digit-year', year, 'The year has fewer than four digits', { found: year.text, expected: String(date.year) });
    }
    if (!zone) {
        context.report('date/syntax', span, `${field.name} has no time zone`, { found: excerpt(context.slice(span)), expected: EXAMPLE });
    } else if (/^[A-Za-z]/.test(zone.text)) {
        reportZoneName(context, field, zone);
    }
    if (date.obsoleteSpacing) {
        context.report(
            'header/obsolete-syntax',
            { start: hour.start, end: span.end },
            `${field.name} has comments or spaces in places where they are no longer allowed`
        );
    }
    checkMeaning(context, date);
}

function reportZoneName(context: Context, field: Field, zone: DatePart): void {
    if (isObsoleteZone(zone.text)) {
        const expected = /^(?:UT|GMT|Z)$/i.test(zone.text) ? '+0000' : 'an offset such as -0500';
        context.report('date/obsolete-zone', zone, 'The time zone is a name instead of an offset', { found: zone.text, expected });
    } else {
        context.report('date/syntax', zone, `${field.name} has an unknown time zone`, { found: zone.text, expected: 'an offset such as +0200' });
    }
}

function checkMeaning(context: Context, date: ParsedDate): void {
    const { weekday, day, hour, minute, second, zone } = date.parts;
    const days = daysInMonth(date.year, date.month);
    if (date.day < 1 || date.day > days) {
        context.report('date/semantics', day as Span, `The month has ${days} days, there is no day ${date.day}`, {
            cite: 'day',
            found: day?.text,
            expected: `1 to ${days}`
        });
    } else if (weekday) {
        const expected = weekdayName(date.year, date.month, date.day);
        if (expected.toLowerCase() !== weekday.text.toLowerCase()) {
            context.report('date/semantics', weekday, `The weekday is wrong, ${date.day} ${date.parts.month?.text} ${date.year} is a ${WEEKDAYS[expected]}`, {
                cite: 'weekday',
                found: weekday.text,
                expected
            });
        }
    }
    if (date.hour > 23 || date.minute > 59 || date.second > 60) {
        const span = { start: (hour as Span).start, end: ((second ?? minute) as Span).end };
        context.report('date/semantics', span, 'There is no such time of day', { cite: 'time', found: context.slice(span), expected: '00:00:00 to 23:59:60' });
    }
    if (zone && /^[+-]\d\d[6-9]/.test(zone.text)) {
        context.report('date/semantics', zone, 'The minutes of the time zone are above 59', { cite: 'zone', found: zone.text });
    }
}

function checkReceived(context: Context, field: Field): void {
    const { text } = context;
    const tokens = tokenize(text, field.valueStart, field.valueEnd);
    const fail = (span: Span, message: string, expected?: string): void =>
        context.report('trace/received-syntax', span, message, { found: excerpt(context.slice(span)), expected });
    const separator = tokens.findLast(token => token.type === 'special' && token.text === ';');
    if (!separator) {
        fail(context.valueSpan(field), 'Received has no semicolon followed by a date', `...; ${EXAMPLE}`);
        return;
    }
    checkReceivedTokens(
        context,
        tokens.filter(({ start }) => start < separator.start),
        fail
    );
    const date = parseDate(text, separator.end, field.valueEnd);
    if (!date) {
        const rest = tokens.filter(token => token.start > separator.start && !isFiller(token));
        const span = rest.length ? { start: (rest[0] as Token).start, end: (rest[rest.length - 1] as Token).end } : separator;
        fail(span, 'There is no valid date after the last semicolon of Received', EXAMPLE);
        return;
    }
    checkReceivedDate(context, date, { start: separator.end, end: field.valueEnd });
}

function checkReceivedTokens(context: Context, tokens: Token[], fail: (span: Span, message: string) => void): void {
    let address: Span | null = null;
    for (const token of tokens) {
        if ((token.closed && (token.type !== 'special' || /[<>@.]/.test(token.text))) || token.start < (address?.end ?? 0)) {
            continue;
        }
        const next = token.text === ':' ? bareIpv6(context.text, token.start) : null;
        if (!next) {
            fail(token, token.closed ? `Received has a ${token.text} outside of a comment or quotes` : `The ${token.text} in Received is not closed`);
            return;
        }
        if (!address) {
            const found = context.slice(next);
            context.report('trace/received-ipv6', next, 'Received has an IPv6 address outside of brackets', {
                found,
                expected: `[IPv6:${found.replace(/^IPv6:/i, '')}]`
            });
        }
        address = next;
    }
}

// "IPv6:" and the longest form of an address
const MAX_IPV6 = 50;

// The IPv6 address around a colon, if there is one. A time such as 10:20:30 is not.
function bareIpv6(text: string, colon: number): Span | null {
    const before = (/[0-9a-z:.]*$/i.exec(text.slice(Math.max(0, colon - MAX_IPV6), colon)) as RegExpExecArray)[0];
    const after = (/^[0-9a-z:.]*/i.exec(text.slice(colon, colon + MAX_IPV6)) as RegExpExecArray)[0].replace(/\.$/, '');
    const groups = (before + after).replace(/^IPv6:/i, '').split('::');
    const parts = groups.flatMap(group => (group ? group.split(':') : []));
    const hasIpv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(parts[parts.length - 1] ?? '');
    const size = parts.length + (hasIpv4 ? 1 : 0);
    const isAddress =
        (hasIpv4 ? parts.slice(0, -1) : parts).every(part => /^[0-9a-f]{1,4}$/i.test(part)) &&
        (groups.length === 1 ? size === 8 : groups.length === 2 && size < 8);
    return isAddress ? { start: colon - before.length, end: colon + after.length } : null;
}

function checkReceivedDate(context: Context, date: ParsedDate, span: Span): void {
    const { year, zone } = date.parts;
    const reason =
        (year as DatePart).text.length < 4
            ? 'a year with fewer than four digits'
            : !zone || /^[A-Za-z]/.test(zone.text)
              ? 'no numeric time zone'
              : date.obsoleteSpacing
                ? 'comments or spaces in places where they are no longer allowed'
                : null;
    if (reason) {
        const written = trimSpan(context.text, span.start, span.end);
        context.report('trace/received-obsolete-date', written, `The date in Received has ${reason}`, {
            found: excerpt(context.slice(written)),
            expected: EXAMPLE
        });
    }
    checkMeaning(context, date);
}

function checkReturnPath(context: Context, field: Field): void {
    const tokens = tokenize(context.text, field.valueStart, field.valueEnd).filter(token => !isFiller(token));
    if (tokens.map(({ text }) => text).join('') === '<>') {
        return;
    }
    const { mailboxes, issues, groups } = parseAddresses(context.text, field.valueStart, field.valueEnd);
    const isPath =
        tokens[0]?.text === '<' && mailboxes.length === 1 && mailboxes[0]?.valid && !groups.length && !issues.some(({ problem }) => problem === 'syntax');
    if (!isPath) {
        const found = excerpt(trim(context.value(field)));
        context.report('trace/return-path-syntax', context.valueSpan(field), 'Return-Path is not one address in angle brackets', {
            found,
            expected: '<user@example.com> or <>'
        });
    }
}
