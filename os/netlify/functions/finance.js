/* ═══════════════════════════════════════════════════════════
   WSE Lab Consult OS — Finance data API (Netlify serverless function)

   Invoices, expenses, tax records — backed by Supabase using the
   SERVICE ROLE key (server-side only, behind the Basic Auth edge gate).

     GET  → { invoices: [...], expenses: [...], tax: [...] }
     POST body { entity: 'invoice'|'expense'|'tax', row: {...} } → inserts
     POST body { docType: 'proforma'|'invoice'|'letterhead', ... } → generates
       a branded PFI / receipt / letterhead document (see the doc comment
       on generateDocument below for the full body shape). Folded into this
       function rather than kept as its own file — Vercel's Hobby plan caps
       serverless functions per deployment, and this was already full.

   Expense column `icon_bg` maps to client `iconBg`.
   Env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, PAYSTACK_SECRET_KEY
   (Paystack is optional — without it, or without a clientEmail, a PFI's
   QR falls back to the company's bank details as plain text instead of a
   one-tap checkout link.)

   proforma/invoice responses also include pdfBase64 — the same document
   rendered to PDF via headless Chromium (lib/pdf.js), for callers that
   need a real file to attach (e.g. an emailed receipt) rather than the
   raw HTML. Best-effort: null if Chromium fails, html is always present.
   ═══════════════════════════════════════════════════════════ */

const fs = require("fs");
const path = require("path");
const { renderDocumentHtml, renderLetterheadHtml, qrImageUrl, bankPaymentQrData } = require("../../lib/documents");
const { renderPdfFromHtml } = require("../../lib/pdf");

// PDF rendering is best-effort: the HTML document is already fully usable
// on its own (it's what the OS's own UI displays), so a Chromium failure
// here must never break document generation — just omit pdfBase64.
async function tryRenderPdf(html) {
  try {
    const bytes = await renderPdfFromHtml(html);
    // page.pdf() returns a Uint8Array, not a Node Buffer — Uint8Array's
    // own .toString() ignores the "base64" argument and comma-joins the
    // decimal byte values instead, so this explicit wrap is required.
    return Buffer.from(bytes).toString("base64");
  } catch {
    return null;
  }
}

// A real Paystack checkout link, pre-filled with the invoice total, so the
// QR opens a one-tap payment page instead of just showing account details.
// Needs a clientEmail (Paystack requires one) and PAYSTACK_SECRET_KEY to be
// configured; returns null on any missing piece or API failure so callers
// can fall back to the bank-details QR instead of breaking the document.
async function createPaystackPaymentLink({ email, amountNaira, reference, docNumber, clientBusiness }) {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey) return { url: null, debug: "PAYSTACK_SECRET_KEY not set" };
  if (!email) return { url: null, debug: "no clientEmail supplied" };
  if (!(amountNaira > 0)) return { url: null, debug: `invalid amount: ${amountNaira}` };
  try {
    const res = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: { Authorization: `Bearer ${secretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        amount: Math.round(amountNaira * 100), // naira → kobo
        currency: "NGN",
        reference,
        metadata: { docNumber, clientBusiness, source: "wse-os-pfi" },
      }),
    });
    const body = await res.json();
    if (!res.ok || !body.status) return { url: null, debug: `Paystack ${res.status}: ${body.message || "unknown error"}` };
    const authUrl = body.data && body.data.authorization_url;
    if (!authUrl) return { url: null, debug: `Paystack ${res.status} OK but no authorization_url: ${JSON.stringify(body.data)}` };
    return { url: authUrl, debug: null };
  } catch (err) {
    return { url: null, debug: `fetch threw: ${String(err.message || err)}` };
  }
}

// Fetched and embedded as base64 at generation time (this function always has
// real network access), so the QR never depends on the email client being
// able to reach api.qrserver.com when the document is later opened.
async function fetchQrDataUri(data) {
  const url = qrImageUrl(data, 160);
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return `data:image/png;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

const ASSET_CACHE = {};
function getAssetBase64(filename) {
  if (ASSET_CACHE[filename]) return ASSET_CACHE[filename];
  try {
    const imgPath = path.join(__dirname, "../../lib/assets", filename);
    ASSET_CACHE[filename] = fs.readFileSync(imgPath).toString("base64");
  } catch {
    ASSET_CACHE[filename] = null;
  }
  return ASSET_CACHE[filename];
}

const COMPANY_SITE = "https://wseailab.com";

/*
  POST body: {
    docType: 'proforma'|'invoice'|'letterhead',
    // proforma / invoice:
    clientBusiness, clientEmail?, clientPhone?, clientAddress?,
    items: [{description, qty?, unitPrice}],
    currency?,            // default 'NGN'
    vatRate?,             // percent, e.g. 7.5
    deliveryCharge?, discount?, discountReason?, note?,
    paymentMethod?, transactionId?, processedBy?,
    status?,              // 'draft'|'sent'|'pending'|'paid' — defaults by docType
    quotationId?,         // for docType 'invoice': this or sourceDocNumber is
                           // required; also supplies client details when the
                           // request omits them
    sourceDocNumber?,      // for docType 'invoice': the originating PFI's
                           // docNumber (e.g. "PFI-2026-0004"), used to look up
                           // quotationId when the caller only has that — the
                           // Payment Webhook correlates by this, since it's
                           // the id Paystack's metadata carries back
    // letterhead (general correspondence, same header/footer graphics):
    date?, recipient?, subject?, bodyHtml?, signOffName?, signOffRole?,
  }
    → { html, docNumber?, quotationId?, pdfBase64? }  (proforma/invoice only)

  These are B2B documents — only the business's own name, address, phone
  and email are shown, never a personal contact name.

  'proforma' inserts a row into `quotations` (status 'sent') and returns
  its new id as quotationId, and its docNumber (e.g. "PFI-2026-0004") —
  pass either one back as quotationId or sourceDocNumber when later
  generating the matching 'invoice' so it links to the quote it came
  from and the quote's status flips to 'paid'.
*/
async function generateDocument(body, rest) {
  const {
    docType, clientBusiness, clientEmail, clientPhone, clientAddress,
    items, currency = "NGN", vatRate = 0, deliveryCharge = 0,
    discount = 0, discountReason, note, paymentMethod, transactionId, processedBy,
    status, quotationId, sourceDocNumber,
    recipient, subject, bodyHtml, signOffName, signOffRole, date: letterDate,
  } = body;

  const date = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  const headerImageBase64 = getAssetBase64("document-header.webp");
  const footerWaveImageBase64 = getAssetBase64("document-footer-patched.png");

  if (docType === "letterhead") {
    const html = renderLetterheadHtml({
      date: letterDate || date, recipient, subject, bodyHtml, signOffName, signOffRole,
      headerImageBase64, headerImageFormat: "webp", footerWaveImageBase64, footerWaveImageFormat: "png",
    });
    return json(201, { html });
  }

  if (docType === "proforma") {
    if (!clientBusiness || !Array.isArray(items) || items.length === 0) {
      return json(400, { error: "clientBusiness and at least one item are required." });
    }
    const lineItems = items.map(i => ({ description: i.description, qty: i.qty == null ? 1 : i.qty, unitPrice: Number(i.unitPrice) || 0 }));
    const subtotal = lineItems.reduce((s, i) => s + i.qty * i.unitPrice, 0);
    const vatAmount = subtotal * (Number(vatRate) || 0) / 100;
    const total = subtotal + vatAmount + (Number(deliveryCharge) || 0) - (Number(discount) || 0);

    const existingQuotes = await rest("quotations?select=id");
    const docNumber = `PFI-${new Date().getFullYear()}-${String((Array.isArray(existingQuotes) ? existingQuotes.length : 0) + 1).padStart(4, "0")}`;

    // A PFI's QR should put the customer one tap from paying the exact
    // total: try a real Paystack checkout link first (needs clientEmail
    // + PAYSTACK_SECRET_KEY); fall back to the bank details as plain
    // text if either is missing or Paystack can't be reached. Either
    // way the bank details are also spelled out in the document itself.
    const paystackResult = await createPaystackPaymentLink({
      email: clientEmail, amountNaira: total, reference: `${docNumber}-${Date.now()}`,
      docNumber, clientBusiness,
    });
    const qrData = paystackResult.url || bankPaymentQrData(docNumber);
    const qrImageSrc = await fetchQrDataUri(qrData);

    const html = renderDocumentHtml({
      docType: "proforma", docNumber, date, status: status || "sent",
      clientBusiness, clientEmail, clientPhone, clientAddress,
      items: lineItems, currency, vatRate, deliveryCharge, discount, discountReason, note,
      qrData, qrImageSrc, headerImageBase64, headerImageFormat: "webp", footerWaveImageBase64, footerWaveImageFormat: "png",
    });

    const [row] = await rest("quotations", {
      method: "POST", headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        quote_number: docNumber, client_name: clientBusiness, client_business: clientBusiness,
        client_email: clientEmail || null, client_phone: clientPhone || null, client_address: clientAddress || null,
        items: lineItems, subtotal_ngn: subtotal, discount_ngn: discount,
        discount_reason: discountReason || null, total_ngn: total, status: "sent", sent_at: new Date().toISOString(),
      }),
    });

    const pdfBase64 = await tryRenderPdf(html);
    return json(201, { html, docNumber, quotationId: row.id, pdfBase64 });
  }

  if (docType === "invoice") {
    if (!quotationId && !sourceDocNumber) {
      return json(400, { error: "quotationId or sourceDocNumber is required to generate a final invoice." });
    }
    const quoteQuery = quotationId
      ? `quotations?id=eq.${quotationId}&select=*`
      : `quotations?quote_number=eq.${encodeURIComponent(sourceDocNumber)}&select=*`;
    const [quote] = await rest(quoteQuery);
    if (!quote) return json(404, { error: "Quotation not found." });

    const sourceItems = Array.isArray(items) && items.length ? items : quote.items;
    const lineItems = sourceItems.map(i => ({ description: i.description, qty: i.qty == null ? 1 : i.qty, unitPrice: Number(i.unitPrice) || 0 }));
    const subtotal = lineItems.reduce((s, i) => s + i.qty * i.unitPrice, 0);
    const effectiveVatRate = vatRate || 0;
    const effectiveDiscount = discount || Number(quote.discount_ngn) || 0;
    const vatAmount = subtotal * effectiveVatRate / 100;
    const total = subtotal + vatAmount + (Number(deliveryCharge) || 0) - effectiveDiscount;

    const business = clientBusiness || quote.client_business || quote.client_name;
    const email = clientEmail || quote.client_email;
    const phone = clientPhone || quote.client_phone;
    const address = clientAddress || quote.client_address;

    const all = await rest("invoices?select=id");
    const docNumber = `INV-${new Date().getFullYear()}-${String((Array.isArray(all) ? all.length : 0) + 1).padStart(4, "0")}`;
    const qrData = `${docNumber}|${COMPANY_SITE}/verify/${docNumber}`;
    const qrImageSrc = await fetchQrDataUri(qrData);

    const html = renderDocumentHtml({
      docType: "invoice", docNumber, date, status: "paid",
      clientBusiness: business, clientEmail: email, clientPhone: phone, clientAddress: address,
      items: lineItems, currency, vatRate: effectiveVatRate, deliveryCharge, discount: effectiveDiscount,
      discountReason: discountReason || quote.discount_reason, note,
      paymentMethod: paymentMethod || "Bank Transfer", transactionId, processedBy: processedBy || "WSE System",
      qrData, qrImageSrc, headerImageBase64, headerImageFormat: "webp", footerWaveImageBase64, footerWaveImageFormat: "png",
    });

    const [invoiceRow] = await rest("invoices", {
      method: "POST", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ id: docNumber, client: business, amount: String(total), due: date, status: "paid", method: paymentMethod || "bank transfer" }),
    });

    await rest(`quotations?id=eq.${quote.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "paid", linked_invoice_id: invoiceRow.id, responded_at: new Date().toISOString() }),
    });

    const pdfBase64 = await tryRenderPdf(html);
    return json(201, { html, docNumber, pdfBase64 });
  }

  return json(400, { error: "docType must be 'proforma', 'invoice' or 'letterhead'." });
}

exports.handler = async function (event) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return json(500, { error: "Supabase env vars not configured." });

  const base = { apikey: key, Authorization: `Bearer ${key}` };
  const rest = async (p, init = {}) => {
    const res = await fetch(`${url}/rest/v1/${p}`, {
      ...init,
      headers: { ...base, "Content-Type": "application/json", Accept: "application/json", ...(init.headers || {}) },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Supabase ${p} → ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };

  const expToClient = (r) => ({ id: r.id, name: r.name, cat: r.cat, amount: r.amount, date: r.date, icon: r.icon, iconBg: r.icon_bg });
  const expToDb = (r) => ({ id: r.id, name: r.name, cat: r.cat, amount: r.amount, date: r.date, icon: r.icon, icon_bg: r.iconBg });
  // Allow-lists mirroring what the client actually sends (index.html's
  // invoice/tax modal handlers) — an arbitrary POST body can't set columns
  // outside this set (e.g. force an invoice straight to status "paid").
  const invToDb = (r) => ({ id: r.id, client: r.client, amount: r.amount, due: r.due, status: r.status, method: r.method });
  const taxToDb = (r) => ({ id: r.id, period: r.period, type: r.type, gross: r.gross, rate: r.rate, deducted: r.deducted });

  try {
    const method = event.httpMethod;

    if (method === "GET") {
      const [invoices, expenses, tax] = await Promise.all([
        rest("invoices?select=*&order=created_at.desc"),
        rest("expenses?select=*&order=created_at.desc"),
        rest("tax_records?select=*&order=created_at.desc"),
      ]);
      return json(200, { invoices, expenses: expenses.map(expToClient), tax });
    }

    if (method === "POST") {
      const body = JSON.parse(event.body || "{}");

      if (body.docType) return generateDocument(body, rest);

      const { entity, row } = body;
      const table = { invoice: "invoices", expense: "expenses", tax: "tax_records" }[entity];
      if (!table) return json(400, { error: "Unknown entity." });
      const toDb = { invoice: invToDb, expense: expToDb, tax: taxToDb }[entity];
      const payload = toDb(row);
      const [inserted] = await rest(table, {
        method: "POST", headers: { Prefer: "return=representation" },
        body: JSON.stringify(payload),
      });
      return json(201, { row: entity === "expense" ? expToClient(inserted) : inserted });
    }

    return json(405, { error: "Method not allowed." });
  } catch (err) {
    return json(502, { error: String(err.message || err) });
  }
};

function json(statusCode, body) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    body: JSON.stringify(body),
  };
}
