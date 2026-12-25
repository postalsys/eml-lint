// The raw message with line numbers, the colors of its parts and the findings. Long lines are broken
// into rows of a fixed height, so the position of any row is known without rendering the others.

import { displayText, lastAtOrBefore, type Line, type Source } from '../src/reader/source.js';
import type { Finding, Severity } from '../src/types.js';
import { el, severityIcon } from './dom.js';
import type { Outline } from './outline.js';

const ROW = 20;
// Up to this many rows all of them are rendered, which keeps the search and selection of the browser
const RENDER_ALL = 3000;
const OVERSCAN = 30;
// Browsers limit the height of an element. A message with more rows than fit scrolls faster.
const MAX_HEIGHT = 15000000;
// A finding that covers a whole part is underlined only at its start
const MAX_LINES = 100;
const RANK: Record<Severity, number> = { error: 0, warning: 1, note: 2 };

interface Span {
    start: number;
    end: number;
}

interface Mark extends Span {
    index: number;
    severity: Severity;
}

export interface SourceData {
    source: Source;
    outline: Outline;
    findings: readonly Finding[];
}

export interface SourceCallbacks {
    onPick(finding: number): void;
    /** Shows the rule of the picked finding, where there is no room for it next to the source */
    onExplain(): void;
}

export class SourceView {
    private readonly scroller: HTMLElement;
    private readonly map: HTMLCanvasElement;
    private readonly callbacks: SourceCallbacks;
    private readonly sizer = el('div', { class: 'src' });
    private readonly rows = el('div', { class: 'rows' });
    private readonly probe = el('span', { class: 'probe', 'aria-hidden': 'true' }, '0'.repeat(100));
    private data: SourceData | null = null;
    private hidden: ReadonlySet<Severity> = new Set();
    private marks = new Map<number, Mark[]>();
    /** Number of the first row of each line, and of the end */
    private rowStarts = new Uint32Array(1);
    private columns = 80;
    private selected = -1;
    private match: Span | null = null;
    /** Height of the note below the selected line */
    private noteHeight = 0;
    private rendered = '';

    constructor(scroller: HTMLElement, map: HTMLCanvasElement, callbacks: SourceCallbacks) {
        this.scroller = scroller;
        this.map = map;
        this.callbacks = callbacks;
        this.sizer.append(this.probe, this.rows);
        scroller.addEventListener('scroll', () => this.isActive && this.render(), { passive: true });
        this.rows.addEventListener('click', event => this.click(event));
        map.addEventListener('click', event => this.clickMap(event));
        new ResizeObserver(() => this.isActive && this.layout()).observe(scroller);
    }

    private get isActive(): boolean {
        return this.sizer.isConnected && this.scroller.clientHeight > 0;
    }

    /** Puts the source into the pane, in place of what is there */
    show(): void {
        this.scroller.replaceChildren(this.sizer);
        this.layout();
    }

    setData(data: SourceData): void {
        this.data = data;
        this.selected = -1;
        this.match = null;
        this.indexMarks();
        this.columns = 0;
        this.layout();
    }

    setHidden(hidden: ReadonlySet<Severity>): void {
        this.hidden = hidden;
        this.indexMarks();
        this.refresh();
    }

    select(finding: number): void {
        this.selected = finding;
        this.noteHeight = 0;
        this.refresh();
        // the note has its height only now
        this.refresh();
    }

    setMatch(match: Span | null): void {
        this.match = match;
        this.refresh();
    }

    /** Scrolls until the offset can be seen. `top` puts it at the top, otherwise it only moves when it has to. */
    reveal(offset: number, top = false): void {
        if (!this.data || !this.isActive) {
            return;
        }
        const position = this.rowTop(this.rowAt(offset));
        const { clientHeight } = this.scroller;
        const current = this.scrollPosition;
        if (top || position < current + ROW || position > current + clientHeight - 5 * ROW) {
            this.scrollTo(position - (top ? 0 : clientHeight / 3));
        }
        this.render();
    }

    private indexMarks(): void {
        this.marks = new Map();
        const { source, findings } = this.data ?? { findings: [] };
        findings.forEach(({ offset, length, severity }, index) => {
            if (!source || this.hidden.has(severity)) {
                return;
            }
            const mark = { start: offset, end: offset + length, index, severity };
            const first = source.lineIndex(offset);
            const last = length ? source.lineIndex(offset + length - 1) : first;
            for (let line = first; line <= Math.min(last, first + MAX_LINES); line++) {
                const marks = this.marks.get(line) ?? [];
                marks.push(mark);
                this.marks.set(line, marks);
            }
        });
    }

    private layout(): void {
        if (!this.data || !this.isActive) {
            return;
        }
        const { source } = this.data;
        const character = this.probe.getBoundingClientRect().width / 100;
        const gutter = Number.parseFloat(getComputedStyle(this.sizer).getPropertyValue('--gutter'));
        const columns = Math.max(20, Math.floor((this.scroller.clientWidth - gutter) / character));
        if (columns !== this.columns) {
            this.columns = columns;
            const { lineCount } = source;
            this.rowStarts = new Uint32Array(lineCount + 1);
            for (let line = 0; line < lineCount; line++) {
                const { start, end } = source.line(line);
                this.rowStarts[line + 1] = (this.rowStarts[line] as number) + Math.max(1, Math.ceil((end - start) / columns));
            }
        }
        this.refresh();
    }

    private refresh(): void {
        this.rendered = '';
        if (this.isActive) {
            this.render();
        }
    }

    private get rowCount(): number {
        return this.rowStarts[this.rowStarts.length - 1] as number;
    }

    private get selectedLine(): number {
        const finding = this.data?.findings[this.selected];
        return finding && !this.hidden.has(finding.severity) ? finding.line - 1 : -1;
    }

    /** First row below the note, -1 without a note */
    private get noteRow(): number {
        return this.selectedLine === -1 ? -1 : (this.rowStarts[Math.min(this.selectedLine + 1, this.rowStarts.length - 1)] as number);
    }

    private rowTop(row: number): number {
        return row * ROW + (this.noteRow !== -1 && row >= this.noteRow ? this.noteHeight : 0);
    }

    private get fullHeight(): number {
        return this.rowCount * ROW + this.noteHeight + 60;
    }

    /** How much further the content moves than the scroll bar, 1 unless the message is extremely long */
    private get scale(): number {
        const { clientHeight } = this.scroller;
        return Math.max(1, (this.fullHeight - clientHeight) / Math.max(1, Math.min(this.fullHeight, MAX_HEIGHT) - clientHeight));
    }

    private get scrollPosition(): number {
        return this.scroller.scrollTop * this.scale;
    }

    private scrollTo(position: number): void {
        this.sizer.style.height = `${Math.min(this.fullHeight, MAX_HEIGHT)}px`;
        this.scroller.scrollTop = Math.max(0, position) / this.scale;
    }

    private lineOfRow(row: number): number {
        return lastAtOrBefore(this.rowStarts.length - 1, index => this.rowStarts[index] as number, row);
    }

    private rowAt(offset: number): number {
        const { source } = this.data as SourceData;
        const index = Math.min(source.lineIndex(offset), source.lineCount - 1);
        const line = source.line(Math.max(0, index));
        const row = Math.floor(Math.max(0, Math.min(offset, line.end - 1) - line.start) / this.columns);
        return (this.rowStarts[Math.max(0, index)] as number) + row;
    }

    private render(): void {
        const { data, scroller } = this;
        if (!data) {
            return;
        }
        this.sizer.style.height = `${Math.min(this.fullHeight, MAX_HEIGHT)}px`;
        const position = this.scrollPosition;
        const all = this.rowCount <= RENDER_ALL;
        const first = all ? 0 : Math.max(0, Math.floor((position - this.noteHeight) / ROW) - OVERSCAN);
        const last = all ? this.rowCount : Math.min(this.rowCount, Math.ceil((position + scroller.clientHeight) / ROW) + OVERSCAN);
        const key = `${first} ${last}`;
        if (key !== this.rendered) {
            this.rendered = key;
            this.renderRows(data, first, last);
        }
        this.rows.style.transform = `translateY(${scroller.scrollTop - position + this.rowTop(first)}px)`;
        this.drawMap();
    }

    private renderRows({ source, outline }: SourceData, first: number, last: number): void {
        const content = document.createDocumentFragment();
        for (let row = first; row < last;) {
            const index = this.lineOfRow(row);
            const line = source.line(index);
            const firstOfLine = this.rowStarts[index] as number;
            const color = outline.nodeAt(line.start).color;
            const marks = this.marks.get(index) ?? [];
            const isSelected = index === this.selectedLine;
            const lineEnd = this.rowStarts[index + 1] as number;
            for (; row < Math.min(last, lineEnd); row++) {
                content.append(this.createRow({ line, index, piece: row - firstOfLine, isLast: row === lineEnd - 1, color, marks, isSelected }));
            }
            if (isSelected && row === lineEnd) {
                content.append(this.createNote(color));
            }
        }
        this.rows.replaceChildren(content);
        const note = this.rows.querySelector<HTMLElement>('.lens');
        if (note) {
            this.noteHeight = note.offsetHeight;
        }
    }

    private createRow(options: { line: Line; index: number; piece: number; isLast: boolean; color: number; marks: Mark[]; isSelected: boolean }): HTMLElement {
        const { line, index, piece, isLast, color, marks, isSelected } = options;
        const [top] = piece ? [] : [...marks].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
        const text = el('span', { class: 'tx' }, ...this.createText(line, piece, isLast, marks));
        return el(
            'div',
            { class: `row c${color}${isSelected ? ' on' : ''}${marks.length ? ' has' : ''}`, 'data-line': index },
            el('span', { class: 'n' }, piece ? '' : String(index + 1)),
            el('span', { class: 'g' }, top && severityIcon(top.severity)),
            text
        );
    }

    // Rows are cut by bytes. A character never needs more columns than it has bytes, so a row always fits.
    private cut(line: Line, piece: number): number {
        const { text } = (this.data as SourceData).source;
        let offset = Math.min(line.end, line.start + piece * this.columns);
        if (piece) {
            for (let i = 0; i < 3 && offset < line.end && (text.charCodeAt(offset) & 0xc0) === 0x80; i++) {
                offset++;
            }
        }
        return offset;
    }

    private createText(line: Line, piece: number, isLast: boolean, marks: Mark[]): Node[] {
        const { source, outline } = this.data as SourceData;
        const start = this.cut(line, piece);
        const end = isLast ? line.end : this.cut(line, piece + 1);
        const { text } = source;
        const node = outline.nodeAt(line.start);
        const isHeader = line.start < node.part.bodyOffset && line.start >= node.part.offset;
        const name = isHeader && !piece ? /^[!-9;-~]+:/.exec(text.slice(start, Math.min(end, start + 200))) : null;
        const nameEnd = name ? start + name[0].length : start;
        const isDelimiter = !isHeader && node.children.length > 0 && text.startsWith('--', line.start);

        const cuts = new Set([start, end, nameEnd]);
        for (const span of this.match ? [...marks, this.match] : marks) {
            cuts.add(Math.min(end, Math.max(start, span.start)));
            cuts.add(Math.min(end, Math.max(start, span.end)));
        }
        const offsets = [...cuts].sort((a, b) => a - b);
        const nodes: Node[] = [];
        for (let i = 0; i + 1 < offsets.length; i++) {
            const from = offsets[i] as number;
            const to = offsets[i + 1] as number;
            const classes = [to <= nameEnd ? 'hn' : '', isDelimiter ? 'bd' : '', this.match && from >= this.match.start && to <= this.match.end ? 'found' : ''];
            nodes.push(this.markUp(printable(text.slice(from, to)), marks, from, to, classes));
        }
        // a finding can be about the line ending, or about something that is missing at this place
        const atEnd = isLast ? marks.filter(mark => mark.end > line.end || mark.start === mark.end) : [];
        if (atEnd.some(mark => mark.start >= line.end || mark.start === mark.end)) {
            const ending = { '\n': 'LF', '\r': 'CR' }[text.slice(line.end, line.next)] ?? '\u21b5';
            nodes.push(this.markUp([el('span', { class: 'ending' }, ending)], atEnd, line.end, line.end, []));
        }
        return nodes;
    }

    private markUp(content: Node[], marks: Mark[], from: number, to: number, classes: string[]): Node {
        const covering = marks.filter(mark => mark.start <= from && mark.end >= to);
        const mark = covering.find(({ index }) => index === this.selected) ?? covering.sort((a, b) => a.end - a.start - (b.end - b.start))[0];
        const names = [...classes, ...(mark ? ['u', mark.severity, mark.index === this.selected ? 'cur' : ''] : [])].filter(Boolean);
        return el('span', { class: names.join(' ') || null, 'data-finding': mark?.index }, ...content);
    }

    private createNote(color: number): HTMLElement {
        const { message, expected, severity } = this.data?.findings[this.selected] as Finding;
        return el(
            'div',
            { class: `lens c${color} s-${severity}` },
            el(
                'div',
                {},
                el('span', { class: 'narrow' }, message),
                expected ? el('span', {}, 'Expected: ', el('code', {}, expected)) : el('span', { class: 'wide' }, message),
                el('button', { class: 'link narrow', type: 'button', onclick: () => this.callbacks.onExplain() }, 'Show the rule')
            )
        );
    }

    private click(event: Event): void {
        const target = event.target as HTMLElement;
        // a click that ends a selection of text is not meant for the finding
        if (target.closest('.lens') || !getSelection()?.isCollapsed) {
            return;
        }
        const finding = target.closest<HTMLElement>('[data-finding]')?.dataset.finding;
        const line = Number(target.closest<HTMLElement>('.row')?.dataset.line);
        const index = finding === undefined ? this.marks.get(line)?.[0]?.index : Number(finding);
        if (index !== undefined) {
            this.callbacks.onPick(index);
        }
    }

    private clickMap(event: MouseEvent): void {
        const { top, height } = this.map.getBoundingClientRect();
        const position = ((event.clientY - top) / height) * this.fullHeight;
        this.scrollTo(position - this.scroller.clientHeight / 2);
    }

    private drawMap(): void {
        const { map, data, scroller } = this;
        const { clientWidth: width, clientHeight: height } = map;
        const context = map.getContext('2d');
        if (!data || !context || !width) {
            return;
        }
        const ratio = devicePixelRatio;
        map.width = width * ratio;
        map.height = height * ratio;
        context.scale(ratio, ratio);
        const style = getComputedStyle(map);
        const total = Math.max(this.fullHeight, scroller.clientHeight);
        const place = (position: number): number => (position / total) * height;

        context.fillStyle = style.getPropertyValue('--sunk');
        context.fillRect(0, place(this.scrollPosition), width, Math.max(12, place(scroller.clientHeight)));
        const { nodes } = data.outline;
        // the container colors first, the parts inside of them on top
        for (const { color, part, kind, start } of nodes) {
            const end = kind === 'header' ? part.bodyOffset : part.end;
            const top = place(this.rowTop(this.rowAt(start)));
            const bottom = place(this.rowTop(this.rowAt(Math.max(start, end - 1))) + ROW);
            context.fillStyle = style.getPropertyValue(`--c${color}`);
            context.fillRect(4, top, 4, Math.max(1, bottom - top - 1));
        }
        for (const severity of ['note', 'warning', 'error'] as const) {
            context.fillStyle = style.getPropertyValue(`--${severity}`);
            for (const finding of this.hidden.has(severity) ? [] : data.findings) {
                if (finding.severity === severity) {
                    context.fillRect(12, place(this.rowTop(this.rowAt(finding.offset))), 8, 4);
                }
            }
        }
    }
}

// Tabs and control characters are shown, because they matter in a message and cannot be seen
function printable(binary: string): Node[] {
    // split() puts what the group matched at the odd places
    const pieces = displayText(binary).split(/([\x00-\x1f\x7f-\x9f\ufeff\u200b-\u200f\u202a-\u202e\u2066-\u2069])/);
    return pieces.map((text, index) => {
        if (index % 2 === 0) {
            return document.createTextNode(text);
        }
        if (text === '\t') {
            return el('span', { class: 'tab' }, '\t');
        }
        const code = text.charCodeAt(0);
        const symbol = code < 0x20 ? String.fromCharCode(0x2400 + code) : code === 0x7f ? '\u2421' : '\u00b7';
        return el('span', { class: 'ctl', title: `0x${code.toString(16).padStart(2, '0')}` }, symbol);
    });
}
