# eml-lint

Checks email messages (`.eml` files) against the RFCs. Every finding points at the exact place in the message and at the exact paragraph of the RFC that it breaks.

**Try it in the browser: [eml-lint.imapkit.com](https://eml-lint.imapkit.com)**. The checks run in the page, and your message is not uploaded.

```
$ npx @postalsys/eml-lint newsletter.eml
newsletter.eml
  12:7  error    The weekday is wrong, 25 Dec 2026 is a Friday
        found:    Thu
        expected: Fri
        RFC 5322 section 3.3, paragraph 19: "the day-of-week (if included) MUST be the day implied by the date"
        date/semantics  https://www.rfc-editor.org/rfc/rfc5322.html#section-3.3
  1 error, 0 warnings
```

There are 139 rules from 27 RFCs. They cover the message format, dates, addresses, encoded-words, MIME structure, transfer encodings, character sets, mailing list fields, S/MIME and OpenPGP containers, delivery reports, and DKIM and ARC signatures. The module has no dependencies.

## Severities

| Severity | Meaning                                                                       |
| -------- | ----------------------------------------------------------------------------- |
| error    | Breaks a MUST or the grammar. Syntax that the RFC calls obsolete is included. |
| warning  | Goes against a SHOULD                                                         |
| note     | Allowed, but worth knowing                                                    |

One rule is off by default. `trace/received-ipv6` reports IPv6 addresses without brackets in Received fields. The RFC does not allow them, but large providers write them into most messages, and a sender cannot change that. Turn it on with `--on trace/received-ipv6`.

## Command line

With Node.js 20 or newer, `npx` runs it without installing. There are also signed executables that do not need Node.js:

- macOS: [Apple silicon](https://github.com/postalsys/eml-lint/releases/latest/download/eml-lint-arm.pkg), [Intel](https://github.com/postalsys/eml-lint/releases/latest/download/eml-lint.pkg)
- Linux x64: [eml-lint.tar.gz](https://github.com/postalsys/eml-lint/releases/latest/download/eml-lint.tar.gz)
- Windows x64: [eml-lint.exe](https://github.com/postalsys/eml-lint/releases/latest/download/eml-lint.exe)

The checksums are in [hashes.txt](https://github.com/postalsys/eml-lint/releases/latest/download/hashes.txt), signed with the GPG key of Postalsys Releases. The command is then `eml-lint` in place of `npx @postalsys/eml-lint`.

```
npx @postalsys/eml-lint message.eml other.eml
cat message.eml | npx @postalsys/eml-lint
```

| Option               | What it does                                                  |
| -------------------- | ------------------------------------------------------------- |
| `--format json`      | Prints a JSON report, described by [schema.json](schema.json) |
| `--quiet`            | Prints errors only                                            |
| `--no-color`         | Prints without colors                                         |
| `--explain <rule>`   | Prints a rule with the RFC paragraphs behind it               |
| `--list-rules`       | Prints all rules                                              |
| `--on <rule>`        | Turns on a rule that is off by default. Can be repeated.      |
| `--off <rule>`       | Turns off a rule, or a group such as `list`. Can be repeated. |
| `--allow-lf`         | Accepts files that use LF line endings                        |
| `--max-warnings <n>` | Exits with 1 when there are more warnings than this           |
| `--dns`              | Looks up DKIM keys in DNS to verify signatures                |
| `--dns-cache <file>` | Takes DNS answers from a JSON file, without the network       |
| `--time <timestamp>` | Verifies signatures as of this time, in seconds since 1970    |

The exit code is 0 without errors, 1 with errors, and 2 for wrong usage or a file that cannot be read.

Many programs store messages with LF line endings, while the RFC requires CRLF. If that is fine for your files, use `--allow-lf`.

## Node.js module

Works with `import` and `require`, and has TypeScript types.

```js
import { readFile } from 'node:fs/promises';
import { lint, formatText } from '@postalsys/eml-lint';

const result = await lint(await readFile('message.eml'));

for (const { line, column, severity, message, rfc } of result.findings) {
    console.log(`${line}:${column} ${severity} ${message} (RFC ${rfc.number} section ${rfc.section}, paragraph ${rfc.paragraph})`);
}
console.log(formatText('message.eml', result));
```

`lint(message, options)` takes a `Buffer`, `Uint8Array`, `ArrayBuffer` or string. Prefer bytes: a string is read as UTF-8, so the original bytes of other character sets are lost. The promise is not rejected because of anything in the message, only for invalid options.

| Option       | Default |                                                                                                     |
| ------------ | ------- | --------------------------------------------------------------------------------------------------- |
| `allowLf`    | `false` | Accept a file that uses LF for all its line endings                                                 |
| `on`         |         | Array of rules or groups to turn on that are off by default                                         |
| `off`        |         | Array of rules or groups to turn off                                                                |
| `dns`        | `false` | Look up DKIM keys in DNS                                                                            |
| `resolver`   |         | Function with the signature of `dns.promises.resolve`, used in place of DNS. Turns on verification. |
| `curTime`    | now     | Time to check signatures at, as a `Date`, milliseconds or a string                                  |
| `maxPerRule` | `50`    | Most findings to list for one rule. `result.totals` still counts all of them.                       |
| `maxDepth`   | `50`    | Deepest nesting of parts to read                                                                    |
| `maxParts`   | `10000` | Most parts to read. `result.truncated` says whether a limit was reached.                            |

The result has `errors`, `warnings` and `notes` as numbers, and

- `findings`: in the order of the file, each with `rule`, `severity`, `message`, `line`, `column`, `offset`, `length`, `part`, `rfc`, and `found`, `expected` and `count` where they apply. Positions count bytes.
- `structure`: the tree of MIME parts with their byte ranges
- `signatures`: every DKIM and ARC signature with its `status` (`pass`, `fail` or `unchecked`). `expired` is set when its x= time has passed, which does not change the status.

`describeRule(id)`, `listRules()`, `formatText()` and `formatJson()` are also exported.

## DKIM and ARC

Without a key, only what needs no key is checked: the syntax of the signature, its dates and the hash of the body. With `--dns` or `dns: true` the signatures are verified in full.

To check an old message, or to run without a network, give the DNS answers and the time yourself. The cache has the same format as that of [mailauth](https://github.com/postalsys/mailauth):

```json
{ "selector._domainkey.example.com": { "TXT": [["v=DKIM1; k=rsa; p=..."]] } }
```

```
npx @postalsys/eml-lint --dns-cache keys.json --time 1528637909 message.eml
```

```js
import { lint, resolverFromCache } from '@postalsys/eml-lint';

await lint(message, { resolver: resolverFromCache(keys), curTime: 1528637909000 });
```

In the browser you can paste the key record and set the time.

## How rules are made

A rule exists only if there is a paragraph to point at. [rules/catalog.txt](rules/catalog.txt) has a word for word quote for each rule. The build downloads the RFCs from rfc-editor.org, finds the quotes, and works out section and paragraph from the text. If a quote is not in the RFC, the build fails. Paragraphs are counted from the section heading, and a paragraph that continues after a page break counts once.

The linter is tested with the [Synthetic Email Corpus](https://github.com/postalsys/synthetic-email-corpus) (CC BY 4.0), 12,761 messages with 21,128 signatures. The structure is compared with the manifest of the corpus, and the signature results with mailauth.

## License

&copy; Postal Systems OÜ. Licensed under [MIT-0](LICENSE).
