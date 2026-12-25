// Tag lists of DKIM and ARC fields and of key records, RFC 6376 section 3.2

import { trim, trimEnd, trimStart } from '../reader/source.js';

export interface Tag {
    name: string;
    value: string;
    start: number;
    end: number;
}

export interface TagList {
    tags: Map<string, Tag>;
    duplicates: Tag[];
    malformed: { start: number; end: number }[];
}

export function parseTagList(text: string, start: number, end: number): TagList {
    const list: TagList = { tags: new Map(), duplicates: [], malformed: [] };
    let offset = start;
    const segments = text.slice(start, end).split(';');
    segments.forEach((segment, index) => {
        const indent = segment.length - trimStart(segment).length;
        const from = offset + indent;
        const to = offset + trimEnd(segment).length;
        offset += segment.length + 1;
        if (!trim(segment)) {
            // one semicolon at the end is allowed
            if (index < segments.length - 1 || index === 0) {
                list.malformed.push({ start: from, end: Math.min(end, from + 1) });
            }
            return;
        }
        const match = /^([A-Za-z][A-Za-z0-9_]*)[ \t\r\n]*=[ \t\r\n]*([\s\S]*)$/.exec(trim(segment));
        if (!match) {
            list.malformed.push({ start: from, end: to });
            return;
        }
        const tag: Tag = { name: match[1] as string, value: match[2] as string, start: from, end: to };
        if (list.tags.has(tag.name)) {
            list.duplicates.push(tag);
        } else {
            list.tags.set(tag.name, tag);
        }
    });
    return list;
}

/** A tag value without the folding white space that base64 values and lists may have */
export function compactTag(list: TagList, name: string): string | undefined {
    return list.tags.get(name)?.value.replace(/[ \t\r\n]+/g, '');
}
