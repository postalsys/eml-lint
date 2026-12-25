import { crlf, mail, mime, multipart, part, testRules, utf8 } from '../helpers.js';

const word = (length: number): string => 'x'.repeat(length);
const base = mail();

testRules('bytes and lines', [
    {
        rule: 'format/line-length-max',
        about: 'in the body',
        bad: mail([], crlf('first', word(999))),
        at: word(999),
        message: /999 octets/
    },
    { rule: 'format/line-length-max', about: 'in the header', bad: mail([`X-Long: ${word(1000)}`]), at: `X-Long: ${word(1000)}` },
    {
        rule: 'format/line-length-recommended',
        about: 'in the body',
        bad: mail([], crlf(word(79), 'short', word(80))),
        at: word(79),
        count: 2,
        message: /79 characters, and 1 more/,
        good: mail([], crlf(word(78)))
    },
    {
        rule: 'format/line-length-recommended',
        about: 'in the header',
        bad: mail([`X-Long: ${word(80)}`]),
        at: `X-Long: ${word(80)}`,
        good: mail([`X-Long: ${word(60)}\r\n ${word(70)}`])
    },
    {
        rule: 'format/line-length-recommended',
        about: 'in several fields, as one finding',
        bad: mail([`X-Long: ${word(80)}`, `X-Longer: ${word(90)}`, 'X-Short: a', `X-Last: ${word(80)}`]),
        at: `X-Long: ${word(80)}`,
        count: 3,
        message: /^X-Long has a line of 88 characters, and 2 more like it, it should be folded$/
    },
    {
        rule: 'format/bare-cr-lf',
        about: 'in the header',
        bad: base.replace('Subject: Saying Hello\r\n', 'Subject: Saying Hello\n'),
        at: '\n',
        cites: '5322 2.2 1',
        good: base
    },
    { rule: 'format/bare-cr-lf', about: 'in the body', bad: mail([], 'one\ntwo\nthree\r\n'), at: '\n', count: 2, cites: '5322 2.3 2' },
    { rule: 'format/bare-cr-lf', about: 'as a CR', bad: mail([], 'one\rtwo\r\n'), at: '\r', message: /CR without LF/ },
    {
        rule: 'format/bare-cr-lf',
        about: 'in the whole file',
        bad: base.replace(/\r\n/g, '\n'),
        at: '\n',
        message: /LF line endings instead of CRLF on 7 lines/
    },
    { rule: 'format/control-chars', bad: mail([], crlf('bell \x07 rings')), at: '\x07', message: /0x07/, good: mail([], crlf('tab\tand form feed \x0c')) },
    {
        rule: 'format/control-chars',
        about: 'in the text before the first part',
        bad: mime('multipart/mixed; boundary=b', `text\0\r\n--b\r\n\r\nhello\r\n--b--\r\n`),
        at: '\0',
        also: ['multipart/preamble-epilogue']
    },
    {
        rule: 'format/header-body-separator',
        bad: crlf(
            'Date: Fri, 21 Nov 1997 09:55:06 -0600',
            'From: a@example.com',
            'Message-ID: <1@example.com>',
            'The text starts here',
            'and has',
            'three lines'
        ),
        at: 'The text starts here'
    },
    {
        rule: 'format/header-body-separator',
        about: 'in a part without header fields',
        bad: multipart('mixed', 'only text\r\n'),
        at: 'only text',
        good: multipart('mixed', '\r\nonly text')
    }
]);

testRules('header section', [
    { rule: 'header/name-chars', bad: mail(['X-T\xe4st: value']), at: 'X-T\xe4st', good: mail(["X-!#$%&'*+-/=?^_`{|}~: value"]) },
    {
        rule: 'header/name-chars',
        about: 'with a byte order mark',
        bad: `\xef\xbb\xbf${mail(['Date:', 'X-First: 1'])}`.replace(/$/, ''),
        at: '\xef\xbb\xbfFrom',
        also: ['header/required-fields'],
        message: /byte order mark/
    },
    { rule: 'header/space-before-colon', bad: mail(['X-Test : value']), at: ' ', expected: 'X-Test:', good: mail(['X-Test:value']) },
    { rule: 'header/whitespace-only-fold', bad: mail(['X-Test: one\r\n  \r\n two']), at: '  ', good: mail(['X-Test: one\r\n  two']) },
    {
        rule: 'header/whitespace-only-fold',
        about: 'where the empty line should be',
        bad: base.replace('\r\n\r\n', '\r\n \r\n\r\n'),
        at: ' ',
        message: /an empty line was probably meant/
    },
    { rule: 'header/raw-8bit', bad: mail(['Subject: T\xe4nan']), at: '\xe4', good: mail(['Subject: =?iso-8859-1?Q?T=E4nan?=']) },
    { rule: 'header/required-fields', bad: mail(['Date:']), at: 'From', message: /no Date field/, cites: '5322 3.6 4' },
    { rule: 'header/required-fields', about: 'with both missing', bad: mail(['Date:', 'From:']), at: 'To', message: /no Date and no From/ },
    { rule: 'header/max-occurrences', bad: mail(['Subject: one', 'subject: two']), at: 'subject: two', good: mail(['Comments: one', 'Comments: two']) },
    {
        rule: 'header/unparsable-line',
        bad: mail(['This is not a field', 'X-Next: 1']),
        at: 'This is not a field',
        good: mail(['This-is: a field', 'X-Next: 1'])
    },
    {
        rule: 'header/unparsable-line',
        about: 'of an mbox file',
        bad: `From jdoe@machine.example Fri Nov 21 09:55:06 1997\r\n${base}`,
        at: 'From jdoe@machine.example Fri Nov 21 09:55:06 1997',
        message: /mbox/
    },
    {
        rule: 'header/trace-order',
        bad: mail(['Return-Path: <a@example.com>']),
        at: 'Return-Path',
        message: /comes after Date/,
        good: `Return-Path: <a@example.com>\r\nX-Other: 1\r\n${base}`
    },
    {
        rule: 'header/utf8-needs-smtputf8',
        bad: mail([utf8('Subject: Tänan')]),
        at: utf8('Tänan'),
        good: mail(['Subject: =?utf-8?Q?T=C3=A4nan?='])
    },
    {
        rule: 'header/utf8-with-encoded-word',
        bad: mail([utf8('Subject: Tänan'), 'Comments: =?utf-8?Q?T=C3=A4nan?=']),
        at: '=?utf-8?Q?T=C3=A4nan?=',
        also: ['header/utf8-needs-smtputf8']
    },
    { rule: 'header/utf8-nfc', bad: mail([utf8('Subject: Ta\u0308nan')]), at: utf8('Ta\u0308nan'), also: ['header/utf8-needs-smtputf8'] },
    { rule: 'header/obsolete-syntax', about: 'a control character', bad: mail(['Subject: a\x01b']), at: '\x01' },
    {
        rule: 'header/obsolete-syntax',
        about: 'a source route',
        bad: mail(['To: <@a.example,@b.example:c@example.com>']),
        at: '@a.example,@b.example:',
        good: mail(['To: <c@example.com>'])
    },
    {
        rule: 'header/obsolete-syntax',
        about: 'spaces in an address',
        bad: mail(['To: a . b @ example.com']),
        at: 'a . b @ example.com',
        good: mail(['To: a.b@example.com'])
    },
    {
        rule: 'header/obsolete-syntax',
        about: 'an empty list element',
        bad: mail(['To: a@example.com,, b@example.com']),
        at: ',',
        good: mail(['To: a@example.com, b@example.com'])
    },
    {
        rule: 'header/obsolete-syntax',
        about: 'a comment in a date',
        bad: mail(['Date: Fri, 21 (day) Nov 1997 09:55:06 -0600']),
        at: '09:55:06 -0600',
        good: mail(['Date: Fri, 21 Nov 1997 09:55:06 -0600 (CST)'])
    },
    { rule: 'header/obsolete-syntax', about: 'quotes in a Message-ID', bad: mail(['Message-ID: <"a b"@example.com>']), at: '<"a b"@example.com>' }
]);

testRules('dates', [
    { rule: 'date/syntax', bad: mail(['Date: 21.11.1997']), at: '21.11.1997', good: mail(['Date: 21 Nov 1997 09:55 -0600']) },
    { rule: 'date/syntax', about: 'without a zone', bad: mail(['Date: Fri, 21 Nov 1997 09:55:06']), at: 'Fri, 21 Nov 1997 09:55:06', message: /no time zone/ },
    { rule: 'date/syntax', about: 'with an unknown zone', bad: mail(['Date: Fri, 21 Nov 1997 09:55:06 EEST']), at: 'EEST' },
    { rule: 'date/syntax', about: 'empty', bad: mail(['Date: ']), at: 'Date', message: /is empty/ },
    {
        rule: 'date/semantics',
        about: 'weekday',
        bad: mail(['Date: Thu, 21 Nov 1997 09:55:06 -0600']),
        at: 'Thu',
        expected: 'Fri',
        cites: '5322 3.3 19',
        message: /is a Friday/
    },
    {
        rule: 'date/semantics',
        about: 'day of the month',
        bad: mail(['Date: Sat, 29 Feb 1997 09:55:06 -0600']),
        at: '29',
        message: /28 days/,
        good: mail(['Date: Thu, 29 Feb 1996 09:55:06 -0600'])
    },
    {
        rule: 'date/semantics',
        about: 'time',
        bad: mail(['Date: Fri, 21 Nov 1997 24:00:00 -0600']),
        at: '24:00:00',
        good: mail(['Date: Fri, 21 Nov 1997 23:59:60 -0600'])
    },
    {
        rule: 'date/semantics',
        about: 'zone',
        bad: mail(['Date: Fri, 21 Nov 1997 09:55:06 +0360']),
        at: '+0360',
        good: mail(['Date: Fri, 21 Nov 1997 09:55:06 +0359'])
    },
    { rule: 'date/two-digit-year', bad: mail(['Date: Fri, 21 Nov 97 09:55:06 -0600']), at: '97', expected: '1997' },
    {
        rule: 'date/obsolete-zone',
        bad: mail(['Date: Fri, 21 Nov 1997 09:55:06 GMT']),
        at: 'GMT',
        expected: '+0000',
        good: mail(['Date: Fri, 21 Nov 1997 09:55:06 +0000'])
    }
]);

const received = (value: string): string => `Received: ${value}\r\n${base}`;
const stamp = 'from x.example (x.example [192.0.2.1])\r\n by example.net with ESMTP id 1;\r\n Fri, 21 Nov 1997 10:01:22 -0600';

testRules('trace fields', [
    { rule: 'trace/received-syntax', bad: received('from x.example by example.net'), at: 'from x.example by example.net', good: received(stamp) },
    {
        rule: 'trace/received-ipv6',
        options: { on: ['trace/received-ipv6'] },
        bad: received(stamp.replace('example.net', '2001:db8::1')),
        at: '2001:db8::1',
        expected: '[IPv6:2001:db8::1]',
        good: received(stamp.replace('example.net', '[IPv6:2001:db8::1]'))
    },
    {
        rule: 'trace/received-syntax',
        about: 'stray character after an IPv6 address',
        bad: received(stamp.replace('example.net', '2001:db8::1').replace('id 1', 'pid: 1')),
        at: ':'
    },
    { rule: 'trace/received-syntax', about: 'time without a comment', bad: received(stamp.replace('id 1', 'id 10:20:30')), at: ':' },
    { rule: 'trace/received-syntax', about: 'stray character', bad: received(stamp.replace('id 1', 'pid: 1')), at: ':' },
    { rule: 'trace/received-syntax', about: 'open comment', bad: received(stamp.replace('192.0.2.1])', '192.0.2.1]')), at: '(' },
    { rule: 'trace/received-syntax', about: 'bad date', bad: received('from x.example by example.net; yesterday'), at: 'yesterday' },
    { rule: 'trace/received-obsolete-date', bad: received(stamp.replace('-0600', 'GMT')), at: 'Fri, 21 Nov 1997 10:01:22 GMT', cites: '5321 4.4 21' },
    { rule: 'trace/return-path-syntax', bad: `Return-Path: a@example.com\r\n${base}`, at: 'a@example.com', good: `Return-Path: <>\r\n${base}` },
    {
        rule: 'trace/resent-required',
        bad: `Resent-To: a@example.com\r\n${base}`,
        at: 'Resent-To',
        good: `Resent-From: b@example.com\r\nResent-To: a@example.com\r\nResent-Date: Mon, 24 Nov 1997 14:22:01 -0800\r\n${base}`
    }
]);

const longDomain = `${'a'.repeat(60)}.`.repeat(5);

testRules('addresses', [
    { rule: 'address/syntax', bad: mail(['To: Mary Smith']), at: 'Mary Smith', cites: '5322 3.4 2', good: mail(['To: undisclosed-recipients:;']) },
    { rule: 'address/syntax', about: 'empty field', bad: mail(['To: ']), at: 'To', message: /empty/, good: mail(['Bcc: ']) },
    { rule: 'address/syntax', about: 'domain', bad: mail(['To: <mary@example..net>']), at: 'mary@example..net', cites: '5322 3.4.1 3' },
    { rule: 'address/syntax', about: 'missing @', bad: mail(['To: Mary <mary>']), at: 'mary' },
    { rule: 'address/syntax', about: 'missing comma', bad: mail(['To: a@example.com b@example.com']), at: 'a@example.com b@example.com', message: /no comma/ },
    { rule: 'address/syntax', about: 'open bracket', bad: mail(['To: Mary <mary@example.net']), at: 'Mary <mary@example.net' },
    { rule: 'address/syntax', about: 'text after the address', bad: mail(['To: <mary@example.net> Mary']), at: 'Mary' },
    {
        rule: 'address/syntax',
        about: 'open group',
        bad: mail(['To: Team: a@example.com']),
        at: 'Team',
        good: mail(['To: Team: a@example.com, b@example.com;, c@example.com'])
    },
    { rule: 'address/syntax', about: 'open quote', bad: mail(['To: "Mary <mary@example.net>']), at: '"Mary' },
    {
        rule: 'address/syntax',
        about: 'two senders',
        bad: mail(['Sender: a@example.com, b@example.com']),
        at: 'a@example.com, b@example.com',
        cites: '6854 2.1 3'
    },
    { rule: 'address/syntax', about: 'no comma after a group', bad: mail(['To: Team:; a@example.com']), at: 'a@example.com' },
    {
        rule: 'address/unquoted-specials',
        about: 'comma',
        bad: mail(['From: Doe, John <jdoe@machine.example>']),
        at: 'Doe, John',
        expected: '"Doe, John"',
        good: mail(['From: "Doe, John" <jdoe@machine.example>'])
    },
    { rule: 'address/unquoted-specials', about: 'period', bad: mail(['From: John Q. Doe <jdoe@machine.example>']), at: 'John Q. Doe' },
    { rule: 'address/unquoted-specials', about: '@', bad: mail(['From: jdoe@machine.example <jdoe@machine.example>']), at: 'jdoe@machine.example' },
    {
        rule: 'address/multiple-from-sender',
        bad: mail(['From: a@example.com, b@example.com']),
        at: 'a@example.com, b@example.com',
        good: mail(['From: a@example.com, b@example.com', 'Sender: c@example.com'])
    },
    {
        rule: 'address/sender-redundant',
        bad: mail(['Sender: jdoe@Machine.example']),
        at: 'jdoe@Machine.example',
        good: mail(['Sender: secretary@machine.example'])
    },
    { rule: 'address/local-part-length', bad: mail([`To:\r\n ${word(65)}@a.example`]), at: word(65), good: mail([`To:\r\n ${word(64)}@a.example`]) },
    {
        rule: 'address/domain-length',
        bad: mail([`To:\r\n a@${longDomain.slice(0, 256)}`]),
        at: longDomain.slice(0, 256),
        also: ['format/line-length-recommended']
    },
    {
        rule: 'address/needless-quotes',
        bad: mail(['To: "mary.smith"@example.net']),
        at: '"mary.smith"',
        expected: 'mary.smith',
        good: mail(['To: "mary..smith"@example.net'])
    },
    {
        rule: 'address/comment-as-name',
        bad: mail(['To: mary@example.net (Mary Smith)']),
        at: '(Mary Smith)',
        expected: 'Mary Smith <user@example.com>',
        good: mail(['To: Mary Smith <mary@example.net> (home)'])
    },
    { rule: 'address/from-group', bad: mail(['From: Team:;']), at: 'Team:;' }
]);

testRules('identifiers', [
    { rule: 'ident/message-id-missing', bad: mail(['Message-ID:']), at: 'Date' },
    {
        rule: 'ident/message-id-syntax',
        bad: mail(['Message-ID: 1234@example.com']),
        at: '1234@example.com',
        message: /angle brackets/,
        good: mail(['Message-ID: <1234@[192.0.2.1]>'])
    },
    { rule: 'ident/message-id-syntax', about: 'without @', bad: mail(['Message-ID: <1234>']), at: '<1234>', message: /no @/ },
    {
        rule: 'ident/message-id-syntax',
        about: 'two identifiers',
        bad: mail(['Message-ID: <1@example.com> <2@example.com>']),
        at: '<1@example.com> <2@example.com>',
        message: /more than one/
    },
    {
        rule: 'ident/references-syntax',
        bad: mail(['References: <1@example.com>, <2@example.com>', 'In-Reply-To: <2@example.com>']),
        at: ',',
        good: mail(['References: <1@example.com> <2@example.com>', 'In-Reply-To: <2@example.com>'])
    },
    { rule: 'ident/references-syntax', about: 'nothing in it', bad: mail(['References: <1@example.com>', 'In-Reply-To: your message']), at: 'your message' },
    { rule: 'ident/reply-headers', bad: mail(['In-Reply-To: <2@example.com>']), at: 'In-Reply-To', expected: 'References:' },
    {
        rule: 'ident/content-id-syntax',
        bad: mime('text/plain', crlf('a'), 'Content-ID: <logo>'),
        at: '<logo>',
        good: mime('text/plain', crlf('a'), 'Content-ID: <logo@example.com>')
    },
    {
        rule: 'ident/content-id-duplicate',
        bad: multipart('mixed', part(['Content-ID: <a@example.com>'], 'a'), part(['Content-ID: <a@example.com>'], 'b')),
        at: '<a@example.com>',
        good: multipart('mixed', part(['Content-ID: <a@example.com>'], 'a'), part(['Content-ID: <b@example.com>'], 'b'))
    }
]);

const encoded = (content: string): string => `=?utf-8?Q?${content}?=`;

testRules('encoded-words', [
    {
        rule: 'encword/length',
        bad: mail([`Subject:\r\n ${encoded(word(64))}`]),
        at: encoded(word(64)),
        message: /76 characters/,
        good: mail([`Subject:\r\n ${encoded(word(63))}`])
    },
    {
        rule: 'encword/line-length',
        bad: mail([`Subject: ${encoded(word(50))} abcdef`]),
        at: `Subject: ${encoded(word(50))} abcdef`,
        message: /78 characters/,
        good: mail([`Subject: ${encoded(word(50))} abcd`])
    },
    {
        rule: 'encword/whitespace',
        bad: mail(['Subject: =?iso-8859-1?q?this is some text?=']),
        at: '=?iso-8859-1?q?this is some text?=',
        good: mail(['Subject: =?iso-8859-1?q?this=20is=20some=20text?='])
    },
    {
        rule: 'encword/not-separated',
        bad: mail([`Subject: Re:${encoded('a')}`]),
        at: encoded('a'),
        cites: '2047 5 3',
        message: /before/,
        good: mail([`Subject: Re: ${encoded('a')}`])
    },
    {
        rule: 'encword/not-separated',
        about: 'in a name',
        bad: mail([`To: ${encoded('a')}<a@example.com>`]),
        at: encoded('a'),
        cites: '2047 5 10',
        message: /after/,
        good: mail([`To: ${encoded('a')} <a@example.com>`])
    },
    {
        rule: 'encword/not-separated',
        about: 'in the name of a group',
        bad: mail([`To: ${encoded('a')}:a@example.com;`]),
        at: encoded('a'),
        cites: '2047 5 10',
        message: /after/,
        good: mail([`To: ${encoded('a')} :a@example.com;`])
    },
    {
        rule: 'encword/phrase-chars',
        bad: mail([`To: ${encoded('Smith,_Mary')} <a@example.com>`]),
        at: encoded('Smith,_Mary'),
        expected: '=2C',
        good: mail([`Subject: ${encoded('Smith,_Mary')}`])
    },
    { rule: 'encword/in-addr-spec', bad: mail([`To: <${encoded('mary')}@example.com>`]), at: encoded('mary') },
    { rule: 'encword/in-quoted-string', bad: mail([`To: "${encoded('Mary')}" <a@example.com>`]), at: encoded('Mary') },
    { rule: 'encword/in-received', bad: received(stamp.replace('id 1', `id ${encoded('a')}`)), at: encoded('a') },
    {
        rule: 'encword/in-parameter',
        bad: mime('text/plain', crlf('a'), `Content-Disposition: attachment; filename="${encoded('a')}"`),
        at: encoded('a'),
        good: mime('text/plain', crlf('a'), "Content-Disposition: attachment; filename*=utf-8''%C3%A4.txt")
    },
    {
        rule: 'encword/split-char',
        bad: mail([`Subject: ${encoded('T=C3')}\r\n ${encoded('=A4nan')}`]),
        at: encoded('T=C3'),
        good: mail([`Subject: ${encoded('T=C3=A4')}\r\n ${encoded('nan')}`])
    },
    { rule: 'encword/split-char', about: 'in another charset', bad: mail(['Subject: =?shift_jis?Q?=83?=\r\n =?shift_jis?Q?=65?=']), at: '=?shift_jis?Q?=83?=' },
    { rule: 'encword/malformed', bad: mail(['Subject: =?utf-8?B?abc?=']), at: '=?utf-8?B?abc?=', message: /base64/, good: mail(['Subject: =?utf-8?B?YWJj?=']) },
    { rule: 'encword/malformed', about: 'unknown encoding', bad: mail(['Subject: =?utf-8?X?abc?= =?utf-8?X?def?=']), at: '=?utf-8?X?abc?=', count: 2 },
    { rule: 'encword/malformed', about: 'without an end', bad: mail(['Subject: =?utf-8?Q?abc']), at: '=?utf-8?Q?abc' },
    { rule: 'encword/malformed', about: 'invalid text', bad: mail([`Subject: ${encoded('=FF')}`]), at: encoded('=FF'), message: /not valid utf-8/ }
]);
