// Address fields

import type { AddressIssue, AddressList, Mailbox } from '../grammar/address.js';
import type { Field } from '../reader/header.js';
import { findField, type Entity } from '../reader/message.js';
import { displayValue } from '../grammar/encoded-word.js';
import { excerpt, plural, type Context } from './context.js';
import { fieldKind } from './fields.js';
import { trim } from '../reader/source.js';

export function checkAddresses(context: Context): void {
    for (const message of context.messages) {
        for (const field of message.header.fields) {
            if (fieldKind(field.key) === 'address') {
                checkField(context, field);
            }
        }
        checkOriginators(context, message);
    }
}

function checkField(context: Context, field: Field): void {
    // The only address field that may be empty is Bcc, RFC 5322 section 3.6.3
    if (/^(?:resent-)?bcc$/.test(field.key) && !trim(context.value(field))) {
        return;
    }
    const list = context.addresses(field);
    list.issues.forEach(issue => reportIssue(context, field, issue));
    list.mailboxes.filter(({ valid }) => valid).forEach(mailbox => checkLengths(context, mailbox));
}

function reportIssue(context: Context, field: Field, issue: AddressIssue): void {
    const span = issue.end > issue.start ? { start: issue.start, end: issue.end } : context.nameSpan(field);
    const found = excerpt(context.slice(issue));
    switch (issue.problem) {
        case 'syntax':
            context.report('address/syntax', span, `${field.name}: ${lowerFirst(issue.detail)}`, { found, expected: 'Name <user@example.com>' });
            return;
        case 'addr-spec':
            context.report('address/syntax', span, `${field.name}: ${lowerFirst(issue.detail)}`, { cite: 'addr-spec', found, expected: 'user@example.com' });
            return;
        case 'unquoted-specials':
            context.report('address/unquoted-specials', span, issue.detail, { found, expected: `"${found.replace(/["\\]/g, '')}"` });
            return;
        case 'needless-quotes':
            context.report('address/needless-quotes', span, issue.detail, { found, expected: found.slice(1, -1) });
            return;
        case 'comment-as-name':
            context.report('address/comment-as-name', span, issue.detail, { found, expected: `${found.slice(1, -1)} <user@example.com>` });
            return;
        default:
            context.report('header/obsolete-syntax', span, issue.detail, { found });
    }
}

const lowerFirst = (text: string): string => (text[0] as string).toLowerCase() + text.slice(1);

function checkLengths(context: Context, mailbox: Mailbox): void {
    const span = { start: mailbox.localStart, end: mailbox.addressEnd };
    if (mailbox.local.length > 64) {
        context.report(
            'address/local-part-length',
            { start: span.start, end: span.start + mailbox.local.length },
            `The part before the @ is ${mailbox.local.length} octets long`,
            {
                expected: 'at most 64 octets'
            }
        );
    }
    if (mailbox.domain.length > 255) {
        context.report(
            'address/domain-length',
            { start: span.end - mailbox.domain.length, end: span.end },
            `The domain is ${mailbox.domain.length} octets long`,
            {
                expected: 'at most 255 octets'
            }
        );
    }
}

const sameMailbox = (a: Mailbox, b: Mailbox): boolean => a.local === b.local && a.domain.toLowerCase() === b.domain.toLowerCase();
const displayName = (mailbox: Mailbox): string => displayValue(mailbox.name);

function checkOriginators(context: Context, message: Entity): void {
    const from = findField(message, 'from');
    const sender = findField(message, 'sender');
    const authors = from ? context.addresses(from) : null;
    if (from) {
        checkGroups(context, from, authors as AddressList);
    }
    // A name that a comma splits is one mistake, not several authors
    const count = authors?.mailboxes.filter(({ valid }) => valid).length ?? 0;
    if (from && !sender && count > 1) {
        context.report(
            'address/multiple-from-sender',
            context.valueSpan(from),
            `From has ${plural(count, 'address', 'addresses')}, but the message has no Sender`,
            {
                expected: 'Sender: user@example.com'
            }
        );
    }
    if (sender) {
        const list = context.addresses(sender);
        checkGroups(context, sender, list);
        const [agent, second] = list.mailboxes;
        const [author] = authors?.mailboxes ?? [];
        if (second) {
            context.report('address/syntax', context.valueSpan(sender), 'Sender has more than one address', { cite: 'sender', expected: 'one address' });
        } else if (count === 1 && author && agent?.valid && sameMailbox(agent, author) && (!agent.name || displayName(agent) === displayName(author))) {
            context.report('address/sender-redundant', context.valueSpan(sender), 'Sender repeats the address in From', {
                found: excerpt(`${agent.local}@${agent.domain}`)
            });
        }
    }
}

function checkGroups(context: Context, field: Field, { groups }: AddressList): void {
    const [group] = groups;
    if (group) {
        context.report('address/from-group', group, `${field.name} uses a group instead of an address`, { found: excerpt(context.slice(group)) });
    }
}
