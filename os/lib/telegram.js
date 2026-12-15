/* ═══════════════════════════════════════════════════════════
   Shared Telegram sender for the OS backend.

   Separate from n8n's own Telegram notifications (same bot, two
   independent callers) — lets OS API routes (e.g. the WhatsApp
   webhook) alert Wisdom directly without round-tripping through n8n.

   Env: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
   ═══════════════════════════════════════════════════════════ */

async function sendTelegramMessage(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { ok: false, skipped: "not_configured" };

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML" }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Telegram sendMessage → ${res.status} ${JSON.stringify(data)}`);
  return data;
}

module.exports = { sendTelegramMessage };
