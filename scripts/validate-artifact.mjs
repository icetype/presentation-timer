import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const path = (...parts) => resolve(projectRoot, ...parts);
const read = (...parts) => readFile(path(...parts), "utf8");

const manifest = JSON.parse(await read(".openai/hosting.json"));
const builtManifest = JSON.parse(await read("dist/.openai/hosting.json"));
assert.deepEqual(builtManifest, manifest, "Built hosting manifest is stale.");
assert.equal(typeof manifest.project_id, "string");
assert.ok(manifest.project_id.length > 0);
assert.equal(manifest.d1, "DB", "The relay requires the DB binding.");
assert.equal(manifest.static, undefined, "The Worker serves its embedded static assets.");

const source = await read("dist/server/index.js");
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const worker = (await import(moduleUrl)).default;
assert.equal(typeof worker?.fetch, "function", "Worker must export default.fetch.");

const extensionPattern = /\.(?:html|css|js|svg|json|webmanifest|txt)$/;
const assetNames = (await readdir(path("dist"), { withFileTypes: true }))
  .filter(entry => entry.isFile() && !entry.name.startsWith(".") && extensionPattern.test(entry.name))
  .map(entry => entry.name);
for (const name of assetNames) {
  const response = await worker.fetch(new Request(`https://timer.invalid/${name}`), {});
  assert.equal(response.status, 200, `Embedded asset is missing: ${name}`);
  assert.equal(await response.text(), await read("dist", name), `Embedded asset is stale: ${name}`);
}

const html = await read("dist/index.html");
for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
  const value = match[1];
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#|\?)/i.test(value)) continue;
  const name = value.replace(/^\.\//, "").replace(/^\//, "").split(/[?#]/)[0];
  if (name) assert.ok(assetNames.includes(name), `HTML references a missing local asset: ${value}`);
}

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
assert.equal(await read("dist/.openai/drizzle/meta/_journal.json"), journalText, "Built migration journal is stale.");
const journal = JSON.parse(journalText);
assert.equal(journal.dialect, "sqlite");
assert.ok(journal.entries.length > 0, "Generate a D1 schema migration first.");
let allSql = "";
for (const entry of journal.entries) {
  const filename = `${entry.tag}.sql`;
  const sql = await read("drizzle", filename);
  assert.equal(await read("dist/.openai/drizzle", filename), sql, `Built migration is stale: ${filename}`);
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

console.log(`Validated self-contained Worker, ${assetNames.length} embedded assets, hosting configuration, and D1 migrations.`);
