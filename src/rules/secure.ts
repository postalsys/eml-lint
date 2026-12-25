// S/MIME and OpenPGP containers

import { plainParameter } from '../grammar/parameters.js';
import type { Field } from '../reader/header.js';
import { findField, walk, type Entity } from '../reader/message.js';
import { excerpt, plural, type Context } from './context.js';

export function checkSecure(context: Context): void {
    for (const entity of context.entities) {
        if (entity.type === 'multipart/signed') {
            checkSigned(context, entity);
        } else if (entity.type === 'multipart/encrypted') {
            checkEncrypted(context, entity);
        }
    }
}

const protocolOf = (entity: Entity): string | undefined => plainParameter(entity.contentType, 'protocol')?.value.toLowerCase();

function checkSigned(context: Context, entity: Entity): void {
    const field = findField(entity, 'content-type') as Field;
    const missing = ['protocol', 'micalg'].filter(name => !plainParameter(entity.contentType, name));
    if (missing.length) {
        context.report('secure/signed-params', context.valueSpan(field), `The multipart/signed has no ${missing.join(' and no ')} parameter`);
    }
    if (entity.children.length && entity.children.length !== 2) {
        context.report('secure/signed-parts', context.valueSpan(field), `The multipart/signed has ${plural(entity.children.length, 'part')} instead of two`, {
            expected: 'the signed content and the signature'
        });
    }
    const protocol = protocolOf(entity);
    if (protocol === 'application/pgp-signature') {
        checkOpenPgp(context, entity);
    }
    checkSevenBit(context, entity, protocol);
}

function checkOpenPgp(context: Context, entity: Entity): void {
    const micalg = plainParameter(entity.contentType, 'micalg');
    if (micalg && !/^pgp-[a-z0-9-]+$/.test(micalg.value)) {
        context.report('secure/pgp-micalg', micalg, 'The micalg parameter does not name one OpenPGP hash algorithm', {
            found: excerpt(micalg.value),
            expected: 'pgp-sha256'
        });
    }
    const signature = entity.children[1];
    if (signature && signature.type !== 'application/pgp-signature') {
        const span = context.headerSpan(signature, findField(signature, 'content-type'));
        context.report('secure/pgp-signature-type', span, 'The signature part has the wrong type', {
            found: excerpt(signature.type),
            expected: 'application/pgp-signature'
        });
    }
}

function checkSevenBit(context: Context, entity: Entity, protocol: string | undefined): void {
    const [content] = entity.children;
    const part = content && [...walk(content)].find(({ encoding }) => encoding === '8bit' || encoding === 'binary');
    if (part) {
        const isSmime = /^application\/(?:x-)?pkcs7-signature$/.test(protocol ?? '');
        const message = `The signed content has a part labelled ${part.encoding}, a relay that converts it breaks the signature`;
        context.report('secure/signed-7bit', context.headerSpan(part, part.encodingField), message, {
            cite: isSmime ? 'smime' : 'default',
            expected: 'quoted-printable or base64'
        });
    }
}

function checkEncrypted(context: Context, entity: Entity): void {
    if (protocolOf(entity) !== 'application/pgp-encrypted' || !entity.children.length) {
        return;
    }
    const [control, data] = entity.children;
    const isValid = entity.children.length === 2 && control?.type === 'application/pgp-encrypted' && data?.type === 'application/octet-stream';
    if (!isValid) {
        const field = findField(entity, 'content-type') as Field;
        context.report('secure/pgp-encrypted-parts', context.valueSpan(field), 'The encrypted message does not have the two parts that OpenPGP requires', {
            found: excerpt(entity.children.map(({ type }) => type).join(', ')),
            expected: 'application/pgp-encrypted, application/octet-stream'
        });
    }
}
