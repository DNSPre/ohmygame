const studioOrigin = "https://studio-origin.design.cab";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/demo/generate") return generateDemo(request, env);
    if (url.pathname === "/studio" || url.pathname.startsWith("/studio/")) {
      // Old bookmarks enter the public, browser-local workspace. HTTP redirects
      // preserve the original fragment, including the requested settings page.
      url.pathname = "/";
      return new Response(null, { status: 302, headers: { Location: url.href, "Cache-Control": "no-store" } });
    }

    const api = url.pathname === "/api" || url.pathname.startsWith("/api/");
    if (!api) {
      return new Response("Not found", { status: 404 });
    }

    const upstream = new URL(studioOrigin);
    upstream.pathname = url.pathname;
    upstream.search = url.search;
    const proxied = new Request(upstream, request);
    proxied.headers.delete("cookie");
    const result = await fetch(proxied, { redirect: "manual" });
    const response = new Response(result.body, result);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  },
};

const demoOrigin = "https://game.design.cab";
const demoModel = "@cf/zai-org/glm-4.7-flash";
const demoPrompt = "Create a small, fully playable browser game from the user's idea. Return only one complete HTML document, including closing </html>. Use inline CSS and JavaScript, Traditional Chinese (zh-Hant) interface text, and keyboard or touch controls as appropriate. Include a clear goal and restart. Keep the implementation compact. No external assets, network, libraries, or markdown.";

function demoResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

async function readDemoPrompt(request) {
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? "")) return;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let body = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 6144) { await reader.cancel(); return; }
      body += decoder.decode(value, { stream: true });
    }
    const prompt = JSON.parse(body + decoder.decode())?.prompt;
    if (typeof prompt === "string" && prompt.trim() && prompt.length <= 1200) return prompt.trim();
  } catch {
    return;
  } finally {
    reader.releaseLock();
  }
}

async function generateDemo(request, env) {
  if (request.method !== "POST") return demoResponse({ error: "method" }, 405);
  const ip = request.headers.get("CF-Connecting-IP");
  if (new URL(request.url).origin !== demoOrigin || request.headers.get("Origin") !== demoOrigin || !ip) {
    return demoResponse({ error: "origin" }, 403);
  }
  if (!env?.AI || !env.DEMO_LIMIT) return demoResponse({ error: "unavailable" }, 503);
  const prompt = await readDemoPrompt(request);
  if (!prompt) return demoResponse({ error: "prompt" }, 400);

  try {
    const { success } = await env.DEMO_LIMIT.limit({ key: ip });
    if (!success) return demoResponse({ error: "limit" }, 429);

    const result = await env.AI.run(demoModel, {
      messages: [{ role: "system", content: demoPrompt }, { role: "user", content: prompt }],
      max_tokens: 3600,
      temperature: 0.3,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    });
    const text = result?.choices?.[0]?.message?.content ?? result?.response;
    const html = typeof text === "string" ? text.match(/<!doctype\s+html[\s\S]*?<\/html\s*>/i)?.[0] : undefined;
    if (!html) return demoResponse({ error: "incomplete" }, 502);
    return demoResponse({ html });
  } catch {
    return demoResponse({ error: "unavailable" }, 503);
  }
}
