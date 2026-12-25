// Names for DNS queries

const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i;

// Internationalized messages can have U-labels, DNS has A-labels. The URL parser is the converter that
// every platform has. It only gets one label at a time, and none with ASCII characters that mean something in a URL.
function toLabel(label: string): string | null {
    let ascii = label;
    if (/[^\x00-\x7f]/.test(label) && !/[^A-Za-z0-9_\x80-\uffff-]/.test(label)) {
        try {
            ascii = new URL(`http://${label}`).hostname;
        } catch {
            return null;
        }
    }
    return LABEL.test(ascii) ? ascii : null;
}

/** The name with A-labels, or null when it is not a name that can be in DNS */
export function toDnsName(name: string): string | null {
    const labels = name.split('.').map(toLabel);
    const ascii = labels.join('.');
    return labels.includes(null) || ascii.length > 253 ? null : ascii;
}
