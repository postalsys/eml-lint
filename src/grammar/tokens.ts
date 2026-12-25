// Lexical tokens of structured header fields, RFC 5322 section 3.2

export type TokenType = 'atom' | 'quoted' | 'comment' | 'space' | 'literal' | 'special';

export interface Token {
    type: TokenType;
    start: number;
    end: number;
    /** The characters as written */
    text: string;
    /** False for a quoted string, comment or domain literal without its closing character */
    closed: boolean;
}

export const isFiller = ({ type }: Token): boolean => type === 'space' || type === 'comment';

// atext plus every byte above 127, which RFC 6532 allows
const ATOM = /[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~\x80-\xff]+/y;
// Read as one atom also with characters in it that are not allowed there, which has a rule of its own
const ENCODED_WORD = /=\?[^? \t\r\n]+\?[bq]\?[^? \t\r\n]*\?=/iy;
const SPACE = /[ \t\r\n]+/y;
const CLOSERS: Record<string, string> = { '"': '"', '(': ')', '[': ']' };
const TYPES: Record<string, TokenType> = { '"': 'quoted', '(': 'comment', '[': 'literal' };

// Returns the offset after the closing character, or -1 when there is none
function findEnd(text: string, start: number, end: number): number {
    const open = text[start] as string;
    const close = CLOSERS[open];
    let depth = 0;
    for (let i = start; i < end; i++) {
        const char = text[i];
        if (char === '\\') {
            i++;
        } else if (open === '(' && char === '(') {
            depth++;
        } else if (char === close && i > start && (open !== '(' || --depth === 0)) {
            return i + 1;
        }
    }
    return -1;
}

export function tokenize(text: string, start: number, end: number, encodedWords = false): Token[] {
    const tokens: Token[] = [];
    let offset = start;
    const push = (type: TokenType, next: number, closed = true): void => {
        tokens.push({ type, start: offset, end: next, text: text.slice(offset, next), closed });
        offset = next;
    };
    // An unclosed quote or comment is one character long, so that the rest is still read. Remember it,
    // otherwise a field made of opening brackets would be searched to its end once for each of them.
    const unclosed = new Set<string>();

    while (offset < end) {
        const char = text[offset] as string;
        SPACE.lastIndex = ATOM.lastIndex = offset;
        const space = SPACE.exec(text);
        if (space) {
            push('space', Math.min(end, SPACE.lastIndex));
            continue;
        }
        ENCODED_WORD.lastIndex = offset;
        if (encodedWords && char === '=' && ENCODED_WORD.test(text) && ENCODED_WORD.lastIndex <= end) {
            push('atom', ENCODED_WORD.lastIndex);
            continue;
        }
        if (ATOM.test(text)) {
            push('atom', Math.min(end, ATOM.lastIndex));
            continue;
        }
        const type = TYPES[char];
        if (!type) {
            push('special', offset + 1);
            continue;
        }
        const next = unclosed.has(char) ? -1 : findEnd(text, offset, end);
        if (next === -1) {
            unclosed.add(char);
        }
        push(type, next === -1 ? offset + 1 : next, next !== -1);
    }
    return tokens;
}

/**
 * The value of a structured field with comments and line breaks turned into spaces. The length does
 * not change, so an index into the result is still an offset from the start of the value.
 */
export function blankComments(text: string, start: number, end: number): string {
    return tokenize(text, start, end)
        .map(token => (isFiller(token) ? ' '.repeat(token.end - token.start) : token.text))
        .join('');
}

/** Removes the quotes and quoted pairs of a quoted string, and the line breaks in it */
export function unquote(quoted: string): string {
    return quoted
        .replace(/^"|"$/g, '')
        .replace(/\r?\n/g, '')
        .replace(/\\([\s\S])/g, '$1');
}
