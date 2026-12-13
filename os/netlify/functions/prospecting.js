/* ═══════════════════════════════════════════════════════════
   WSE Lab Consult OS — Prospecting (scraped leads) approval API

   Backs the Leads page: the Sales Agent (n8n) scrapes businesses,
   scores them, drafts a cold outreach email, and saves each Hot/Warm
   one here with status "pending". This API lets a human review, edit,
   approve or reject the draft before anything is sent to a real person.

     GET    → { leads: [...] }                      (default: status=pending)
     GET    ?status=all                              → every lead, any status
     PATCH  → body { id, action: 'approve'|'reject', email?, subject?, body? }
              approve: requires a destination email (from the row or the
              override), stores any edits, flips status to "approved", then
              calls the n8n send-webhook so Sales Agent actually emails it.
              reject: flips status to "rejected". No send.

   The drafted email is stored as one Supabase text column (outreach_email)
   using the convention "Subject: <subject>\n\n<body>" — there is no
   separate subject column, so this file is the only parser/encoder for it.

   Env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, N8N_SEND_LEAD_WEBHOOK_URL
   ═══════════════════════════════════════════════════════════ */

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
  if (!url || !key) {
    return json(500, { error: "Supabase env vars not configured." });
  }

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

    if (method === "GET") {
      const filter = qs.status === "all" ? "" : "&status=eq.pending";
      const rows = await rest(`agent_leads?select=*&order=created_at.desc${filter}`);
      return json(200, { leads: rows.map(leadToClient) });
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

function json(statusCode, body) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    body: JSON.stringify(body),
  };
}
