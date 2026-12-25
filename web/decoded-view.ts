// The content of a header or a body part after decoding

import type { SignatureResult } from '../src/types.js';
import { copy, el, formatSize, save } from './dom.js';
import type { OutlineNode } from './outline.js';
import type { HeaderField, HeaderView, Hop, PartView } from './protocol.js';

const MAIN_FIELDS = ['from', 'sender', 'reply-to', 'to', 'cc', 'bcc', 'subject', 'date', 'message-id'];
const LONG_NAME = /[^\w.\- ()[\]]+/g;

const section = (title: string, ...content: (Node | null)[]): HTMLElement => el('section', {}, el('h3', {}, title), ...content);
const row = (name: string, ...content: (Node | string | null)[]): HTMLElement => el('tr', {}, el('th', { scope: 'row' }, name), el('td', {}, ...content));
const dim = (text: string): HTMLElement => el('span', { class: 'dim' }, text);

const formatTime = (time: number): string => new Date(time).toISOString().slice(0, 19).replace('T', ' ');

function describeField({ name, text, addresses }: HeaderField): HTMLElement {
    if (!addresses?.length) {
        return row(name, text || dim('Empty'));
    }
    const chips = addresses.map(({ text: address, valid }) =>
        el('span', { class: `chip${valid ? '' : ' invalid'}`, title: valid ? null : 'Mail programs see an entry without an address here' }, address)
    );
    return row(name, ...chips);
}

function describeDelay(hop: Hop, before: number): string {
    if (Number.isNaN(hop.time)) {
        return 'No valid date';
    }
    const seconds = Math.round((hop.time - before) / 1000);
    if (Number.isNaN(seconds)) {
        return `${formatTime(hop.time)} UTC`;
    }
    if (!seconds) {
        return `${formatTime(hop.time)} UTC, at the same time`;
    }
    const size = Math.abs(seconds);
    const amount =
        size < 120
            ? `${size} s`
            : size < 7200
              ? `${Math.round(size / 60)} min`
              : size < 172800
                ? `${Math.round(size / 3600)} h`
                : `${Math.round(size / 86400)} days`;
    return `${formatTime(hop.time)} UTC, ${seconds < 0 ? `${amount} before the previous step` : `after ${amount}`}`;
}

function describeHops({ hops, time }: HeaderView): HTMLElement {
    const items = hops.map((hop, index) => {
        const { from, by, ip, protocol } = hop;
        const route = [from && `From ${from}${ip ? ` (${ip})` : ''}`, by && `${from ? 'to' : 'By'} ${by}`].filter(Boolean).join(' ');
        const previous = hops[index - 1]?.time ?? time;
        return el('li', {}, route || 'Unknown server', el('br'), dim(`${describeDelay(hop, previous)}${protocol ? `, ${protocol}` : ''}`));
    });
    return el('ol', { class: 'path' }, ...items);
}

const KINDS = { dkim: 'DKIM', 'arc-message-signature': 'ARC message', 'arc-seal': 'ARC seal' };

function describeSignature(signature: SignatureResult): HTMLElement {
    const { kind, instance, domain, selector, algorithm, status, bodyHash } = signature;
    const verdict = { pass: 'Valid', fail: 'Not valid', unchecked: 'Not checked yet' }[status];
    const hints = {
        pass: signature.expired ? 'It has expired since.' : '',
        fail: signature.reason ?? '',
        unchecked: bodyHash === 'match' ? 'The body matches the signed hash.' : ''
    };
    const reason = hints[status];
    return row(
        `${KINDS[kind]}${instance ? ` ${instance}` : ''}`,
        domain || 'No domain',
        ' ',
        dim([selector && `selector ${selector}`, algorithm].filter(Boolean).join(', ')),
        el('p', {}, el('span', { class: `verdict ${status}` }, verdict), reason ? `. ${reason}` : '')
    );
}

export interface KeyForm {
    keys: Record<string, string>;
    time: number | null;
    onCheck(keys: Record<string, string>, time: number | null): void;
}

/** What dig prints is a list of quoted strings, which belong together */
export function joinRecord(pasted: string): string {
    const strings = [...pasted.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(([, text]) => (text as string).replace(/\\(.)/g, '$1'));
    return (strings.length ? strings.join('') : pasted).trim();
}

function createKeyForm(signatures: SignatureResult[], suggested: number, { keys, time, onCheck }: KeyForm): HTMLElement {
    const names = [...new Set(signatures.map(({ keyName }) => keyName).filter(Boolean))];
    const inputs = names.map((name, index) => {
        const button: HTMLButtonElement = el('button', { class: 'btn', type: 'button', onclick: () => void copy(button, name) }, 'Copy name');
        const input = el('textarea', { id: `key${index}`, rows: 3, spellcheck: 'false', placeholder: 'v=DKIM1; k=rsa; p=...' });
        input.value = keys[name] ?? '';
        return { name, input, content: el('div', {}, el('label', { for: `key${index}` }, 'TXT record of ', el('code', {}, name)), input, button) };
    });
    const start = time ?? (Number.isNaN(suggested) ? Date.now() : suggested);
    const clock = el('input', { type: 'datetime-local', id: 'key-time', step: 1, value: new Date(start).toISOString().slice(0, 19) });
    const submit = (event: Event): void => {
        event.preventDefault();
        const records = inputs.map(({ name, input }) => [name, joinRecord(input.value)]).filter(([, record]) => record);
        onCheck(Object.fromEntries(records) as Record<string, string>, clock.value ? Date.parse(`${clock.value}Z`) : null);
    };
    return el(
        'form',
        { class: 'key', onsubmit: submit },
        el('p', {}, 'To verify a signature, paste its key record from DNS. This page makes no network requests, so it cannot look the record up.'),
        ...inputs.map(({ content }) => content),
        el('label', { for: 'key-time' }, 'Check as of this time (UTC)'),
        el('div', { class: 'actions' }, clock, el('button', { class: 'btn pri', type: 'submit' }, inputs.length > 1 ? 'Check signatures' : 'Check signature'))
    );
}

export function showHeader(view: HeaderView, signatures: SignatureResult[], form: KeyForm): HTMLElement {
    const isMain = ({ name }: HeaderField): boolean => MAIN_FIELDS.includes(name.toLowerCase());
    const order = (field: HeaderField): number => MAIN_FIELDS.indexOf(field.name.toLowerCase());
    const main = view.fields.filter(isMain).sort((a, b) => order(a) - order(b));
    const others = view.fields.filter(field => !isMain(field));
    const last = view.hops[view.hops.length - 1]?.time ?? NaN;
    return el(
        'div',
        { class: 'dec' },
        main.length ? el('table', {}, el('tbody', {}, ...main.map(describeField))) : el('p', {}, 'The message has none of the usual header fields.'),
        signatures.length
            ? section(
                  signatures.length > 1 ? 'Signatures' : 'Signature',
                  el('table', {}, el('tbody', {}, ...signatures.map(describeSignature))),
                  createKeyForm(signatures, Number.isNaN(last) ? view.time : last, form)
              )
            : null,
        view.hops.length ? section('Path of the message', describeHops(view)) : null,
        others.length
            ? el(
                  'details',
                  { class: 'others' },
                  el('summary', {}, `${others.length} other fields`),
                  el('table', {}, el('tbody', {}, ...others.map(describeField)))
              )
            : null
    );
}

// Everything that could load something or run is taken out before the frame gets the document. The sandbox
// and the policy below stop scripts and requests too, but not the connections that a <link> can ask for in advance.
const REMOVED =
    'script, link, meta, base, iframe, frame, frameset, object, embed, applet, portal, video, audio, source, track, form, input, button, template, noscript, noembed, noframes, xmp, plaintext, title';
const REMOVED_ATTRIBUTE = /^on|:|^(?:href|action|formaction|ping|srcset|imagesrcset|poster|background|data|target)$/i;
const XHTML = 'http://www.w3.org/1999/xhtml';

const FRAME_HEAD = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>a[title]{color:#0645ad;text-decoration:underline}</style>`;

interface CleanPass {
    html: string;
    /** Whether something had to be taken out */
    changed: boolean;
    remote: number;
}

function cleanOnce(html: string, images: Record<string, string>): CleanPass {
    const page = new DOMParser().parseFromString(html, 'text/html');
    let changed = false;
    let remote = 0;
    for (const element of page.querySelectorAll('*')) {
        // no SVG and MathML, their contents are read by other rules
        if (element.namespaceURI !== XHTML || element.matches(REMOVED)) {
            element.remove();
            changed = true;
            continue;
        }
        for (const { name, value } of [...element.attributes]) {
            if (REMOVED_ATTRIBUTE.test(name)) {
                if (name === 'href') {
                    element.setAttribute('title', value);
                }
                element.removeAttribute(name);
                changed = true;
            }
        }
        const address = element.getAttribute('src');
        if (address === null || (element.localName === 'img' && /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif)[;,]/i.test(address))) {
            continue;
        }
        changed = true;
        const id = /^cid:/i.test(address) ? safeDecode(address.slice(4)) : '';
        if (element.localName === 'img' && Object.hasOwn(images, id)) {
            element.setAttribute('src', images[id] as string);
        } else {
            remote += /^https?:|^\/\//i.test(address) ? 1 : 0;
            element.removeAttribute('src');
        }
    }
    return { html: page.documentElement.outerHTML, changed, remote };
}

const MAX_PASSES = 5;

/**
 * Returns the number of images that were left out because they are on a server. The HTML is null when it cannot
 * be made safe: a document can turn into another one when it is written out and read again, so it is
 * only accepted after a pass that found nothing to take out.
 */
export function cleanHtml(html: string, images: Record<string, string>): { html: string | null; remote: number } {
    let pass: CleanPass = { html, changed: true, remote: 0 };
    let remote = 0;
    for (let i = 0; i < MAX_PASSES && pass.changed; i++) {
        pass = cleanOnce(pass.html, images);
        remote += pass.remote;
    }
    return { html: pass.changed ? null : FRAME_HEAD + pass.html, remote };
}

function safeDecode(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function showHtml(text: string, images: Record<string, string>): HTMLElement[] {
    const { html, remote } = cleanHtml(text, images);
    if (html === null) {
        return [el('p', { class: 'dim' }, 'This HTML cannot be shown safely. Its source has all of it.')];
    }
    const frame = el('iframe', { class: 'page', sandbox: '', title: 'The HTML of this part', srcdoc: html });
    const left = remote === 1 ? '1 image was not loaded, because it is' : `${remote} images were not loaded, because they are`;
    return [...(remote ? [el('p', { class: 'dim' }, `${left} on a server.`)] : []), frame];
}

const SIGNATURES: [RegExp, string][] = [
    [/^%PDF-/, 'PDF'],
    [/^\x89PNG/, 'PNG'],
    [/^\xff\xd8\xff/, 'JPEG'],
    [/^GIF8/, 'GIF'],
    [/^PK\x03\x04/, 'ZIP, which includes Office documents'],
    [/^\xd0\xcf\x11\xe0/, 'an old Office document'],
    [/^MZ/, 'a Windows program']
];

export function showPart({ part, label, children }: OutlineNode, view: PartView, onOpen: (node: OutlineNode) => void): HTMLElement {
    const { bytes, text, isCut } = view;
    if (children.length) {
        const items = children.map(child =>
            el('li', {}, el('button', { class: 'link', type: 'button', onclick: () => onOpen(child) }, child.label), ' ', dim(child.detail))
        );
        return el('div', { class: 'dec' }, el('p', {}, 'This part only holds other parts:'), el('ul', {}, ...items));
    }
    const start = String.fromCharCode(...(bytes?.subarray(0, 8) ?? []));
    const signature = SIGNATURES.find(([pattern]) => pattern.test(start));
    const name = part.filename ?? `part-${part.number ?? '1'}`;
    const onSave = (): void => save(name.replace(LONG_NAME, '_'), bytes as Uint8Array<ArrayBuffer>, 'application/octet-stream');
    const saveButton = bytes?.length ? el('button', { class: 'btn', type: 'button', onclick: onSave }, 'Save file') : null;
    if (text !== undefined) {
        const summary = [part.filename, label, part.charset, `${formatSize(bytes?.length ?? 0)} decoded`].filter(Boolean).join(', ');
        return el(
            'div',
            { class: 'dec text' },
            el('div', { class: 'facts' }, el('span', {}, summary), saveButton),
            ...(label === 'text/html' ? showHtml(text, view.images ?? {}) : [el('pre', { class: 'body' }, text)]),
            isCut ? el('p', { class: 'dim' }, 'Only the start of the text is shown. The saved file has all of it.') : null
        );
    }
    const isPicture = bytes && /^image\/(?:png|jpeg|gif|webp|bmp|avif)$/.test(label) && bytes.length < 2e7;
    const picture = isPicture ? el('img', { class: 'picture', alt: name, src: URL.createObjectURL(new Blob([bytes], { type: label })) }) : null;
    picture?.addEventListener('load', () => URL.revokeObjectURL(picture.src));
    const facts = [
        part.filename ? row('Name', part.filename) : null,
        row('Type', label, signature ? el('p', { class: 'dim' }, `The content looks like ${signature[1]}.`) : null),
        row('Size', bytes ? `${formatSize(bytes.length)} decoded` : `The encoding ${part.encoding} is not known, so the content cannot be decoded`)
    ];
    return el('div', { class: 'dec' }, el('table', {}, el('tbody', {}, ...facts)), picture, saveButton && el('p', {}, saveButton));
}
