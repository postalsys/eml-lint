// Splits the plain text of an RFC into sections and paragraphs.
//
// Paragraphs are counted from the section heading, starting at 1. Older RFCs have no official
// paragraph numbers, so this is the definition behind every number the linter prints: a paragraph is
// a run of lines without an empty line in it, after page headers, page footers and form feeds are
// removed. A paragraph that a page break interrupts mid-sentence is one paragraph.

const PAGE_FOOTER = /\[Page \d+\]\s*$/;
const PAGE_HEADER = /^RFC \d+\s/;
const HEADING = /^ ?((?:Appendix )?(?:\d+|[A-Z])(?:\.\d+)*)\.?\s{1,4}(["'A-Z]\S*.*)$/;

export const normalize = text => text.replace(/\s+/g, ' ').trim();

function withoutPageBreaks(source) {
    const lines = source.replace(/[\r\f]/g, '').split('\n');
    const kept = [];
    const isBlank = index => index < lines.length && !lines[index].trim();

    for (let i = 0; i < lines.length; i++) {
        if (!PAGE_FOOTER.test(lines[i])) {
            kept.push(lines[i]);
            continue;
        }
        while (kept.length && !kept[kept.length - 1].trim()) {
            kept.pop();
        }
        let next = i + 1;
        while (isBlank(next)) {
            next++;
        }
        if (PAGE_HEADER.test(lines[next] || '')) {
            next++;
        }
        while (isBlank(next)) {
            next++;
        }
        const following = lines[next] || '';
        const previous = kept[kept.length - 1] || '';
        // a closing quote or bracket ends a sentence only when no lowercase words follow it
        const isOpen = !/[.:;?!)"]\s*$/.test(previous) || (/[)"]\s*$/.test(previous) && /^\s+[a-z]+ [a-z]/.test(following));
        const continues = isOpen && /^\s+\S/.test(following);
        if (!continues) {
            kept.push('');
        }
        i = next - 1;
    }
    return kept;
}

function parseHeading(line) {
    const match = HEADING.exec(line);
    // table of contents entries end in leader dots or a page number
    if (!match || /\.{3,}|\. \.|\s{4,}\d+$/.test(line) || /^[A-Z]$/.test(match[1])) {
        return null;
    }
    return { section: match[1], title: normalize(match[2]) };
}

export function parseRfc(source) {
    const sections = [{ section: '0', title: '', paragraphs: [] }];
    let paragraph = null;
    for (const line of withoutPageBreaks(source)) {
        const heading = parseHeading(line);
        if (heading) {
            sections.push({ ...heading, paragraphs: [] });
            paragraph = null;
        } else if (!line.trim()) {
            paragraph = null;
        } else if (paragraph) {
            paragraph.push(line);
        } else {
            paragraph = [line];
            sections[sections.length - 1].paragraphs.push(paragraph);
        }
    }
    return sections;
}

// Removes the common indentation, everything else stays as it is in the RFC
export function dedent(lines) {
    const indent = Math.min(...lines.map(line => line.search(/\S/)));
    return lines.map(line => line.slice(indent).trimEnd()).join('\n');
}

// Collected grammar in appendices repeats the text of the sections, so only numbered sections count
export function findQuote(sections, quote) {
    const wanted = normalize(quote);
    for (const { section, title, paragraphs } of sections) {
        if (!/^[1-9]/.test(section)) {
            continue;
        }
        const index = paragraphs.findIndex(lines => normalize(lines.join(' ')).includes(wanted));
        if (index !== -1) {
            return { section, sectionTitle: title, paragraph: index + 1, text: dedent(paragraphs[index]) };
        }
    }
    return null;
}
