// Builds elements. Text always goes in as text, so nothing of a message can become markup.

type Child = Node | string | null | undefined | false;
type Attributes = Record<string, string | number | boolean | null | undefined | ((event: Event) => void)>;

export function el<T extends keyof HTMLElementTagNameMap>(tag: T, attributes: Attributes = {}, ...children: Child[]): HTMLElementTagNameMap[T] {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
        if (typeof value === 'function') {
            element.addEventListener(name.slice(2), value);
        } else if (value !== null && value !== undefined && value !== false) {
            element.setAttribute(name, value === true ? '' : String(value));
        }
    }
    element.append(...children.filter((child): child is Node | string => child !== null && child !== undefined && child !== false && child !== ''));
    return element;
}

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const SHAPES = { error: 'M8 1.5 14.5 8 8 14.5 1.5 8z', warning: 'M8 2 15 14H1z', note: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2z' };

/** Each severity has its own shape, so that it does not depend on color alone */
export function severityIcon(severity: keyof typeof SHAPES): SVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', SHAPES[severity]);
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', `ico ${severity}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', severity);
    svg.append(path);
    return svg;
}

export function formatSize(bytes: number): string {
    if (bytes < 1000) {
        return `${bytes} bytes`;
    }
    return bytes < 1e6 ? `${(bytes / 1000).toFixed(1)} kB` : `${(bytes / 1e6).toFixed(1)} MB`;
}

export function save(name: string, content: BlobPart, type: string): void {
    const url = URL.createObjectURL(new Blob([content], { type }));
    el('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function copy(button: HTMLButtonElement, text: string): Promise<void> {
    const label = button.textContent;
    const done = await navigator.clipboard.writeText(text).then(
        () => true,
        () => false
    );
    button.textContent = done ? 'Copied' : 'Copying is blocked';
    setTimeout(() => (button.textContent = label), 1500);
}
