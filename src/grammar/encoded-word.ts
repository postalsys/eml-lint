// Encoded-words, RFC 2047

import { binaryToBytes, displayText, trim } from '../reader/source.js';
import { decoderFor, isStateful } from '../data/decoder.js';

export interface EncodedWord {
    start: number;
    end: number;
    charset: string;
    encoding: string;
    content: string;
}

const WORD = /=\?([^? \t\r\n]*)\?([^? \t\r\n]*)\?([^?]*)\?=/g;

/** Finds everything that has the outline of an encoded-word, valid or not */
export function findEncodedWords(text: string, start: number, end: number): EncodedWord[] {
    const words: EncodedWord[] = [];
    const value = text.slice(start, end);
    for (const match of value.matchAll(WORD)) {
        const [all, charset = '', encoding = '', content = ''] = match;
        words.push({ start: start + match.index, end: start + match.index + all.length, charset, encoding: encoding.toUpperCase(), content });
    }
    return words;
}

/** The charset without the language suffix of RFC 2231 section 5 */
export const charsetName = (word: EncodedWord): string => (word.charset.split('*')[0] as string).toLowerCase();

/** The bytes in the word, or null when the encoded text is not well formed */
export function decodeWordBytes(word: EncodedWord): Uint8Array<ArrayBuffer> | null {
    if (word.encoding === 'B') {
        if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(word.content)) {
            return null;
        }
        return binaryToBytes(atob(word.content));
    }
    if (word.encoding !== 'Q' || /=(?![0-9A-Fa-f]{2})/.test(word.content)) {
        return null;
    }
    return binaryToBytes(word.content.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))));
}

function decodeRun(words: EncodedWord[]): string {
    const parts = words.map(decodeWordBytes);
    const decoder = decoderFor(charsetName(words[0] as EncodedWord));
    if (!decoder || parts.includes(null)) {
        return words.map(({ charset, encoding, content }) => `=?${charset}?${encoding}?${content}?=`).join(' ');
    }
    return parts.map((part, i) => decoder.decode(part as Uint8Array<ArrayBuffer>, { stream: i < parts.length - 1 })).join('');
}

/** Decodes the encoded-words in a value for display. Adjacent words are joined, as section 6.2 asks. */
export function decodeWords(value: string): string {
    const words = findEncodedWords(value, 0, value.length);
    const output: string[] = [];
    let offset = 0;
    for (let i = 0; i < words.length;) {
        const first = words[i] as EncodedWord;
        const run = [first];
        while (words[i + run.length] && isSameRun(value, run[run.length - 1] as EncodedWord, words[i + run.length] as EncodedWord)) {
            run.push(words[i + run.length] as EncodedWord);
        }
        const gap = value.slice(offset, first.start);
        output.push(i > 0 && !trim(gap) ? '' : gap, decodeRun(run));
        offset = (run[run.length - 1] as EncodedWord).end;
        i += run.length;
    }
    return output.join('') + value.slice(offset);
}

function isSameRun(value: string, a: EncodedWord, b: EncodedWord): boolean {
    return !trim(value.slice(a.end, b.start)) && charsetName(a) === charsetName(b) && !isStateful(charsetName(a));
}

/** The value of a field for display: unfolded and decoded. Raw UTF-8 comes first, decoded text must not be decoded twice. */
export const displayValue = (value: string): string => decodeWords(displayText(trim(value.replace(/\r?\n/g, ''))));
