import type { Line, Source } from './source.js';

export interface Field {
    /** Field name as written */
    name: string;
    /** Field name in lowercase */
    key: string;
    start: number;
    nameEnd: number;
    /** First byte after the colon */
    valueStart: number;
    /** End of the value, before the line ending of its last line */
    valueEnd: number;
    /** Start of the next field */
    end: number;
    lines: Line[];
}

export interface HeaderSection {
    fields: Field[];
    /** Lines that are neither a field nor the continuation of one */
    strayLines: Line[];
    start: number;
    end: number;
    bodyStart: number;
    /** False when the body starts without an empty line in front of it */
    separated: boolean;
}

const FIELD = /^([^: \t\r\n][^:]*?)([ \t]*):/;

// How many lines in a row have to look like body text before the header is taken to have ended
const BODY_EVIDENCE = 3;

function readField(text: string, line: Line): Field | null {
    const match = FIELD.exec(text.slice(line.start, Math.min(line.end, line.start + 1000)));
    // a name with a space inside is a sentence with a colon in it, not a field
    if (!match || /[ \t]/.test(match[1] as string)) {
        return null;
    }
    const name = match[1] as string;
    return {
        name,
        key: name.toLowerCase(),
        start: line.start,
        nameEnd: line.start + name.length,
        valueStart: line.start + match[0].length,
        valueEnd: line.end,
        end: line.next,
        lines: [line]
    };
}

export function readHeader(source: Source, start: number, end: number): HeaderSection {
    const { text } = source;
    const section: HeaderSection = { fields: [], strayLines: [], start, end, bodyStart: end, separated: true };
    let stray: Line[] = [];
    let hasContentType = false;
    // The lines that did not look like fields turn out to be the start of the body
    const endAtStray = (): HeaderSection => {
        const first = stray[0] as Line;
        section.end = section.bodyStart = first.start;
        section.separated = false;
        return section;
    };

    for (const line of source.lines(start, end)) {
        if (line.end === line.start) {
            if (stray.length && !section.fields.length) {
                return endAtStray();
            }
            section.strayLines.push(...stray);
            section.end = line.start;
            section.bodyStart = line.next;
            return section;
        }
        const last = section.fields[section.fields.length - 1];
        if (/[ \t]/.test(text[line.start] as string) && last && !stray.length) {
            last.lines.push(line);
            last.valueEnd = line.end;
            last.end = line.next;
            continue;
        }
        const field = readField(text, line);
        if (field) {
            section.strayLines.push(...stray);
            stray = [];
            section.fields.push(field);
            hasContentType ||= field.key === 'content-type';
            continue;
        }
        stray.push(line);
        const isDelimiter = hasContentType && text.startsWith('--', line.start);
        if (stray.length >= BODY_EVIDENCE || isDelimiter) {
            return endAtStray();
        }
    }
    return stray.length ? endAtStray() : section;
}
