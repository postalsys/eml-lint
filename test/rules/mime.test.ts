import { crlf, mail, mime, multipart, part, testRules, utf8 } from '../helpers.js';

const TEXT = crlf('text');
const typed = (parameters: string): string => mime(`application/x-test; ${parameters}`, TEXT);
const disposition = (value: string): string => mime('text/plain', TEXT, `Content-Disposition: ${value}`);

testRules('MIME fields', [
    { rule: 'mime/version-missing', bad: mail(['Content-Type: text/plain'], TEXT), at: 'Content-Type', good: mime('text/plain', TEXT) },
    { rule: 'mime/version-value', bad: mail(['MIME-Version: 1.1']), at: '1.1', good: mail(['MIME-Version: 1 (one) .0']) },
    { rule: 'mime/content-type-syntax', bad: mime('text', TEXT), at: 'text', cites: '2045 5.1 2', message: /no subtype/ },
    { rule: 'mime/content-type-syntax', about: 'parameter', bad: mime('text/plain; charset', TEXT), at: 'charset', cites: '2045 5.1 11' },
    { rule: 'mime/content-type-syntax', about: 'missing semicolon', bad: mime('text/plain charset=utf-8', TEXT), at: 'charset=utf-8', message: /no semicolon/ },
    { rule: 'mime/content-type-syntax', about: 'last semicolon', bad: mime('text/plain;', TEXT), at: ';' },
    { rule: 'mime/param-quoting', bad: typed('name=a/b'), at: 'a/b', expected: '"a/b"', good: typed('name="a/b"; other=a.b') },
    { rule: 'mime/param-continuation', bad: typed('name*0=a; name*2=b'), at: 'name*2=b', expected: 'name*1', good: typed('name*1=b; name*0=a') },
    { rule: 'mime/param-continuation', about: 'leading zero', bad: typed('name*0=a; name*01=b'), at: 'name*01=b', message: /leading zero/ },
    { rule: 'mime/param-charset-delimiters', bad: typed('name*=abc'), at: 'name*=abc', good: typed("name*=''abc") },
    { rule: 'mime/type-unregistered-prefix', bad: mime('chemical/pdb', TEXT), at: 'chemical', expected: 'x-chemical', good: mime('x-chemical/pdb', TEXT) },
    {
        rule: 'mime/disposition-syntax',
        bad: disposition('; filename=a.txt'),
        at: '; filename=a.txt',
        cites: '2183 2 4',
        good: disposition('attachment; filename=a.txt')
    },
    { rule: 'mime/disposition-syntax', about: 'parameter', bad: disposition('attachment; a.txt'), at: 'a.txt', cites: '2183 2 6' },
    {
        rule: 'mime/disposition-date',
        bad: disposition('inline;\r\n creation-date="Wed, 12 Feb 1997 16:29:51 GMT"'),
        at: 'creation-date="Wed, 12 Feb 1997 16:29:51 GMT"',
        good: disposition('inline;\r\n creation-date="Wed, 12 Feb 1997 16:29:51 -0500"')
    },
    {
        rule: 'mime/external-body-id',
        bad: mime('message/external-body; access-type=URL; URL="ftp://a.example/"', crlf('Content-Type: image/gif', '')),
        at: 'Content-Type',
        good: mime('message/external-body; access-type=URL; URL="ftp://a.example/"', crlf('Content-Type: image/gif', 'Content-ID: <a@example.com>', ''))
    },
    {
        rule: 'mime/partial-params',
        bad: mime('message/partial; number=2', TEXT),
        at: 'message/partial; number=2',
        message: /no id/,
        good: mime('message/partial; number=2; id="a@example.com"', TEXT)
    }
]);

const plain = part(['Content-Type: text/plain'], 'plain');
const html = part(['Content-Type: text/html'], '<b>html</b>');
const boundary = (value: string, name = value): string => mime(`multipart/mixed;\r\n boundary="${value}"`, crlf(`--${name}`, '', 'text', `--${name}--`));
const nested = (inner: string): string =>
    mime(
        'multipart/mixed; boundary=outer',
        crlf('--outer', `Content-Type: multipart/mixed; boundary=${inner}`, '', `--${inner}`, '', 'text', `--${inner}--`, '--outer--')
    );
const related = (...ids: string[]): string =>
    mime('multipart/related; type="text/html"; boundary=b', `${ids.map(id => crlf('--b', 'Content-Type: image/gif', id, '', 'GIF89a')).join('')}--b--\r\n`);

testRules('multipart structure', [
    { rule: 'multipart/boundary-missing', bad: mime('multipart/mixed', TEXT), at: 'multipart/mixed' },
    {
        rule: 'multipart/boundary-length',
        bad: boundary('a'.repeat(71)),
        at: `boundary="${'a'.repeat(71)}"`,
        also: ['format/line-length-recommended'],
        good: boundary('a'.repeat(65))
    },
    { rule: 'multipart/boundary-chars', bad: boundary('a%b'), at: 'boundary="a%b"', good: boundary("a'()+_,-./:=? b") },
    { rule: 'multipart/boundary-chars', about: 'space at the end', bad: boundary('ab '), at: 'boundary="ab "', message: /ends with a space/ },
    {
        rule: 'mime/max-occurrences',
        bad: mail(['MIME-Version: 1.0', 'Content-Type: text/plain', 'content-type: text/html']),
        at: 'content-type: text/html',
        good: mail(['MIME-Version: 1.0', 'Content-Type: text/plain', 'Content-ID: <a@b.example>', 'Content-Description: a'])
    },
    {
        rule: 'mime/max-occurrences',
        about: 'the version',
        bad: mail(['MIME-Version: 1.0', 'Content-Type: text/plain', 'Mime-Version: 1.0']),
        at: 'Mime-Version: 1.0'
    },
    { rule: 'multipart/no-parts', bad: boundary('abc', 'other'), at: 'boundary="abc"' },
    { rule: 'multipart/no-parts', about: 'only an end', bad: mime('multipart/mixed; boundary=b', '--b--\r\n'), at: '--b--' },
    {
        rule: 'multipart/close-delimiter',
        bad: mime('multipart/mixed; boundary=b', '--b\r\n\r\ntext\r\n'),
        at: '--b',
        expected: '--b--',
        good: multipart('mixed', '\r\ntext')
    },
    { rule: 'multipart/boundary-collision', bad: nested('outerinner'), at: 'boundary=outerinner', good: nested('inner'), message: /starts with/ },
    {
        rule: 'multipart/preamble-epilogue',
        bad: mime('multipart/mixed; boundary=b', 'Hidden\r\n--b\r\n\r\ntext\r\n--b--\r\n'),
        at: 'Hidden',
        good: mime('multipart/mixed; boundary=b', '\r\n--b\r\n\r\ntext\r\n--b--\r\n\r\n')
    },
    {
        rule: 'multipart/preamble-epilogue',
        about: 'at the end',
        bad: `${multipart('mixed', '\r\ntext')}Footer\r\n`,
        at: 'Footer',
        message: /after the last part/
    },
    {
        rule: 'multipart/alternative-order',
        bad: multipart('alternative', html, plain),
        at: 'Content-Type: text/plain',
        good: multipart('alternative', plain, html)
    },
    {
        rule: 'multipart/related-type',
        bad: multipart('related', html),
        at: 'multipart/related; boundary=b',
        expected: 'type="text/html"',
        good: related('Content-ID: <a@example.com>')
    },
    {
        rule: 'multipart/related-duplicate-id',
        bad: related('Content-ID: <a@example.com>', 'Content-ID: <a@example.com>'),
        at: '<a@example.com>',
        good: related('Content-ID: <a@example.com>', 'Content-ID: <b@example.com>')
    },
    { rule: 'multipart/related-duplicate-id', about: 'location', bad: related('Content-Location: a.gif', 'Content-Location: a.gif'), at: 'a.gif' },
    {
        rule: 'multipart/rfc822-headers',
        bad: mime('message/rfc822', crlf('X-Test: 1', '', 'text')),
        at: 'X-Test: 1',
        good: mime('message/rfc822', crlf('Subject: a', '', 'text'))
    }
]);

const qp = (...lines: string[]): string => mime('text/plain; charset=utf-8', crlf(...lines), 'Content-Transfer-Encoding: quoted-printable');
const base64 = (...lines: string[]): string => mime('application/octet-stream', crlf(...lines), 'Content-Transfer-Encoding: base64');
const encoding = (value: string): string => mime('text/plain; charset=utf-8', utf8('ä\r\n'), ...(value ? [`Content-Transfer-Encoding: ${value}`] : []));

testRules('transfer encodings', [
    {
        rule: 'encoding/unknown',
        bad: mime('text/plain', TEXT, 'Content-Transfer-Encoding: utf-8'),
        at: 'utf-8',
        good: mime('text/plain', TEXT, 'Content-Transfer-Encoding: X-uuencode')
    },
    {
        rule: 'encoding/on-composite',
        bad: mime('multipart/mixed; boundary=b', '--b\r\n\r\ntext\r\n--b--\r\n', 'Content-Transfer-Encoding: base64'),
        at: 'base64',
        good: mime('multipart/mixed; boundary=b', '--b\r\n\r\ntext\r\n--b--\r\n', 'Content-Transfer-Encoding: 8bit')
    },
    { rule: 'encoding/8bit-as-7bit', bad: encoding('7bit'), at: utf8('ä'), message: /labelled 7bit/, good: encoding('8bit') },
    { rule: 'encoding/8bit-as-7bit', about: 'without a label', bad: encoding(''), at: utf8('ä') },
    {
        rule: 'encoding/8bit-as-7bit',
        about: 'on the multipart around the part',
        bad: multipart('mixed', part(['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit'], utf8('ä'))),
        at: utf8('ä'),
        message: /The multipart\/mixed has no/
    },
    { rule: 'encoding/qp-lowercase-hex', bad: qp('=c3=a4'), at: '=c3', expected: '=C3', count: 2, good: qp('=C3=A4') },
    { rule: 'encoding/qp-invalid-escape', bad: qp('a = b'), at: '= b', good: qp('a =3D b=', 'c') },
    { rule: 'encoding/qp-line-length', bad: qp('a'.repeat(77)), at: 'a'.repeat(77), good: qp(`${'a'.repeat(75)}=`, 'a') },
    { rule: 'encoding/qp-trailing-space', bad: qp('text  '), at: '  ', good: qp('text =20') },
    { rule: 'encoding/qp-raw-octets', bad: qp(utf8('ä')), at: utf8('ä') },
    { rule: 'encoding/base64-line-length', bad: base64('AAAA'.repeat(20)), at: 'AAAA'.repeat(20), good: base64('AAAA'.repeat(19)) },
    { rule: 'encoding/base64-chars', bad: base64('AA!A'), at: '!', cites: '2045 6.8 8', good: base64('AAA=') },
    { rule: 'encoding/base64-chars', about: 'cut off', bad: base64('AAAA', 'AA'), at: 'AA', cites: '2045 6.8 9' },
    { rule: 'encoding/base64-chars', about: 'padding in the middle', bad: base64('AAA=', 'AAAA'), at: '=', message: /after the padding/ }
]);

const inBase64 = (type: string, content: string): string =>
    mime(type, crlf(Buffer.from(content, 'latin1').toString('base64')), 'Content-Transfer-Encoding: base64');
const flowed = (...lines: string[]): string => mime('text/plain; charset=us-ascii; format=flowed', crlf(...lines));

testRules('character sets', [
    { rule: 'charset/undeclared', bad: inBase64('text/plain', '\xe4'), at: 'text/plain', good: inBase64('text/calendar', '\xc3\xa4') },
    { rule: 'charset/unregistered', bad: mime('text/plain; charset=utf-9', TEXT), at: 'charset=utf-9', good: mime('text/plain; charset=x-own', TEXT) },
    { rule: 'charset/unregistered', about: 'in an encoded-word', bad: mail(['Subject: =?utf-9?Q?a?=']), at: '=?utf-9?Q?a?=' },
    {
        rule: 'charset/invalid-bytes',
        bad: inBase64('text/plain; charset=utf-8', 'abc\xe4'),
        at: '5',
        good: inBase64('text/plain; charset=utf-8', 'abc\xc3\xa4')
    },
    { rule: 'charset/invalid-bytes', about: 'in quoted-printable', bad: qp('a=3D=', 'b=E4c'), at: '=E4', good: qp('a=3D=', 'b=C3=A4c') },
    { rule: 'charset/invalid-bytes', about: 'in US-ASCII', bad: inBase64('text/plain; charset=us-ascii', '\xe4'), at: '5', message: /US-ASCII/ },
    {
        rule: 'charset/overlabelled',
        bad: mime('text/plain; charset=iso-8859-1', TEXT),
        at: 'charset=iso-8859-1',
        good: mime('text/plain; charset=utf-8', TEXT)
    },
    {
        rule: 'charset/text-line-breaks',
        bad: inBase64('text/plain; charset=utf-8', 'one\ntwo\n'),
        at: 'C',
        count: 2,
        good: inBase64('text/plain; charset=utf-8', 'one\r\ntwo\r\n')
    },
    { rule: 'charset/text-line-breaks', about: 'in quoted-printable', bad: qp('one=0Atwo'), at: '=0A', good: qp('one=0D=0Atwo') }
]);

testRules('flowed text', [
    { rule: 'flowed/space-stuffing', bad: flowed('From here on'), at: 'From ', good: flowed(' From here on') },
    { rule: 'flowed/quote-depth', bad: flowed('> quoted ', 'answer'), at: ' ', good: flowed('> quoted ', '> text', 'answer ', 'goes on', '-- ', '> x') },
    { rule: 'flowed/delsp-context', bad: mime('text/plain; delsp=yes', TEXT), at: 'delsp=yes', good: mime('text/plain; format=flowed; delsp=yes', TEXT) }
]);

const signed = (parameters: string, ...parts: string[]): string =>
    mime(`multipart/signed; boundary=b;\r\n ${parameters}`, `${parts.map(text => `--b\r\n${text}\r\n`).join('')}--b--\r\n`);
const signature = part(['Content-Type: application/pgp-signature'], 'signature');
const PGP = 'micalg=pgp-sha256; protocol="application/pgp-signature"';
const encrypted = (...parts: string[]): string =>
    mime('multipart/encrypted; boundary=b;\r\n protocol="application/pgp-encrypted"', `${parts.map(text => `--b\r\n${text}\r\n`).join('')}--b--\r\n`);
const control = part(['Content-Type: application/pgp-encrypted'], 'Version: 1');
const data = part(['Content-Type: application/octet-stream'], 'data');
const eightBit = part(['Content-Type: text/plain', 'Content-Transfer-Encoding: 8bit'], 'text');

testRules('secure containers', [
    {
        rule: 'secure/signed-parts',
        bad: signed(PGP, plain),
        at: `multipart/signed; boundary=b;\r\n ${PGP}`,
        message: /1 part instead of two/,
        good: signed(PGP, plain, signature)
    },
    {
        rule: 'secure/signed-params',
        bad: signed('protocol="application/pgp-signature"', plain, signature),
        at: 'multipart/signed; boundary=b;\r\n protocol="application/pgp-signature"',
        message: /no micalg/
    },
    { rule: 'secure/pgp-signature-type', bad: signed(PGP, plain, data), at: 'Content-Type: application/octet-stream' },
    { rule: 'secure/pgp-micalg', bad: signed('micalg=sha256; protocol="application/pgp-signature"', plain, signature), at: 'micalg=sha256' },
    {
        rule: 'secure/pgp-encrypted-parts',
        bad: encrypted(data, control),
        at: 'multipart/encrypted; boundary=b;\r\n protocol="application/pgp-encrypted"',
        good: encrypted(control, data)
    },
    { rule: 'secure/signed-7bit', bad: signed(PGP, eightBit, signature), at: 'Content-Transfer-Encoding: 8bit', cites: '1847 2.1 20' },
    {
        rule: 'secure/signed-7bit',
        about: 'S/MIME',
        bad: signed('micalg=sha-256; protocol="application/pkcs7-signature"', eightBit, part(['Content-Type: application/pkcs7-signature'], 'signature')),
        at: 'Content-Transfer-Encoding: 8bit',
        cites: '8551 3.1.3 1'
    }
]);

const report = (type: string, content: string, fields: string[] = []): string =>
    mail(
        ['MIME-Version: 1.0', `Content-Type: multipart/report; boundary=b;\r\n report-type=${type}`, ...fields],
        `--b\r\n\r\ntext\r\n--b\r\nContent-Type: message/${type}\r\n\r\n${content}\r\n--b--\r\n`
    );
const dsn = (recipient: string): string => report('delivery-status', crlf('Reporting-MTA: dns; example.com', '', recipient));
const RECIPIENT = 'Final-Recipient: rfc822; a@example.com\r\nAction: failed\r\nStatus: 5.1.1';
const receipt = (fields: string, own?: string[]): string => report('disposition-notification', fields, own);
const RECEIPT = crlf('Final-Recipient: rfc822; a@example.com', 'Disposition: manual-action/MDN-sent-manually; displayed');
const FEEDBACK = 'Feedback-Type: abuse\r\nUser-Agent: Test/1.0\r\nVersion: 1\r\n';

testRules('reports', [
    {
        rule: 'report/type-param',
        bad: multipart('report', plain, part(['Content-Type: message/delivery-status'], 'Reporting-MTA: dns; a.example', '', RECIPIENT)),
        at: 'multipart/report; boundary=b',
        expected: 'report-type=delivery-status',
        good: dsn(RECIPIENT)
    },
    {
        rule: 'report/dsn-fields',
        bad: dsn(RECIPIENT.replace('Final', 'Original')),
        at: 'Original-Recipient',
        message: /Final-Recipient/,
        cites: '3464 2.3.2 1'
    },
    { rule: 'report/dsn-fields', about: 'action', bad: dsn(RECIPIENT.replace('Action', 'X-Action')), at: 'Final-Recipient', cites: '3464 2.3.3 1' },
    { rule: 'report/dsn-fields', about: 'status', bad: dsn(RECIPIENT.replace('Status', 'X-Status')), at: 'Final-Recipient', cites: '3464 2.3.4 1' },
    {
        rule: 'report/dsn-fields',
        about: 'reporting MTA',
        bad: report('delivery-status', `Arrival-Date: today\r\n\r\n${RECIPIENT}\r\n`),
        at: 'Arrival-Date',
        cites: '3464 2.2.2 4'
    },
    { rule: 'report/dsn-status', bad: dsn(RECIPIENT.replace('5.1.1', '5.01.1')), at: '5.01.1', good: dsn(RECIPIENT.replace('5.1.1', '5.1.1 (no such user)')) },
    { rule: 'report/mdn-fields', bad: receipt(crlf('Disposition: manual-action/MDN-sent-manually; displayed')), at: 'Disposition', good: receipt(RECEIPT) },
    {
        rule: 'report/mdn-fields',
        about: 'disposition',
        bad: receipt(crlf('Final-Recipient: rfc822; a@example.com')),
        at: 'Final-Recipient',
        cites: '8098 3.2.6 1'
    },
    {
        rule: 'report/mdn-requests-mdn',
        bad: receipt(RECEIPT, ['Disposition-Notification-To: a@example.com']),
        at: 'Disposition-Notification-To',
        good: mail(['Disposition-Notification-To: a@example.com'])
    },
    {
        rule: 'report/arf-fields',
        bad: report('feedback-report', FEEDBACK.replace(/User-Agent.*\r\n/, '')),
        at: 'Feedback-Type',
        message: /no User-Agent/,
        good: report('feedback-report', FEEDBACK)
    },
    {
        rule: 'report/auto-submitted',
        bad: mail(['Auto-Submitted: no', 'Auto-Submitted: auto-replied']),
        at: 'Auto-Submitted: auto-replied',
        good: mail(['Auto-Submitted: auto-replied'])
    }
]);
