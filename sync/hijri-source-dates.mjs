const MONTHS = [
  ["মুহাররম", "মুহররম", "মুহররমুল হারাম"],
  ["ছফর", "সফর", "ছফরুল মুযাফফর"],
  ["রবীউল আউওয়াল", "রবীউল আউয়াল", "রবিউল আউয়াল", "রবিউল আউওয়াল"],
  ["রবীউছ ছানী", "রবিউস সানি", "রবীউস সানী", "রবিউল আখির"],
  ["জুমাদাল ঊলা", "জুমাদাল উলা", "জমাদিউল আউয়াল"],
  ["জুমাদাল ঊখরা", "জুমাদাল উখরা", "জমাদিউস সানি", "জুমাদাল আখিরা"],
  ["রজব", "রজবুল হারাম", "রজবুল আছম্ম"],
  ["শা'বান", "শাবান"],
  ["রমাদ্বান", "রমাদ্বন", "রমাদান", "রমজান", "রামাদান"],
  ["শাওয়াল", "শাওওয়াল"],
  ["যিলক্বদ", "যিলক্বদাহ", "জিলকদ", "জিলকদা", "যুলক্বদ"],
  ["যিলহজ্জ্ব", "যিলহজ্জ", "যিলহজ", "জিলহজ", "জিলহজ্জ", "যুলহিজ্জাহ"],
];
const GREGORIAN_MONTHS = [
  "জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন",
  "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর",
];

export function normalize(text) {
  return text.normalize("NFC").replace(/[‘’ʼ]/g, "'").replace(/\s+/gu, " ").trim();
}

export function latinDigits(text) {
  return text.replace(/[০-৯]/gu, digit => String(digit.codePointAt(0) - 0x09e6));
}

const hijriMonths = new Map(MONTHS.flatMap((aliases, index) => aliases.map(alias => [normalize(alias), index + 1])));
const gregorianMonths = new Map(GREGORIAN_MONTHS.map((month, index) => [normalize(month), index + 1]));

export function isoDayMillis(day) {
  const value = Date.parse(day + "T00:00:00.000Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(value) || new Date(value).toISOString().slice(0, 10) !== day) {
    throw new Error("Invalid Gregorian date");
  }
  return value;
}

export function instant(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw new Error("An ISO instant with an explicit offset is required");
  isoDayMillis(value.slice(0, 10));
  return new Date(value);
}

export function decode(text) {
  const named = { amp: "&", apos: "'", quot: '"', nbsp: "\u00a0" };
  return text.replace(/&(#x[\da-f]+|#\d+|amp|apos|quot|nbsp);/gi, (match, entity) => {
    if (entity[0] !== "#") return named[entity.toLowerCase()];
    const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new Error("Invalid HTML character reference");
    return String.fromCodePoint(code);
  }).trim();
}

export function hijriMonthNumber(name) {
  return hijriMonths.get(normalize(name));
}

export function parseBengaliGregorian(day, monthName, year) {
  const month = gregorianMonths.get(normalize(monthName));
  if (!month || !/^\d{1,2}$/.test(day) || !/^\d{4}$/.test(year) || Number(year) < 1) throw new Error("Invalid Gregorian date");
  const date = [year, String(month).padStart(2, "0"), day.padStart(2, "0")].join("-");
  isoDayMillis(date);
  return date;
}
