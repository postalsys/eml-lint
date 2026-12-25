// date-time, RFC 5322 sections 3.3 and 4.3

import { blankComments } from './tokens.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DATE =
    /^[ \t\r\n]*(?:(?<weekday>[A-Za-z]+)[ \t\r\n]*(?<comma>,)[ \t\r\n]*)?(?<day>\d{1,2})[ \t\r\n]+(?<month>[A-Za-z]{3})[ \t\r\n]+(?<year>\d{2,})[ \t\r\n]+(?<hour>\d{2})[ \t\r\n]*:[ \t\r\n]*(?<minute>\d{2})(?:[ \t\r\n]*:[ \t\r\n]*(?<second>\d{2}))?(?:[ \t\r\n]*(?<zone>[+-]\d{4}|[A-Za-z]+))?[ \t\r\n]*$/d;

export interface DatePart {
    start: number;
    end: number;
    text: string;
}

export interface ParsedDate {
    parts: Partial<Record<'weekday' | 'day' | 'month' | 'year' | 'hour' | 'minute' | 'second' | 'zone', DatePart>>;
    day: number;
    /** One based */
    month: number;
    year: number;
    hour: number;
    minute: number;
    second: number;
    /** Comments or white space in places that only the obsolete grammar allows */
    obsoleteSpacing: boolean;
}

/** Returns null when the value has no resemblance to a date-time, also under the obsolete grammar */
export function parseDate(text: string, start: number, end: number): ParsedDate | null {
    const value = blankComments(text, start, end);
    const match = DATE.exec(value);
    if (!match?.groups || !match.indices?.groups) {
        return null;
    }
    const parts: ParsedDate['parts'] = {};
    for (const name of ['weekday', 'day', 'month', 'year', 'hour', 'minute', 'second', 'zone'] as const) {
        const range = match.indices.groups[name];
        if (range) {
            parts[name] = { start: start + range[0], end: start + range[1], text: match.groups[name] as string };
        }
    }
    const { weekday, month, year, hour, minute, second } = parts;
    const monthIndex = MONTHS.indexOf((month as DatePart).text.toLowerCase());
    if (monthIndex === -1 || (weekday && !DAYS.includes(weekday.text.toLowerCase()))) {
        return null;
    }
    // Comments are only allowed after the zone, and white space around the colons not at all
    const lastPart = parts.zone ?? second ?? (minute as DatePart);
    const raw = text.slice(start, lastPart.end);
    const time = text.slice((hour as DatePart).start, (second ?? (minute as DatePart)).end);
    const beforeComma = weekday ? text[weekday.end] : ',';
    return {
        parts,
        day: Number((parts.day as DatePart).text),
        month: monthIndex + 1,
        year: fullYear((year as DatePart).text),
        hour: Number((hour as DatePart).text),
        minute: Number((minute as DatePart).text),
        second: Number(second?.text ?? 0),
        obsoleteSpacing:
            raw.includes('(') || /[ \t\r\n]/.test(time) || beforeComma !== ',' || (!!parts.zone && !/[ \t\r\n]/.test(text[parts.zone.start - 1] as string))
    };
}

// RFC 5322 section 4.3
function fullYear(digits: string): number {
    const year = Number(digits);
    if (digits.length === 2) {
        return year + (year < 50 ? 2000 : 1900);
    }
    return digits.length === 3 ? year + 1900 : year;
}

export const isObsoleteZone = (zone: string): boolean => /^(?:UT|GMT|[ECMP][SD]T|[A-IK-Za-ik-z])$/i.test(zone);

export function daysInMonth(year: number, month: number): number {
    return new Date(Date.UTC(2000 + (year % 400), month, 0)).getUTCDate();
}

/** Three letter name of the weekday a date falls on */
export function weekdayName(year: number, month: number, day: number): string {
    // The calendar repeats every 400 years, which keeps any year in the range of Date
    const index = new Date(Date.UTC(2000 + (year % 400), month - 1, day)).getUTCDay();
    const name = DAYS[index] as string;
    return (name[0] as string).toUpperCase() + name.slice(1);
}

/** Milliseconds since 1970, or NaN when the date is impossible */
export function dateToTime(date: ParsedDate): number {
    if (date.day < 1 || date.day > daysInMonth(date.year, date.month) || date.hour > 23 || date.minute > 59 || date.second > 60) {
        return NaN;
    }
    const zone = date.parts.zone?.text ?? '';
    const offset = /^[+-]/.test(zone)
        ? (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3))) * (zone[0] === '-' ? -1 : 1)
        : (NAMED_ZONES[zone.toUpperCase()] ?? 0) * 60;
    return Date.UTC(date.year, date.month - 1, date.day, date.hour, date.minute, date.second) - offset * 60000;
}

const NAMED_ZONES: Record<string, number> = { EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7 };
