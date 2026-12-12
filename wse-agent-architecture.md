# WSE Lab Consult — Agent Workforce Architecture (v2: Department Org)

Supersedes the original fixed-pipeline design below (kept at the bottom for
reference). Agreed direction (2026-10-20, confirmed 2026-12-12): agents stop
being one-off automations and become a real department org — Wizzy Lite as
GM, each department agent owning its job description like a real employee,
reporting up through Wizzy Lite, with a new Administrative agent for company
email. Hosting moves off Wisdom's personal PC onto Railway so agents run
whether or not he's at his machine.

**Naming correction (2026-12-12):** "WIZZY" is two separate things. **WIZZY
Lite** (n8n workflow `HskS7x5FpGf0Nw2k`) is the company OS's GM — the agent
described in this document. **"WIZZY — Enhanced Capabilities v3"** (workflow
`v6joXhejH4wpp4NP`) is a *different, unrelated* personal/virtual-assistant
project (meetings, content creation, cross-platform messaging — a "Zara"-
style assistant), not part of the company org. `os/netlify/functions/agents.js`
previously pointed the GM entry at the wrong workflow ID; fixed to
`HskS7x5FpGf0Nw2k`. Don't activate Enhanced Capabilities v3 as part of this
build.

History: Enhanced Capabilities v3 was originally meant to be the GM, but
configuring it hit a serious blocker, so it was suspended and WIZZY Lite was
built as its replacement in the GM role.

## Org chart

```
                         ┌───────────────┐
                         │ WIZZY Lite(GM)│
                         │ routes tasks, │
                         │ compiles      │
                         │ reports,      │
                         │ escalates     │
                         └───────┬───────┘
         ┌───────────┬──────────┼──────────┬───────────┐
         │           │          │          │           │
    ┌────┴────┐ ┌────┴────┐┌────┴────┐┌────┴────┐┌─────┴─────┐
    │  SALES  │ │MARKETING││ FINANCE ││OPERATIONS││ADMINISTRA-│
    │  AGENT  │ │  AGENT  ││  AGENT  ││/ENG AGENT││TIVE AGENT │
    └─────────┘ └─────────┘└─────────┘└─────────┘└───────────┘
```

Each department agent is a Claude-powered n8n workflow with its own system
prompt defining role + authority, scoped tool/data access, a task queue it
pulls from (`agent_tasks` table) in addition to its fixed schedule, and a
standard report-back format to Wizzy. Approval gates stay on anything
consequential (money, client-facing messages, irreversible actions) —
mirrors the Marketing Agent's existing `/approve` pattern.

---

## WIZZY — General Manager

**Job description:** Routes incoming work to the right department, collects
each agent's run output, compiles a daily digest, escalates anything flagged
`needs_human` straight to Wisdom via Telegram, never acts on money or
client-facing sends herself — those stay with Finance/Sales/Marketing's own
approval gates.

- **Trigger:** Weekly Mon 7AM (digest) + on-demand (Telegram command, new
  `agent_tasks` row with no owner assigned)
- **Reads:** `agent_logs`, `agent_tasks`, `agent_expenses`, `product_subscribers`
- **Writes:** `agent_logs` (her own run), assigns `agent_tasks.assigned_agent`
- **Reports:** Telegram daily/weekly digest, same format as today's Monday
  briefing but rolled up across all departments, not just Operations

---

## SALES AGENT

**Job description:** Finds and scores leads, drafts outreach, hands hot
leads to Wizzy for the weekly digest. Unchanged from the existing design —
already scoped and partly built.

- **Trigger:** Tuesdays 8AM + on-demand via `agent_tasks`
- **Reads/writes:** `agent_leads`
- **Escalates:** nothing auto-sent — outreach drafts wait in Supabase for
  Wisdom's review until a send-approval flow exists

---

## MARKETING AGENT

**Job description:** Daily content across LinkedIn/Instagram/X, drawn from
real product updates and news — never fabricated stats or testimonials
(standing rule). Posts only after `/approve` in Telegram.

- **Trigger:** Daily 7AM + on-demand
- **Reads:** `agent_posts`, product changelogs (manual input until a real
  changelog source exists)
- **Writes:** `agent_posts`
- **Escalates:** nothing — approval gate is mandatory, not optional, for
  every post

---

## FINANCE AGENT

**Job description:** The one with the most existing scaffolding (4 of the
12 n8n workflows). Owns invoicing, payment confirmation, monthly P&L,
and — the gap flagged this session — actual expense capture, not just
income. Real job: every Paystack/Flutterwave charge, every hosting bill,
every recurring SaaS cost becomes a row in `expenses`/`agent_expenses`
without Wisdom typing it in by hand.

- **Sub-flows:** Expense Logger (on demand / email-receipt triggered),
  Monthly P&L (end of month), Monthly Invoices (1st 9AM), Payment Webhook
  (on payment), Email Receipt Reader (daily 8AM — the piece that should be
  closing the expense-capture gap; confirm it's actually parsing receipts
  into `agent_expenses`, not just reading them)
- **Reads/writes:** `invoices`, `expenses`, `agent_expenses`,
  `product_subscribers` (paid flag)
- **Escalates:** any expense over a threshold (e.g. ₦50,000) to Wizzy for
  confirmation before logging as final

---

## OPERATIONS / ENGINEERING AGENT

**Job description:** Daily/weekly company health check — overdue tasks,
unpaid invoices, stale leads, low stock, upcoming bookings. The
"Engineering/CTO" half from the original agreed direction (repo health,
deploy status, possibly literal Claude Code runs for small fixes) is new
scope, not yet built — starts as a monitoring-only role until a safe
execution path exists for it to actually act on repos.

- **Trigger:** Mon 7AM (briefing) + daily midnight (critical-only check)
- **Reads:** `tasks`, `invoices`, `agent_leads`, `inventory`, product deploy
  status (Render/Vercel — would need those MCP credentials scoped to n8n,
  which they currently aren't)
- **Escalates:** critical-only at midnight; full briefing Mondays

---

## ADMINISTRATIVE AGENT — new, per Wisdom's 2026-12-12 request

**Job description:** Real front-desk/admin employee. Reads the company's
incoming email, triages it, drafts or sends routine replies, and flags
anything needing a human.

- **Trigger:** Polling (e.g. every 10 min) or Gmail push, via n8n's own
  Gmail/IMAP node with its own OAuth credential — **separate from** the
  Gmail MCP connector already available in Claude Code sessions, which is
  on-demand/session-scoped and can't run unattended 24/7. n8n needs its own
  standing Google OAuth client for this.
- **Classifies each incoming email:** routine inquiry / invoice or receipt
  (→ hands to Finance Agent) / client support (→ Wizzy) / spam / urgent
  (→ Telegram immediately)
- **Acts:**
  - Routine ("what are your business hours", "do you have a brochure") →
    drafts + sends an acknowledgment automatically
  - Anything client-facing beyond a routine ack → drafts only, waits in a
    review queue (new `agent_email_drafts` table), never auto-sent
  - Forwards receipts/invoices found in email to the Finance Agent's
    expense pipeline
- **Reads/writes:** new `agent_email_drafts`, `agent_logs`
- **Escalates:** anything it can't confidently classify, and every
  non-routine outbound draft, to a human approval step

---

## Data schema additions needed (beyond what already exists)

```sql
-- Task queue shared across department agents — lets Wizzy assign work
-- outside the fixed schedules, and lets any agent pick up ad-hoc requests.
CREATE TABLE IF NOT EXISTS agent_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  assigned_agent text,           -- 'sales' | 'marketing' | 'finance' | 'ops' | 'admin' | null (unassigned, Wizzy routes)
  status text DEFAULT 'pending', -- pending/in_progress/done/needs_human
  payload jsonb,
  result jsonb,
  created_at timestamptz DEFAULT now(),
  completed_at timestamptz
);

-- Administrative Agent's email drafts awaiting human approval
CREATE TABLE IF NOT EXISTS agent_email_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id text,
  to_email text,
  subject text,
  body text,
  classification text,  -- routine/client_support/invoice/urgent/spam
  status text DEFAULT 'pending_review', -- pending_review/approved/sent/rejected
  created_at timestamptz DEFAULT now()
);
```

`agent_logs` and `agent_expenses` already exist (see
`os/db-migrations/`) — every department agent, including the new
Administrative one, writes to `agent_logs` on every run so the OS Agents
page reflects real activity instead of the static registry it shows today.

---

## Hosting migration — n8n off local Docker onto Railway

**Why:** confirmed this session — n8n is still running locally via Docker +
Cloudflare Tunnel (`n8n.wseailab.com`). Dark whenever Wisdom's PC is off.
A "real employee" agent org that only works when the boss's laptop happens
to be on defeats the point.

**Cost:** ~$5/mo on Railway's Hobby plan — the one agreed paid-infra
exception to the free-tier-until-revenue rule.

**What needs Wisdom directly (account + payment — not something I can do):**
1. Sign up / log into railway.app with his own account and payment method,
   **or** if he already has a Railway account, authorize the Railway
   connector here via `/mcp` so I can drive the deploy directly.
2. Either way, nothing else about this migration requires typing a password
   anywhere else — once the project exists (or the connector is
   authorized), the rest is config I can do.

**What I do once that's unblocked:**
1. Deploy n8n's official Railway template (or the same `n8n:latest` Docker
   image already in use) into the new Railway project.
2. Port every env var from the current local instance (Supabase service
   role key, Telegram bot token, Paystack keys, SMTP/Gmail creds) —
   matching what's already configured, not re-inventing it.
3. Export all 12 existing workflows as JSON from the current instance and
   import them into the Railway instance unchanged.
4. Re-point the `n8n.wseailab.com` Cloudflare DNS/tunnel (or just a CNAME,
   once there's no tunnel to maintain) at the new Railway deployment.
5. Confirm each schedule-triggered workflow fires once for real on the new
   host, then decommission the local Docker container.

---

## Build order for this weekend

1. Railway unblock (Wisdom: 5 min) → n8n migrated + all 12 existing
   workflows confirmed running on Railway, old Docker instance retired.
2. `agent_tasks` + `agent_email_drafts` tables created in `wse-labs-os`
   Supabase project.
3. Administrative Agent built: Gmail/IMAP trigger in n8n, classification
   step, draft-queue writes, Telegram escalation for non-routine items.
4. Confirm existing Finance/Operations/Sales/Marketing workflows actually
   log to `agent_logs` on their next real scheduled run (not just
   "credential works," which was as far as the last check got).
5. Wizzy upgraded from a single fixed Weekly-digest workflow into the
   actual router: reads unassigned `agent_tasks` rows, assigns them,
   compiles the cross-department daily/weekly report.
6. OS Agents page updated to show live `agent_tasks` + `agent_email_drafts`
   counts alongside the existing registry, so Wisdom can see real queue
   depth, not just "12 workflows exist."

---

# v1 (original, superseded above) — kept for the per-agent flow detail
   that's still accurate and reusable

## CHEAPEST STACK (what you already have + minimal additions)

| Tool | Cost | What it does |
|---|---|---|
| n8n on Railway | Already running | Orchestrates ALL agents |
| Claude Haiku API | ~$0.25/1M tokens | Powers simple agents cheaply |
| Claude Sonnet API | ~$3/1M tokens | Powers complex reasoning |
| Supabase | Already have it | Central data store |
| Telegram Bot | FREE | Your command centre |
| Mediastack API | FREE tier (500/mo) | News for marketing |
| Serpstack API | FREE tier (100/mo) | Google search for leads |
| Formspree | Already have it | Triggers onboarding |

**Total additional cost: $0–15/month**

---

## AGENT 1 — SALES AGENT
**Trigger:** Every Tuesday 8AM Lagos time
**Cost:** Claude Haiku (~₦500/week)

```
FLOW:
1. Search Google Maps for target businesses
   (keywords: "restaurant Lagos no website", 
   "school Lagos", "real estate agent Abuja")
   
2. Scrape each business website
   → Check: has website? quality score?
   → Check: has Google reviews? rating?
   
3. Claude Haiku scores each lead:
   → Hot: poor website + good reviews
   → Warm: no website
   → Ignore: already has good digital presence
   
4. Claude Sonnet writes personalised outreach 
   email for each HOT lead
   
5. Stores all leads in Supabase:
   Table: agent_leads
   Fields: name, email, phone, score, 
           outreach_email, status, created_at
           
6. Posts Tuesday briefing to Telegram:
   "🎯 This week's leads:
   Hot: 5 | Warm: 12 | Ignored: 23
   [View in OS →]"

OUTPUT: 5-10 ready-to-send outreach emails weekly
```

---

## AGENT 2 — MARKETING AGENT  
**Trigger:** Every day 7AM Lagos time
**Cost:** Claude Haiku + Mediastack (~₦300/day)

```
FLOW:
1. Pull 5 trending Nigeria business/tech news 
   articles from Mediastack API
   
2. Pull WSE AI Lab's latest product updates 
   from Supabase
   
3. Claude Sonnet generates 3 posts:
   → LinkedIn: professional, long-form insight
   → Instagram: visual caption + hashtags
   → X/Twitter: punchy, under 280 chars
   
4. Stores posts in Supabase:
   Table: agent_posts
   Fields: platform, content, status, 
           scheduled_date, posted_at
           
5. Posts to your Telegram for approval:
   "📝 Today's posts ready for review:
   [LinkedIn] [Instagram] [Twitter]
   Reply APPROVE to schedule"
   
6. On approval: posts via platform APIs
   OR saves as drafts for manual posting

OUTPUT: 3 daily posts across all platforms
```

---

## AGENT 3 — CLIENT ONBOARDING AGENT
**Trigger:** When Formspree receives a new submission
**Cost:** Near zero (~₦50/client)

```
FLOW:
1. Formspree webhook fires to n8n
   (new inquiry from website contact form)
   
2. Claude Haiku qualifies the lead:
   → Reads: name, business, service interest, message
   → Scores: hot/warm/cold based on message quality
   
3. Creates client record in Supabase:
   Table: agent_clients
   Fields: name, email, business, service, 
           score, status, created_at
           
4. Sends welcome email automatically:
   From: info@wseailab.com
   Subject: "We got your message — here's what happens next"
   Body: [personalised by Claude based on their service interest]
   
5. Creates task in OS task board:
   "Follow up with [NAME] — [SERVICE] inquiry"
   Priority: based on lead score
   
6. Notifies you on Telegram instantly:
   "🔔 New inquiry from Tunde Adeyemi
   Business: Okafor & Sons Ltd
   Service: AI Product Build
   Score: HOT 🔥
   [View in OS →]"

OUTPUT: Every lead captured, welcomed, and tracked
```

---

## AGENT 4 — FINANCE AGENT
**Trigger:** 1st of every month + payment webhooks
**Cost:** Near zero (~₦200/month)

```
FLOW — Monthly Invoice Run:
1. Pulls all active retainer clients from Supabase
2. Claude generates personalised invoice email
3. Sends via email automatically
4. Creates invoice record in OS Finance module
5. Sets follow-up reminders: Day 7, Day 14

FLOW — Payment Received (Paystack webhook):
1. Paystack fires webhook to n8n
2. Updates invoice status in Supabase → PAID
3. Sends payment confirmation to client
4. Posts to Telegram: "💰 Payment received: ₦XXX from [CLIENT]"

FLOW — Monthly P&L Report (last day of month):
1. Pulls all transactions from Supabase
2. Claude generates plain-English P&L summary
3. Posts to Telegram: 
   "📊 July P&L:
   Revenue: ₦XXX
   Expenses: ₦XXX  
   Net: ₦XXX
   [Full report in OS →]"

OUTPUT: Automated billing, payment tracking, monthly reports
```

---

## AGENT 5 — OPERATIONS AGENT
**Trigger:** Every Monday 7AM + daily at midnight
**Cost:** Near zero (~₦100/month)

```
FLOW — Monday Morning Briefing:
1. Pulls from Supabase:
   → Overdue tasks
   → Unpaid invoices
   → Leads not followed up in 7 days
   → Upcoming bookings this week
   → Low stock inventory items
   
2. Claude generates priority briefing
3. Posts to Telegram:
   "📋 Monday Briefing — July 28
   ⚠️  3 overdue tasks
   💳 2 unpaid invoices (₦450k)
   👤 4 leads need follow-up
   📅 2 bookings this week
   [Open OS →]"

FLOW — Daily Midnight Check:
1. Checks for anything that went wrong today
2. Flags to Telegram only if critical

OUTPUT: You start every Monday knowing exactly what needs attention
```

---

## AGENT 6 — SUPPORT AGENT (WIZZY)
**Status:** Already live on website
**Enhancement needed:** Connect to OS so leads auto-create in CRM

```
ENHANCEMENT FLOW:
1. Wizzy chat conversation ends
2. If visitor gave name/email → auto-create lead in Supabase
3. If visitor asked about a specific product → tag lead accordingly
4. If visitor said "I want to start a project" → trigger onboarding agent

OUTPUT: Every chatbot conversation creates a trackable lead
```

---

## DATA SCHEMA (Supabase tables needed)

```sql
-- Agent activity log
CREATE TABLE agent_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_name text,
  run_at timestamptz DEFAULT now(),
  status text, -- success/error/running
  output jsonb,
  tokens_used int
);

-- Sales leads
CREATE TABLE agent_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name text,
  contact_name text,
  email text,
  phone text,
  website text,
  google_rating numeric,
  score text, -- hot/warm/ignore
  outreach_email text,
  status text DEFAULT 'pending',
  created_at timestamptz DEFAULT now()
);

-- Social media posts
CREATE TABLE agent_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform text,
  content text,
  hashtags text,
  status text DEFAULT 'pending', -- pending/approved/posted
  scheduled_for timestamptz,
  posted_at timestamptz,
  created_at timestamptz DEFAULT now()
);

-- Onboarded clients (from form submissions)
CREATE TABLE agent_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  email text,
  business text,
  service_interest text,
  message text,
  score text,
  status text DEFAULT 'new',
  welcomed_at timestamptz,
  created_at timestamptz DEFAULT now()
);
```
