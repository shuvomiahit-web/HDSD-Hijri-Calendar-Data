import { createHash } from "node:crypto";

export const SOURCE = "https://al-ihsan.net/";
const DAY_MS = 86_400_000;
const MAX_HTML_BYTES = 512_000;
const DHAKA_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", dateStyle: "short" });
const MONTHS = [
  ["মুহাররম", "মুহররম", "মুহররমুল হারাম"],
  ["ছফর", "সফর", "ছফরুল মুযাফফর"],
  ["রবীউল আউওয়াল", "রবীউল আউয়াল", "রবিউল আউয়াল", "রবিউল আউওয়াল"],
  ["রবীউছ ছানী", "রবিউস সানি", "রবীউস সানী", "রবিউল আখির"],
  ["জুমাদাল ঊলা", "জুমাদাল উলা", "জমাদিউল আউয়াল"],
  ["জুমাদাল ঊখরা", "জুমাদাল উখরা", "জমাদিউস সানি", "জুমাদাল আখিরা"],
  ["রজব", "রজবুল হারাম", "রজবুল আছম্ম"],
  ["শা'বান", "শাবান"],
  ["রমাদ্বন", "রমাদান", "রমজান", "রামাদান"],
  ["শাওয়াল", "শাওওয়াল"],
  ["যিলক্বদ", "যিলক্বদাহ", "জিলকদ", "জিলকদা", "যুলক্বদ"],
  ["যিলহজ্জ", "যিলহজ", "জিলহজ", "জিলহজ্জ", "যুলহিজ্জাহ"],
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

// Match only the verified #dates-pop dl.dp-list structure. A changed or ambiguous panel fails closed.
export function parseAlIhsanDate(html, retrievedAt) {
  const timestamp = instant(retrievedAt);
  if (typeof html !== "string" || Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) throw new Error("Invalid HTML size");
  const panels = [...html.matchAll(/<dialog\b[^>]*\s+id=(["'])dates-pop\1[^>]*>([\s\S]*?)<\/dialog\s*>/gi)];
  if (panels.length !== 1) throw new Error("Expected one #dates-pop dialog");
  const lists = [...panels[0][2].matchAll(/<dl\b[^>]*\s+class=(["'])([^"']*)\1[^>]*>([\s\S]*?)<\/dl>/gi)]
    .filter(list => list[2].split(/\s+/).includes("dp-list"));
  if (lists.length !== 1) throw new Error("Expected one calendar list");
  const rows = [...lists[0][3].matchAll(/<div\b[^>]*>\s*<dt\b[^>]*>\s*(?:<i\b[^>]*>[^<]*<\/i>\s*)?([^<]+)<\/dt>\s*<dd\b[^>]*>([^<]+)<\/dd>\s*<\/div>/gi)];
  if (rows.length !== [...lists[0][3].matchAll(/<(dt|dd)\b/gi)].length / 2) throw new Error("Unexpected calendar row structure");
  function exactlyOne(label) {
    const matches = rows.filter(row => normalize(decode(row[1])) === normalize(label));
    if (matches.length !== 1) throw new Error("Missing or ambiguous date row: " + label);
    return decode(matches[0][2]);
  }
  const rawHijri = exactlyOne("হিজরী");
  const rawGregorian = exactlyOne("ঈসায়ী");
  const h = /^(\d{1,2}) (.+?)(?: শরীফ)?,\s*(\d{4}) হিজর[িী](?: সন)?$/u.exec(latinDigits(normalize(rawHijri)));
  const g = /^(\d{1,2}) (.+?),\s*(\d{4})(?: খ্রি[:ঃ.]?)?$/u.exec(latinDigits(normalize(rawGregorian)));
  const month = h && hijriMonths.get(h[2]);
  if (!month || !g || Number(h[1]) < 1 || Number(h[1]) > 30 ||
      Number(h[3]) < 1 || Number(g[3]) < 1) throw new Error("Invalid date or unknown month");
  const gregorian = parseBengaliGregorian(g[1], g[2], g[3]);
  const hijri = { year: Number(h[3]), month, day: Number(h[1]) };
  const hash = createHash("sha256").update(JSON.stringify([gregorian, hijri.year, hijri.month, hijri.day])).digest("hex");
  return { source: SOURCE, retrievedAt: timestamp.toISOString(), rawHijri, rawGregorian, gregorian, hijri, hash };
}

function canAdvance(prior, next, days) {
  const months = (next.year - prior.year) * 12 + next.month - prior.month;
  const withinMonth = next.day - prior.day;
  return months >= 0 && (months !== 0 || withinMonth >= 0) &&
    days >= months * 29 + withinMonth && days <= months * 30 + withinMonth;
}

export function observeHtml(html, retrievedAt, state = { versions: [], override: null }) {
  let candidate;
  try {
    candidate = parseAlIhsanDate(html, retrievedAt);
  } catch (error) {
    return { status: "invalid", reason: error.message, state };
  }
  return observe(state, candidate);
}

function observe(state, candidate) {
  const prior = state.versions.at(-1)?.observation;
  if (candidate.gregorian < DHAKA_DATE.format(instant(candidate.retrievedAt))) return { status: "stale", state, candidate };
  if (candidate.gregorian !== DHAKA_DATE.format(instant(candidate.retrievedAt)) ||
      (prior && candidate.retrievedAt < prior.retrievedAt)) return { status: "unexpected", state, candidate };
  if (prior?.hash === candidate.hash) return { status: "unchanged", state, candidate };
  if (prior) {
    const days = (isoDayMillis(candidate.gregorian) - isoDayMillis(prior.gregorian)) / DAY_MS;
    if (days === 0) return { status: "correction-needs-review", state, candidate };
    if (!canAdvance(prior.hijri, candidate.hijri, days)) return { status: "unexpected", state, candidate };
  }
  return { status: "recorded-unverified", state: append(state, candidate), candidate };
}

function append(state, observation, correction = null) {
  const previousVersion = state.versions.at(-1)?.version ?? null;
  const row = { version: (previousVersion ?? 0) + 1, previousVersion, observation, correction };
  return { ...state, versions: [...state.versions, row] };
}

// Explicit local decision. This has no publication path or effect on any verified dataset.
export function recordLocalCorrection(state, html, retrievedAt, review) {
  const candidate = parseAlIhsanDate(html, retrievedAt);
  if (observe(state, candidate).status !== "correction-needs-review" || !review?.actor?.trim() || !review?.reason?.trim()) {
    throw new Error("Expected a same-day correction and an operator explanation");
  }
  return append(state, candidate, { actor: review.actor, reason: review.reason });
}

export function setLocalOverride(state, decision) {
  const { actor, reason, effectiveDay, hijri, expiresAt, changedAt } = decision;
  const expiry = instant(expiresAt);
  const change = instant(changedAt);
  if (!actor?.trim() || !reason?.trim() || expiry <= change || !Number.isSafeInteger(hijri?.year) || hijri.year < 1 ||
      !Number.isInteger(hijri.month) || hijri.month < 1 || hijri.month > 12 ||
      !Number.isInteger(hijri.day) || hijri.day < 1 || hijri.day > 30) throw new Error("Incomplete local override");
  isoDayMillis(effectiveDay);
  const previous = state.versions.at(-1);
  const override = { actor, reason, effectiveDay, hijri: { ...hijri }, expiresAt: expiry.toISOString(), changedAt: change.toISOString(),
    supersedesObservation: previous?.version ?? null };
  return { ...state, override, overrideHistory: [...(state.overrideHistory ?? []), override] };
}

export function clearLocalOverride(state, { actor, reason, changedAt }) {
  const current = instant(changedAt);
  if (!state.override || !actor?.trim() || !reason?.trim() || current < instant(state.override.changedAt)) {
    throw new Error("No active override to clear or incomplete audit information");
  }
  return { ...state, override: null, overrideHistory: [...state.overrideHistory,
    { action: "cleared", actor, reason, changedAt: current.toISOString() }] };
}

export function localStatus(state, now, effectiveDay = null) {
  const current = instant(now);
  const lastObserved = state.versions.at(-1)?.observation ?? null;
  const override = state.override;
  if (override && override.effectiveDay === effectiveDay &&
      current >= instant(override.changedAt) && current < instant(override.expiresAt)) {
    return { status: "local-override", override, lastObserved };
  }
  if (!lastObserved) return { status: "unavailable", lastObserved };
  const date = DHAKA_DATE.format(current);
  return { status: lastObserved.gregorian === date && current >= instant(lastObserved.retrievedAt)
    ? "observed-unverified" : "stale", lastObserved };
}

export function compareRollover(before, after, proposal) {
  const boundary = checkedBoundary(proposal);
  if (before.gregorian !== proposal.civilDay || after.gregorian !== proposal.civilDay ||
      instant(before.retrievedAt) < boundary.start || instant(before.retrievedAt) >= boundary.sunset ||
      instant(after.retrievedAt) < boundary.sunset || instant(after.retrievedAt) >= boundary.end) return "inconclusive";
  if (before.hash === after.hash) return "same-date-across-candidate-sunset";
  return canAdvance(before.hijri, after.hijri, 1) ? "advanced-within-civil-day" : "unexpected-change";
}

function checkedBoundary({ civilDay, sunsetAt }) {
  isoDayMillis(civilDay);
  const start = instant(civilDay + "T00:00:00+06:00");
  const end = new Date(start.getTime() + DAY_MS);
  const sunset = instant(sunsetAt);
  if (!(start < sunset && sunset < end)) throw new Error("Sunset must belong to the supplied Bangladesh civil day");
  return { start, end, sunset };
}

// The source observation is never incremented. An approved boundary would select a resolver key exactly once.
export function previewDayKey(now, proposal) {
  const current = instant(now);
  const boundary = checkedBoundary(proposal);
  if (current < boundary.start || current >= boundary.end) return null;
  const day = isoDayMillis(proposal.civilDay) + (current >= boundary.sunset ? DAY_MS : 0);
  return new Date(day).toISOString().slice(0, 10);
}

export function monthStartCandidate(observation, basis) {
  // Only an explicitly classified day-1 key may become a candidate. An adjusted display needs its own effective key.
  if (observation.hijri.day !== 1 || basis !== "civil-day") return null;
  return { hijriYear: observation.hijri.year, hijriMonth: observation.hijri.month,
    observedGregorianStart: observation.gregorian, source: observation.source, retrievedAt: observation.retrievedAt,
    observationHash: observation.hash, verification: "unverified" };
}
