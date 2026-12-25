// Canonicalization, RFC 6376 section 3.4

export type Algorithm = 'simple' | 'relaxed';
import { trimEnd } from '../reader/source.js';

export function canonicalHeader(raw: string, algorithm: Algorithm): string {
    if (algorithm === 'simple') {
        return raw;
    }
    const colon = raw.indexOf(':');
    const value = raw
        .slice(colon + 1)
        .replace(/\r\n/g, '')
        .replace(/[ \t]+/g, ' ');
    return `${trimEnd(raw.slice(0, colon)).toLowerCase()}:${value.replace(/^ | $/g, '')}`;
}

export function canonicalBody(body: string, algorithm: Algorithm): string {
    // White space is reduced first and only then removed at line ends, which keeps the time linear
    const text =
        algorithm === 'relaxed'
            ? body
                  .replace(/[ \t]+/g, ' ')
                  .replace(/ \r\n/g, '\r\n')
                  .replace(/ $/, '')
            : body;
    let end = text.length;
    while (end >= 2 && text[end - 1] === '\n' && text[end - 2] === '\r') {
        end -= 2;
    }
    if (end === 0) {
        return algorithm === 'relaxed' ? '' : '\r\n';
    }
    return `${text.slice(0, end)}\r\n`;
}

/** The field with the value of its b= tag removed */
export const withoutSignature = (raw: string): string => {
    const colon = raw.indexOf(':') + 1;
    return raw.slice(0, colon) + raw.slice(colon).replace(/(^|;)([ \t\r\n]*b[ \t\r\n]*=)[^;]*/, '$1$2');
};
