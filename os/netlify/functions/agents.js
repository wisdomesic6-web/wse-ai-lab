/* ═══════════════════════════════════════════════════════════
   WSE Lab Consult OS — Agents data API
   (agent registry, activity logs, monthly expenses, and the Sales
   Agent's scraped-lead approval queue)

   Backed by Supabase (service-role, server-side, behind Basic Auth).
     GET   → { agents, logs, expenses }
     GET   ?leads=1 (or leads=all) → { leads: [...] }  (default: pending only)
     PATCH → body { id, action: 'approve'|'reject', email?, subject?, body? }
             Approves/rejects a scraped lead's drafted outreach email —
             see leads=1 above. Lives here (not its own function file)
             because Vercel's Hobby plan caps serverless functions at 12.

     GET  ?channel=whatsapp → Meta webhook verification handshake
     POST ?channel=whatsapp → Meta webhook: inbound customer message
     GET  ?whatsapp=list    → { messages: [...] } for the OS inbox UI
     Also folded in here for the same 12-function-cap reason. Register
     the webhook URL in Meta's app dashboard as this function's URL
     with ?channel=whatsapp appended.

   Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, N8N_SEND_LEAD_WEBHOOK_URL,
        WHATSAPP_VERIFY_TOKEN, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID,
        TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
   ═══════════════════════════════════════════════════════════ */

const { sendTelegramMessage } = require("../../lib/telegram.js");

// n8n is hosted on Railway (DNS cutover from Wisdom's local Docker completed
// 2026-12-13 — the custom domain now genuinely points at Railway) — webhook
// paths must be absolute, since a relative path would resolve against the
// OS's own domain instead of n8n's.
const N8N_PUBLIC_URL = "https://n8n.wseailab.com";

const AGENTS = [
  { name: "WIZZY Lite (GM)", workflowId: "OG5ZojcLsXRXDcsO", webhookPath: null, schedule: "Weekly Mon 7AM + on demand", role: "General Manager" },
  { name: "Sales Agent", workflowId: "KzWIcxHYiRE7CnFW", webhookPath: N8N_PUBLIC_URL + "/webhook/run-sales", schedule: "Tuesdays 8AM" },
  { name: "Onboarding Agent", workflowId: "g173fiaws6yHW8G9", webhookPath: N8N_PUBLIC_URL + "/webhook/onboarding", schedule: "On demand" },
  { name: "Finance — Expense Logger", workflowId: "vruoWNTAPckrFs2p", webhookPath: N8N_PUBLIC_URL + "/webhook/expense", schedule: "On demand" },
  { name: "Finance — Monthly P&L", workflowId: "enwGx5Je9e82BVRF", webhookPath: N8N_PUBLIC_URL + "/webhook/monthly-pnl", schedule: "End of month" },
  { name: "Finance — Monthly Invoices", workflowId: "BsGpdKRGk5HV6Q5t", webhookPath: N8N_PUBLIC_URL + "/webhook/monthly-invoices", schedule: "1st of month 9AM" },
  { name: "Finance — Payment Webhook", workflowId: "4ParFA0unb7otZRd", webhookPath: N8N_PUBLIC_URL + "/webhook/paystack-webhook", schedule: "On payment" },
  { name: "Finance — Email Receipt Reader", workflowId: "HfPUkhLsjRaiEhaL", webhookPath: N8N_PUBLIC_URL + "/webhook/receipt-reader", schedule: "Daily 8AM" },
  { name: "Operations Agent", workflowId: "OkHzPJn8kR5Irg5R", webhookPath: N8N_PUBLIC_URL + "/webhook/briefing", schedule: "Mon 7AM / Daily midnight" },
  { name: "PostPilot (Content Engine)", workflowId: "m1hXO11LlYSpQDas", webhookPath: null, schedule: "Daily" },
  { name: "Product Sync Agent", workflowId: "gWgXwtPhu2mkmt20", webhookPath: N8N_PUBLIC_URL + "/webhook/product-sync", schedule: "Every 6 hours" },
  { name: "Telegram Bot", workflowId: "ppNxAu4vuZmrXqlQ", webhookPath: null, schedule: "Every 30s (polling)" },
];

// ── Scraped-lead draft encoding ──
// agent_leads has no separate subject column, so the drafted email is
// stored as one text column using this convention.
const SUBJECT_PREFIX = "Subject: ";

function splitDraft(outreachEmail) {
  const text = outreachEmail || "";
  if (text.startsWith(SUBJECT_PREFIX)) {
    const nl = text.indexOf("\n\n");
    if (nl !== -1) {
      return { subject: text.slice(SUBJECT_PREFIX.length, nl), body: text.slice(nl + 2) };
    }
  }
  return { subject: "", body: text };
}

function joinDraft(subject, body) {
  return subject ? `${SUBJECT_PREFIX}${subject}\n\n${body || ""}` : body || "";
}

function leadToClient(r) {
  const { subject, body } = splitDraft(r.outreach_email);
  return {
    id: r.id,
    businessName: r.business_name,
    website: r.website,
    phone: r.phone,
    email: r.email,
    location: r.location,
    googleRating: r.google_rating,
    reviewCount: r.review_count,
    tier: r.score,
    subject,
    body,
    notes: r.notes,
    status: r.status,
    createdAt: r.created_at,
    followedUpAt: r.followed_up_at,
  };
}

exports.handler = async function (event) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return json(500, { error: "Supabase env vars not configured." });

  const base = { apikey: key, Authorization: `Bearer ${key}` };
  const rest = async (path, init = {}) => {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      ...init,
      headers: { ...base, "Content-Type": "application/json", Accept: "application/json", ...(init.headers || {}) },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Supabase ${path} → ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };

  try {
    const method = event.httpMethod;
    const qs = event.queryStringParameters || {};

    if (method === "GET" && qs.channel === "whatsapp") {
      const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN;
      if (qs["hub.mode"] === "subscribe" && verifyToken && qs["hub.verify_token"] === verifyToken) {
        return { statusCode: 200, headers: { "content-type": "text/plain" }, body: qs["hub.challenge"] || "" };
      }
      return json(403, { error: "Verification failed." });
    }

    if (method === "POST" && qs.channel === "whatsapp") {
      // Meta sends no auth header on delivery (only the GET handshake carries
      // hub.verify_token) — this path is exempt from the Basic Auth gate
      // (os/middleware.js), so the registered webhook URL itself must include
      // ?token=<WHATSAPP_VERIFY_TOKEN> as the shared secret.
      const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN;
      if (!verifyToken || qs.token !== verifyToken) {
        return json(401, { error: "Missing or invalid token." });
      }

      const payload = JSON.parse(event.body || "{}");
      const rows = extractWhatsAppMessages(payload);
      for (const row of rows) {
        await rest("whatsapp_messages", { method: "POST", body: JSON.stringify(row) });
        const preview = (row.body || `[${row.message_type}]`).slice(0, 200);
        await sendTelegramMessage(
          `💬 <b>WhatsApp — ${escapeHtml(row.contact_name || row.wa_id)}</b>\n${escapeHtml(preview)}`
        ).catch(() => {}); // Telegram failure shouldn't fail the webhook ack Meta expects
      }
      return json(200, { ok: true, received: rows.length });
    }

    if (method === "GET" && qs.whatsapp === "list") {
      const rows = await rest("whatsapp_messages?select=*&order=created_at.desc&limit=100");
      return json(200, { messages: rows });
    }

    if (method === "GET" && qs.leads) {
      const filter = qs.leads === "all" ? "" : "&status=eq.pending";
      const rows = await rest(`agent_leads?select=*&order=created_at.desc${filter}`);
      return json(200, { leads: rows.map(leadToClient) });
    }

    if (method === "GET") {
      const now = new Date();
      const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;

      const [logs, expenses] = await Promise.all([
        rest("agent_logs?select=*&order=run_at.desc&limit=30"),
        rest(`agent_expenses?select=*&expense_date=gte.${monthStart}&order=expense_date.desc`),
      ]);

      return json(200, { agents: AGENTS, logs, expenses });
    }

    if (method === "PATCH") {
      const body = JSON.parse(event.body || "{}");
      const { id, action } = body;
      if (!id || !["approve", "reject"].includes(action)) {
        return json(400, { error: "Need id and action ('approve'|'reject')." });
      }

      const [existing] = await rest(`agent_leads?id=eq.${encodeURIComponent(id)}&select=*`);
      if (!existing) return json(404, { error: "Lead not found." });

      if (action === "reject") {
        await rest(`agent_leads?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH", body: JSON.stringify({ status: "rejected" }),
        });
        return json(200, { ok: true, status: "rejected" });
      }

      // approve
      const email = (body.email || existing.email || "").trim();
      if (!email) {
        return json(400, { error: "This lead has no email address on file — add one before approving." });
      }
      const current = splitDraft(existing.outreach_email);
      const subject = body.subject != null ? body.subject : current.subject;
      const draftBody = body.body != null ? body.body : current.body;
      if (!draftBody.trim()) {
        return json(400, { error: "Draft email body is empty — write one before approving." });
      }

      await rest(`agent_leads?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ email, outreach_email: joinDraft(subject, draftBody), status: "approved" }),
      });

      const sendWebhook = process.env.N8N_SEND_LEAD_WEBHOOK_URL;
      if (!sendWebhook) {
        return json(200, { ok: true, status: "approved", warning: "N8N_SEND_LEAD_WEBHOOK_URL not configured — saved as approved, but nothing was triggered to send it." });
      }
      const triggerRes = await fetch(sendWebhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId: id }),
      });
      if (!triggerRes.ok) {
        return json(502, { error: `Approved, but the send trigger failed (${triggerRes.status}). It will stay in "approved" status — retry or check the n8n workflow.` });
      }
      return json(200, { ok: true, status: "approved" });
    }

    return json(405, { error: "Method not allowed." });
  } catch (err) {
    return json(502, { error: String(err.message || err) });
  }
};

// WhatsApp Cloud API webhook payload → flat rows ready for whatsapp_messages.
// Shape: entry[].changes[].value.{ contacts[], messages[] }
function extractWhatsAppMessages(payload) {
  const rows = [];
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const contactsByWaId = {};
      for (const c of value.contacts || []) contactsByWaId[c.wa_id] = c.profile && c.profile.name;

      for (const m of value.messages || []) {
        const text = m.text && m.text.body;
        rows.push({
          wa_id: m.from,
          contact_name: contactsByWaId[m.from] || null,
          direction: "in",
          message_type: m.type || "text",
          body: text || null,
          status: "new",
          raw: m,
        });
      }
    }
  }
  return rows;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    body: JSON.stringify(body),
  };
}
