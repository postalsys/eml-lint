import { catalog, groups } from './catalog.js';
import type { RfcReference, Severity } from '../types.js';

export type RuleId = keyof typeof catalog;
export type Citation<R extends RuleId> = keyof (typeof catalog)[R]['citations'];

export interface CitedParagraph extends RfcReference {
    /** The whole paragraph */
    text: string;
}

export interface Rule {
    id: RuleId;
    group: string;
    severity: Severity;
    title: string;
    /** Only runs when it is turned on */
    optional: boolean;
    /** The paragraph the rule is based on, and others it can cite */
    citations: CitedParagraph[];
}

interface CatalogCitation {
    rfc: number;
    section: string;
    sectionTitle: string;
    paragraph: number;
    text: string;
    quote: string;
}

const toReference = ({ rfc, section, sectionTitle, paragraph, quote }: CatalogCitation): RfcReference => ({
    number: rfc,
    section,
    sectionTitle,
    paragraph,
    quote,
    url: `https://www.rfc-editor.org/rfc/rfc${rfc}.html#section-${section}`
});

export const isRuleId = (id: string): id is RuleId => Object.hasOwn(catalog, id);

/** The rules that a name stands for: the id of a rule, a group, or the first half of an id such as "dkim" */
export const rulesMatching = (name: string): RuleId[] =>
    (Object.keys(catalog) as RuleId[]).filter(id => id === name || catalog[id].group === name || id.startsWith(`${name}/`));

export function reference(rule: RuleId, citation = 'default'): RfcReference {
    const citations = catalog[rule].citations as unknown as Record<string, CatalogCitation>;
    return toReference((citations[citation] ?? citations.default) as CatalogCitation);
}

export function describeRule(id: RuleId): Rule {
    const { group, severity, title, optional, citations } = catalog[id];
    return {
        id,
        group,
        severity,
        title,
        optional,
        citations: Object.values(citations as unknown as Record<string, CatalogCitation>).map(entry => ({ ...toReference(entry), text: entry.text }))
    };
}

/** Every rule, in the order of the catalog */
export const listRules = (): Rule[] => (Object.keys(catalog) as RuleId[]).map(describeRule);

export const ruleGroups: readonly { id: string; title: string }[] = groups;

/** "RFC 5322 section 3.6, paragraph 4" */
export const formatReference = ({ number, section, paragraph }: RfcReference): string => `RFC ${number} section ${section}, paragraph ${paragraph}`;
