// Message identifiers, RFC 5322 section 3.6.4

import { isFiller, tokenize } from './tokens.js';

export interface MessageId {
    start: number;
    end: number;
    text: string;
    /** strict: matches msg-id. obsolete: only valid with the forms of section 4.5.4. invalid: neither */
    form: 'strict' | 'obsolete' | 'invalid';
}

export interface MessageIdList {
    ids: MessageId[];
    /** Anything between the identifiers that is not white space or a comment */
    extra: { start: number; end: number }[];
}

const ATEXT = "[A-Za-z0-9!#$%&'*+\\-/=?^_`{|}~\\x80-\\xff]+";
const DOT_ATOM = `${ATEXT}(?:\\.${ATEXT})*`;
const STRICT = new RegExp(`^<${DOT_ATOM}@(?:${DOT_ATOM}|\\[[!-Z^-~\\x80-\\xff]*\\])>$`);

function classify(text: string): MessageId['form'] {
    if (STRICT.test(text)) {
        return 'strict';
    }
    // the obsolete forms allow quoted strings on the left, and comments and white space between tokens
    const bare = tokenize(text, 0, text.length)
        .filter(token => !isFiller(token))
        .map(({ type, text: value }) => (type === 'quoted' ? 'q' : value))
        .join('');
    return STRICT.test(bare) ? 'obsolete' : 'invalid';
}

export function parseMessageIds(text: string, start: number, end: number): MessageIdList {
    const list: MessageIdList = { ids: [], extra: [] };
    const value = text.slice(start, end);
    let offset = 0;
    const addExtra = (from: number, to: number): void => {
        const tokens = tokenize(text, start + from, start + to).filter(token => !isFiller(token));
        const first = tokens[0];
        if (first) {
            list.extra.push({ start: first.start, end: (tokens[tokens.length - 1] as typeof first).end });
        }
    };
    while (offset < value.length) {
        const open = value.indexOf('<', offset);
        const close = open === -1 ? -1 : value.indexOf('>', open);
        if (close === -1) {
            addExtra(offset, value.length);
            break;
        }
        addExtra(offset, open);
        const id = value.slice(open, close + 1);
        list.ids.push({ start: start + open, end: start + close + 1, text: id, form: classify(id) });
        offset = close + 1;
    }
    return list;
}
