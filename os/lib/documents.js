/* ═══════════════════════════════════════════════════════════
   WSE Lab Consult OS — branded document generator (v3)

   Renders Proforma Invoices (PFI) and Receipts/Invoices as
   self-contained HTML, matched exactly to the approved reference
   design: navy/gold header banner (logo + AI/software visual +
   brand messaging), white body with flat tinted info panels,
   a light financial summary with a navy total band, transaction/
   help/QR cards, and a navy wave footer with the crown mark.

   Used by:
     - netlify/functions/documents.js (HTTP endpoint)
     - one-off scripts that need a document without the OS running

   No sample data is hardcoded here — every field is a parameter.

   Payment-status rule (explicit, do not change without asking):
   a PFI/quote NEVER shows "Paid" or "Payment Successful" — that
   whole panel is left blank until the matching 'invoice' (receipt)
   is generated after money has actually landed.
   ═══════════════════════════════════════════════════════════ */

const GOLD = "#C9A84C";
const GOLD_DARK = "#A8863A";
const NAVY = "#0A1428";
const FOOTER_NAVY = "#04185A"; // sampled from the bottom edge of the reference footer graphic, for a seamless join
const INK = "#1A2238";
const MUTED = "#6B7280";
const BORDER = "#E6E8EC";
const PANEL_BLUE = "#EEF2F8";
const PANEL_GREEN = "#E7F7EC";
const PANEL_GOLD = "#FBF3DD";
const PANEL_GREY = "#F3F5F8";
const SUCCESS = "#1DA64A";
const PENDING = "#B8860B";
const PENDING_BG = "#FBF3DD";

const COMPANY = {
  name: "WSE Lab Consult",
  tagline: "Intelligence. Automation. Growth.",
  motto: "INNOVATION AUTOMATES GROWTH",
  site: "www.wseailab.com",
  email: "info@wseailab.com",
  supportEmail: "support@wseailab.com",
  phone: "+234 816 082 9058",
  address: "Lagos, Nigeria",
  regLine: "CAC Registered Business Name — BN 9853589",
};

// For the "Scan to Pay" QR on PFIs — real bank details, not a placeholder.
const BANK = {
  accountName: "WSE LAB CONSULT",
  accountNumber: "3004487409",
  bankName: "Moniepoint",
};

function bankPaymentQrData(docNumber) {
  return `Pay ${BANK.accountName}\n${BANK.bankName}\nAccount No: ${BANK.accountNumber}\nRef: ${docNumber}`;
}

const CURRENCY_SYMBOLS = { NGN: "₦", USD: "$", GBP: "£", EUR: "€" };

function formatNumber(amount) {
  const n = Number(amount) || 0;
  return n.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function qrImageUrl(data, size = 140) {
  if (!data) return null;
  return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=8&color=10-20-40&bgcolor=255-255-255&data=${encodeURIComponent(data)}`;
}

const FOOTER_WAVE_SVG = `<svg width="100%" height="70" viewBox="0 0 1024 90" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" style="display:block;">
  <path d="M0,0 C220,55 420,-10 650,30 C820,55 930,10 1024,25 L1024,90 L0,90 Z" fill="${NAVY}"/>
  <path d="M0,0 C220,55 420,-10 650,30 C820,55 930,10 1024,25" fill="none" stroke="${GOLD}" stroke-width="4"/>
</svg>`;

// Standard quotation terms — company policy, not per-document input (like
// BANK and regLine above). Shown under the project-status note on every
// PFI; a paid receipt doesn't need them.
const STANDARD_TERMS = [
  "Full payment of the total amount above is required before project delivery and handover.",
  "This quotation is valid for 14 days from the date of issue; prices may be revised after this period.",
  "Any discount applied above is exclusive to this quotation and does not carry over to future orders.",
  "Payment may be made by bank transfer to the details below, or by scanning the QR code for a direct payment link.",
  "Please retain this document as proof of quotation for your records.",
];

// Shared footer band — identical across every WSE document (PFI, receipt,
// letterhead): the exact reference footer graphic (wave, circuit pattern,
// "INNOVATION AUTOMATES GROWTH", "Powered by WSE" badge — all untouched,
// pixel-exact), with only its contact-info area replaced by real, live
// WSE contact details (the source image's own text there was a generic
// mockup placeholder). No registration number and no QR appear here —
// per instruction, the registration number is not shown on any
// customer-facing document, and the QR lives in the Payment Terms
// section near the bottom instead, not duplicated in the footer.
function renderFooterBand({ footerImageBase64, footerImageFormat = "png", docWidth = 760 }) {
  if (!footerImageBase64) {
    return `<tr><td style="line-height:0;">${FOOTER_WAVE_SVG}</td></tr>`;
  }
  return `
    <tr><td style="padding-top:14px;">
      <div style="position:relative;line-height:0;">
        <img src="data:image/${footerImageFormat};base64,${footerImageBase64}" alt="${COMPANY.name}" width="${docWidth}" style="display:block;width:100%;max-width:${docWidth}px;height:auto;">
        <div style="position:absolute;left:30%;top:58%;width:47%;height:40%;display:flex;flex-direction:column;justify-content:center;">
          <div style="font-size:12px;line-height:1.95;color:#ffffff;font-family:Arial,Helvetica,sans-serif;">
            &#127760;&nbsp; ${COMPANY.site}<br>
            &#9993;&nbsp; ${COMPANY.email}<br>
            &#9742;&nbsp; ${COMPANY.phone}<br>
            &#128205;&nbsp; ${COMPANY.address}
          </div>
        </div>
      </div>
    </td></tr>`;
}

/**
 * @param {object} opts
 * @param {'proforma'|'invoice'} opts.docType
 * @param {string} opts.docNumber
 * @param {string} opts.date
 * @param {'draft'|'sent'|'pending'|'paid'} [opts.status] ignored for proforma (always pending/blank payment panel)
 * @param {string} opts.clientName
 * @param {string} [opts.clientBusiness]
 * @param {string} [opts.clientEmail]
 * @param {string} [opts.clientPhone]
 * @param {string} [opts.clientAddress]
 * @param {Array<{description:string, qty?:number, unitPrice:number}>} opts.items
 * @param {string} [opts.currency] default 'NGN'
 * @param {number} [opts.vatRate] percent, default 0
 * @param {number} [opts.deliveryCharge]
 * @param {number} [opts.discount]
 * @param {string} [opts.discountReason]
 * @param {string} [opts.paymentMethod] invoice only
 * @param {string} [opts.transactionId] invoice only
 * @param {string} [opts.processedBy] invoice only
 * @param {string} [opts.note]
 * @param {string} [opts.qrData]
 * @param {string} [opts.headerImageBase64]
 * @param {string} [opts.headerImageFormat] default 'webp'
 * @returns {string}
 */
function renderDocumentHtml(opts) {
  const {
    docType, docNumber, date,
    clientBusiness, clientEmail, clientPhone, clientAddress,
    items, currency = "NGN", vatRate = 0, deliveryCharge = 0,
    discount = 0, discountReason, paymentMethod, transactionId, processedBy,
    note, qrData, qrImageSrc, headerImageBase64, headerImageFormat = "webp",
    footerWaveImageBase64, footerWaveImageFormat = "png",
  } = opts;

  const isReceipt = docType === "invoice";
  const symbol = CURRENCY_SYMBOLS[currency] || currency + " ";
  const money = (n) => `${symbol}${formatNumber(n)}`;

  const title = isReceipt ? "RECEIPT" : "PFI";
  const subtitle = isReceipt ? "PAYMENT CONFIRMATION INVOICE" : "PRO FORMA INVOICE";

  const lineItems = items.map(i => ({
    description: i.description,
    qty: i.qty == null ? 1 : i.qty,
    unitPrice: Number(i.unitPrice) || 0,
  }));
  const subtotal = lineItems.reduce((s, i) => s + i.qty * i.unitPrice, 0);
  const vatAmount = subtotal * (Number(vatRate) || 0) / 100;
  const total = subtotal + vatAmount + (Number(deliveryCharge) || 0) - (Number(discount) || 0);

  const headerSrc = headerImageBase64
    ? `data:image/${headerImageFormat};base64,${headerImageBase64}`
    : null;

  const itemRows = lineItems.map((i, idx) => `
    <tr>
      <td style="padding:14px 10px;border-bottom:1px solid ${BORDER};color:${MUTED};font-size:13px;">${idx + 1}</td>
      <td style="padding:14px 10px;border-bottom:1px solid ${BORDER};color:${INK};font-size:14px;">${escapeHtml(i.description)}</td>
      <td style="padding:14px 10px;border-bottom:1px solid ${BORDER};color:${INK};font-size:14px;text-align:center;">${i.qty}</td>
      <td style="padding:14px 10px;border-bottom:1px solid ${BORDER};color:${INK};font-size:14px;text-align:right;white-space:nowrap;">${formatNumber(i.unitPrice)}</td>
      <td style="padding:14px 10px;border-bottom:1px solid ${BORDER};color:${INK};font-size:14px;font-weight:700;text-align:right;white-space:nowrap;">${formatNumber(i.qty * i.unitPrice)}</td>
    </tr>`).join("");

  const summaryLine = (label, value, opts2 = {}) => `
    <tr>
      <td style="padding:7px 0;color:${INK};font-size:13px;font-weight:600;">${label}</td>
      <td style="padding:7px 0;color:${INK};font-size:13px;text-align:right;">${value}</td>
    </tr>`;

  const discountRow = discount > 0 ? summaryLine(escapeHtml(discountReason || "Discount"), money(discount)) : "";
  const deliveryRow = deliveryCharge > 0 ? summaryLine("Delivery Charges", money(deliveryCharge)) : "";
  const vatRow = vatRate > 0 ? summaryLine(`VAT (${vatRate}%)`, money(vatAmount)) : "";

  // Prefer a pre-fetched, embedded QR (qrImageSrc — a data: URI the caller
  // fetched server-side, where real network access is guaranteed) over a
  // live external URL, so the QR never depends on the viewer's client
  // being able to reach api.qrserver.com at view time.
  const qrUrl = qrImageSrc || qrImageUrl(qrData);

  // Doc-info panel: PFI shows a neutral pending state; RECEIPT shows the green Paid pill.
  // A PFI must never claim money has been received.
  const statusRow = isReceipt
    ? `<tr><td style="padding:3px 0;color:${MUTED};font-size:12px;">Payment Status</td><td style="padding:3px 0;text-align:right;">
        <span style="display:inline-block;background:${SUCCESS};color:#fff;font-size:12px;font-weight:700;padding:4px 14px;border-radius:999px;">&#10003; Paid</span>
      </td></tr>`
    : `<tr><td style="padding:3px 0;color:${MUTED};font-size:12px;">Status</td><td style="padding:3px 0;text-align:right;">
        <span style="display:inline-block;background:#FDE9C8;color:${PENDING};font-size:12px;font-weight:700;padding:4px 14px;border-radius:999px;">Awaiting Payment</span>
      </td></tr>`;

  // Business-only identity: a B2B document names the business, not a
  // personal contact — no personal name is shown here, by request.
  const customerDetailsCard = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PANEL_BLUE};border-radius:14px;">
      <tr><td style="padding:20px 22px;">
        <div style="font-size:14px;font-weight:700;color:${NAVY};margin-bottom:14px;">&#127970;&nbsp; Customer Details</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0;color:${INK};font-size:13px;width:80px;font-weight:700;vertical-align:top;">Business:</td><td style="padding:4px 0;color:${INK};font-size:13px;font-weight:700;">${escapeHtml(clientBusiness)}</td></tr>
          ${clientAddress ? `<tr><td style="padding:4px 0;color:${INK};font-size:13px;font-weight:700;vertical-align:top;">Address:</td><td style="padding:4px 0;color:${INK};font-size:13px;">${escapeHtml(clientAddress)}</td></tr>` : ""}
          ${clientPhone ? `<tr><td style="padding:4px 0;color:${INK};font-size:13px;font-weight:700;">Phone:</td><td style="padding:4px 0;color:${INK};font-size:13px;">${escapeHtml(clientPhone)}</td></tr>` : ""}
          ${clientEmail ? `<tr><td style="padding:4px 0;color:${INK};font-size:13px;font-weight:700;">Email:</td><td style="padding:4px 0;color:${INK};font-size:13px;">${escapeHtml(clientEmail)}</td></tr>` : ""}
        </table>
      </td></tr>
    </table>`;

  const docTitleCard = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td width="34" valign="top">
          <div style="width:34px;height:34px;border-radius:8px;background:${NAVY};text-align:center;line-height:34px;font-size:16px;">&#128196;</div>
        </td>
        <td style="padding-left:10px;">
          <div style="font-size:24px;font-weight:800;color:${NAVY};letter-spacing:0.5px;line-height:1.1;">${title}</div>
          <div style="font-size:10.5px;font-weight:700;color:${MUTED};letter-spacing:1.5px;margin-top:2px;">${subtitle}</div>
        </td>
      </tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PANEL_GOLD};border-radius:12px;margin-top:14px;">
      <tr><td style="padding:14px 18px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:3px 0;color:${MUTED};font-size:12px;">${isReceipt ? "Receipt No." : "Document No."}</td><td style="padding:3px 0;color:${INK};font-size:13px;font-weight:700;text-align:right;">${escapeHtml(docNumber)}</td></tr>
          <tr><td style="padding:3px 0;color:${MUTED};font-size:12px;">Date</td><td style="padding:3px 0;color:${INK};font-size:13px;text-align:right;">${escapeHtml(date)}</td></tr>
          ${statusRow}
        </table>
      </td></tr>
    </table>`;

  // Left panel under the item table: receipts get the green confirmation card;
  // a PFI gets nothing here at all — intentionally blank until it is paid.
  const paymentStatusCard = isReceipt
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PANEL_GREEN};border-radius:14px;height:100%;">
        <tr><td style="padding:22px;vertical-align:middle;">
          <table role="presentation" cellpadding="0" cellspacing="0"><tr>
            <td style="width:46px;">
              <div style="width:40px;height:40px;border-radius:50%;background:${SUCCESS};color:#fff;text-align:center;line-height:40px;font-size:20px;">&#10003;</div>
            </td>
            <td style="padding-left:14px;">
              <div style="font-size:16px;font-weight:800;color:${INK};">Payment Successful!</div>
              <div style="font-size:12.5px;color:${MUTED};margin-top:3px;">Thank you for choosing ${COMPANY.name}.</div>
            </td>
          </tr></table>
        </td></tr>
      </table>`
    : "";

  const summaryCard = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PANEL_GREY};border-radius:14px;overflow:hidden;">
      <tr><td style="padding:18px 22px 4px 22px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${summaryLine("Subtotal:", money(subtotal))}
          ${vatRow}
          ${deliveryRow}
          ${discountRow}
        </table>
      </td></tr>
      <tr><td style="background:${NAVY};border-radius:0 0 14px 14px;padding:16px 22px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="color:#fff;font-size:14px;font-weight:700;">Total Amount:</td>
            <td style="color:${GOLD};font-size:16px;font-weight:800;text-align:right;">${money(total)}</td>
          </tr>
        </table>
      </td></tr>
    </table>`;

  const transactionCard = (isReceipt && (paymentMethod || transactionId || processedBy)) ? `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid ${BORDER};border-radius:14px;height:100%;">
      <tr><td style="padding:18px 20px;">
        <div style="font-size:13px;font-weight:700;color:${NAVY};margin-bottom:10px;">&#128202;&nbsp; Transaction Details</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${paymentMethod ? `<tr><td style="padding:3px 0;color:${MUTED};font-size:11px;">Payment Method:</td></tr><tr><td style="padding:0 0 8px 0;color:${INK};font-size:13px;font-weight:600;">${escapeHtml(paymentMethod)}</td></tr>` : ""}
          ${transactionId ? `<tr><td style="padding:3px 0;color:${MUTED};font-size:11px;">Transaction ID:</td></tr><tr><td style="padding:0 0 8px 0;color:${INK};font-size:13px;font-weight:600;">${escapeHtml(transactionId)}</td></tr>` : ""}
          ${processedBy ? `<tr><td style="padding:3px 0;color:${MUTED};font-size:11px;">Processed By:</td></tr><tr><td style="padding:0;color:${INK};font-size:13px;font-weight:600;">${escapeHtml(processedBy)}</td></tr>` : ""}
        </table>
      </td></tr>
    </table>` : "";

  const bottomRowCards = [transactionCard].filter(Boolean);

  // Payment Terms & Additional Information — sits just above the footer,
  // the traditional place for this on a receipt (not in the middle of
  // the document). Carries the note/payment terms text plus the QR,
  // which doubles as a pay-by-transfer code once the company's account
  // details are wired in — never a plain "verify" gimmick.
  // Bank details are spelled out too, not just the QR — not every customer
  // can scan one, and this is how a quote traditionally carries payment
  // instructions. Only relevant before money has moved, so it's left off
  // a receipt (already paid).
  const bankDetailsBlock = !isReceipt ? `
    <div style="margin-top:12px;padding-top:12px;border-top:1px solid ${BORDER};font-size:12.5px;color:${INK};line-height:1.7;">
      <span style="font-weight:700;color:${NAVY};">Bank Transfer Details:</span><br>
      ${BANK.accountName} &middot; ${BANK.bankName} &middot; Acct No: ${BANK.accountNumber}
    </div>` : "";

  // The project-status note (one line, per-document) is kept separate from
  // the standard terms & conditions (fixed company policy, several lines) —
  // the user's own feedback was that only the note existed and it was being
  // mistaken for "terms", which it never was.
  const termsListBlock = !isReceipt ? `
    <ol style="margin:${note ? "8px" : "0"} 0 0 18px;padding:0;color:${MUTED};font-size:12.5px;line-height:1.75;">
      ${STANDARD_TERMS.map(t => `<li>${escapeHtml(t)}</li>`).join("")}
    </ol>` : "";

  const paymentTermsSection = (note || qrUrl || !isReceipt) ? `
    <tr><td style="padding:24px 36px 0 36px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PANEL_GREY};border-radius:14px;">
        <tr><td style="padding:20px 22px;">
          <div style="font-size:12.5px;font-weight:700;color:${NAVY};letter-spacing:0.5px;margin-bottom:10px;">PAYMENT TERMS &amp; ADDITIONAL INFORMATION</div>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td valign="middle" style="color:${INK};font-size:13px;line-height:1.6;">
                ${note ? escapeHtml(note) : ""}
                ${termsListBlock}
                ${bankDetailsBlock}
              </td>
              ${qrUrl ? `<td width="90" valign="top" style="text-align:center;padding-left:16px;padding-top:4px;">
                <img src="${qrUrl}" width="80" height="80" alt="Payment QR code" style="display:block;margin:0 auto 6px auto;border-radius:6px;">
                <div style="font-size:9.5px;color:${MUTED};">Scan to Pay</div>
              </td>` : ""}
            </tr>
          </table>
        </td></tr>
      </table>
    </td></tr>` : "";

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} ${escapeHtml(docNumber)} — ${COMPANY.name}</title>
<style>
  @media print {
    @page { size: A4; margin: 0; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:#ffffff;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
    <tr><td align="center">
      <table role="presentation" width="760" cellpadding="0" cellspacing="0" style="background:#ffffff;">

        <tr><td style="line-height:0;">
          ${headerSrc
            ? `<img src="${headerSrc}" alt="${COMPANY.name} — ${COMPANY.tagline}" width="760" style="display:block;width:100%;max-width:760px;height:auto;">`
            : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${NAVY};"><tr><td style="padding:28px 32px;"><span style="color:${GOLD};font-size:30px;font-family:Georgia,serif;letter-spacing:2px;">WSE LAB CONSULT</span></td></tr></table>`}
        </td></tr>

        <tr><td style="padding:30px 36px 0 36px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td width="48%" valign="top">${customerDetailsCard}</td>
              <td width="4%"></td>
              <td width="48%" valign="top">${docTitleCard}</td>
            </tr>
          </table>
        </td></tr>

        <tr><td style="padding:24px 36px 0 36px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
            <tr style="background:${NAVY};">
              <td style="padding:12px 10px;color:#fff;font-size:12px;font-weight:700;">#</td>
              <td style="padding:12px 10px;color:#fff;font-size:12px;font-weight:700;">Description</td>
              <td style="padding:12px 10px;color:#fff;font-size:12px;font-weight:700;text-align:center;">Qty</td>
              <td style="padding:12px 10px;color:#fff;font-size:12px;font-weight:700;text-align:right;">Unit Price (${symbol.trim()})</td>
              <td style="padding:12px 10px;color:#fff;font-size:12px;font-weight:700;text-align:right;">Amount (${symbol.trim()})</td>
            </tr>
            ${itemRows}
          </table>
        </td></tr>

        <tr><td style="padding:24px 36px 0 36px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td width="48%" valign="top">${paymentStatusCard}</td>
              <td width="4%"></td>
              <td width="48%" valign="top">${summaryCard}</td>
            </tr>
          </table>
        </td></tr>

        ${bottomRowCards.length ? `
        <tr><td style="padding:24px 36px 0 36px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              ${bottomRowCards.map((c, i) => `<td width="${Math.floor(100 / bottomRowCards.length)}%" valign="top" style="${i > 0 ? "padding-left:16px;" : ""}">${c}</td>`).join("")}
            </tr>
          </table>
        </td></tr>` : ""}

        ${paymentTermsSection}

        ${renderFooterBand({ footerImageBase64: footerWaveImageBase64, footerImageFormat: footerWaveImageFormat })}

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/**
 * Blank or filled company letterhead — same header/footer graphics as
 * every PFI and receipt, for general correspondence (cover letters,
 * official notices, reference letters, etc.).
 *
 * @param {object} [opts]
 * @param {string} [opts.date] shown under the header; omit for a blank template
 * @param {string} [opts.recipient] e.g. "The Manager, Example Bank"
 * @param {string} [opts.subject]
 * @param {string} [opts.bodyHtml] pre-formatted HTML paragraphs for the letter body
 * @param {string} [opts.signOffName]
 * @param {string} [opts.signOffRole]
 * @param {string} [opts.headerImageBase64]
 * @param {string} [opts.headerImageFormat] default 'webp'
 * @param {string} [opts.footerWaveImageBase64]
 * @param {string} [opts.footerWaveImageFormat] default 'png'
 * @returns {string}
 */
function renderLetterheadHtml(opts = {}) {
  const {
    date, recipient, subject, bodyHtml, signOffName, signOffRole,
    headerImageBase64, headerImageFormat = "webp",
    footerWaveImageBase64, footerWaveImageFormat = "png",
  } = opts;

  const headerSrc = headerImageBase64 ? `data:image/${headerImageFormat};base64,${headerImageBase64}` : null;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${COMPANY.name} — Letterhead</title>
<style>
  @media print {
    @page { size: A4; margin: 0; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:#ffffff;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
    <tr><td align="center">
      <table role="presentation" width="760" cellpadding="0" cellspacing="0" style="background:#ffffff;">

        <tr><td style="line-height:0;">
          ${headerSrc
            ? `<img src="${headerSrc}" alt="${COMPANY.name} — ${COMPANY.tagline}" width="760" style="display:block;width:100%;max-width:760px;height:auto;">`
            : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${NAVY};"><tr><td style="padding:28px 32px;"><span style="color:${GOLD};font-size:30px;font-family:Georgia,serif;letter-spacing:2px;">WSE LAB CONSULT</span></td></tr></table>`}
        </td></tr>

        <tr><td style="padding:40px 48px 0 48px;min-height:560px;">
          ${date ? `<div style="color:${MUTED};font-size:13px;margin-bottom:28px;">${escapeHtml(date)}</div>` : ""}
          ${recipient ? `<div style="color:${INK};font-size:13px;line-height:1.6;margin-bottom:22px;white-space:pre-line;">${escapeHtml(recipient)}</div>` : ""}
          ${subject ? `<div style="color:${NAVY};font-size:14px;font-weight:700;margin-bottom:22px;">RE: ${escapeHtml(subject).toUpperCase()}</div>` : ""}
          <div style="color:${INK};font-size:13.5px;line-height:1.85;">
            ${bodyHtml || `<p style="color:${MUTED};font-style:italic;">(Letter body goes here.)</p>`}
          </div>
          ${signOffName ? `
          <div style="margin-top:40px;color:${INK};font-size:13.5px;line-height:1.6;">
            <div>Sincerely,</div>
            <div style="height:36px;"></div>
            <div style="font-weight:700;">${escapeHtml(signOffName)}</div>
            ${signOffRole ? `<div style="color:${MUTED};font-size:12.5px;">${escapeHtml(signOffRole)}</div>` : ""}
          </div>` : ""}
        </td></tr>

        <tr><td style="padding:40px 48px 0 48px;"></td></tr>

        ${renderFooterBand({ footerImageBase64: footerWaveImageBase64, footerImageFormat: footerWaveImageFormat })}

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

module.exports = { renderDocumentHtml, renderLetterheadHtml, formatNumber, COMPANY, BANK, qrImageUrl, bankPaymentQrData };
