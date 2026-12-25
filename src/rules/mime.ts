// MIME fields and their parameters

import { blankComments } from '../grammar/tokens.js';
import { parseDate } from '../grammar/date.js';
import { parseParameterized, plainParameter, type Parameter, type ParameterizedValue } from '../grammar/parameters.js';
import { readHeader, type Field } from '../reader/header.js';
import { findField, findFields, type Entity } from '../reader/message.js';
import { excerpt, type Context } from './context.js';
import { trim } from '../reader/source.js';

// https://www.iana.org/assignments/media-types, the top-level types
const TOP_LEVEL = new Set(['application', 'audio', 'example', 'font', 'haptics', 'image', 'message', 'model', 'multipart', 'text', 'video']);
const TOKEN = "[!#$%&'*+\\-.0-9A-Z^_`a-z{|}~]+";
const MEDIA_TYPE = new RegExp(`^${TOKEN}/${TOKEN}$`);
const DISPOSITION_TYPE = new RegExp(`^${TOKEN}$`);
const DATE_PARAMETERS = new Set(['creation-date', 'modification-date', 'read-date']);

export function checkMime(context: Context): void {
    for (const entity of context.entities) {
        checkOccurrences(context, entity);
        if (entity.isMessage) {
            checkVersion(context, entity);
        }
        const typeField = findField(entity, 'content-type');
        if (typeField && entity.contentType) {
            checkContentType(context, entity, typeField, entity.contentType);
        }
        const dispositionField = findField(entity, 'content-disposition');
        if (dispositionField) {
            checkDisposition(context, dispositionField);
        }
    }
}

const ONCE = ['content-type', 'content-transfer-encoding', 'content-id', 'content-description'];

// Programs differ in which one of two fields they use, so the same message can be read in two ways
function checkOccurrences(context: Context, entity: Entity): void {
    for (const key of entity.isMessage ? [...ONCE, 'mime-version'] : ONCE) {
        for (const field of findFields(entity, key).slice(1)) {
            context.report('mime/max-occurrences', { start: field.start, end: field.valueEnd }, `${field.name} appears more than once`, {
                cite: key === 'mime-version' ? 'version' : 'default',
                found: excerpt(trim(context.value(field))),
                expected: 'at most 1'
            });
        }
    }
}

function checkVersion(context: Context, message: Entity): void {
    const version = findField(message, 'mime-version');
    if (!version) {
        const field = message.header.fields.find(({ key }) => /^content-(?:type|transfer-encoding|disposition|id)$/.test(key));
        if (field) {
            context.report('mime/version-missing', context.nameSpan(field), `The message has ${field.name} but no MIME-Version field`, {
                expected: 'MIME-Version: 1.0'
            });
        }
        return;
    }
    const value = blankComments(context.text, version.valueStart, version.valueEnd).replace(/[ \t\r\n]+/g, '');
    if (value !== '1.0') {
        context.report('mime/version-value', context.valueSpan(version), 'The MIME version is not 1.0', { found: excerpt(value), expected: '1.0' });
    }
}

function checkContentType(context: Context, entity: Entity, field: Field, parsed: ParameterizedValue): void {
    if (!MEDIA_TYPE.test(parsed.value)) {
        const message = parsed.value.includes('/') ? 'Content-Type is not a valid media type' : 'Content-Type has no subtype';
        const span = parsed.value ? { start: parsed.valueStart, end: parsed.valueEnd } : context.valueSpan(field);
        context.report('mime/content-type-syntax', span, message, { found: excerpt(parsed.value), expected: 'type/subtype' });
    } else {
        const [top = ''] = parsed.value.split('/');
        if (!TOP_LEVEL.has(top) && !top.startsWith('x-')) {
            const span = { start: parsed.valueStart, end: parsed.valueStart + top.length };
            context.report('mime/type-unregistered-prefix', span, `"${excerpt(top)}" is not a known top-level media type`, {
                found: excerpt(top),
                expected: excerpt(`x-${top}`)
            });
        }
    }
    for (const error of parsed.errors) {
        context.report('mime/content-type-syntax', error, error.reason, { cite: 'parameter', found: excerpt(context.slice(error)), expected: 'name=value' });
    }
    checkParameters(context, parsed);
    checkRequiredParameters(context, entity, field);
}

function checkRequiredParameters(context: Context, entity: Entity, field: Field): void {
    if (entity.type === 'message/external-body') {
        // the Content-ID belongs to the header of the body that the part refers to, or to the part itself
        const inner = { header: readHeader(context.source, entity.bodyStart, entity.bodyEnd) };
        if (!findField(entity, 'content-id') && !findField(inner, 'content-id')) {
            context.report('mime/external-body-id', context.nameSpan(field), 'The external body has no Content-ID', {
                expected: 'Content-ID: <unique@example.com>'
            });
        }
    }
    if (entity.type === 'message/partial') {
        const missing = ['id', 'number'].filter(name => !plainParameter(entity.contentType, name));
        if (missing.length) {
            context.report('mime/partial-params', context.valueSpan(field), `The message fragment has no ${missing.join(' and no ')} parameter`);
        }
    }
}

function checkDisposition(context: Context, field: Field): void {
    const parsed = parseParameterized(context.text, field.valueStart, field.valueEnd);
    if (!DISPOSITION_TYPE.test(parsed.value)) {
        const span = parsed.value ? { start: parsed.valueStart, end: parsed.valueEnd } : context.valueSpan(field);
        context.report('mime/disposition-syntax', span, 'Content-Disposition does not start with a disposition type', {
            found: excerpt(parsed.value),
            expected: 'inline or attachment'
        });
    }
    for (const error of parsed.errors) {
        context.report('mime/disposition-syntax', error, error.reason, { cite: 'parameter', found: excerpt(context.slice(error)), expected: 'name=value' });
    }
    checkParameters(context, parsed);
    for (const parameter of parsed.parameters) {
        const date = DATE_PARAMETERS.has(parameter.name) ? parseDate(parameter.value, 0, parameter.value.length) : undefined;
        if (date !== undefined && !(parameter.quoted && /^[+-]/.test(date?.parts.zone?.text ?? ''))) {
            const expected = '"Wed, 12 Feb 1997 16:29:51 -0500"';
            context.report('mime/disposition-date', parameter, `${parameter.name} is not a quoted date with a numeric time zone`, {
                found: excerpt(parameter.value),
                expected
            });
        }
    }
}

function checkParameters(context: Context, { parameters }: ParameterizedValue): void {
    for (const parameter of parameters) {
        // Raw 8-bit text has a rule of its own, an encoded-word too
        if (!parameter.valid && !/[\x80-\xff]|=\?/.test(parameter.value)) {
            const found = excerpt(context.text.slice(parameter.valueStart, parameter.end));
            const message = parameter.value ? `The value of ${parameter.name} needs quotes` : `The parameter ${parameter.name} has no value`;
            context.report('mime/param-quoting', { start: parameter.valueStart, end: Math.max(parameter.end, parameter.valueStart) }, message, {
                found,
                expected: `"${found.replace(/"/g, '')}"`
            });
        }
        checkExtended(context, parameter);
    }
    checkSections(context, parameters);
}

// name* and name*0* start with the character set and language, RFC 2231 section 4
function checkExtended(context: Context, parameter: Parameter): void {
    if (/^[^*]+(?:\*0)?\*$/.test(parameter.name) && !/^[^']*'[^']*'/.test(parameter.value)) {
        const message = `The value of ${parameter.name} does not start with a character set and language`;
        context.report('mime/param-charset-delimiters', parameter, message, { found: excerpt(parameter.value), expected: "utf-8''..." });
    }
}

function checkSections(context: Context, parameters: Parameter[]): void {
    const names = new Map<string, { parameter: Parameter; digits: string }[]>();
    for (const parameter of parameters) {
        const match = /^([^*]+)\*(\d+)\*?$/.exec(parameter.name);
        if (match) {
            const sections = names.get(match[1] as string) ?? [];
            sections.push({ parameter, digits: match[2] as string });
            names.set(match[1] as string, sections);
        }
    }
    for (const [name, sections] of names) {
        const leading = sections.find(({ digits }) => /^0\d/.test(digits));
        if (leading) {
            context.report('mime/param-continuation', leading.parameter, `The section number of ${leading.parameter.name} has a leading zero`);
            continue;
        }
        const sorted = [...sections].sort((a, b) => Number(a.digits) - Number(b.digits));
        const index = sorted.findIndex(({ digits }, position) => Number(digits) !== position);
        if (index !== -1) {
            const wrong = (sorted[index] as { parameter: Parameter }).parameter;
            context.report('mime/param-continuation', wrong, `Section ${index} of the parameter ${name} is missing`, {
                found: wrong.name,
                expected: `${name}*${index}`
            });
        }
    }
}
