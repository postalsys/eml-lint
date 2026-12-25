import type { RuleId } from './rfc/citations.js';

export type Severity = 'error' | 'warning' | 'note';

/** The RFC paragraph a finding is based on */
export interface RfcReference {
    number: number;
    section: string;
    sectionTitle: string;
    /** Paragraph in the section, counted from the section heading */
    paragraph: number;
    /** The sentence or grammar rule that is broken, word for word */
    quote: string;
    url: string;
}

export interface Finding {
    rule: RuleId;
    severity: Severity;
    message: string;
    /** One based */
    line: number;
    /** One based, in bytes */
    column: number;
    /** Byte offset in the file */
    offset: number;
    /** Number of bytes */
    length: number;
    /** MIME part number as IMAP counts them, null for the message itself */
    part: string | null;
    found?: string | undefined;
    expected?: string | undefined;
    /** How many places a finding stands for, when it is more than one */
    count?: number | undefined;
    rfc: RfcReference;
}

export interface MessagePart {
    /** MIME part number as IMAP counts them, null for the message itself */
    number: string | null;
    /** The entity is a whole message, not a part of one */
    isMessage: boolean;
    type: string;
    charset?: string | undefined;
    encoding: string;
    filename?: string | undefined;
    /** Decoded Subject of a message */
    subject?: string | undefined;
    /** Byte offsets of the header section, the body and the end */
    offset: number;
    bodyOffset: number;
    end: number;
    children: MessagePart[];
}

export interface SignatureResult {
    kind: 'dkim' | 'arc-message-signature' | 'arc-seal';
    /** Instance of an ARC set */
    instance?: number | undefined;
    domain: string;
    selector: string;
    algorithm: string;
    /** DNS name of the key record */
    keyName: string;
    /** unchecked: there was no key to check the signature with */
    status: 'pass' | 'fail' | 'unchecked';
    /** Whether the body matches the hash in the signature. Checked without a key. */
    bodyHash?: 'match' | 'mismatch' | undefined;
    reason?: string | undefined;
    /** The x= time has passed. Verifiers may ignore such a signature, but its status does not depend on it. */
    expired?: true | undefined;
    /** Byte offset of the header field */
    offset: number;
}

/** Has the signature of dns.promises.resolve. An answer of undefined means that the name was not looked up. */
export type Resolver = (name: string, type: string) => Promise<unknown>;

export interface LintOptions {
    /** Accept a file that uses LF for all its line endings */
    allowLf?: boolean | undefined;
    /** Rules to turn on that are off by default, by id or by group. `off` wins when a rule is in both. */
    on?: readonly string[] | undefined;
    /** Rules to turn off, by id or by group such as "list" */
    off?: readonly string[] | undefined;
    /** Look up DKIM keys in DNS. Needs Node.js or a resolver. */
    dns?: boolean | undefined;
    /** Used in place of dns.promises.resolve. Setting it turns on the verification of signatures. */
    resolver?: Resolver | undefined;
    /** The time to check signatures at, in place of the current time */
    curTime?: Date | number | string | undefined;
    /** Most findings to list for one rule. The totals still count all of them. Default 50. */
    maxPerRule?: number | undefined;
    /** Deepest nesting of parts to read. Default 50. */
    maxDepth?: number | undefined;
    /** Most parts to read. Default 10000. */
    maxParts?: number | undefined;
}

export interface LintResult {
    errors: number;
    warnings: number;
    notes: number;
    /** In the order of the file */
    findings: Finding[];
    /** Findings per rule, with the ones left out because of maxPerRule */
    totals: Partial<Record<RuleId, number>>;
    structure: MessagePart;
    signatures: SignatureResult[];
    /** Parts of the message were not checked, because it has more of them than the limits allow */
    truncated: boolean;
}
