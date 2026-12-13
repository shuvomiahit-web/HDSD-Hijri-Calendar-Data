import { createHash } from "node:crypto";
import { decode, hijriMonthNumber, instant, isoDayMillis, latinDigits, normalize, parseBengaliGregorian } from "./hijri-source-dates.mjs";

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

export function alHilaalReportUrl(value) {
  const url = new URL(value);
  const route = /^\/moon-report-[a-z\d-]+\/?$/;
  if (url.origin !== "https://al-hilaal.net" || url.username || url.password || url.search || url.hash || !route.test(url.pathname)) {
    throw new Error("Expected a canonical source report URL");
  }
  return url.href;
}

function alHilaal(html, year, month) {
  const paragraph = exactlyOne([...html.matchAll(/<p\b[^>]*\bclass=["'][^"']*\bfinal_results\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/gi)]);
  const declaration = plainText(paragraph[1]);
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

export function assessMonthEvidence({ year, month }, report, history = []) {
  if (!Number.isInteger(year) || year < 1 || year > 9999 ||
      !Number.isInteger(month) || month < 1 || month > 12 ||
      history.some(row => row.hijriYear !== year || row.hijriMonth !== month)) throw new Error("Invalid month history");
  if (!report) return { status: "pending-evidence-review", evidence: [], candidate: null, history };
  let primary;
  try {
    const url = alHilaalReportUrl(report.url);
    const retrievedAt = instant(report.retrievedAt).toISOString();
    if (typeof report.html !== "string" || Buffer.byteLength(report.html) > 512_000) throw new Error("Invalid HTML size");
    primary = { source: "al-hilaal", url, retrievedAt, status: "parsed", ...alHilaal(report.html, year, month) };
  } catch (error) {
    return { status: "pending-evidence-review", evidence: [{ status: "ambiguous", reason: error.message }], candidate: null, history };
  }
  const previous = history.at(-1);
  if (previous && primary.retrievedAt < previous.evidence[0].retrievedAt) {
    return { status: "pending-stale-evidence", evidence: [primary], candidate: null, history };
  }
  const { retrievedAt, ...record } = primary;
  const digest = createHash("sha256").update(JSON.stringify(record)).digest("hex");
  if (previous?.digest === digest) return { ...previous, history, unchanged: true };
  const changed = history.some(row => row.candidate && row.candidate.firstGregorianDaytime !== primary.firstGregorianDaytime);
  const status = changed ? "pending-correction-review" : "authoritative-primary";
  const candidate = changed ? null : { hijriYear: year, hijriMonth: month, firstGregorianDaytime: primary.firstGregorianDaytime };
  const revision = { hijriYear: year, hijriMonth: month, digest, status, evidence: [primary], candidate,
    revision: (previous?.revision ?? 0) + 1, previousRevision: previous?.revision ?? null };
  return { ...revision, history: [...history, revision] };
}