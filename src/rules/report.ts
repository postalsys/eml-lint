// Reports and automatic mail

import { plainParameter } from '../grammar/parameters.js';
import { blankComments } from '../grammar/tokens.js';
import { readHeader, type Field, type HeaderSection } from '../reader/header.js';
import { findField, findFields, type Entity } from '../reader/message.js';
import { excerpt, type Context } from './context.js';
import { trim } from '../reader/source.js';

export function checkReports(context: Context): void {
    for (const entity of context.entities) {
        const field = findField(entity, 'content-type');
        if (field && entity.type === 'multipart/report' && !plainParameter(entity.contentType, 'report-type')) {
            const expected = entity.children[1]?.type.split('/')[1];
            context.report('report/type-param', context.valueSpan(field), 'The multipart/report has no report-type parameter', {
                expected: expected && excerpt(`report-type=${expected}`)
            });
        }
        // an encoded report is legal for the types that do not say otherwise, but its fields have no place in the file
        if (/^(?:7bit|8bit)$/.test(entity.encoding)) {
            checkFields(context, entity);
        }
    }
    for (const message of context.messages) {
        const [, second] = findFields(message, 'auto-submitted');
        if (second) {
            context.report('report/auto-submitted', { start: second.start, end: second.valueEnd }, 'Auto-Submitted appears more than once');
        }
    }
    checkReceiptRequest(context);
}

function checkFields(context: Context, entity: Entity): void {
    if (entity.type === 'message/delivery-status') {
        checkDeliveryStatus(context, entity);
    } else if (entity.type === 'message/disposition-notification') {
        const group = readHeader(context.source, entity.bodyStart, entity.bodyEnd);
        requireField(context, entity, group, 'Final-Recipient', 'report/mdn-fields', 'default');
        requireField(context, entity, group, 'Disposition', 'report/mdn-fields', 'disposition');
    } else if (entity.type === 'message/feedback-report') {
        checkFeedback(context, entity);
    }
}

function requireField(
    context: Context,
    entity: Entity,
    group: HeaderSection,
    name: string,
    rule: 'report/dsn-fields' | 'report/mdn-fields',
    cite: 'default' | 'action' | 'status' | 'reporting-mta' | 'disposition'
): Field | undefined {
    const field = findField({ header: group }, name.toLowerCase());
    if (!field) {
        const first = group.fields[0];
        const span = first ? context.nameSpan(first) : context.bodySpan(entity);
        context.report(rule, span, `The report has no ${name} field here`, { cite: cite as 'default', expected: `${name}:` });
    }
    return field;
}

// Groups of fields with empty lines between them: one for the message, then one for each recipient
function readGroups(context: Context, entity: Entity): HeaderSection[] {
    const groups: HeaderSection[] = [];
    let start = entity.bodyStart;
    while (start < entity.bodyEnd) {
        const group = readHeader(context.source, start, entity.bodyEnd);
        if (group.fields.length) {
            groups.push(group);
        }
        if (group.bodyStart <= start || !group.separated) {
            break;
        }
        start = group.bodyStart;
    }
    return groups;
}

function checkDeliveryStatus(context: Context, entity: Entity): void {
    const [message, ...recipients] = readGroups(context, entity);
    const empty = { fields: [] } as unknown as HeaderSection;
    requireField(context, entity, message ?? empty, 'Reporting-MTA', 'report/dsn-fields', 'reporting-mta');
    for (const group of recipients.length ? recipients : [empty]) {
        requireField(context, entity, group, 'Final-Recipient', 'report/dsn-fields', 'default');
        requireField(context, entity, group, 'Action', 'report/dsn-fields', 'action');
        const status = requireField(context, entity, group, 'Status', 'report/dsn-fields', 'status');
        const code = status && trim(blankComments(context.text, status.valueStart, status.valueEnd));
        if (status && !/^\d\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/.test(code as string)) {
            context.report('report/dsn-status', context.valueSpan(status), 'The status code does not have the form of three numbers', {
                found: excerpt(code as string),
                expected: '5.1.1'
            });
        }
    }
}

function checkFeedback(context: Context, entity: Entity): void {
    const header = readHeader(context.source, entity.bodyStart, entity.bodyEnd);
    for (const name of ['Feedback-Type', 'User-Agent', 'Version']) {
        const [field, second] = findFields({ header }, name.toLowerCase());
        if (!field || second) {
            const span = second ? context.nameSpan(second) : header.fields[0] ? context.nameSpan(header.fields[0]) : context.bodySpan(entity);
            context.report('report/arf-fields', span, field ? `The report has more than one ${name} field` : `The report has no ${name} field`, {
                expected: `one ${name}:`
            });
        }
    }
}

function checkReceiptRequest(context: Context): void {
    const { root } = context;
    const isReceipt = root.type === 'multipart/report' && root.children.some(({ type }) => type === 'message/disposition-notification');
    const request = findField(root, 'disposition-notification-to');
    if (isReceipt && request) {
        context.report('report/mdn-requests-mdn', context.nameSpan(request), 'This message is a read receipt, and it asks for a read receipt itself');
    }
}
