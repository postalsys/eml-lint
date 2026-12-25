// The parts of a message as the page shows them: the structure as a tree of colored nodes, and which
// node each byte belongs to

import { lastAtOrBefore } from '../src/reader/source.js';
import type { MessagePart } from '../src/types.js';
import { formatSize } from './dom.js';

export interface OutlineNode {
    id: number;
    /** A header section of a whole message, or a body part */
    kind: 'header' | 'part';
    part: MessagePart;
    /** Position of the part in the structure, in document order */
    index: number;
    parent: OutlineNode | null;
    children: OutlineNode[];
    /** Where to go when the node is picked */
    start: number;
    /** Number of the color in the style sheet, 0 is for what only holds other parts */
    color: number;
    label: string;
    detail: string;
}

export interface Outline {
    nodes: OutlineNode[];
    /** Top level nodes: the header and the content of the message */
    roots: OutlineNode[];
    /** The innermost node at a byte offset */
    nodeAt(offset: number): OutlineNode;
}

const COLORS = 5;

function describe({ type, subject, filename, charset, encoding, children, bodyOffset, end }: MessagePart, kind: OutlineNode['kind']): string {
    if (kind === 'header') {
        return subject || 'No subject';
    }
    if (type.startsWith('multipart/')) {
        return children.length === 1 ? '1 part' : `${children.length} parts`;
    }
    return [filename, charset, encoding === '7bit' ? '' : encoding, formatSize(end - bodyOffset)].filter(Boolean).join(', ');
}

export function createOutline(structure: MessagePart): Outline {
    const nodes: OutlineNode[] = [];
    // Each segment lasts until the next one starts
    const segments: { start: number; node: OutlineNode }[] = [];
    let index = 0;
    let leaves = 0;

    const add = (part: MessagePart, kind: OutlineNode['kind'], position: number, parent: OutlineNode | null, start: number): OutlineNode => {
        const isLeaf = kind === 'part' && !part.children.length;
        const node: OutlineNode = {
            id: nodes.length,
            kind,
            part,
            index: position,
            parent,
            children: [],
            start,
            color: isLeaf ? (leaves++ % COLORS) + 1 : 0,
            label: kind === 'header' ? 'Message header' : part.type,
            detail: describe(part, kind)
        };
        nodes.push(node);
        segments.push({ start, node });
        parent?.children.push(node);
        return node;
    };

    const read = (part: MessagePart, parent: OutlineNode | null): OutlineNode[] => {
        const position = index++;
        const header = part.isMessage ? add(part, 'header', position, parent, part.offset) : null;
        const content = add(part, 'part', position, parent, header ? part.bodyOffset : part.offset);
        for (const child of part.children) {
            read(child, content);
            segments.push({ start: child.end, node: content });
        }
        return header ? [header, content] : [content];
    };
    const roots = read(structure, null);

    return {
        nodes,
        roots,
        nodeAt(offset) {
            const index = lastAtOrBefore(segments.length, i => (segments[i] as { start: number }).start, offset);
            return (segments[index] as { node: OutlineNode }).node;
        }
    };
}
