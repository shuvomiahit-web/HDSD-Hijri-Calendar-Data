import { createHash } from "node:crypto";
import { assessMonthEvidence } from "./al-hilaal-month-evidence.mjs";
import { instant, isoDayMillis } from "./al-ihsan-hijri.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const dayMs = 86_400_000;
const bangladeshDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", dateStyle: "short" });
const authority = "MAJLISU_RUIYATIL_HILAL_BANGLADESH";
const dataRepository = "shuvomiahit-web/HDSD-Hijri-Calendar-Data";
const validatedTrees = new WeakSet();
const boguraPolicy = "bogura-apparent-sunset-v1";

export async function retrieveMonthEvidence({ month, primaryUrl, secondaryUrl, approval, history, fetchPage = fetch }) {
  if (approval?.alHilaal !== true || (secondaryUrl && approval?.alIhsan !== true)) throw new Error("Source retrieval is disabled");
  const urls = [
    checkedSource(primaryUrl, "al-hilaal.net", /^\/moon-report-[a-z0-9-]+\/?$/),
    secondaryUrl && checkedSource(secondaryUrl, "al-ihsan.net", /^\/details\/[^/]+\/\d+\/?$/),
  ];
  const pages = await Promise.all(urls.map(async url => {
    if (!url) return null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let response;
      try {
        response = await fetchPage(url, { redirect: "error", signal: AbortSignal.timeout(8_000),
          headers: { Accept: "text/html", "User-Agent": "HDSD-Hijri-calendar-sync" } });
      } catch {
        if (attempt === 1) return null;
        await new Promise(resolve => setTimeout(resolve, 1_000));
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status < 500 || response.headers.has("Retry-After") || attempt === 1) return null;
        await new Promise(resolve => setTimeout(resolve, 1_000));
        continue;
      }
      if (response.headers.get("content-type")?.split(";")[0] !== "text/html" || !response.body) {
        await response.body?.cancel();
        return null;
      }
      let bytes = 0;
      const chunks = [];
      try {
        for await (const chunk of response.body) {
          bytes += chunk.byteLength;
          if (bytes > 512_000) return null;
          chunks.push(chunk);
        }
      } catch {
        return null;
      }
      return { url, retrievedAt: new Date().toISOString(), html: Buffer.concat(chunks).toString("utf8") };
    }
    return null;
  }));
  const decision = assessMonthEvidence(month, ...pages, history);
  const [primary, secondary] = decision.evidence;
  if (approval.primaryAuthoritative === true && primary.status === "parsed" && secondary.status === "missing" &&
      decision.status === "pending-evidence-review") {
    return { ...decision, status: "authoritative-primary", evidence: [primary],
      candidate: { hijriYear: month.year, hijriMonth: month.month, firstGregorianDaytime: primary.firstGregorianDaytime } };
  }
  return decision;
}

function checkedSource(value, host, route) {
  const url = new URL(value);
  if (url.origin !== `https://${host}` || url.username || url.password ||
      url.search || url.hash || !route.test(url.pathname)) throw new Error("Unapproved evidence URL");
  return url.href;
}

// Return normalized files for one compare-and-swap Git commit. The caller must publish
// against the exact fetched commit and never force-update the data repository.
export function stageProductionPublication({ read, expectedVersion, policy, decisions, authorization, action = "publish" }) {
  if (!authorization?.policyId || authorization.policyId !== policy?.id ||
      (authorization.documentaryPublication !== true &&
        (authorization.alHilaal !== true || (authorization.alIhsan !== true && authorization.primaryAuthoritative !== true)))) throw new Error("Production publication is disabled");
  if (!["publish", "override", "clear-override"].includes(action) || !Array.isArray(decisions)) {
    throw new Error("Invalid publication action");
  }
  const now = instant(policy.generatedAt);
  const validUntil = instant(policy.validUntil);
  if (validUntil <= now || validUntil - now > 35 * dayMs || !/^[\w.-]{1,64}$/.test(policy.id)) throw new Error("Invalid policy");
  const sunsets = Object.entries(policy.sunsets ?? {});
  if ((policy.id === boguraPolicy ? sunsets.length !== 0 : sunsets.length < 1 || sunsets.length > 36) ||
      sunsets.some(([day, value]) => bangladeshDate.format(instant(value)) !== day)) throw new Error("Invalid sunset input");
  const normalizedPolicy = { id: policy.id, generatedAt: now.toISOString(), validUntil: validUntil.toISOString(),
    sunsets: Object.fromEntries(sunsets.map(([day, value]) => [day, instant(value).toISOString()])) };
  const current = JSON.parse(read("current.json") ?? '{"schemaVersion":1,"status":"unavailable"}');
  if (current.schemaVersion !== 1 || !["unavailable", "published"].includes(current.status) ||
      (current.version ?? null) !== expectedVersion) throw new Error("Publication baseline changed");
  if ((current.overrideActive === true && action !== "clear-override") ||
      (action === "clear-override" && current.overrideActive !== true) ||
      (action === "override" && expectedVersion === null)) throw new Error("Override must be handled explicitly");
  const previous = expectedVersion === null ? null : JSON.parse(read(`versions/${expectedVersion}.json`) ?? "null");
  if (expectedVersion !== null && (previous?.version !== expectedVersion || previous.synthetic !== false ||
      previous.contentHash !== current.contentHash || digest(previous.payload) !== current.contentHash)) {
    throw new Error("Invalid retained snapshot");
  }
  const payloadBefore = previous && JSON.parse(previous.payload);
  if (payloadBefore && now < instant(payloadBefore.policy.generatedAt)) throw new Error("Publication clock moved backwards");
  const version = (expectedVersion ?? 0) + 1;
  if (!Number.isSafeInteger(version) || read(`versions/${version}.json`) !== null) throw new Error("Publication version unavailable");
  const keyOf = (year, month) => `${year}-${month}`;
  const months = new Map((payloadBefore?.months ?? []).map(row => [keyOf(row.hijriYear, row.hijriMonth), row]));
  const crossChecks = { ...payloadBefore?.crossChecks };
  const seen = new Set();
  for (const decision of decisions) {
    const { hijriYear, hijriMonth, firstGregorianDaytime, evidence, status, authorizationReference } = decision;
    const key = keyOf(hijriYear, hijriMonth);
    const primaryOnly = authorization.primaryAuthoritative === true && status === "authoritative-primary";
    if (!Number.isInteger(hijriYear) || hijriYear < 1 || !Number.isInteger(hijriMonth) || hijriMonth < 1 ||
        hijriMonth > 12 || seen.has(key) || (!primaryOnly && status !== "matched-unverified" && status !== "pending-correction-review") ||
        evidence?.length !== (primaryOnly ? 1 : 2) || evidence[0].source !== "al-hilaal" || (!primaryOnly && evidence[1].source !== "al-ihsan") ||
        evidence.some(row => row.status !== "parsed" || row.firstGregorianDaytime !== firstGregorianDaytime ||
          instant(row.retrievedAt) > now)) throw new Error("Unresolved or duplicate month evidence");
    seen.add(key);
    isoDayMillis(firstGregorianDaytime);
    const reference = checkedSource(evidence[0].url, "al-hilaal.net", /^\/moon-report-[a-z0-9-]+\/?$/);
    const secondary = primaryOnly ? undefined : checkedSource(evidence[1].url, "al-ihsan.net", /^\/details\/[^/]+\/\d+\/?$/);
    const prior = months.get(key);
    if (prior?.gregorianStart === firstGregorianDaytime && prior.reference === reference && crossChecks[key] === secondary) continue;
    if ((prior || action !== "publish") && !/^[a-zA-Z0-9._-]{1,100}$/.test(authorizationReference ?? "")) {
      throw new Error("Correction or emergency change requires a public authorization reference");
    }
    months.set(key, { hijriYear, hijriMonth, confirmation: "CONFIRMED", gregorianStart: firstGregorianDaytime,
      authority, reference, publishedAt: now.toISOString(), verifiedAt: now.toISOString(),
      verifiedBy: "approved-hijri-publication", supersedesVersion: prior ? expectedVersion : null,
      correctionReference: prior ? authorizationReference : null });
    if (secondary) crossChecks[key] = secondary;
    else delete crossChecks[key];
  }
  const rows = [...months.values()].sort((a, b) => (a.hijriYear - b.hijriYear) * 12 + a.hijriMonth - b.hijriMonth);
  if (rows.length === 0 || rows.length > 120 || (action !== "publish" && decisions.length === 0)) throw new Error("Missing publication evidence");
  for (let index = 1; index < rows.length; index++) {
    const a = rows[index - 1];
    const b = rows[index];
    const gap = (b.hijriYear - a.hijriYear) * 12 + b.hijriMonth - a.hijriMonth;
    const days = (isoDayMillis(b.gregorianStart) - isoDayMillis(a.gregorianStart)) / dayMs;
    if (days < gap * 29 || days > gap * 30) throw new Error("Conflicting month starts");
  }
  const coverage = Object.entries(policy.evidencedThrough ?? {});
  if (coverage.length > 1) throw new Error("Only the latest month can have open-month coverage");
  for (const [key, evidence] of coverage) {
    const latest = rows.at(-1);
    if (key !== keyOf(latest.hijriYear, latest.hijriMonth) || !evidence) throw new Error("Unverified current-month cutoff");
    const dayOffset = (isoDayMillis(evidence.date) - isoDayMillis(latest.gregorianStart)) / dayMs;
    if (dayOffset < 0 || dayOffset > 28) throw new Error("Open-month coverage cannot include day 30");
    const fromMonthStart = evidence.basis === "confirmed-month-start-minimum";
    if (fromMonthStart ? policy.id !== boguraPolicy || dayOffset !== 28 || ![crossChecks[key], latest.reference].includes(evidence.reference) ||
        latest.gregorianStart > bangladeshDate.format(now) : evidence.date > bangladeshDate.format(now)) {
      throw new Error("Unverified current-month cutoff");
    }
    normalizedPolicy.evidencedThrough = { [key]: {
      date: evidence.date, reference: fromMonthStart && evidence.reference === latest.reference ? latest.reference : checkedSource(evidence.reference, "al-ihsan.net", /^(?:\/|\/details\/[^/]+\/\d+\/?)$/),
      ...(fromMonthStart && { basis: evidence.basis }),
    } };
  }
  if (action === "publish" && payloadBefore && JSON.stringify(rows) === JSON.stringify(payloadBefore.months) &&
      JSON.stringify(normalizedPolicy) === JSON.stringify(payloadBefore.policy)) return null;
  const payload = JSON.stringify({ schemaVersion: 1, version, previousVersion: expectedVersion,
    months: rows, crossChecks, policy: normalizedPolicy });
  const head = { schemaVersion: 1, status: "published", version, contentHash: digest(payload), overrideActive: action === "override" };
  const snapshot = { ...head, synthetic: false, action, payload };
  const files = Object.freeze({
    "current.json": JSON.stringify(head) + "\n", [`versions/${version}.json`]: JSON.stringify(snapshot) + "\n",
  });
  validatedTrees.add(files);
  return files;
}

export async function publishStagedHijri({ files, baseCommit, githubRepository, token, enabled, request = fetch }) {
  const commitId = /^[a-f0-9]{40}$/;
  if (enabled !== true || githubRepository !== dataRepository || !token || !commitId.test(baseCommit)) {
    throw new Error("GitHub publication is disabled outside the dedicated repository");
  }
  if (!validatedTrees.has(files)) throw new Error("Publication files did not pass local staging");
  const head = JSON.parse(files?.["current.json"] ?? "null");
  if (head?.status !== "published" || head.schemaVersion !== 1 ||
      !Number.isSafeInteger(head.version) || head.version < 1) throw new Error("Invalid staged publication pointer");
  const versionPath = `versions/${head.version}.json`;
  const snapshot = JSON.parse(files[versionPath] ?? "null");
  if (Object.keys(files).length !== 2 || snapshot?.synthetic !== false ||
      snapshot.version !== head.version || snapshot.contentHash !== head.contentHash ||
      digest(snapshot.payload) !== head.contentHash) throw new Error("Unexpected publication files");
  const api = `https://api.github.com/repos/${dataRepository}/git`;
  async function call(path, method, body) {
    const response = await request(api + path, { method, redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
        "Content-Type": "application/json", "User-Agent": "HDSD-Hijri-publication" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new Error(`GitHub publication request failed (${response.status})`);
    return response.json();
  }
  const ref = await call("/ref/heads/main", "GET");
  if (ref.object?.sha !== baseCommit) throw new Error("Remote publication baseline changed");
  const parent = await call(`/commits/${baseCommit}`, "GET");
  if (!commitId.test(parent.tree?.sha)) throw new Error("Invalid publication base tree");
  const tree = await call("/trees", "POST", {
    base_tree: parent.tree.sha,
    tree: Object.entries(files).map(([path, content]) => ({ path, mode: "100644", type: "blob", content })),
  });
  if (!commitId.test(tree.sha)) throw new Error("Invalid staged tree");
  const commit = await call("/commits", "POST", {
    message: `Publish Hijri dataset version ${head.version}`, tree: tree.sha, parents: [baseCommit],
  });
  if (!commitId.test(commit.sha)) throw new Error("Invalid publication commit");
  // A concurrent commit makes this update non-fast-forward. Never retry without fetching and restaging.
  const updated = await call("/refs/heads/main", "PATCH", { sha: commit.sha, force: false });
  if (updated.object?.sha !== commit.sha) throw new Error("GitHub publication update unverified");
  return commit.sha;
}
