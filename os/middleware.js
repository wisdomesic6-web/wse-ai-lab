/* ═══════════════════════════════════════════════════════════
   WSE Lab Consult OS — HTTP Basic Auth gate (Vercel Edge Middleware)

   Free-tier password protection: gates every path via HTTP Basic Auth.
   Port of the former Netlify edge function (os/netlify/edge-functions/auth.js).

   Credentials come from Vercel environment variables — never hardcode them:
     OS_USER     (optional, defaults to "wse")
     OS_PASSWORD (required — fail-closed 503 if unset)
   ═══════════════════════════════════════════════════════════ */

export const config = {
  // Gate everything except Vercel internals and common static asset requests.
  matcher: ["/((?!_next/|favicon.ico).*)"],
};

const YEAR = new Date().getFullYear();

function gatePage({ title, message }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>WSE Lab Consult OS — ${title}</title>
<style>
  :root {
    --bg: #0a0e14;
    --panel: #111826;
    --border: rgba(255,255,255,.08);
    --text: #e7ecf3;
    --muted: #8a97a8;
    --accent: #4f8cff;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: grid;
    place-items: center;
    min-height: 100%;
    padding: 2rem;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    color: var(--text);
    background:
      radial-gradient(1200px 600px at 50% -10%, rgba(79,140,255,.15), transparent 60%),
      var(--bg);
  }
  .card {
    width: 100%;
    max-width: 420px;
    text-align: center;
    padding: 2.5rem 2rem;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 16px;
    box-shadow: 0 24px 60px rgba(0,0,0,.45);
  }
  .badge {
    display: inline-grid;
    place-items: center;
    width: 56px; height: 56px;
    margin-bottom: 1.25rem;
    border-radius: 14px;
    font-weight: 700;
    font-size: 1.15rem;
    letter-spacing: .04em;
    color: #fff;
    background: linear-gradient(135deg, var(--accent), #7a5cff);
  }
  h1 { margin: 0 0 .5rem; font-size: 1.25rem; letter-spacing: -.01em; }
  p  { margin: 0 auto; max-width: 32ch; color: var(--muted); line-height: 1.5; font-size: .95rem; }
  .lock { margin-top: 1.5rem; font-size: .8rem; color: var(--muted); }
  footer { margin-top: 2rem; font-size: .75rem; color: var(--muted); }
</style>
</head>
<body>
  <main class="card">
    <div class="badge">WSE</div>
    <h1>${title}</h1>
    <p>${message}</p>
    <div class="lock">🔒 Internal system — WSE Lab Consult</div>
    <footer>Product created by WSE Lab Consult © ${YEAR}</footer>
  </main>
</body>
</html>`;
}

// Constant-time compare — see the equivalent comment in
// netlify/edge-functions/auth.js (the Netlify port of this same gate).
async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) diff |= bytesA[i] ^ bytesB[i];
  return diff === 0;
}

// Paths that products' own backends call machine-to-machine, with no human
// available to supply a Basic Auth login. Scoped to POST only — a GET here
// would return subscriber names/emails with no auth at all, which this must
// never do, so a GET (e.g. the dashboard's own query) still goes through the
// normal gate below. POST has its own auth instead: a timing-safe shared-
// secret check inside api/products.js (PRODUCTS_WEBHOOK_SECRET).
const MACHINE_TO_MACHINE_POST_PATHS = new Set(["/api/products"]);

// Meta's WhatsApp Cloud API webhook calls this URL directly (both the GET
// verification handshake and POST message deliveries) and cannot supply
// Basic Auth or any custom header. Scoped to exactly ?channel=whatsapp on
// /api/agents — the handler itself requires a matching ?token= query param
// (WHATSAPP_VERIFY_TOKEN) on every request, GET and POST alike, so this
// carve-out never serves an unauthenticated request.
function isWhatsAppWebhook(pathname, searchParams) {
  return pathname === "/api/agents" && searchParams.get("channel") === "whatsapp";
}

export default async function middleware(request) {
  const { pathname, searchParams } = new URL(request.url);
  if (request.method === "POST" && MACHINE_TO_MACHINE_POST_PATHS.has(pathname)) {
    return undefined;
  }
  if (isWhatsAppWebhook(pathname, searchParams)) {
    return undefined;
  }

  const user = process.env.OS_USER || "wse";
  const pass = process.env.OS_PASSWORD;

  // Fail closed: if no password is configured, do not serve the app.
  if (!pass) {
    return new Response(
      gatePage({
        title: "Not configured",
        message:
          "Access control is not configured for this system. Set the OS_PASSWORD environment variable in Vercel, then redeploy.",
      }),
      { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }

  const header = request.headers.get("authorization") || "";
  const expected = "Basic " + btoa(`${user}:${pass}`);

  if (!(await safeEqual(header, expected))) {
    return new Response(
      gatePage({
        title: "Authentication required",
        message:
          "This is a private WSE Lab Consult system. Sign in with your credentials to continue.",
      }),
      {
        status: 401,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "WWW-Authenticate": 'Basic realm="WSE Lab Consult OS", charset="UTF-8"',
        },
      },
    );
  }

  // Authenticated — let the request continue to the static app / functions.
  return undefined;
}
