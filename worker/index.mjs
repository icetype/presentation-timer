import { createRelayHandler, D1Store } from "../server/relay.mjs";

// The build script replaces this object with the editable files in dist/.
const STATIC_ASSETS = /* EMBED_STATIC_ASSETS */ {};

const CONTENT_TYPES = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  svg: "image/svg+xml; charset=utf-8",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

function jsonError(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export default {
  async scheduled(_controller, env = {}) {
    if (!env.DB) throw new Error('The DB binding is required for scheduled session cleanup.');
    await new D1Store(env.DB).deleteExpired(Date.now());
  },
  async fetch(request, env = {}) {
    const url = new URL(request.url);

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      if (!env.DB) return jsonError("The sync service is unavailable.", 503);
      try {
        const handler = createRelayHandler(new D1Store(env.DB), {
          allowedOrigins: env.ALLOWED_ORIGINS || "",
        });
        return await handler(request);
      } catch {
        return jsonError("The sync service could not process this request.", 500);
      }
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" },
      });
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad request", { status: 400 });
    }

    const path = pathname === "/" ? "/index.html" : pathname;
    if (!Object.prototype.hasOwnProperty.call(STATIC_ASSETS, path)) {
      return new Response(request.method === "HEAD" ? null : "Not found", {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const extension = path.slice(path.lastIndexOf(".") + 1);
    return new Response(request.method === "HEAD" ? null : STATIC_ASSETS[path], {
      headers: {
        "Content-Type": CONTENT_TYPES[extension] || "text/plain; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  },
};
