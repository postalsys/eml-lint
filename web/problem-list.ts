// The findings with the RFC paragraph behind each of them

import { describeRule, formatReference } from '../src/rfc/citations.js';
import type { Finding, LintResult, Severity } from '../src/types.js';
import { copy, el, severityIcon } from './dom.js';

export interface ProblemCallbacks {
    onPick(finding: number): void;
    onShowSource(): void;
    /** Goes to the place where key records can be pasted */
    onVerify(): void;
    /** The message uses LF line endings, and that is fine */
    onAllowLf(): void;
}

/** Joins the lines of prose, so that it can wrap where there is room. Grammar and tables stay as they are. */
export function reflow(text: string): string {
    const lines = text.split('\n');
    const isProse =
        lines.slice(0, -1).every(line => line.length > 45) &&
        !lines.some((line, index) => / {3,}\S/.test(line) || (index > 0 && /^\s{3}/.test(line)) || /\S\s+:?=\s/.test(line));
    return isProse ? lines.map(line => line.trim()).join(' ') : text;
}

/** The paragraph with the broken sentence marked in it. A quote can leave out line breaks and white space. */
export function markQuote(text: string, quote: string): (string | HTMLElement)[] {
    const pattern = quote
        .split(/\s+/)
        .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('\\s*');
    const match = new RegExp(pattern).exec(text);
    if (!match) {
        return [text];
    }
    return [text.slice(0, match.index), el('mark', {}, match[0]), text.slice(match.index + match[0].length)];
}

function citedText({ rule, rfc }: Finding): string {
    const { number, section, paragraph } = rfc;
    const cited = describeRule(rule).citations.find(entry => entry.number === number && entry.section === section && entry.paragraph === paragraph);
    return cited?.text ?? rfc.quote;
}

function toText(finding: Finding): string {
    const { line, column, severity, message, found, expected, rule, rfc } = finding;
    return [
        `${line}:${column} ${severity}: ${message}`,
        found && `Found: ${found}`,
        expected && `Expected: ${expected}`,
        `${formatReference(rfc)}: "${rfc.quote}"`,
        rfc.url,
        `Rule: ${rule}`
    ]
        .filter(Boolean)
        .join('\n');
}

export class ProblemList {
    private readonly container: HTMLElement;
    private readonly callbacks: ProblemCallbacks;
    private findings: readonly Finding[] = [];
    private items = new Map<number, HTMLElement>();
    private opened = -1;

    constructor(container: HTMLElement, callbacks: ProblemCallbacks) {
        this.container = container;
        this.callbacks = callbacks;
    }

    setResult(result: LintResult, hidden: ReadonlySet<Severity>): void {
        const { findings, errors, warnings, notes, truncated, signatures } = result;
        const unchecked = signatures.filter(({ status, keyName }) => status === 'unchecked' && keyName).length;
        this.findings = findings;
        this.items = new Map();
        this.opened = -1;
        findings.forEach((finding, index) => {
            if (!hidden.has(finding.severity)) {
                this.items.set(index, this.createItem(finding, index));
            }
        });
        const notListed = errors + warnings + notes - findings.length;
        const content: (Node | null)[] = [
            truncated ? el('p', { class: 'more' }, 'The message has too many parts to check all of them.') : null,
            ...this.items.values(),
            notListed ? el('p', { class: 'more' }, `${notListed} more problems of the same kinds are not listed.`) : null
        ];
        if (!findings.length) {
            content.push(
                el('div', { class: 'empty' }, el('strong', {}, 'No problems found'), el('p', {}, 'The message follows every rule that is checked here.'))
            );
        } else if (!this.items.size) {
            content.push(el('div', { class: 'empty' }, 'All problems are filtered out. Turn a filter back on to see them.'));
        }
        if (unchecked) {
            content.push(
                el(
                    'p',
                    { class: 'more' },
                    `${unchecked === 1 ? 'A signature is' : `${unchecked} signatures are`} not verified yet, because that needs the key from DNS. `,
                    el('button', { class: 'link', type: 'button', onclick: () => this.callbacks.onVerify() }, 'Paste the key')
                )
            );
        }
        this.container.replaceChildren(...content.filter(node => node !== null));
        this.container.scrollTop = 0;
    }

    open(index: number): void {
        this.toggle(this.opened, false);
        this.opened = index;
        this.toggle(index, true);
        const item = this.items.get(index);
        if (item) {
            const top = item.offsetTop - this.container.offsetTop;
            const { scrollTop, clientHeight } = this.container;
            if (top < scrollTop || top + item.offsetHeight > scrollTop + clientHeight) {
                this.container.scrollTop = Math.max(0, top - 60);
            }
        }
    }

    private toggle(index: number, isOpen: boolean): void {
        const item = this.items.get(index);
        if (!item) {
            return;
        }
        item.classList.toggle('open', isOpen);
        item.querySelector('button')?.setAttribute('aria-expanded', String(isOpen));
        item.querySelector('.det')?.remove();
        if (isOpen) {
            item.append(this.createDetails(this.findings[index] as Finding));
        }
    }

    private createItem(finding: Finding, index: number): HTMLElement {
        const { severity, message, line, column, rfc } = finding;
        return el(
            'article',
            { class: `p s-${severity}` },
            el(
                'button',
                { type: 'button', 'aria-expanded': 'false', onclick: () => this.callbacks.onPick(index) },
                severityIcon(severity),
                el('span', { class: 'ti' }, message),
                el('span', { class: 'ln' }, `${line}:${column}`),
                el('span', { class: 'ci' }, formatReference(rfc))
            )
        );
    }

    private createDetails(finding: Finding): HTMLElement {
        const { found, expected, rfc, rule } = finding;
        const copyButton: HTMLButtonElement = el('button', { class: 'link', type: 'button', onclick: () => void copy(copyButton, toText(finding)) }, 'Copy');
        const isWholeFile = rule === 'format/bare-cr-lf' && found === 'LF';
        return el(
            'div',
            { class: 'det' },
            found || expected
                ? el(
                      'dl',
                      { class: 'fe' },
                      ...(found ? [el('dt', {}, 'Found'), el('dd', {}, found)] : []),
                      ...(expected ? [el('dt', {}, 'Expected'), el('dd', {}, expected)] : [])
                  )
                : null,
            isWholeFile
                ? el(
                      'p',
                      {},
                      'Mail programs on macOS and Linux often store messages this way. ',
                      el('button', { class: 'link', type: 'button', onclick: () => this.callbacks.onAllowLf() }, 'Accept LF in this file')
                  )
                : null,
            el(
                'figure',
                { class: 'rfc' },
                el(
                    'figcaption',
                    {},
                    el('span', {}, `RFC ${rfc.number}, ${rfc.section} ${rfc.sectionTitle}`),
                    el('a', { href: rfc.url, target: '_blank', rel: 'noopener noreferrer' }, 'Read in full')
                ),
                el('blockquote', { tabindex: 0 }, ...markQuote(reflow(citedText(finding)), rfc.quote))
            ),
            el(
                'div',
                { class: 'rid' },
                el('code', {}, rule),
                el('button', { class: 'link narrow', type: 'button', onclick: () => this.callbacks.onShowSource() }, 'Show in message'),
                copyButton
            )
        );
    }
}
