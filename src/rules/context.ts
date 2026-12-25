import { parseAddresses, type AddressList } from '../grammar/address.js';
import { reference, rulesMatching, type Citation, type RuleId } from '../rfc/citations.js';
import { catalog } from '../rfc/catalog.js';
import type { Field } from '../reader/header.js';
import { walk, type Entity, type Tree } from '../reader/message.js';
import { displayText, hasHighBytes, trimSpan, type Source } from '../reader/source.js';
import type { Finding, LintOptions, Severity } from '../types.js';

export interface Span {
    start: number;
    end: number;
}

export interface Details<R extends RuleId> {
    cite?: Citation<R>;
    found?: string | undefined;
    expected?: string | undefined;
    count?: number | undefined;
}

/** What to say about a repeated problem, `span` when the place to show is not the one that was found */
export interface Repeated<R extends RuleId> extends Details<R> {
    message: string;
    span?: Span;
}

const MAX_FOUND = 160;

/** Shortens a value and makes control characters visible */
export function excerpt(value: string): string {
    const text = displayText(value.length > MAX_FOUND ? value.slice(0, MAX_FOUND).replace(/[\x80-\xff]+$/, '') : value);
    const visible = text.replace(/\r?\n/g, ' ').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, char => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`);
    return value.length > MAX_FOUND ? `${visible}...` : visible;
}

export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

function expandRules(names: readonly string[] = []): RuleId[] {
    return names.flatMap(name => {
        const rules = rulesMatching(name);
        if (!rules.length) {
            throw new TypeError(`Unknown rule: ${name}`);
        }
        return rules;
    });
}

/** What the rules work with: the message, its tree and the list of findings */
export class Context {
    readonly source: Source;
    readonly text: string;
    readonly root: Entity;
    readonly entities: Entity[];
    /** The entities that are messages: the file itself and the messages inside it */
    readonly messages: Entity[];
    /** Start of lines whose length was reported by a rule that is more specific than the line length rules */
    readonly longLines = new Set<number>();
    readonly findings: Finding[] = [];
    readonly totals: Partial<Record<RuleId, number>> = {};
    private readonly options: LintOptions;
    private readonly addressCache = new Map<Field, AddressList>();
    private readonly off: ReadonlySet<RuleId>;

    constructor(source: Source, tree: Tree, options: LintOptions) {
        this.source = source;
        this.text = source.text;
        this.root = tree.root;
        this.entities = [...walk(tree.root)];
        this.messages = this.entities.filter(({ isMessage }) => isMessage);
        this.options = options;
        const on = new Set(expandRules(options.on));
        const optional = (Object.keys(catalog) as RuleId[]).filter(rule => catalog[rule].optional && !on.has(rule));
        this.off = new Set([...optional, ...expandRules(options.off)]);
    }

    get allowLf(): boolean {
        return !!this.options.allowLf;
    }

    isOn(rule: RuleId): boolean {
        return !this.off.has(rule);
    }

    report<R extends RuleId>(rule: R, span: Span, message: string, details: Details<R> = {}): void {
        const { severity } = catalog[rule];
        if (this.off.has(rule)) {
            return;
        }
        const total = (this.totals[rule] ?? 0) + 1;
        this.totals[rule] = total;
        if (total > (this.options.maxPerRule ?? 50)) {
            return;
        }
        const offset = Math.min(span.start, this.text.length);
        const { cite, ...rest } = details;
        this.findings.push({
            rule,
            severity,
            message,
            ...this.source.position(offset),
            offset,
            length: Math.max(0, Math.min(span.end, this.text.length) - offset),
            part: this.partAt(offset),
            ...rest,
            rfc: reference(rule, cite as string | undefined)
        });
    }

    /**
     * Reports a problem that tends to repeat, such as long lines, once for all its places. The message
     * can have {more} in it, which becomes ", and 3 more like it" when there are others. Only the first
     * place is kept, because a large file can have millions of them.
     */
    reportRepeated<R extends RuleId>(rule: R, spans: Iterable<Span>, describe: (first: Span) => Repeated<R>): void {
        let first: Span | undefined;
        let count = 0;
        for (const span of spans) {
            first ??= span;
            count++;
        }
        if (first) {
            const { message, span = first, ...details } = describe(first);
            const more = count > 1 ? `, and ${count - 1} more like it` : '';
            this.report(rule, span, message.replace('{more}', more), { ...(details as Details<R>), count: count > 1 ? count : undefined });
        }
    }

    /** The places in a range that match a pattern */
    *matches({ start, end }: Span, pattern: RegExp): Generator<Span> {
        for (const { index, 0: text } of this.text.slice(start, end).matchAll(pattern)) {
            yield { start: start + index, end: start + index + text.length };
        }
    }

    /** Number of findings with a severity, with the ones that are not listed */
    countOf(severity: Severity): number {
        const rules = Object.entries(this.totals) as [RuleId, number][];
        return rules.reduce((sum, [rule, total]) => (catalog[rule].severity === severity ? sum + total : sum), 0);
    }

    slice({ start, end }: Span): string {
        return this.text.slice(start, end);
    }

    value(field: Field): string {
        return this.text.slice(field.valueStart, field.valueEnd);
    }

    valueSpan(field: Field): Span {
        const span = trimSpan(this.text, field.valueStart, field.valueEnd);
        return span.start < span.end ? span : this.nameSpan(field);
    }

    nameSpan(field: Field): Span {
        return { start: field.start, end: field.nameEnd };
    }

    /** The first line of a body, to point at when a problem concerns the whole of it */
    bodySpan(entity: Entity): Span {
        const line = this.source.line(this.source.lineIndex(entity.bodyStart));
        return { start: entity.bodyStart, end: Math.max(entity.bodyStart, Math.min(line.end, entity.bodyEnd)) };
    }

    /** The place to report something missing from an entity: the given field, or the first line of its header */
    headerSpan(entity: Entity, field?: Field): Span {
        const target = field ?? entity.header.fields[0];
        return target ? { start: target.start, end: field ? target.valueEnd : target.nameEnd } : { start: entity.start, end: entity.start };
    }

    addresses(field: Field): AddressList {
        let list = this.addressCache.get(field);
        if (!list) {
            list = parseAddresses(this.text, field.valueStart, field.valueEnd);
            this.addressCache.set(field, list);
        }
        return list;
    }

    hasRawText(field: Field): boolean {
        return hasHighBytes(this.value(field));
    }

    private partAt(offset: number): string | null {
        let entity = this.root;
        for (let next: Entity | undefined = entity; next; next = entity.children.find(child => offset >= child.start && offset < child.bodyEnd)) {
            entity = next;
        }
        return entity.number;
    }
}
