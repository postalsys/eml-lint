// Messages between the page and the worker that checks and decodes

import type { LintResult } from '../src/types.js';

export interface CheckOptions {
    allowLf: boolean;
    /** Key records by DNS name, as pasted */
    keys: Record<string, string>;
    /** Milliseconds since 1970, null for now */
    time: number | null;
}

export interface Address {
    /** Name and address the way a mail program shows them */
    text: string;
    valid: boolean;
}

export interface HeaderField {
    name: string;
    text: string;
    addresses?: Address[];
}

export interface Hop {
    from: string;
    by: string;
    ip: string;
    protocol: string;
    /** Milliseconds since 1970, NaN when there is no valid date */
    time: number;
}

export interface HeaderView {
    kind: 'header';
    fields: HeaderField[];
    /** Oldest first */
    hops: Hop[];
    /** When the message says it was written, NaN when it does not */
    time: number;
}

export interface PartView {
    kind: 'part';
    /** Decoded text of a text part, cut at a length that a page can show */
    text?: string;
    isCut?: boolean;
    /** Images of the message that HTML can refer to, as data URLs by Content-ID */
    images?: Record<string, string>;
    /** Decoded content, null when the transfer encoding is not known */
    bytes: Uint8Array<ArrayBuffer> | null;
}

export type Request =
    | { id: number; type: 'check'; bytes?: Uint8Array<ArrayBuffer>; options: CheckOptions }
    // index: position of the part in the structure, in document order
    | { id: number; type: 'header' | 'part'; index: number };

export type Answer = LintResult | HeaderView | PartView;

export type Response = { id: number; answer: Answer } | { id: number; error: string };
