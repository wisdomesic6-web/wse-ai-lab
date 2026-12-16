/* ═══════════════════════════════════════════════════════════
   Renders a self-contained HTML document (no external network calls
   needed — images are already base64-embedded) to a PDF buffer, using
   a headless Chromium fetched from the @sparticuz/chromium-min remote
   pack on first cold start and cached in /tmp for warm starts.
   ═══════════════════════════════════════════════════════════ */

// Pinned to match the installed @sparticuz/chromium-min version — these
// two must stay in lockstep (see package.json).
const CHROMIUM_PACK_URL =
  "https://github.com/Sparticuz/chromium/releases/download/v158.0.1/chromium-v158.0.1-pack.x64.tar";

// Both packages ship as ESM-only, so a CommonJS require() fails with
// ERR_REQUIRE_ESM — dynamic import() is the documented workaround.
async function renderPdfFromHtml(html) {
  const { default: puppeteer } = await import("puppeteer-core");
  const { default: chromium } = await import("@sparticuz/chromium-min");

  const browser = await puppeteer.launch({
    args: await puppeteer.defaultArgs({ args: chromium.args, headless: "shell" }),
    defaultViewport: { width: 1200, height: 1600, deviceScaleFactor: 1 },
    executablePath: await chromium.executablePath(CHROMIUM_PACK_URL),
    headless: "shell",
  });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "networkidle0" });
    return await page.pdf({
      format: "A4",
      printBackground: true,
      margin: { top: "0", bottom: "0", left: "0", right: "0" },
    });
  } finally {
    await browser.close();
  }
}

module.exports = { renderPdfFromHtml };
