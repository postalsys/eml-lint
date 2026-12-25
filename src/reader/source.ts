// The raw message. Everything in the linter works on a "binary" string in which one character is one
// byte, so an index into the text is a byte offset into the file.

const CHUNK = 0x2000;

export function bytesToBinary(bytes: Uint8Array): string {
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
        chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]));
    }
    return chunks.join('');
}

export function binaryToBytes(binary: string): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Decodes a binary string as UTF-8, returns null when it is not valid UTF-8 */
export function decodeUtf8(binary: string): string | null {
    if (!hasHighBytes(binary)) {
        return binary;
    }
    try {
        return utf8.decode(binaryToBytes(binary));
    } catch {
        return null;
    }
}

export function hasHighBytes(binary: string): boolean {
    return /[\x80-\xff]/.test(binary);
}

/** Text for people: UTF-8 when it is valid, otherwise one character per byte */
export function displayText(binary: string): string {
    return decodeUtf8(binary) ?? binary;
}

/** Index of the last item that starts at an offset or before it, in a list that is sorted by start */
export function lastAtOrBefore(count: number, startOf: (index: number) => number, offset: number): number {
    let low = 0;
    let high = count - 1;
    while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (startOf(middle) <= offset) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    return low;
}

const isWhite = (code: number): boolean => code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a;

// The methods of String and \s also take 0xa0 for white space, which is the last byte of characters such as
// U+00E0 in UTF-8. ESLint does not allow them in this folder.

export function trimStart(value: string): string {
    let start = 0;
    while (start < value.length && isWhite(value.charCodeAt(start))) {
        start++;
    }
    return value.slice(start);
}

export function trimEnd(value: string): string {
    let end = value.length;
    while (end > 0 && isWhite(value.charCodeAt(end - 1))) {
        end--;
    }
    return value.slice(0, end);
}

export const trim = (value: string): string => trimStart(trimEnd(value));

/** A range without the white space at its ends */
export function trimSpan(text: string, start: number, end: number): { start: number; end: number } {
    const value = text.slice(start, end);
    const from = start + (value.length - trimStart(value).length);
    return { start: from, end: Math.max(from, start + trimEnd(value).length) };
}

export interface Line {
    start: number;
    /** End of the text, before the line ending */
    end: number;
    /** Start of the next line */
    next: number;
}

export class Source {
    readonly text: string;
    /** Number of CRLF, bare LF and bare CR in the file */
    readonly endings: { crlf: number; lf: number; cr: number };
    private readonly starts: number[] = [0];

    constructor(text: string) {
        this.text = text;
        this.endings = { crlf: 0, lf: 0, cr: 0 };
        this.indexLines();
    }

    // CRLF and bare LF end a line. A bare CR does so only in a file that has no other line endings.
    private indexLines(): void {
        const { text, endings, starts } = this;
        const crEndsLine = !text.includes('\n');
        const pattern = /\r\n|\n|\r/g;
        for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
            if (match[0] === '\r\n') {
                endings.crlf++;
            } else if (match[0] === '\n') {
                endings.lf++;
            } else {
                endings.cr++;
                if (!crEndsLine) {
                    continue;
                }
            }
            starts.push(pattern.lastIndex);
        }
    }

    /** The file uses LF for every line, the way mail is often stored on Unix */
    get usesLf(): boolean {
        return this.endings.lf > 0 && this.endings.crlf === 0;
    }

    get lineCount(): number {
        const last = this.starts[this.starts.length - 1] as number;
        return last === this.text.length ? this.starts.length - 1 : this.starts.length;
    }

    /** Index of the line that holds the offset, the first line is 0 */
    lineIndex(offset: number): number {
        return lastAtOrBefore(this.starts.length, index => this.starts[index] as number, offset);
    }

    line(index: number): Line {
        const start = this.starts[index] as number;
        const next = this.starts[index + 1] ?? this.text.length;
        let end = next;
        if (end > start && this.text[end - 1] === '\n') {
            end--;
        }
        if (end > start && this.text[end - 1] === '\r' && (end < next || this.endings.lf + this.endings.crlf === 0)) {
            end--;
        }
        return { start, end, next };
    }

    /** The lines in a range. The first and last line are cut to the range. */
    *lines(start: number, end: number): Generator<Line> {
        if (start >= end) {
            return;
        }
        for (let index = this.lineIndex(start); index < this.starts.length; index++) {
            const line = this.line(index);
            if (line.start >= end) {
                return;
            }
            yield { start: Math.max(line.start, start), end: Math.min(line.end, end), next: Math.min(line.next, end) };
        }
    }

    /** One based line and column, both counted in bytes */
    position(offset: number): { line: number; column: number } {
        const index = this.lineIndex(offset);
        return { line: index + 1, column: offset - (this.starts[index] as number) + 1 };
    }
}
