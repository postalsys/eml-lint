// Address lists, RFC 5322 sections 3.4 and 4.4, with the group syntax RFC 6854 allows in From
//
// The parser never looks for an address inside a value that does not match the grammar. It reports
// the mismatch instead.

import { isFiller, tokenize, unquote, type Token } from './tokens.js';
import { trim } from '../reader/source.js';

export type AddressProblem =
    'syntax' | 'addr-spec' | 'unquoted-specials' | 'obsolete-route' | 'obsolete-spacing' | 'empty-element' | 'needless-quotes' | 'comment-as-name';

export interface AddressIssue {
    problem: AddressProblem;
    start: number;
    end: number;
    /** What exactly is wrong, for the message of the finding */
    detail: string;
}

export interface Mailbox {
    start: number;
    end: number;
    /** Display name without quotes, encoded-words are not decoded */
    name: string;
    local: string;
    domain: string;
    localStart: number;
    /** End of the domain */
    addressEnd: number;
    /** Tokens of the display name */
    phrase: Token[];
    /** False for a piece of the list that has no usable address */
    valid: boolean;
}

export interface AddressList {
    mailboxes: Mailbox[];
    groups: { name: string; start: number; end: number; size: number }[];
    comments: Token[];
    issues: AddressIssue[];
}

const isSpace = ({ type }: Token): boolean => type === 'space';
const isChar = (token: Token | undefined, char: string): boolean => token?.type === 'special' && token.text === char;
const isWord = ({ type, closed }: Token): boolean => type === 'atom' || (type === 'quoted' && closed);

/** What is between two commas. `comma` is the one before it, `afterGroup` is set for what follows a group. */
interface Element {
    tokens: Token[];
    comma: Token | null;
    afterGroup?: boolean;
}

function trimFiller(tokens: Token[]): Token[] {
    const first = tokens.findIndex(token => !isFiller(token));
    return first === -1 ? [] : tokens.slice(first, tokens.findLastIndex(token => !isFiller(token)) + 1);
}

const joinText = (tokens: Token[]): string =>
    trim(
        tokens
            .map(token => (token.type === 'quoted' ? unquote(token.text) : token.type === 'space' ? ' ' : token.type === 'comment' ? '' : token.text))
            .join('')
    );

class AddressParser {
    readonly list: AddressList = { mailboxes: [], groups: [], comments: [], issues: [] };

    issue(problem: AddressProblem, tokens: Token[], detail: string): void {
        const first = tokens[0];
        const last = tokens[tokens.length - 1];
        if (first && last) {
            this.list.issues.push({ problem, start: first.start, end: last.end, detail });
        }
    }

    /** Splits the tokens at commas and reads each element, collecting groups on the way */
    parseList(tokens: Token[], separator: Token | null): void {
        const elements: Element[] = [{ tokens: [], comma: separator }];
        let angle = false;
        let group: { name: Token[]; from: number } | null = null;
        // whether the current element has an @, so that it is not searched again for every colon
        let hasAt = false;
        const current = (): Token[] => (elements[elements.length - 1] as Element).tokens;

        for (const token of tokens) {
            if (isChar(token, '<') || isChar(token, '>')) {
                angle = token.text === '<';
            }
            if (!angle && isChar(token, ',')) {
                elements.push({ tokens: [], comma: token });
                hasAt = false;
            } else if (!angle && !group && isChar(token, ':') && current().length && !hasAt) {
                group = { name: trimFiller(current()), from: elements.length - 1 };
                this.checkPhrase(group.name);
                elements[elements.length - 1] = { tokens: [], comma: null };
            } else if (!angle && group && isChar(token, ';')) {
                this.closeGroup(group, elements.splice(group.from), token);
                group = null;
                elements.push({ tokens: [], comma: null, afterGroup: true });
                hasAt = false;
            } else {
                current().push(token);
                hasAt ||= isChar(token, '@');
            }
        }
        if (group) {
            this.issue('syntax', group.name, 'The group that starts here is not closed with a semicolon');
        }
        this.parseElements(elements, tokens);
    }

    private closeGroup(group: { name: Token[] }, elements: Element[], end: Token): void {
        const before = this.list.mailboxes.length;
        if (elements.length > 1 || trimFiller(elements[0]?.tokens ?? []).length) {
            this.parseElements(elements, []);
        }
        const start = group.name[0]?.start ?? end.start;
        this.list.groups.push({ name: joinText(group.name), start, end: end.end, size: this.list.mailboxes.length - before });
    }

    private parseElements(elements: Element[], all: Token[]): void {
        const trimmed = elements.map(({ tokens }) => trimFiller(tokens));
        // Up to here all elements are words only, so a long list of them is read once
        let phraseEnd = -1;
        let isName = false;
        for (let i = 0; i < elements.length; i++) {
            const tokens = trimmed[i] as Token[];
            if (elements[i]?.afterGroup) {
                this.issue('syntax', tokens, 'There is no comma between the group and this text');
            }
            if (!tokens.length) {
                if (elements[i]?.afterGroup) {
                    continue;
                }
                const comma = elements[i]?.comma ?? elements[i + 1]?.comma;
                if (comma) {
                    this.issue('empty-element', [comma], 'There is no address on one side of this comma');
                }
                continue;
            }
            // Words without an address before an element that has one: a comma in an unquoted name
            if (i > phraseEnd) {
                phraseEnd = i;
                while (phraseEnd < trimmed.length - 1 && this.isPhraseOnly(trimmed[phraseEnd] as Token[]) && trimmed[phraseEnd + 1]?.length) {
                    phraseEnd++;
                }
                isName = (trimmed[phraseEnd] as Token[]).some(token => isChar(token, '<'));
            }
            const last = phraseEnd;
            if (last > i && isName) {
                const target = trimmed[last] as Token[];
                const name = trimFiller(
                    target.slice(
                        0,
                        target.findIndex(token => isChar(token, '<'))
                    )
                );
                if (name.length) {
                    const pieces = trimmed.slice(i, last) as Token[][];
                    this.issue('unquoted-specials', [tokens[0] as Token, ...name], `The comma splits this name into ${pieces.length + 1} addresses`);
                    pieces.forEach(piece => this.addBroken(piece));
                    this.parseMailbox(target, elements[last]?.tokens ?? [], true);
                    i = last;
                    continue;
                }
            }
            this.parseMailbox(tokens, elements[i]?.tokens ?? [], false);
        }
        if (elements.length === 1 && !trimmed[0]?.length && !elements[0]?.comma && !this.list.groups.length) {
            this.issue('syntax', all, 'There is no address here');
        }
    }

    private isPhraseOnly(tokens: Token[]): boolean {
        return tokens.length > 0 && tokens.every(token => isWord(token) || isFiller(token) || isChar(token, '.'));
    }

    private addBroken(tokens: Token[]): void {
        const start = tokens[0]?.start ?? 0;
        const end = tokens[tokens.length - 1]?.end ?? start;
        this.list.mailboxes.push({
            start,
            end,
            name: joinText(tokens),
            local: '',
            domain: '',
            localStart: start,
            addressEnd: start,
            phrase: tokens,
            valid: false
        });
    }

    private parseMailbox(tokens: Token[], all: Token[], nameReported: boolean): void {
        const open = tokens.findIndex(token => isChar(token, '<'));
        if (open === -1) {
            this.parseBareAddress(tokens, all);
            return;
        }
        const close = tokens.findIndex((token, index) => index > open && isChar(token, '>'));
        if (close === -1) {
            this.issue('syntax', tokens, 'The angle bracket is not closed');
            this.addBroken(tokens);
            return;
        }
        const phrase = trimFiller(tokens.slice(0, open));
        const after = tokens.slice(close + 1).filter(token => !isFiller(token));
        if (after.length) {
            this.issue('syntax', after, 'There is text after the address');
        }
        if (!nameReported) {
            this.checkPhrase(phrase);
        }
        let address = tokens.slice(open + 1, close);
        const route = address.findIndex(token => isChar(token, ':'));
        if (route !== -1 && isChar(trimFiller(address)[0], '@')) {
            this.issue('obsolete-route', address.slice(0, route + 1), 'The address has a source route');
            address = address.slice(route + 1);
        }
        this.addAddress(address, phrase, tokens);
    }

    private parseBareAddress(tokens: Token[], all: Token[]): void {
        if (!tokens.some(token => isChar(token, '@'))) {
            this.issue('syntax', tokens, 'There is no address here');
            this.addBroken(tokens);
            return;
        }
        const last = tokens[tokens.length - 1] as Token;
        const comment = all.find(token => token.type === 'comment' && token.start >= last.end);
        if (this.addAddress(tokens, [], tokens) && comment && comment.text.length > 2) {
            this.issue('comment-as-name', [comment], 'The name is written as a comment');
        }
    }

    private addAddress(address: Token[], phrase: Token[], whole: Token[]): boolean {
        const tokens = trimFiller(address);
        const at = tokens.findLastIndex(token => isChar(token, '@'));
        const local = trimFiller(tokens.slice(0, Math.max(0, at)));
        const domain = trimFiller(tokens.slice(at + 1));
        const isSeveral = tokens.filter(token => isChar(token, '@')).length > 1;
        const reason =
            at === -1 ? 'There is no @ in the address' : isSeveral ? 'There is more than one @ and no comma between them' : this.addressError(local, domain);
        if (reason) {
            this.issue('addr-spec', tokens.length ? tokens : whole, reason);
            this.addBroken(whole);
            return false;
        }
        const outside = tokens.length !== address.length;
        if (outside || tokens.some(isFiller)) {
            this.issue('obsolete-spacing', address, 'The address has spaces or comments inside it');
        }
        this.checkLocalQuotes(local);
        const bare = (part: Token[]): string =>
            part
                .filter(token => !isFiller(token))
                .map(token => token.text)
                .join('');
        const first = whole[0] as Token;
        this.list.mailboxes.push({
            start: first.start,
            end: (whole[whole.length - 1] as Token).end,
            name: joinText(phrase),
            local: bare(local),
            domain: bare(domain),
            localStart: (local[0] as Token).start,
            addressEnd: (domain[domain.length - 1] as Token).end,
            phrase,
            valid: true
        });
        return true;
    }

    private addressError(local: Token[], domain: Token[]): string | null {
        if (!local.length) {
            return 'There is nothing before the @';
        }
        if (!domain.length) {
            return 'There is no domain after the @';
        }
        const unclosed = [...local, ...domain].find(({ closed }) => !closed);
        if (unclosed) {
            return `The ${unclosed.text} is not closed`;
        }
        if (!isDotted(local, isWord)) {
            return 'The part before the @ is not valid';
        }
        const literal = domain.length === 1 && domain[0]?.type === 'literal';
        return literal || isDotted(domain, ({ type }) => type === 'atom') ? null : 'The domain is not valid';
    }

    private checkLocalQuotes(local: Token[]): void {
        const [token] = local;
        if (
            local.length === 1 &&
            token?.type === 'quoted' &&
            /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/.test(unquote(token.text))
        ) {
            this.issue('needless-quotes', [token], 'The quotes are not needed');
        }
    }

    private checkPhrase(phrase: Token[]): void {
        const specials = phrase.filter(token => !isWord(token) && !isFiller(token));
        const first = specials[0];
        if (!first) {
            return;
        }
        const characters = [...new Set(specials.map(({ text }) => text[0] as string))].join(' ');
        if (!first.closed && specials.length === 1) {
            this.issue('syntax', phrase, `The ${first.text} in the name is not closed`);
            return;
        }
        this.issue('unquoted-specials', phrase, `The name has ${characters} in it and is not in quotes`);
    }
}

// word *("." word), with the white space and comments that obs-local-part and obs-domain allow
function isDotted(tokens: Token[], accept: (token: Token) => boolean): boolean {
    const parts = tokens.filter(token => !isFiller(token));
    return parts.length % 2 === 1 && parts.every((token, index) => (index % 2 ? isChar(token, '.') : accept(token)));
}

export function parseAddresses(text: string, start: number, end: number): AddressList {
    const parser = new AddressParser();
    const tokens = tokenize(text, start, end, true);
    if (tokens.every(isSpace)) {
        parser.list.issues.push({ problem: 'syntax', start, end: start, detail: 'The field is empty' });
        return parser.list;
    }
    parser.parseList(tokens, null);
    parser.list.comments = tokens.filter(({ type }) => type === 'comment');
    return parser.list;
}
