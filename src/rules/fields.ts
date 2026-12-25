// How the value of each known header field is written

export type FieldKind = 'address' | 'date' | 'msg-id' | 'msg-ids' | 'phrases' | 'received' | 'return-path' | 'parameters' | 'list-urls' | 'structured' | 'text';

const KINDS: Record<string, FieldKind> = {
    from: 'address',
    sender: 'address',
    'reply-to': 'address',
    to: 'address',
    cc: 'address',
    bcc: 'address',
    'resent-from': 'address',
    'resent-sender': 'address',
    'resent-to': 'address',
    'resent-cc': 'address',
    'resent-bcc': 'address',
    'disposition-notification-to': 'address',
    date: 'date',
    'resent-date': 'date',
    'message-id': 'msg-id',
    'resent-message-id': 'msg-id',
    'content-id': 'msg-id',
    'in-reply-to': 'msg-ids',
    references: 'msg-ids',
    keywords: 'phrases',
    received: 'received',
    'return-path': 'return-path',
    'content-type': 'parameters',
    'content-disposition': 'parameters',
    'list-help': 'list-urls',
    'list-unsubscribe': 'list-urls',
    'list-subscribe': 'list-urls',
    'list-post': 'list-urls',
    'list-owner': 'list-urls',
    'list-archive': 'list-urls',
    'list-id': 'structured',
    'list-unsubscribe-post': 'structured',
    'mime-version': 'structured',
    'content-transfer-encoding': 'structured',
    'auto-submitted': 'structured',
    'authentication-results': 'structured',
    'arc-authentication-results': 'structured',
    'arc-message-signature': 'structured',
    'arc-seal': 'structured',
    'dkim-signature': 'structured'
};

export const fieldKind = (key: string): FieldKind => (Object.hasOwn(KINDS, key) ? (KINDS[key] as FieldKind) : 'text');
