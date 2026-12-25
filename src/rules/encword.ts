// Encoded-words

import { charsetName, decodeWordBytes, findEncodedWords, type EncodedWord } from '../grammar/encoded-word.js';
import { tokenize, type TokenType } from '../grammar/tokens.js';
import { isRegistered, isStateful, isValidText } from '../data/decoder.js';
import type { Field } from '../reader/header.js';
import type { Line } from '../reader/source.js';
import { excerpt, type Context } from './context.js';
import { fieldKind } from './fields.js';
import { trim } from '../reader/source.js';

const MAX_WORD = 75;
const MAX_LINE = 76;

export function checkEncodedWords(context: Context): void {
    for (const entity of context.entities) {
        for (const field of entity.header.fields) {
            // Most fields have none, and the checks below are not free
            if (context.value(field).includes('=?')) {
                checkField(context, field);
            }
        }
    }
}

/** An encoded-word and what is around it. A field can have thousands, so all of them are found in one pass. */
interface PlacedWord extends EncodedWord {
    /** The type of the token that the word starts in, null in unstructured fields */
    token: TokenType | null;
    inAngle: boolean;
}

function placeWords(context: Context, field: Field): PlacedWord[] {
    const { text } = context;
    const isStructured = fieldKind(field.key) !== 'text';
    const tokens = isStructured ? tokenize(text, field.valueStart, field.valueEnd) : [];
    let index = 0;
    let offset = field.valueStart;
    let inAngle = false;
    return findEncodedWords(text, field.valueStart, field.valueEnd).map(word => {
        while ((tokens[index]?.end ?? Infinity) <= word.start) {
            index++;
        }
        const gap = text.slice(offset, word.start);
        const open = gap.lastIndexOf('<');
        const close = gap.lastIndexOf('>');
        inAngle = open === close ? inAngle : open > close;
        offset = word.start;
        return { ...word, token: tokens[index]?.type ?? null, inAngle };
    });
}

function checkField(context: Context, field: Field): void {
    const words = placeWords(context, field);
    const usable = words.filter(word => checkPlace(context, field, word));
    checkUnfinished(context, field, words);
    checkLines(context, field, words, new Set(usable));
    const decoded = checkWords(context, usable);
    checkSeparation(context, field, usable);
    checkCharacters(context, decoded);
}

// Returns false when the word is where none may be, which makes its other problems irrelevant
function checkPlace(context: Context, field: Field, word: PlacedWord): boolean {
    const found = excerpt(context.slice(word));
    const kind = fieldKind(field.key);
    if (kind === 'received') {
        context.report('encword/in-received', word, 'Received must not have encoded-words', { found });
        return false;
    }
    if (kind === 'parameters') {
        context.report('encword/in-parameter', word, `${field.name} has an encoded-word in a parameter`, { found, expected: "name*=utf-8''..." });
        return false;
    }
    if (kind !== 'address' && kind !== 'phrases') {
        return true;
    }
    if (word.token === 'quoted') {
        context.report('encword/in-quoted-string', word, 'The encoded-word is inside quotes, so it is not decoded', {
            found,
            expected: 'the same without quotes'
        });
        return false;
    }
    if (
        kind === 'address' &&
        (word.inAngle || touchesAt(context.text, word.end, 1, field.valueEnd) || touchesAt(context.text, word.start - 1, -1, field.valueStart - 1))
    ) {
        context.report('encword/in-addr-spec', word, 'The address itself has an encoded-word in it', { found });
        return false;
    }
    if (word.token !== 'comment') {
        checkPhraseCharacters(context, word);
    }
    return true;
}

// Longer than any address, so that a long value without spaces is not read again for each of its words
const MAX_ADDRESS = 500;

// Whether there is an @ before the next character that ends an address
function touchesAt(text: string, from: number, step: 1 | -1, limit: number): boolean {
    for (let i = from; i !== limit && Math.abs(i - from) < MAX_ADDRESS; i += step) {
        const char = text[i] as string;
        // the colon is the one after the name of a group
        if (char === '@' || /[ \t\r\n,:;<>"]/.test(char)) {
            return char === '@';
        }
    }
    return false;
}

function checkPhraseCharacters(context: Context, word: EncodedWord): void {
    const wrong = word.encoding === 'Q' ? /[^ \t\r\nA-Za-z0-9!*+\-/=_]/.exec(word.content) : null;
    if (wrong) {
        const code = wrong[0].charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
        const message = `The encoded-word in this name has a ${excerpt(wrong[0])} that must be encoded`;
        context.report('encword/phrase-chars', word, message, { found: excerpt(wrong[0]), expected: `=${code}` });
    }
}

type WordRule = 'encword/whitespace' | 'encword/malformed' | 'charset/unregistered';

// What is wrong with a word by itself, null when it can be decoded
function findProblem(word: EncodedWord): { rule: WordRule; message: string; expected?: string } | null {
    const malformed = (what: string) => ({ rule: 'encword/malformed', message: `The encoded-word has ${what}`, expected: '=?charset?B?text?=' }) as const;
    const charset = charsetName(word);
    if (/[ \t\r\n]/.test(word.content)) {
        const expected = word.encoding === 'Q' ? '_ or =20 for a space' : 'no white space';
        return { rule: 'encword/whitespace', message: 'The encoded-word has white space in it', expected };
    }
    if (!charset) {
        return malformed('no character set');
    }
    if (!/^[BQ]$/.test(word.encoding)) {
        return malformed(`the unknown encoding "${excerpt(word.encoding)}"`);
    }
    if (!word.content) {
        return malformed('no text');
    }
    if (!decodeWordBytes(word)) {
        return malformed(`text that is not valid ${word.encoding === 'B' ? 'base64' : 'quoted-printable'}`);
    }
    return isRegistered(charset)
        ? null
        : { rule: 'charset/unregistered', message: `"${excerpt(charset)}" is not a registered character set`, expected: 'utf-8' };
}

// Returns the words that can be decoded. A field often has many words with the same problem.
function checkWords(context: Context, words: EncodedWord[]): EncodedWord[] {
    const problems = new Map<string, { problem: NonNullable<ReturnType<typeof findProblem>>; words: EncodedWord[] }>();
    const decodable = words.filter(word => {
        const problem = findProblem(word);
        if (problem) {
            const entry = problems.get(problem.message) ?? { problem, words: [] };
            entry.words.push(word);
            problems.set(problem.message, entry);
        }
        return !problem;
    });
    for (const { problem, words: wrong } of problems.values()) {
        const { rule, message, expected } = problem;
        context.reportRepeated(rule, wrong, first => ({ message: `${message}{more}`, found: excerpt(context.slice(first)), expected }));
    }
    return decodable;
}

// The start of an encoded-word that never ends
function checkUnfinished(context: Context, field: Field, words: EncodedWord[]): void {
    let index = 0;
    for (const match of context.value(field).matchAll(/=\?[A-Za-z0-9_-]+(?:\*[A-Za-z0-9-]+)?\?[BbQq]\?[^ \t\r\n?]*/g)) {
        const start = field.valueStart + match.index;
        while ((words[index]?.end ?? Infinity) <= start) {
            index++;
        }
        if (start < (words[index]?.start ?? Infinity)) {
            const message = 'The encoded-word has no ?= at its end';
            context.report('encword/malformed', { start, end: start + match[0].length }, message, {
                found: excerpt(match[0]),
                expected: `${excerpt(match[0].slice(0, 40))}?=`
            });
        }
    }
}

function checkLines(context: Context, field: Field, words: EncodedWord[], usable: Set<EncodedWord>): void {
    const longLines: Line[] = [];
    let index = 0;
    for (const line of field.lines) {
        const from = index;
        while ((words[index]?.start ?? Infinity) < line.end) {
            index++;
        }
        const inLine = words.slice(from, index);
        if (!inLine.length || line.end - line.start <= MAX_LINE) {
            continue;
        }
        if (context.isOn('encword/line-length')) {
            context.longLines.add(line.start);
        }
        // a word that is too long, or that should not be there, makes the line long too
        if (inLine.every(word => word.end - word.start <= MAX_WORD && usable.has(word))) {
            longLines.push(line);
        }
    }
    context.reportRepeated('encword/line-length', longLines, ({ start, end }) => ({
        message: `${field.name} has a line of ${end - start} characters with an encoded-word on it{more}`,
        expected: `at most ${MAX_LINE} characters`
    }));
    for (const word of usable) {
        if (word.end - word.start > MAX_WORD) {
            context.report('encword/length', word, `The encoded-word is ${word.end - word.start} characters long`, {
                expected: `at most ${MAX_WORD} characters`
            });
        }
    }
}

const isSpace = (char: string | undefined): boolean => char === undefined || /[ \t\r\n]/.test(char);

function checkSeparation(context: Context, field: Field, words: PlacedWord[]): void {
    let previousEnd = -1;
    for (const word of words) {
        const inComment = word.token === 'comment';
        const before = word.start > field.valueStart ? context.text[word.start - 1] : undefined;
        const after = word.end < field.valueEnd ? context.text[word.end] : undefined;
        const clearBefore = isSpace(before) || (inComment && before === '(') || word.start === previousEnd;
        const clearAfter = isSpace(after) || (inComment && after === ')');
        if (!clearBefore || !clearAfter) {
            const message = `There is no space ${clearAfter ? 'before' : 'after'} the encoded-word`;
            context.report('encword/not-separated', word, message, {
                cite: word.token && !inComment ? 'phrase' : 'default',
                found: excerpt(trim(context.text.slice(word.start - 1, word.end + 1)))
            });
        }
        previousEnd = word.end;
    }
}

// Each word has to hold whole characters. Text that is only valid when two words are joined was split.
function checkCharacters(context: Context, words: EncodedWord[]): void {
    let split = -1;
    words.forEach((word, index) => {
        const charset = charsetName(word);
        const bytes = decodeWordBytes(word);
        if (index === split || !bytes || isStateful(charset) || isValidText(bytes, charset) !== false) {
            return;
        }
        const next = words[index + 1];
        const nextBytes = next && charsetName(next) === charset ? decodeWordBytes(next) : null;
        if (nextBytes && isSplit(bytes, nextBytes, charset)) {
            split = index + 1;
            context.report('encword/split-char', word, 'A character starts in this encoded-word and ends in the next one', {
                found: excerpt(context.slice(word))
            });
        } else {
            context.report('encword/malformed', word, `The text of the encoded-word is not valid ${charset}`, { found: excerpt(context.slice(word)) });
        }
    });
}

function isSplit(bytes: Uint8Array<ArrayBuffer>, next: Uint8Array<ArrayBuffer>, charset: string): boolean {
    if (charset === 'utf-8') {
        // the next word starts with a continuation byte, whatever else may be wrong in it
        return ((next[0] ?? 0) & 0xc0) === 0x80;
    }
    return isValidText(new Uint8Array([...bytes, ...next]), charset) === true;
}
