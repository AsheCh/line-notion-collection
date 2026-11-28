// Worker 單元測試（Node 內建 test runner，不需安裝套件）
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker, { normalizeUrl, extractQuery, verifySignature, searchCollection, parseMeta, formatMeta, fetchPageMeta } from "../worker/worker.js";

test("normalizeUrl：移除 utm 與常見追蹤參數，保留其他參數", async () => {
  assert.equal(
    await normalizeUrl("https://example.com/post?id=7&utm_source=line&fbclid=abc"),
    "https://example.com/post?id=7"
  );
});

test("normalizeUrl：Threads / IG 網址去掉全部 query", async () => {
  assert.equal(
    await normalizeUrl("https://www.threads.com/@user/post/ABC?xmt=xyz&slof=1"),
    "https://www.threads.com/@user/post/ABC"
  );
  assert.equal(
    await normalizeUrl("https://www.instagram.com/p/XYZ/?igsh=123"),
    "https://www.instagram.com/p/XYZ"
  );
});

test("normalizeUrl：去 hash、主機名轉小寫、去結尾斜線", async () => {
  assert.equal(await normalizeUrl("https://Example.COM/a/b/#top"), "https://example.com/a/b");
});

test("normalizeUrl：同一篇貼文不同分享參數會得到同一個網址（去重的基礎）", async () => {
  const a = await normalizeUrl("https://www.threads.com/@u/post/1?xmt=AAA");
  const b = await normalizeUrl("https://www.threads.com/@u/post/1?xmt=BBB&slof=1");
  assert.equal(a, b);
});

test("normalizeUrl：無效網址原樣回傳", async () => {
  assert.equal(await normalizeUrl("not a url"), "not a url");
});

test("extractQuery：群組需以「找／查」開頭，1 對 1 任何文字都算查詢", () => {
  assert.equal(extractQuery("找 台北美食", "group"), "台北美食");
  assert.equal(extractQuery("查咖啡", "group"), "咖啡");
  assert.equal(extractQuery("今天好熱", "group"), null);
  assert.equal(extractQuery("台北美食", "user"), "台北美食");
  assert.equal(extractQuery("找", "group"), null);
});

test("verifySignature：正確簽章通過、竄改或缺值拒絕", async () => {
  const secret = "test-secret";
  const body = JSON.stringify({ events: [] });
  const sig = createHmac("sha256", secret).update(body).digest("base64");
  assert.equal(await verifySignature(body, sig, secret), true);
  assert.equal(await verifySignature(body + " ", sig, secret), false);
  assert.equal(await verifySignature(body, "", secret), false);
  assert.equal(await verifySignature(body, sig, ""), false);
});

test("searchCollection：依分類、標題、摘要計分排序，並跳過未整理項目的網址標題", async () => {
  const page = (title, category, summary, url) => ({
    properties: {
      標題: { title: [{ plain_text: title }] },
      分類: { select: category ? { name: category } : null },
      摘要: { rich_text: [{ plain_text: summary }] },
      備註: { rich_text: [] },
      URL: { url },
    },
  });
  const pages = [
    page("台北咖啡廳整理", "美食", "十家咖啡廳", "https://a.com"),
    page("咖啡豆怎麼挑", "購物清單", "", "https://b.com"),
    page("https://咖啡.example/未整理", null, "", "https://c.com"),
  ];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ results: pages, has_more: false }) });
  try {
    const out = await searchCollection("咖啡", { NOTION_DATABASE_ID: "db", NOTION_TOKEN: "t" });
    assert.match(out, /找到 2 則/);
    assert.ok(out.indexOf("台北咖啡廳整理") < out.indexOf("咖啡豆怎麼挑"));
    assert.doesNotMatch(out, /c\.com/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ===== 雲端抓網頁資訊（全部用假 fetch，不連外部網站）=====
const SAMPLE_HTML = `<html><head><title>Lawson 短劇 &amp; 年輕客群</title>
<meta property="og:title" content="Lawson 會員老化">
<meta content="拍青春短劇&#39;吸引年輕人" property="og:description"></head></html>`;

async function withFetch(fake, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("parseMeta：抽出 title／og 標籤，屬性順序相反也能抓，並解碼 HTML 實體", () => {
  const m = parseMeta(SAMPLE_HTML);
  assert.equal(m.page_title, "Lawson 短劇 & 年輕客群");
  assert.equal(m.og_title, "Lawson 會員老化");
  assert.equal(m.og_description, "拍青春短劇'吸引年輕人");
});

test("formatMeta：失敗時寫出原因，沒有任何標籤也算失敗", () => {
  assert.equal(formatMeta({}, "HTTP 429"), "抓取失敗：HTTP 429");
  assert.equal(formatMeta({}), "抓取失敗：頁面沒有標題或描述");
});

test("fetchPageMeta：成功、HTTP 429、連線例外三種情況", async () => {
  await withFetch(async () => new Response(SAMPLE_HTML), async () => {
    assert.match(await fetchPageMeta("https://x.test/a"), /^page_title: Lawson/);
  });
  await withFetch(async () => new Response("", { status: 429 }), async () => {
    assert.equal(await fetchPageMeta("https://x.test/a"), "抓取失敗：HTTP 429");
  });
  await withFetch(async () => { throw new Error("boom"); }, async () => {
    assert.match(await fetchPageMeta("https://x.test/a"), /^抓取失敗：/);
  });
});

test("iOS 捷徑 /save：建頁後在背景補寫網頁資訊，目標網頁只抓一次", async () => {
  const calls = [];
  const fake = async (url, opt = {}) => {
    url = String(url);
    calls.push({ method: opt.method || "GET", url, body: opt.body });
    if (url.endsWith("/query")) return Response.json({ results: [], has_more: false });
    if (url.endsWith("/v1/pages") && opt.method === "POST") return Response.json({ id: "page-123" });
    if (url.includes("/v1/pages/page-123")) return Response.json({ id: "page-123" });
    return new Response(SAMPLE_HTML);
  };
  await withFetch(fake, async () => {
    const waits = [];
    const env = { SHORTCUT_KEY: "k", NOTION_TOKEN: "t", NOTION_DATABASE_ID: "db" };
    const req = new Request("https://w.test/save", {
      method: "POST",
      body: JSON.stringify({ key: "k", url: "https://news.test/article", sharer: "A" }),
    });
    const res = await worker.fetch(req, env, { waitUntil: (p) => waits.push(p) });
    assert.equal(await res.text(), "✅ 已收進收藏庫");
    await Promise.all(waits);
  });
  const patch = calls.find((c) => c.method === "PATCH");
  assert.ok(patch, "應該要 PATCH 網頁資訊");
  assert.match(JSON.parse(patch.body).properties["網頁資訊"].rich_text[0].text.content, /og_title: Lawson 會員老化/);
  assert.equal(calls.filter((c) => !c.url.includes("api.notion.com")).length, 1);
});
