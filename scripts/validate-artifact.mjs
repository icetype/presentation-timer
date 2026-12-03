import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const path = (...parts) => resolve(projectRoot, ...parts);
const read = (...parts) => readFile(path(...parts), "utf8");
const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--worker"),
  "Usage: npm run validate:artifact [-- --worker]");
const validateWorker = args.includes("--worker");

const extensionPattern = /\.(?:html|css|js|svg|json|webmanifest|txt)$/;
const assetNames = (await readdir(path("dist"), { withFileTypes: true }))
  .filter(entry => entry.isFile() && !entry.name.startsWith(".") && extensionPattern.test(entry.name))
  .map(entry => entry.name)
  .sort();
const assets = new Map(await Promise.all(assetNames.map(async name => [name, await read("dist", name)])));
for (const name of ["index.html", "guide.html", "guide.ja.html"]) {
  assert.ok(assets.has(name), `Required page is missing: ${name}`);
}

// Resolve links under a repository path, as GitHub Pages does. This catches
// missing assets and accidental root-relative paths without any hosting setup.
const previewRoot = "https://timer.invalid/presentation-timer/";
function checkLocalReference(from, value) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) return;
  const url = new URL(value.replace(/&amp;/g, "&"), new URL(from, previewRoot));
  assert.ok(url.href.startsWith(previewRoot), `${from} has a path outside the Pages project: ${value}`);
  const name = decodeURIComponent(url.pathname.slice(new URL(previewRoot).pathname.length));
  assert.ok(assets.has(name), `${from} references a missing local asset: ${value}`);
  if (url.hash && /\.html$/.test(name)) {
    const ids = new Set([...assets.get(name).matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]));
    assert.ok(ids.has(decodeURIComponent(url.hash.slice(1))), `${from} references a missing section: ${value}`);
  }
}

for (const [name, contents] of assets) {
  if (/\.html$/.test(name)) {
    for (const match of contents.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
      checkLocalReference(name, match[1]);
    }
  } else if (/\.css$/.test(name)) {
    for (const match of contents.matchAll(/url\(\s*["']?([^\s"')]+)["']?\s*\)/g)) {
      checkLocalReference(name, match[1]);
    }
  }
}

console.log(`Validated ${assetNames.length} static assets, bilingual help, and GitHub Pages relative links.`);
if (!validateWorker) process.exit(0);

// Optional self-hosted relay validation is independent of hosting metadata.
const source = await read("dist/server/index.js");
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const worker = (await import(moduleUrl)).default;
assert.equal(typeof worker?.fetch, "function", "Worker must export default.fetch.");
for (const [name, contents] of assets) {
  const response = await worker.fetch(new Request(`https://timer.invalid/${name}`), {});
  assert.equal(response.status, 200, `Embedded asset is missing: ${name}`);
  assert.equal(await response.text(), contents, `Embedded asset is stale: ${name}`);
}

const html = assets.get("index.html");
const root = await worker.fetch(new Request("https://timer.invalid/?view=display"), {});
assert.equal(root.status, 200);
assert.equal(await root.text(), html);
const head = await worker.fetch(new Request("https://timer.invalid/", { method: "HEAD" }), {});
assert.equal(head.status, 200);
assert.equal(await head.text(), "");
assert.equal((await worker.fetch(new Request("https://timer.invalid/not-a-file"), {})).status, 404);
assert.equal((await worker.fetch(new Request("https://timer.invalid/", { method: "POST" }), {})).status, 405);
assert.equal((await worker.fetch(new Request("https://timer.invalid/api/sessions"), {})).status, 503);

const journalText = await read("drizzle/meta/_journal.json");
const journal = JSON.parse(journalText);
assert.equal(journal.dialect, "sqlite");
assert.ok(journal.entries.length > 0, "Generate a D1 schema migration first.");
let allSql = "";
for (const entry of journal.entries) {
  const filename = `${entry.tag}.sql`;
  const sql = await read("drizzle", filename);
  assert.ok(!/\b(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|DROP\s+TABLE|TRUNCATE)\b/i.test(sql), "Keep D1 migrations schema-only and non-destructive.");
  const snapshotName = `${String(entry.idx).padStart(4, "0")}_snapshot.json`;
  const snapshot = JSON.parse(await read("drizzle/meta", snapshotName));
  assert.equal(snapshot.dialect, "sqlite");
  allSql += sql;
}
assert.match(allSql, /CREATE TABLE [`"]?timer_sessions[`"]?/i);
for (const column of ["code", "host_hash", "revision", "last_request_id", "state_json", "expires_at"]) {
  assert.ok(allSql.includes(column), `D1 schema is missing ${column}.`);
}
assert.match(allSql, /CREATE INDEX[^;]*expires_at/i);

console.log(`Validated the optional self-contained Worker, ${assetNames.length} embedded assets, and D1 migrations.`);
