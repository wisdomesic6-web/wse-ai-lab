/* ═══════════════════════════════════════════════════════════
   WSE Lab Consult OS — Agents data API
   (agent registry, activity logs, monthly expenses)

   Backed by Supabase (service-role, server-side, behind Basic Auth).
     GET → { agents, logs, expenses }

   Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
   ═══════════════════════════════════════════════════════════ */

// n8n is hosted on Railway (migrated off Wisdom's local Docker 2026-12-12) at
// this custom domain — webhook paths must be absolute, since a relative path
// would resolve against the OS's own domain instead of n8n's.
const N8N_PUBLIC_URL = "https://n8n.wseailab.com";

const AGENTS = [
  { name: "WIZZY Lite (GM)", workflowId: "C4MOYQN92oy3JTD1", webhookPath: null, schedule: "Weekly Mon 7AM + on demand", role: "General Manager" },
  { name: "Sales Agent", workflowId: "QJKetqmxuE3zvTqo", webhookPath: N8N_PUBLIC_URL + "/webhook/run-sales", schedule: "Tuesdays 8AM" },
  { name: "Onboarding Agent", workflowId: "6tePdj2WaGdp6Zct", webhookPath: N8N_PUBLIC_URL + "/webhook/onboarding", schedule: "On demand" },
  { name: "Finance — Expense Logger", workflowId: "yNo8rqD9GfIyO2ti", webhookPath: N8N_PUBLIC_URL + "/webhook/expense", schedule: "On demand" },
  { name: "Finance — Monthly P&L", workflowId: "616qAZ5LxDiRoCUT", webhookPath: N8N_PUBLIC_URL + "/webhook/monthly-pnl", schedule: "End of month" },
  { name: "Finance — Monthly Invoices", workflowId: "XBPv2NSMl8Ng5xGo", webhookPath: N8N_PUBLIC_URL + "/webhook/monthly-invoices", schedule: "1st of month 9AM" },
  { name: "Finance — Payment Webhook", workflowId: "EPJgFuuVLqfl2cFf", webhookPath: N8N_PUBLIC_URL + "/webhook/paystack-webhook", schedule: "On payment" },
  { name: "Finance — Email Receipt Reader", workflowId: "QCNMdbdAtEBzzwEK", webhookPath: N8N_PUBLIC_URL + "/webhook/receipt-reader", schedule: "Daily 8AM" },
  { name: "Operations Agent", workflowId: "bmLyIxoUzrBeYwkR", webhookPath: N8N_PUBLIC_URL + "/webhook/briefing", schedule: "Mon 7AM / Daily midnight" },
  { name: "PostPilot (Content Engine)", workflowId: "Sfjcc9ybRZxTmD1n", webhookPath: null, schedule: "Daily" },
  { name: "Product Sync Agent", workflowId: "NyDEKPIxWhREfktA", webhookPath: N8N_PUBLIC_URL + "/webhook/product-sync", schedule: "Every 6 hours" },
  { name: "Telegram Bot", workflowId: "saVFVEueOwPYPz4M", webhookPath: null, schedule: "Every 30s (polling)" },
];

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
    if (event.httpMethod !== "GET") return json(405, { error: "Method not allowed." });

    const now = new Date();
    const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;

    const [logs, expenses] = await Promise.all([
      rest("agent_logs?select=*&order=run_at.desc&limit=30"),
      rest(`agent_expenses?select=*&expense_date=gte.${monthStart}&order=expense_date.desc`),
    ]);

    return json(200, { agents: AGENTS, logs, expenses });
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
