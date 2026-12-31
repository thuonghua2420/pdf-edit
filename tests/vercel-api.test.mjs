import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import mupdf from "mupdf";
import handler from "../api/[...path].js";

let rawServer;
let parsedServer;
let rawUrl;
let parsedUrl;
let pdfBase64;

before(async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawText("PRIVATE CONTENT", { x: 10, y: 100, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
  pdfBase64 = Buffer.from(await doc.save()).toString("base64");

  rawServer = http.createServer(handler);
  // Vercel consumes the stream and supplies request.body before invoking us.
  parsedServer = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (body) request.body = JSON.parse(body);
    await handler(request, response);
  });
  rawServer.listen(0, "127.0.0.1");
  parsedServer.listen(0, "127.0.0.1");
  await Promise.all([once(rawServer, "listening"), once(parsedServer, "listening")]);
  rawUrl = `http://127.0.0.1:${rawServer.address().port}`;
  parsedUrl = `http://127.0.0.1:${parsedServer.address().port}`;
});

after(() => {
  rawServer?.close();
  parsedServer?.close();
});

const post = (base, path, payload) => fetch(`${base}/api/${path}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ pdfBase64, ...payload }),
  signal: AbortSignal.timeout(10_000),
});

test("the Vercel entrypoint serves health without starting its own listener", async () => {
  const response = await fetch(`${parsedUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
});

for (const parsed of [false, true]) {
  test(`PDF export accepts ${parsed ? "Vercel-parsed JSON" : "local request streams"}`, async () => {
    const response = await post(parsed ? parsedUrl : rawUrl, "finalize", { optimize: true });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/pdf");
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.match(Buffer.from(bytes).toString("ascii", 0, 8), /^%PDF-/);
    const doc = await PDFDocument.load(bytes);
    assert.equal(doc.getPageCount(), 1);
  });
}

test("redaction removes original text before delivering the PDF", async () => {
  const response = await post(parsedUrl, "finalize", { redactions: [{ pageIndex: 0, rect: [0, 0, 1, 1] }] });
  assert.equal(response.status, 200);
  const doc = mupdf.Document.openDocument(new Uint8Array(await response.arrayBuffer()), "application/pdf");
  const page = doc.loadPage(0);
  const text = page.toStructuredText();
  try {
    assert.equal(doc.countPages(), 1);
    assert.doesNotMatch(text.asText(), /PRIVATE CONTENT/);
  } finally {
    text.destroy();
    page.destroy();
    doc.destroy();
  }
});

test("image and Word exports return ZIP containers and preserve Unicode filenames", async () => {
  for (const [route, payload, mime] of [
    ["pdf-to-images", { format: "png", dpi: 72 }, "application/zip"],
    ["pdf-to-images", { format: "jpg", dpi: 72 }, "application/zip"],
    ["pdf-to-word", { mode: "layout" }, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["pdf-to-word", { mode: "text" }, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ]) {
    const response = await post(parsedUrl, route, { ...payload, fileName: "Tài liệu" });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get("content-type"), mime);
    assert.match(response.headers.get("content-disposition"), /filename\*=UTF-8''T%C3%A0i%20li%E1%BB%87u/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  }
});

test("invalid PDF requests return JSON errors instead of a downloaded error page", async () => {
  const response = await post(parsedUrl, "finalize", { pdfBase64: "" });
  assert.equal(response.status, 400);
  assert.match(response.headers.get("content-type"), /application\/json/);
  assert.match((await response.json()).error, /Thiếu file PDF/);
});

test("malformed local JSON returns an error without hanging", async () => {
  const response = await fetch(`${rawUrl}/api/finalize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 400);
});
