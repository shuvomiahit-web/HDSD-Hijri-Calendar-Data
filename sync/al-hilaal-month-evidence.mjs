import { createHash } from "node:crypto";
import { decode, hijriMonthNumber, instant, isoDayMillis, latinDigits, normalize, parseBengaliGregorian } from "./al-ihsan-hijri.mjs";

const DAY_MS = 86_400_000;
const WEEKDAYS = new Map([
  ["ইয়াওমুল আহাদ", 0], ["রবিবার", 0],
  ["ইয়াওমুল ইছনাইন", 1], ["ইয়াওমুল ইছনাইনিল আযীম", 1], ["সোমবার", 1],
  ["ইয়াওমুছ ছুলাছা", 2], ["ইয়াওমুস সুলাসা", 2], ["মঙ্গলবার", 2],
  ["ইয়াওমুল আরবিয়া", 3], ["ইয়াওমুল আরবিআ", 3], ["বুধবার", 3],
  ["ইয়াওমুল খমিস", 4], ["ইয়াওমুল খামীস", 4], ["বৃহস্পতিবার", 4],
  ["শুক্রবার", 5], ["শনিবার", 6],
  ["ইয়াওমুল জুমআ", 5], ["ইয়াওমুল জুমুয়াহ", 5], ["ইয়াওমুস সাবত", 6],
].map(([label, day]) => [normalize(label), day]));

function plainText(markup) {
  return decode(markup.replace(/<[^>]*>/g, ""));
}

function digits(text) {
  return latinDigits(normalize(text));
}

function exactlyOne(rows) {
  if (rows.length !== 1) throw new Error("Expected one explicit month-start declaration");
  return rows[0];
}

function sourceUrl(value, source) {
  const url = new URL(value);
  const route = source === "al-hilaal" ? /^\/moon-report-[a-z\d-]+\/?$/ : /^\/details\/[^/]+\/\d+\/?$/;
  if (url.origin !== `https://${source}.net` || url.username || url.password || url.search || url.hash || !route.test(url.pathname)) {
    throw new Error("Expected a canonical source report URL");
  }
  return url.href;
}

function alHilaal(html, year, month, rememberDeclaration) {
  const paragraph = exactlyOne([...html.matchAll(/<p\b[^>]*\bclass=["'][^"']*\bfinal_results\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/gi)]);
  const declaration = plainText(paragraph[1]);
  rememberDeclaration(declaration);
  const title = exactlyOne([...html.matchAll(/<title>([^<]+)<\/title>/gi)])[1];
  if (!new RegExp(`\\b${year} হিজর[িী]র`, "u").test(digits(title))) throw new Error("Report Hijri year mismatch");
  const statement = digits(declaration);
  const observation = exactlyOne([...statement.matchAll(/(\d{1,2})(?:ই|শে|রা|লা|ঠা)? ([\p{L}\p{M}]+)\s*,?\s*(\d{4})\s*খৃ[:ঃ.]?/gu)]);
  const sightingEvening = parseBengaliGregorian(observation[1], observation[2], observation[3]);
  const outcome = /দিবাগত সন্ধ্যা.*?অর্থাৎ\s+(.+?)\s+(?:পহেলা|1\s*লা)\s+(.+?)(?: শরীফ)?[।.]?$/u.exec(statement);
  const weekday = outcome && WEEKDAYS.get(outcome[1].replace(/^ইয়াউম/u, "ইয়াওম"));
  if (weekday == null) throw new Error("Unknown or ambiguous declared weekday");
  if (hijriMonthNumber(outcome[2]) !== month) throw new Error("Declared Hijri month mismatch");
  const nextDays = /চাঁদ দেখা যায়নি|কোথাও চাঁদ দেখা যায়নি/u.test(statement) ? 2
    : /চাঁদ (?:দেখতে পাওয়া গিয়েছে|দেখা গিয়েছে|দেখা গেছে)/u.test(statement) ? 1 : null;
  if (nextDays == null) throw new Error("Unrecognized sighting outcome");
  const firstDay = new Date(isoDayMillis(sightingEvening) + nextDays * DAY_MS);
  if (firstDay.getUTCDay() !== weekday) throw new Error("Sighting date and declared weekday conflict");
  return { declaration, sightingEvening, firstGregorianDaytime: firstDay.toISOString().slice(0, 10),
    dateBasis: "declared-weekday-and-sighting-evening" };
}

function alIhsan(html, year, month, rememberDeclaration) {
  const body = exactlyOne([...html.matchAll(/<div\b[^>]*\bid=["']art-body["'][^>]*>([\s\S]*?)<\/div>/gi)])[1];
  const paragraphs = [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(row => plainText(row[1]));
  const declaration = exactlyOne(paragraphs.filter(line => /(?:১\s*লা|পহেলা)\s+তারিখ/u.test(normalize(line))));
  rememberDeclaration(declaration);
  const context = paragraphs.map(digits).join(" ");
  if (!new RegExp(`\\b${year} হিজর[িী]`, "u").test(context) ||
      !/মাজলিসু রুই[য়য়]+াতিল হিলাল/u.test(context)) {
    throw new Error("Announcement year or source attribution missing");
  }
  const statement = digits(declaration);
  const date = exactlyOne([...statement.matchAll(/\((\d{1,2}) ([\p{L}\p{M}]+)\s*,?\s*(\d{4})\s*খৃ[:ঃ.]?\)/gu)]);
  const monthName = /\)\s+(?:পবিত্র )?(.+?)(?: শরীফ)? মাস(?:ের| উনার) (?:1\s*লা|পহেলা) তারিখ/u.exec(statement)?.[1];
  if (!monthName || hijriMonthNumber(monthName) !== month) throw new Error("Announcement Hijri month mismatch");
  return { declaration, firstGregorianDaytime: parseBengaliGregorian(date[1], date[2], date[3]),
    dateBasis: "explicit-gregorian-first-day" };
}

function readEvidence(input, source, parse, { year, month }) {
  if (!input) return { source, status: "missing" };
  let url;
  let retrievedAt;
  let declaration;
  try {
    url = sourceUrl(input.url, source);
    retrievedAt = instant(input.retrievedAt).toISOString();
    if (typeof input.html !== "string" || Buffer.byteLength(input.html) > 512_000) throw new Error("Invalid evidence HTML size");
    const result = parse(input.html, year, month, text => { declaration = text; });
    return { source, url, retrievedAt, status: "parsed", ...result };
  } catch (error) {
    return { source, url, retrievedAt, declaration, status: "ambiguous", reason: error.message };
  }
}

export function assessMonthEvidence(monthId, primaryReport, secondaryAnnouncement, history = []) {
  if (!Number.isInteger(monthId.year) || monthId.year < 1 || monthId.year > 9999 ||
      !Number.isInteger(monthId.month) || monthId.month < 1 || monthId.month > 12 ||
      history.some(row => row.hijriYear !== monthId.year || row.hijriMonth !== monthId.month)) throw new Error("Invalid month history");
  const primary = readEvidence(primaryReport, "al-hilaal", alHilaal, monthId);
  const secondary = readEvidence(secondaryAnnouncement, "al-ihsan", alIhsan, monthId);
  const previous = history.at(-1);
  const stale = [primary, secondary].some((row, i) => {
    const prior = history.findLast(revision => revision.evidence[i].retrievedAt)?.evidence[i];
    return row.retrievedAt && prior && row.retrievedAt < prior.retrievedAt;
  });
  if (stale) return { status: "pending-stale-evidence", history, evidence: [primary, secondary], candidate: null };
  const agrees = primary.status === "parsed" && secondary.status === "parsed" &&
    primary.firstGregorianDaytime === secondary.firstGregorianDaytime;
  const digest = createHash("sha256").update(JSON.stringify([primary, secondary].map(
    ({ retrievedAt, ...record }) => record,
  ))).digest("hex");
  if (previous?.digest === digest) return { ...previous, history, unchanged: true };
  const changedStart = agrees && !!history.findLast(row => row.candidate &&
    row.candidate.firstGregorianDaytime !== primary.firstGregorianDaytime);
  const status = !agrees ? "pending-evidence-review" : changedStart ? "pending-correction-review" : "matched-unverified";
  const candidate = status === "matched-unverified" ?
    { hijriYear: monthId.year, hijriMonth: monthId.month, firstGregorianDaytime: primary.firstGregorianDaytime,
      verification: "unverified" } : null;
  const revision = { revision: (previous?.revision ?? 0) + 1, previousRevision: previous?.revision ?? null,
    hijriYear: monthId.year, hijriMonth: monthId.month, digest, status, evidence: [primary, secondary], candidate };
  return { ...revision, history: [...history, revision] };
}
