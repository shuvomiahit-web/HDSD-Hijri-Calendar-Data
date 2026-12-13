import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { decode, hijriMonthNumber, normalize, isoDayMillis } from "./al-ihsan-hijri.mjs";
import { publishStagedHijri, retrieveMonthEvidence, stageProductionPublication } from "./hijri-production-feed.mjs";

const repository = "shuvomiahit-web/HDSD-Hijri-Calendar-Data";
const primaryFeed = "https://al-hilaal.net/category/activities/crescent-observation-results/feed/";
const secondaryFeed = "https://al-ihsan.net/feed";
const day = 86_400_000;
const policyId = "bogura-apparent-sunset-v1";
const approval = { alHilaal: true, alIhsan: true, primaryAuthoritative: true, policyId };
const read = path => {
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

async function findReport(feed, month, primary) {
  const response = await fetch(feed, { redirect: "error", signal: AbortSignal.timeout(12_000),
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
      return /চাঁদ/u.test(title) && matchesMonth(title, month.month);
    }).map(([, item]) => field(item, "link"))
    .filter(url => primary ? /^https:\/\/al-hilaal\.net\/moon-report-[a-z0-9-]+\/?$/.test(url) :
      /^https:\/\/al-ihsan\.net\/details\/[^/?#]+\/\d+\/?$/.test(url));
  return [...new Set(matches)];
}

async function synchronize() {
  const current = JSON.parse(read("current.json"));
  if (current.overrideActive) return console.log("Emergency override active");
  const snapshot = JSON.parse(read("versions/" + current.version + ".json"));
  const last = JSON.parse(snapshot.payload).months.at(-1);
  const verify = process.argv.includes("--verify");
  const today = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "Asia/Dhaka" }).format(new Date());
  const elapsed = (isoDayMillis(today) - isoDayMillis(last.gregorianStart)) / day;
  if (!verify && elapsed < 28) return console.log("Outside month-end retrieval window");
  const month = verify ? { year: last.hijriYear, month: last.hijriMonth } :
    { year: last.hijriYear + Number(last.hijriMonth === 12), month: last.hijriMonth % 12 + 1 };
  const primary = await findReport(primaryFeed, month, true);
  if (primary.length === 0) return console.log("Final report not listed yet");
  if (primary.length !== 1) throw new Error("Multiple primary reports match");
  const secondary = await findReport(secondaryFeed, month, false).catch(() => []);
  if (secondary.length > 1) throw new Error("Multiple secondary announcements match");
  const evidence = await retrieveMonthEvidence({ month, primaryUrl: primary[0], secondaryUrl: secondary[0],
    approval, history: [] });
  if (!evidence.candidate) throw new Error("Month evidence unavailable, ambiguous or conflicting; publication suspended");
  const start = evidence.candidate.firstGregorianDaytime;
  if (verify) {
    if (start !== last.gregorianStart) throw new Error("Published start differs from current source evidence");
    return console.log("Live final report agrees with the published month start");
  }
  if (start > today) return console.log("Declared first daytime has not started");
  const after = offset => new Date(isoDayMillis(start) + offset * day).toISOString().slice(0, 10);
  const now = new Date();
  const expiry = new Date(isoDayMillis(after(29)) - 6 * 3_600_000);
  if (expiry <= now) throw new Error("New report arrived after the supported coverage window");
  const decisions = [{ ...evidence.candidate, evidence: evidence.evidence, status: evidence.status }];
  const files = stageProductionPublication({ read, expectedVersion: current.version, decisions, authorization: approval,
    policy: { id: policyId, generatedAt: now.toISOString(), validUntil: expiry.toISOString(),
      evidencedThrough: { [month.year + "-" + month.month]: {
        date: after(28), basis: "confirmed-month-start-minimum", reference: primary[0],
      } } } });
  if (!files) return console.log("No change");
  await publishStagedHijri({ files, baseCommit: process.env.GITHUB_SHA, githubRepository: repository,
    token: process.env.GITHUB_TOKEN, enabled: process.env.GITHUB_REPOSITORY === repository });
  mkdirSync("versions", { recursive: true });
  for (const [path, content] of Object.entries(files)) writeFileSync(path, content);
  console.log("Published a new normalized Hijri snapshot");
}

try { await synchronize(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
