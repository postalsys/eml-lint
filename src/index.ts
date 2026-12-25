import { Resolver as DnsResolver } from 'node:dns/promises';
import { lint as lintMessage } from './lint.js';
import type { LintOptions, LintResult } from './types.js';

export type { Finding, LintOptions, LintResult, MessagePart, Resolver, RfcReference, Severity, SignatureResult } from './types.js';
export { describeRule, formatReference, isRuleId, listRules, ruleGroups, type CitedParagraph, type Rule, type RuleId } from './rfc/citations.js';
export { formatText, type TextOptions } from './report/text.js';
export { formatJson, type JsonReport } from './report/json.js';
export { resolverFromCache, type DnsCache } from './dkim/cache.js';
export { name, version } from './package-info.js';

let dnsResolver: DnsResolver | undefined;

/**
 * Checks a message against the RFCs. Whatever the message has in it, the promise is only rejected for
 * invalid options.
 */
export function lint(input: Uint8Array | ArrayBuffer | string, options: LintOptions = {}): Promise<LintResult> {
    if (!options.dns || options.resolver) {
        return lintMessage(input, options);
    }
    const resolver = (dnsResolver ??= new DnsResolver({ timeout: 5000, tries: 2 }));
    return lintMessage(input, { ...options, resolver: name => resolver.resolveTxt(name) });
}
