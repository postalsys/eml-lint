// Values with parameters: Content-Type (RFC 2045 section 5.1), Content-Disposition (RFC 2183) and the
// parameter extensions of RFC 2231

import { binaryToBytes, displayText, trim, trimEnd, trimStart } from '../reader/source.js';
import { decoderFor } from '../data/decoder.js';
import { displayValue } from './encoded-word.js';
import { blankComments, unquote } from './tokens.js';

export interface Parameter {
    /** Name in lowercase, with the RFC 2231 suffix */
    name: string;
    start: number;
    end: number;
    valueStart: number;
    /** The value without quotes */
    value: string;
    quoted: boolean;
    /** False when an unquoted value has characters that need quotes, or a quote is not closed */
    valid: boolean;
}

export interface ParameterizedValue {
    /** The part before the first semicolon, in lowercase and without white space */
    value: string;
    valueStart: number;
    valueEnd: number;
    parameters: Parameter[];
    /** Places where something other than a parameter was found */
    errors: { start: number; end: number; reason: string }[];
}

/** Splits a value at the semicolons that are not in a quoted string */
export function splitSegments(value: string): { start: number; end: number }[] {
    const segments: { start: number; end: number }[] = [];
    let start = 0;
    // An unclosed quote is an ordinary character, and there is no point in looking for the end of the next one
    let isUnclosed = false;
    for (let i = 0; i < value.length; i++) {
        if (value[i] === ';') {
            segments.push({ start, end: i });
            start = i + 1;
        } else if (value[i] === '"' && !isUnclosed) {
            const close = quoteEnd(value, i);
            isUnclosed = close === -1;
            i = isUnclosed ? i : close - 1;
        }
    }
    return [...segments, { start, end: value.length }];
}

function quoteEnd(value: string, start: number): number {
    for (let i = start + 1; i < value.length; i++) {
        if (value[i] === '\\') {
            i++;
        } else if (value[i] === '"') {
            return i + 1;
        }
    }
    return -1;
}

const TOKEN = /^[!#$%&'*+\-.0-9A-Z^_`a-z{|}~]+$/;

function readParameter(value: string, start: number, end: number, base: number): Parameter | null {
    const index = value.slice(start, end).indexOf('=');
    if (index === -1) {
        return null;
    }
    const equals = start + index;
    const name = trim(value.slice(start, equals));
    if (!TOKEN.test(name)) {
        return null;
    }
    const written = value.slice(equals + 1, end);
    const raw = trim(written);
    const valueStart = base + equals + 1 + (written.length - trimStart(written).length);
    const quoted = raw.startsWith('"') && quoteEnd(raw, 0) === raw.length;
    return {
        name: name.toLowerCase(),
        start: base + start,
        end: valueStart + raw.length,
        valueStart,
        value: quoted ? unquote(raw) : raw,
        quoted,
        valid: quoted || TOKEN.test(raw)
    };
}

export function parseParameterized(text: string, start: number, end: number): ParameterizedValue {
    const value = blankComments(text, start, end);
    const [{ end: first }, ...segments] = splitSegments(value) as [{ start: number; end: number }, ...{ start: number; end: number }[]];
    const lead = value.slice(0, first);
    const valueStart = start + (lead.length - trimStart(lead).length);
    const result: ParameterizedValue = {
        value: lead.replace(/[ \t\r\n]+/g, '').toLowerCase(),
        valueStart,
        valueEnd: Math.max(valueStart, start + trimEnd(lead).length),
        parameters: [],
        errors: []
    };
    // "text/plain charset=utf-8", the parameter is still read
    const joined = /^([ \t\r\n]*[^ \t\r\n=]+)([ \t\r\n]+)[^ \t\r\n=/]+=/.exec(lead);
    if (joined) {
        const [, type, space] = joined as unknown as [string, string, string];
        const from = type.length + space.length;
        const parameter = readParameter(value, from, first, start);
        result.value = trim(type).toLowerCase();
        result.valueEnd = start + type.length;
        result.errors.push({ start: start + from, end: start + trimEnd(lead).length, reason: 'There is no semicolon before this parameter' });
        if (parameter) {
            result.parameters.push(parameter);
        }
    }
    for (const { start: from, end: to } of segments) {
        const segment = value.slice(from, to);
        const indent = segment.length - trimStart(segment).length;
        if (!trim(segment)) {
            result.errors.push({ start: start + from - 1, end: start + from, reason: 'There is no parameter after this semicolon' });
        } else {
            const parameter = readParameter(value, from + indent, to, start);
            if (parameter) {
                result.parameters.push(parameter);
            } else {
                result.errors.push({
                    start: start + from + indent,
                    end: start + from + trimEnd(segment).length,
                    reason: 'This is not a parameter of the form name=value'
                });
            }
        }
    }
    return result;
}

/** The raw value of a parameter without RFC 2231 extensions */
export function plainParameter(parsed: ParameterizedValue | null, name: string): Parameter | undefined {
    return parsed?.parameters.find(parameter => parameter.name === name);
}

const percentDecode = (value: string): string => value.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** The value for display: RFC 2231 sections joined and decoded, or the plain value */
export function parameterText(parsed: ParameterizedValue | null, name: string): string | undefined {
    const sections = (parsed?.parameters ?? [])
        .map(parameter => ({ parameter, match: /^([^*]+)(?:\*(\d{1,4}))?(\*)?$/.exec(parameter.name) }))
        .filter(({ match }) => match?.[1] === name && (match[2] !== undefined || match[3]))
        .sort((a, b) => Number(a.match?.[2] ?? 0) - Number(b.match?.[2] ?? 0));
    const first = sections[0];
    if (!first) {
        const plain = plainParameter(parsed, name);
        return plain && displayValue(plain.value);
    }
    const prefix = first.match?.[3] ? /^([^']*)'[^']*'/.exec(first.parameter.value) : null;
    const bytes = sections
        .map(({ parameter, match }, index) => {
            const value = index === 0 && prefix ? parameter.value.slice(prefix[0].length) : parameter.value;
            return match?.[3] ? percentDecode(value) : value;
        })
        .join('');
    const decoder = prefix?.[1] ? decoderFor(prefix[1].toLowerCase()) : null;
    return decoder ? decoder.decode(binaryToBytes(bytes)) : displayText(bytes);
}
