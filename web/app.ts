// The page: opens a message, has it checked in the worker, and keeps the three panes in step

import workerCode from 'virtual:worker';
import { bytesToBinary, Source } from '../src/reader/source.js';
import { formatJson } from '../src/report/json.js';
import { formatText } from '../src/report/text.js';
import { listRules } from '../src/rfc/citations.js';
import type { LintResult, Severity } from '../src/types.js';
import { showHeader, showPart } from './decoded-view.js';
import { byId, el, formatSize, save, severityIcon } from './dom.js';
import { createOutline, type Outline, type OutlineNode } from './outline.js';
import { ProblemList } from './problem-list.js';
import type { Answer, CheckOptions, HeaderView, PartView, Request, Response } from './protocol.js';
import sample from './sample.eml';
import { SourceView } from './source-view.js';

const MAX_SIZE = 50e6;

interface Opened {
    name: string;
    size: number;
    source: Source;
    result: LintResult;
    outline: Outline;
}

type View = 'source' | 'decoded';
type Tab = 'problems' | 'source' | 'structure';

let opened: Opened | null = null;
let options: CheckOptions = { allowLf: false, keys: {}, time: null };
let selected = -1;
let current: OutlineNode | null = null;
let view: View = 'source';
const hidden = new Set<Severity>();

// The worker comes from a blob, because then the security policy of this page also holds for it
const worker = new Worker(URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' })));
const waiting = new Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>();
let requests = 0;

worker.addEventListener('message', ({ data }: MessageEvent<Response>) => {
    const { resolve, reject } = waiting.get(data.id) ?? {};
    waiting.delete(data.id);
    if ('error' in data) {
        reject?.(new Error(data.error));
    } else {
        resolve?.(data.answer);
    }
});

type Unsent = Request extends infer R ? (R extends Request ? Omit<R, 'id'> : never) : never;

function ask<T extends Answer>(request: Unsent): Promise<T> {
    const id = ++requests;
    return new Promise((resolve, reject) => {
        waiting.set(id, { resolve: resolve as (answer: Answer) => void, reject });
        worker.postMessage({ ...request, id });
    });
}

const work = byId('work');
const center = byId('center');
const sourceView = new SourceView(center, byId<HTMLCanvasElement>('map'), { onPick: index => pick(index), onExplain: () => showTab('problems') });
const problems = new ProblemList(byId('list'), {
    onPick: index => pick(index),
    onShowSource: () => showTab('source'),
    onVerify: () => {
        const [header] = opened?.outline.roots ?? [];
        if (header) {
            setView('decoded');
            goTo(header);
        }
    },
    onAllowLf: () => {
        options = { ...options, allowLf: true };
        void recheck();
    }
});

function showStatus(text: string): void {
    byId('status').textContent = text;
}

// Opening

function showStart(isPasting = false): void {
    byId('land').hidden = false;
    work.hidden = true;
    document.body.classList.remove('has-message');
    byId('drop').hidden = isPasting;
    byId('paste').hidden = !isPasting;
    byId('back').hidden = !opened;
    byId(isPasting ? 'pasted' : 'choose').focus();
}

function showWork(): void {
    byId('land').hidden = true;
    work.hidden = false;
    document.body.classList.add('has-message');
}

function fail(message: string): void {
    showStart();
    byId('failure').textContent = message;
    byId('failure').hidden = false;
}

async function open(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    byId('failure').hidden = true;
    if (bytes.length > MAX_SIZE) {
        fail(`${name} is ${formatSize(bytes.length)}, and this page can take up to ${formatSize(MAX_SIZE)}. The command line tool has no limit.`);
        return;
    }
    if (!bytes.length) {
        fail(`${name} is empty.`);
        return;
    }
    document.body.classList.add('busy');
    showStatus(`Checking ${name}`);
    options = { allowLf: false, keys: {}, time: null };
    try {
        const result = await ask<LintResult>({ type: 'check', bytes, options });
        opened = { name, size: bytes.length, source: new Source(bytesToBinary(bytes)), result, outline: createOutline(result.structure) };
        hidden.clear();
        view = 'source';
        showWork();
        showTab(result.findings.length ? 'problems' : 'source');
        showResult();
        center.scrollTop = 0;
        if (result.findings.length) {
            pick(0);
        }
    } catch (error) {
        fail(`${name} could not be checked: ${(error as Error).message}`);
    } finally {
        document.body.classList.remove('busy');
    }
}

/** Checks the same message with other options, and stays at the same place */
async function recheck(): Promise<void> {
    if (!opened) {
        return;
    }
    const rule = opened.result.findings[selected]?.rule;
    const place = current?.id ?? 0;
    const position = center.scrollTop;
    document.body.classList.add('busy');
    try {
        opened.result = await ask<LintResult>({ type: 'check', options });
    } finally {
        document.body.classList.remove('busy');
    }
    showResult();
    current = opened.outline.nodes[place] ?? null;
    select(opened.result.findings.findIndex(finding => finding.rule === rule));
    showTree();
    await showCenter();
    center.scrollTop = position;
}

const openFile = async (file: File): Promise<void> => open(file.name, new Uint8Array(await file.arrayBuffer()));

const openText = (name: string, text: string): Promise<void> => open(name, new TextEncoder().encode(text.replace(/\r\n|\r|\n/g, '\r\n')));

// Showing

function showResult(): void {
    if (!opened) {
        return;
    }
    const { name, size, source, result, outline } = opened;
    byId('name').textContent = name;
    byId('meta').textContent = `${formatSize(size)}, ${source.lineCount} ${source.lineCount === 1 ? 'line' : 'lines'}`;
    document.title = `${name} - eml-lint`;
    selected = -1;
    current = outline.roots[0] ?? null;
    sourceView.setData({ source, outline, findings: result.findings });
    sourceView.setHidden(hidden);
    problems.setResult(result, hidden);
    showFilters();
    showTree();
    showPosition();
    showView();
}

const NAMES: Record<Severity, [string, string]> = { error: ['error', 'errors'], warning: ['warning', 'warnings'], note: ['note', 'notes'] };
const nameOf = (severity: Severity, count: number): string => `${count} ${NAMES[severity][count === 1 ? 0 : 1]}`;

function showFilters(): void {
    const { errors = 0, warnings = 0, notes = 0 } = opened?.result ?? {};
    const buttons = (Object.entries({ error: errors, warning: warnings, note: notes }) as [Severity, number][])
        .filter(([, count]) => count)
        .map(([severity, count]) => {
            const toggle = (): void => {
                if (!hidden.delete(severity)) {
                    hidden.add(severity);
                }
                applyFilters();
                byId('filters').querySelector<HTMLElement>(`.s-${severity}`)?.focus();
            };
            const label = `${hidden.has(severity) ? 'Show' : 'Hide'} ${nameOf(severity, count)}`;
            return el(
                'button',
                {
                    class: `fil s-${severity}`,
                    type: 'button',
                    'aria-pressed': String(!hidden.has(severity)),
                    title: label,
                    'aria-label': nameOf(severity, count),
                    onclick: toggle
                },
                severityIcon(severity),
                String(count)
            );
        });
    byId('filters').replaceChildren(...buttons);
}

function applyFilters(): void {
    if (!opened) {
        return;
    }
    sourceView.setHidden(hidden);
    problems.setResult(opened.result, hidden);
    const finding = opened.result.findings[selected];
    select(finding && !hidden.has(finding.severity) ? selected : -1);
    showFilters();
    showTree();
}

function showPosition(): void {
    const shown = opened?.result.findings.map((finding, index) => ({ finding, index })).filter(({ finding }) => !hidden.has(finding.severity)) ?? [];
    const position = shown.findIndex(({ index }) => index === selected);
    byId('nav').hidden = !shown.length;
    byId('pos').textContent = position === -1 ? String(shown.length) : `${position + 1} of ${shown.length}`;
}

function countProblems(): Map<OutlineNode, Map<Severity, number>> {
    const counts = new Map<OutlineNode, Map<Severity, number>>();
    for (const { offset, severity } of opened?.result.findings ?? []) {
        const node = opened?.outline.nodeAt(offset);
        if (node && !hidden.has(severity)) {
            const ofNode = counts.get(node) ?? new Map<Severity, number>();
            counts.set(node, ofNode.set(severity, (ofNode.get(severity) ?? 0) + 1));
        }
    }
    return counts;
}

function createTreeNode(node: OutlineNode, problemsOf: ReturnType<typeof countProblems>): HTMLElement {
    const counts = [...(problemsOf.get(node) ?? [])].map(([severity, count]) =>
        el('span', { class: `ct s-${severity}`, title: nameOf(severity, count) }, String(count))
    );
    const { label, detail, color, children, part, kind } = node;
    return el(
        'li',
        { class: `node c${color}` },
        el(
            'button',
            { type: 'button', 'data-node': node.id, 'aria-current': node === current ? 'true' : null, onclick: () => goTo(node) },
            el(
                'span',
                { class: 't' },
                el('span', {}, kind === 'part' && part.number && !part.isMessage ? el('em', {}, `${part.number} `) : null, label),
                ...counts
            ),
            el('span', { class: 'm' }, detail)
        ),
        children.length ? el('ul', {}, ...children.map(child => createTreeNode(child, problemsOf))) : null
    );
}

function showTree(): void {
    const { roots = [] } = opened?.outline ?? {};
    const counts = countProblems();
    byId('tree').replaceChildren(el('ul', {}, ...roots.map(node => createTreeNode(node, counts))));
    const path: string[] = [];
    for (let node = current; node; node = node.parent) {
        path.unshift(`${node.part.number && node.kind === 'part' && !node.part.isMessage ? `${node.part.number} ` : ''}${node.label}`);
    }
    byId('crumb').textContent = path.join(' \u203a ');
}

function setCurrent(node: OutlineNode): void {
    if (node !== current) {
        current = node;
        showTree();
        byId('tree').querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    }
}

async function showDecoded(node: OutlineNode): Promise<void> {
    const answer = await ask<HeaderView | PartView>({ type: node.kind, index: node.index });
    if (node !== current || view !== 'decoded' || !opened) {
        return;
    }
    if (answer.kind === 'part') {
        center.replaceChildren(showPart(node, answer, goTo));
        return;
    }
    const signatures = node.index === 0 ? opened.result.signatures : [];
    const form = {
        keys: options.keys,
        time: options.time,
        onCheck: (keys: Record<string, string>, time: number | null): void => {
            options = { ...options, keys, time };
            void recheck();
        }
    };
    center.replaceChildren(showHeader(answer, signatures, form));
}

async function showCenter(): Promise<void> {
    if (view === 'source') {
        sourceView.show();
    } else if (current) {
        await showDecoded(current);
    }
}

function showView(): void {
    for (const button of document.querySelectorAll<HTMLElement>('#seg button')) {
        button.setAttribute('aria-pressed', String(button.dataset.view === view));
    }
    byId('map').hidden = view !== 'source';
    byId('find-open').hidden = view !== 'source';
    if (view !== 'source') {
        closeFind();
    }
    void showCenter();
}

function setView(next: View): void {
    if (next !== view) {
        view = next;
        center.scrollTop = 0;
        showView();
        if (view === 'source' && current) {
            sourceView.reveal(opened?.result.findings[selected]?.offset ?? current.start, selected === -1);
        }
    }
}

function showTab(tab: Tab): void {
    work.dataset.tab = tab;
    for (const button of document.querySelectorAll<HTMLElement>('#tabs button')) {
        button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
    }
    const offset = opened?.result.findings[selected]?.offset;
    if (tab === 'source' && view === 'source' && offset !== undefined) {
        sourceView.select(selected);
        sourceView.reveal(offset);
    }
}

// Moving around

function select(index: number): void {
    selected = index;
    sourceView.select(index);
    problems.open(index);
    showPosition();
}

/** Opens a finding in all panes. The same finding again closes it. */
function pick(index: number): void {
    const finding = opened?.result.findings[index];
    if (!opened || !finding) {
        return;
    }
    if (index === selected) {
        select(-1);
        return;
    }
    if (view !== 'source') {
        view = 'source';
        showView();
    }
    select(index);
    setCurrent(opened.outline.nodeAt(finding.offset));
    sourceView.reveal(finding.offset);
}

function step(direction: 1 | -1): void {
    const findings = opened?.result.findings ?? [];
    for (let i = 1; i <= findings.length; i++) {
        const start = selected === -1 && direction === -1 ? 0 : selected;
        const index = (start + direction * i + findings.length * 2) % findings.length;
        const finding = findings[index];
        if (finding && index !== selected && !hidden.has(finding.severity)) {
            pick(index);
            showStatus(`${byId('pos').textContent}: ${finding.severity}, line ${finding.line}, ${finding.message}`);
            return;
        }
    }
}

function goTo(node: OutlineNode): void {
    const hadFocus = byId('tree').contains(document.activeElement);
    current = node;
    showTree();
    if (hadFocus) {
        byId('tree').querySelector<HTMLElement>('[aria-current]')?.focus();
    }
    showTab('source');
    if (view === 'source') {
        sourceView.reveal(node.start, true);
    } else {
        center.scrollTop = 0;
        void showCenter();
    }
}

// Finding text in the source, which the browser cannot do for lines that are not rendered

const findInput = byId<HTMLInputElement>('find');
let lowered: { source: Source; text: string } | null = null;
let found = -1;

function find(direction: 1 | -1, from = found): void {
    if (!opened) {
        return;
    }
    const { source } = opened;
    if (lowered?.source !== source) {
        lowered = { source, text: source.text.toLowerCase() };
    }
    const wanted = bytesToBinary(new TextEncoder().encode(findInput.value)).toLowerCase();
    const { text } = lowered;
    found = -1;
    if (wanted) {
        found = direction === 1 ? text.indexOf(wanted, from + 1) : from > 0 ? text.lastIndexOf(wanted, from - 1) : -1;
        if (found === -1) {
            found = direction === 1 ? text.indexOf(wanted) : text.lastIndexOf(wanted);
        }
    }
    byId('find-status').textContent = wanted && found === -1 ? 'Not found' : found === -1 ? '' : `Line ${source.position(found).line}`;
    sourceView.setMatch(found === -1 ? null : { start: found, end: found + wanted.length });
    if (found !== -1) {
        sourceView.reveal(found);
    }
}

function openFind(): void {
    byId('find-bar').hidden = false;
    findInput.focus();
    findInput.select();
}

function closeFind(): void {
    if (!byId('find-bar').hidden) {
        byId('find-bar').hidden = true;
        found = -1;
        sourceView.setMatch(null);
        center.focus();
    }
}

// Events

const on = (id: string, listener: () => void): void => byId(id).addEventListener('click', listener);
const fileInput = byId<HTMLInputElement>('file');
const pastedInput = byId<HTMLTextAreaElement>('pasted');

on('open', () => showStart());
on('back', showWork);
on('choose', () => fileInput.click());
on('paste-open', () => showStart(true));
on('paste-cancel', () => showStart());
on('sample', () => void openText('winter-catalogue.eml', sample));
on('find-open', openFind);
on('find-next', () => find(1));
on('find-previous', () => find(-1));
on('find-close', closeFind);
on('previous', () => step(-1));
on('next', () => step(1));

byId('paste').addEventListener('submit', event => {
    event.preventDefault();
    if (pastedInput.value.trim()) {
        void openText('Pasted message', pastedInput.value);
    }
});
fileInput.addEventListener('change', () => {
    const [file] = fileInput.files ?? [];
    fileInput.value = '';
    if (file) {
        void openFile(file);
    }
});
findInput.addEventListener('input', () => find(1, found - 1));
findInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
        event.preventDefault();
        find(event.shiftKey ? -1 : 1);
    }
});

for (const button of document.querySelectorAll<HTMLElement>('#seg button')) {
    button.addEventListener('click', () => setView(button.dataset.view as View));
}
for (const button of document.querySelectorAll<HTMLElement>('#tabs button')) {
    button.addEventListener('click', () => showTab(button.dataset.tab as Tab));
}

const menu = byId<HTMLDetailsElement>('export');
for (const button of menu.querySelectorAll<HTMLElement>('button')) {
    button.addEventListener('click', () => {
        menu.open = false;
        if (!opened) {
            return;
        }
        const { name, result } = opened;
        if (button.dataset.format === 'json') {
            save(`${name}.report.json`, JSON.stringify(formatJson([{ path: name, result }]), null, 4), 'application/json');
        } else {
            save(`${name}.report.txt`, `${formatText(name, result)}\n`, 'text/plain');
        }
    });
}
document.addEventListener('click', event => {
    if (!menu.contains(event.target as Node)) {
        menu.open = false;
    }
});

document.addEventListener('keydown', event => {
    const isTyping = (event.target as HTMLElement).matches('input, textarea');
    const command = event.metaKey || event.ctrlKey;
    if (event.key === 'Escape') {
        menu.open = false;
        closeFind();
    } else if (work.hidden || event.altKey) {
        return;
    } else if (command && event.key === 'f' && view === 'source' && document.activeElement !== findInput) {
        // pressed a second time it is the search of the browser
        event.preventDefault();
        openFind();
    } else if (event.key === 'F8' && !command) {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
    } else if (!isTyping && !command && (event.key === 'j' || event.key === 'k')) {
        step(event.key === 'j' ? 1 : -1);
    }
});

// A message can be dropped or pasted anywhere
let dragging = 0;
const setDragging = (count: number): void => {
    dragging = Math.max(0, count);
    document.body.classList.toggle('dragging', dragging > 0);
};
addEventListener('dragenter', () => setDragging(dragging + 1));
addEventListener('dragleave', () => setDragging(dragging - 1));
addEventListener('dragover', event => event.preventDefault());
addEventListener('drop', event => {
    event.preventDefault();
    setDragging(0);
    const [file] = event.dataTransfer?.files ?? [];
    if (file) {
        void openFile(file);
    }
});
addEventListener('paste', event => {
    if ((event.target as HTMLElement).matches?.('input, textarea')) {
        return;
    }
    const [file] = event.clipboardData?.files ?? [];
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (file) {
        void openFile(file);
    } else if (text.trim()) {
        void openText('Pasted message', text);
    }
});

// The theme follows the system until it is chosen here

const page = document.documentElement;
on('theme', () => {
    const isDark = page.dataset.theme ? page.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    page.dataset.theme = isDark ? 'light' : 'dark';
    try {
        localStorage.setItem('theme', page.dataset.theme);
    } catch {
        // storage can be turned off, then the choice lasts as long as the page
    }
    if (opened && view === 'source') {
        sourceView.show();
    }
});

const rules = listRules();
byId('coverage').textContent = `${rules.length} rules from ${new Set(rules.flatMap(({ citations }) => citations.map(({ number }) => number))).size} RFCs`;
