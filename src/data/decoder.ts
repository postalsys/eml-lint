// Character decoding with the TextDecoder of the platform

import { registeredCharsets } from './charsets.js';

// These switch between character sets with escape sequences, and each encoded-word starts over
const STATEFUL = /^(?:iso-2022-|hz-gb-2312|utf-7|unicode-1-1-utf-7)/;

export const isStateful = (charset: string): boolean => STATEFUL.test(charset);

export const isRegistered = (charset: string): boolean => registeredCharsets.has(charset) || charset.startsWith('x-');

/** A decoder for the charset, or null when the platform does not know it */
export function decoderFor(charset: string, fatal = false): TextDecoder | null {
    try {
        return new TextDecoder(charset, { fatal, ignoreBOM: fatal });
    } catch {
        return null;
    }
}

export const isAsciiName = (charset: string): boolean =>
    /^(?:us-ascii|ascii|ansi_x3\.4-19(?:68|86)|iso646-us|iso_646\.irv:1991|us|cp367|ibm367)$/.test(charset);

/**
 * Whether the bytes are valid in the charset. Null means it cannot be told: the platform has no
 * decoder, or every byte is valid.
 */
export function isValidText(bytes: Uint8Array<ArrayBuffer>, charset: string): boolean | null {
    if (isAsciiName(charset)) {
        return bytes.every(byte => byte < 0x80);
    }
    const decoder = decoderFor(charset, true);
    if (!decoder) {
        return null;
    }
    try {
        decoder.decode(bytes);
        return true;
    } catch {
        return false;
    }
}
