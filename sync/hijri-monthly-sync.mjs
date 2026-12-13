import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { decode, hijriMonthNumber, latinDigits, normalize, isoDayMillis } from "./hijri-source-dates.mjs";
import { publishStagedHijri, retrieveMonthEvidence, stageProductionPublication } from "./hijri-production-feed.mjs";

const repository = "shuvomiahit-web/HDSD-Hijri-Calendar-Data";
const primaryFeed = "https://al-hilaal.net/category/activities/crescent-observation-results/feed/";
const day = 86_400_000;
const policyId = "bogura-apparent-sunset-v1";
const approval = { alHilaal: true, policyId };
const readLocal = path => {
  try { return readFileSync(path, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
};

function field(item, key) {
  const value = new RegExp("<" + key + ">([\\s\\S]*?)</" + key + ">").exec(item)?.[1] ?? "";
  return decode(value.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1"));
}

function matchesMonth(title, month) {
  const words = normalize(title).split(/\s+/);
  return words.some((_, start) => [1, 2, 3, 4].some(length =>
    hijriMonthNumber(words.slice(start, start + length).join(" ")) === month));
}

async function findReport(month, fetchPage) {
  const response = await fetchPage(primaryFeed, { redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { Accept: "application/rss+xml", "User-Agent": "HDSD-Hijri-calendar-sync" } });
  if (!response.ok || !response.body || !/^(application\/(rss\+xml|xml)|text\/xml)\b/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    throw new Error("RSS unavailable");
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > 1_500_000) throw new Error("RSS exceeds byte limit");
    chunks.push(chunk);
  }
  const rss = Buffer.concat(chunks).toString("utf8");
  if (!/<rss\b/i.test(rss)) throw new Error("Unexpected RSS structure");
  const matches = [...rss.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)]
    .filter(([, item]) => {
      const title = field(item, "title");
      return /চাঁদ/u.test(title) &&
        new RegExp("\\b" + month.year + " হিজর[িী]র", "u").test(latinDigits(normalize(title))) &&
        matchesMonth(title, month.month);
    }).map(([, item]) => field(item, "link"))
    .filter(url => /^https:\/\/al-hilaal\.net\/moon-report-[a-z0-9-]+\/?$/.test(url));
  return [...new Set(matches)];
}

export async function synchronize({ read, clock, fetchPage, publish, verify = false, report = console.log }) {
  const current = JSON.parse(read("current.json"));
  if (current.overrideActive) return report("Emergency override active");
  const snapshot = JSON.parse(read("versions/" + current.version + ".json"));
  const last = JSON.parse(snapshot.payload).months.at(-1);
  const now = clock();
  const today = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "Asia/Dhaka" }).format(now);
  const elapsed = (isoDayMillis(today) - isoDayMillis(last.gregorianStart)) / day;
  if (!verify && elapsed < 28) return report("Outside month-end retrieval window");
  const month = verify ? { year: last.hijriYear, month: last.hijriMonth } :
    { year: last.hijriYear + Number(last.hijriMonth === 12), month: last.hijriMonth % 12 + 1 };
  const primary = await findReport(month, fetchPage);
  if (primary.length === 0) return report("Final report not listed yet");
  if (primary.length !== 1) throw new Error("Multiple primary reports match");
  const evidence = await retrieveMonthEvidence({ month, primaryUrl: primary[0], approval, fetchPage, clock });
  if (!evidence.candidate) throw new Error("Final report unavailable or ambiguous; publication suspended");
  const start = evidence.candidate.firstGregorianDaytime;
  if (verify) {
    if (start !== last.gregorianStart) throw new Error("Published start differs from current source evidence");
    return report("Live final report agrees with the published month start");
  }
  if (isoDayMillis(start) > isoDayMillis(today) + day) throw new Error("Final report is too far in the future");
  const after = offset => new Date(isoDayMillis(start) + offset * day).toISOString().slice(0, 10);
  const expiry = new Date(isoDayMillis(after(29)) - 6 * 3_600_000);
  if (expiry <= now) throw new Error("New report arrived after the supported coverage window");
  const decisions = [{ ...evidence.candidate, evidence: evidence.evidence, status: evidence.status }];
  const files = stageProductionPublication({ read, expectedVersion: current.version, decisions, authorization: approval,
    policy: { id: policyId, generatedAt: now.toISOString(), validUntil: expiry.toISOString(),
      evidencedThrough: { [month.year + "-" + month.month]: {
        date: after(28), basis: "confirmed-month-start-minimum", reference: primary[0],
      } } } });
  if (!files) return report("No change");
  await publish(files);
  report("Published a new normalized Hijri snapshot");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await synchronize({ read: readLocal, clock: () => new Date(), fetchPage: fetch,
      verify: process.argv.includes("--verify"),
      publish: async files => {
        await publishStagedHijri({ files, baseCommit: process.env.GITHUB_SHA, githubRepository: repository,
          token: process.env.GITHUB_TOKEN, enabled: process.env.GITHUB_REPOSITORY === repository });
        for (const [path, content] of Object.entries(files)) writeFileSync(path, content);
      } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}