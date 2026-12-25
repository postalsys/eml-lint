// Transfer decoding of bodies

import { plainParameter } from '../grammar/parameters.js';
import type { Entity } from '../reader/message.js';
import { trimEnd } from '../reader/source.js';

/** The declared charset in lowercase */
export const charsetOf = (entity: Entity): string | undefined => plainParameter(entity.contentType, 'charset')?.value.toLowerCase();

const BASE64_NOISE = /[^A-Za-z0-9+/]+/g;

/** Decodes base64 and ignores everything outside its alphabet, as RFC 2045 section 6.8 asks */
export function decodeBase64(data: string): string {
    const end = data.indexOf('=');
    const digits = (end === -1 ? data : data.slice(0, end)).replace(BASE64_NOISE, '');
    // a single left over digit holds less than one byte
    return atob(digits.length % 4 === 1 ? digits.slice(0, -1) : digits);
}

const isHex = (value: string): boolean => /^[0-9A-Fa-f]{2}$/.test(value);

export function decodeQuotedPrintable(data: string): string {
    return data
        .split('\n')
        .map(line => (line.endsWith('\r') ? `${trimEnd(line.slice(0, -1))}\r` : trimEnd(line)))
        .join('\n')
        .replace(/=\r?\n/g, '')
        .replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** The decoded body, or null when the encoding is not known */
export function decodeBody(text: string, entity: Entity): string | null {
    const data = text.slice(entity.bodyStart, entity.bodyEnd);
    switch (entity.encoding) {
        case '7bit':
        case '8bit':
        case 'binary':
            return data;
        case 'base64':
            return decodeBase64(data);
        case 'quoted-printable':
            return decodeQuotedPrintable(data);
        default:
            return null;
    }
}

/** Finds the place in the encoded body that a decoded byte comes from */
export function encodedOffset(text: string, entity: Entity, index: number): number {
    if (entity.encoding === 'base64') {
        let digits = Math.floor((index * 4) / 3);
        for (let i = entity.bodyStart; i < entity.bodyEnd; i++) {
            if (/[A-Za-z0-9+/]/.test(text[i] as string) && digits-- === 0) {
                return i;
            }
        }
        return entity.bodyStart;
    }
    if (entity.encoding !== 'quoted-printable') {
        return entity.bodyStart + index;
    }
    let decoded = 0;
    for (let i = entity.bodyStart; i < entity.bodyEnd; decoded++) {
        while (text[i] === '=' && /^[ \t]*\r?\n/.test(text.slice(i + 1, i + 80))) {
            i = text.indexOf('\n', i) + 1;
        }
        if (decoded >= index) {
            return i;
        }
        i += text[i] === '=' && isHex(text.slice(i + 1, i + 3)) ? 3 : 1;
    }
    return entity.bodyStart;
}
