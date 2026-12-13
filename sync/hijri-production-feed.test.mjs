import assert from "node:assert/strict";
import test from "node:test";
import { synchronize } from "./hijri-monthly-sync.mjs";
import { publishStagedHijri, stageProductionPublication } from "./hijri-production-feed.mjs";

const repo = "shuvomiahit-web/HDSD-Hijri-Calendar-Data";
const sha = character => character.repeat(40);
const id = "bogura-apparent-sunset-v1";
const primaryUrl = "https://al-hilaal.net/moon-report-synthetic-transition";

for (const sample of [
  { length: 29, observation: "২৯ জানুয়ারি", weekday: "ইয়াওমুল আহাদ", now: "2000-01-29T13:23:00Z", first: "2000-01-30" },
  { length: 30, observation: "৩০ জানুয়ারি", weekday: "ইয়াওমুল ইছনাইন", now: "2000-01-30T13:23:00Z", first: "2000-01-31" },
]) {
  test("isolated workflow publishes the next month after " + sample.length + " days", async () => {
    const seedDate = "2000-01-01T00:00:00Z";
    const seed = stageProductionPublication({ read: () => null, expectedVersion: null,
      authorization: { alHilaal: true, policyId: id },
      policy: { id, generatedAt: seedDate, validUntil: "2000-01-30T00:00:00Z" },
      decisions: [{ hijriYear: 1420, hijriMonth: 1, firstGregorianDaytime: "2000-01-01",
        status: "authoritative-primary", evidence: [{ source: "al-hilaal", status: "parsed", url: primaryUrl,
          retrievedAt: seedDate, firstGregorianDaytime: "2000-01-01" }] }] });
    const local = { ...seed };
    let published = 0;
    const transport = [];
    const params = {
      read: path => local[path] ?? null,
      clock: () => new Date(sample.now),
      report() {},
      fetchPage: async url => {
        assert.equal(new URL(url).hostname, "al-hilaal.net");
        if (url.endsWith("/feed/")) {
          return new Response('<rss><channel><item><title>১৪১৯ হিজরীর ছফর মাসের চাঁদের প্রতিবেদন</title>' +
            '<link>https://al-hilaal.net/moon-report-synthetic-prior-year</link></item><item><title>১৪২০ হিজরীর ছফর মাসের চাঁদের প্রতিবেদন</title>' +
            '<link>' + primaryUrl + '</link></item></channel></rss>', { headers: { "content-type": "application/rss+xml" } });
        }
        assert.equal(url, primaryUrl);
        return new Response('<title>১৪২০ হিজরীর পরীক্ষামূলক প্রতিবেদন</title><p class="final_results">' +
          sample.observation + ' ২০০০ খৃঃ দিবাগত সন্ধ্যায় চাঁদ দেখা গেছে অর্থাৎ ' + sample.weekday +
          ' পহেলা ছফর শরীফ।</p>', { headers: { "content-type": "text/html" } });
      },
      publish: async files => {
        const replies = [{ object: { sha: sha("a") } }, { tree: { sha: sha("b") } },
          { sha: sha("b") }, { sha: sha("c") }, { object: { sha: sha("c") } }];
        await publishStagedHijri({ files, githubRepository: repo, baseCommit: sha("a"), token: "fixture-not-a-credential",
          enabled: true, request: async (url, init) => {
            transport.push({ url, method: init.method, body: JSON.parse(init.body ?? "null") });
            return Response.json(replies.shift());
          } });
        Object.assign(local, files);
        published++;
      },
    };
    await assert.rejects(synchronize({ ...params, fetchPage: async () => new Response(null, { status: 503 }) }), /RSS unavailable/);
    assert.equal(local["current.json"], seed["current.json"]);
    await synchronize(params);
    assert.equal(published, 1);
    const next = JSON.parse(JSON.parse(local["versions/2.json"]).payload);
    assert.equal(next.months[1].gregorianStart, sample.first);
    assert.equal(next.months[1].reference, primaryUrl);
    assert.equal(next.previousVersion, 1);
    assert.equal("crossChecks" in next, false);
    assert.deepEqual(transport[2].body.tree.map(row => row.path), ["current.json", "versions/2.json"]);
    assert.deepEqual(transport.at(-1).body, { sha: sha("c"), force: false });
    assert.doesNotMatch(JSON.stringify(local), /<p|চাঁদ দেখা/);
    await synchronize(params);
    assert.equal(published, 1);
  });
}
