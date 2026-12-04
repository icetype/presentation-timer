import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const dist = new URL("../dist/", import.meta.url);
const pages = ["index.html", "guide.html", "guide.ja.html"];
const fingerprint = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 12);
const resources = /\b(src|href)="\.\/([\w.-]+\.(?:js|css|svg))(?:\?v=[\da-f]+)?"/g;
const check = process.argv.includes("--check");

for (const page of pages) {
  const url = new URL(page, dist);
  const original = await readFile(url, "utf8");
  const versions = new Map();
  for (const [, , name] of original.matchAll(resources)) {
    versions.set(name, fingerprint(await readFile(new URL(name, dist))));
  }
  let html = original.replace(resources, (_, attr, name) => `${attr}="./${name}?v=${versions.get(name)}"`);
  if (page === "index.html") {
    const tag = /(<meta name="presentation-timer-version" content=")[^"]*(">)/;
    if (!tag.test(html)) throw new Error("Missing application version tag");
    const version = fingerprint(html.replace(tag, "$1$2"));
    html = html.replace(tag, (_, start, end) => start + version + end);
  }
  if (html === original) continue;
  if (check) throw new Error(`Refresh asset versions in ${page}: npm run version:assets`);
  await writeFile(url, html);
}
