# OSC Lead Qualifier — n8n AI Automation Workflow

An [n8n](https://n8n.io) workflow that takes an inbound lead via webhook, asks **Groq**
to classify it **hot / warm / cold** for an interior-products supplier (plywood, laminates,
WPC), logs every lead to **Google Sheets**, and emails you when a lead is **hot**.

> Built for Om Sales Corp (OSC). Self-hosted n8n, runs locally via Docker.

---

## What it does

```
POST {name, type, area, contact, notes}
        │
        ▼
┌────────────────────┐
│ 1. Webhook         │  trigger — POST /webhook/osc-lead
└────────────────────┘
        │
        ▼
┌────────────────────┐
│ 2. HTTP Request    │  → Groq (llama-3.3-70b-versatile), classify hot/warm/cold,
│    "Classify Lead" │    returns JSON {classification, note}
└────────────────────┘
        │
        ▼
┌────────────────────┐
│ 3. Code            │  parse Groq JSON → clean fields
│    "Parse Class."  │    {timestamp, name, type, area, contact, classification, note}
└────────────────────┘
        │
        ▼
┌────────────────────┐
│ 4. Google Sheets   │  append ONE row for every lead (hot, warm or cold)
└────────────────────┘
        │
        ▼
┌────────────────────┐
│ 5. IF              │  classification == "hot" ?
└────────────────────┘
   │ true         │ false
   ▼              ▼
┌──────────────┐  (stop — lead is already logged in the sheet)
│ 6. Send Email│  "HOT LEAD: {name} ({type}, {area}) — {note}"
└──────────────┘
```

Every lead lands in the sheet; only **hot** leads also trigger an email.

---

## ⚠️ One change from the original spec: the Groq model

The brief asked for `llama-3.1-70b-versatile`. **Groq has decommissioned that model** —
calls to it now fail with `model_decommissioned` (HTTP 400). This workflow uses the drop-in
70B replacement **`llama-3.3-70b-versatile`** on the same `…/openai/v1/chat/completions`
endpoint, so it actually runs.

If Groq ever retires 3.3 too, edit the `model` field in the **Classify Lead (Groq)** node's
JSON body (or change one line in `_generate.js` and re-run `node _generate.js`), then re-import.
You can check live model IDs at `GET https://api.groq.com/openai/v1/models`.

---

## Files

| File | What it is |
|------|------------|
| `osc-lead-qualifier.workflow.json` | The importable n8n workflow (this is what you import). |
| `_generate.js` | Small Node script that generated the JSON. Edit + re-run to tweak the model/prompt. |
| `README.md` | This file. |

---

## Prerequisites (already done if you ran the setup)

n8n is running locally in Docker with a persistent volume:

```bash
docker volume create n8n_data
docker run -d --name n8n -p 5678:5678 -v n8n_data:/home/node/.n8n docker.n8n.io/n8nio/n8n
```

Open **http://localhost:5678** and create your local owner account (first-time setup —
free, stays on your machine).

Handy container commands:

```bash
docker logs -f n8n      # watch logs
docker stop n8n         # stop
docker start n8n        # start again (data persists in the n8n_data volume)
```

---

## STEP 1 — Import the workflow (in the n8n UI)

1. Open **http://localhost:5678**.
2. Top-right **Create Workflow** ▸ **⋯ (three-dot menu)** ▸ **Import from File…**
   (on some versions: **Workflows** list ▸ **Import from File**).
3. Select **`osc-lead-qualifier.workflow.json`** from this folder.
4. You'll see all 6 nodes wired left-to-right. **Save** it (give it a name if asked —
   "OSC Lead Qualifier").

> **Version mismatch?** If n8n flags a node with a "newer/older version" warning after import,
> just open that node and re-select its **operation/resource** (e.g. Google Sheets → *Append*).
> The wiring stays intact; this only refreshes the node's parameters to your n8n version.

---

## STEP 2 — Connect the 3 credentials (in the n8n UI)

The imported nodes reference credentials by name but you must create and attach the real ones.
Open each node, find the **Credential** dropdown, and create/select as below.

### a. Groq  →  node **"Classify Lead (Groq)"**

1. Get a Groq API key from <https://console.groq.com> (starts with `gsk_…`).
2. Open the **Classify Lead (Groq)** node. Authentication is preset to
   **Generic Credential Type → Header Auth**.
3. In the **Credential for Header Auth** dropdown ▸ **+ Create new credential**:
   - **Name:** `Groq`
   - **Header Name:** `Authorization`
   - **Header Value:** `Bearer YOUR_GROQ_KEY`  ← include the word `Bearer` and a space
4. **Save**, then make sure the node's credential dropdown shows **Groq**.

> The node already sends `Content-Type: application/json` and the full Groq request body
> (model, system prompt, your lead). You only supply the auth header.

### b. Google Sheets  →  node **"Append to Google Sheet"**

1. Create the spreadsheet first. In Google Sheets, make a sheet (tab) named **`Sheet1`**
   with this **header row in row 1** (exact names, lowercase):

   | timestamp | name | type | area | contact | classification | note |
   |-----------|------|------|------|---------|----------------|------|

   (The node uses *auto-map*, so it matches these incoming field names to your columns.)
2. Open the **Append to Google Sheet** node ▸ **Credential to connect with** ▸
   **+ Create new credential** ▸ **Sign in with Google** (OAuth). Approve access.
   - *Tip:* For self-hosted n8n, Google OAuth needs a Google Cloud OAuth client with the
     redirect URL **`http://localhost:5678/rest/oauth2-credential/callback`**. n8n shows the
     exact URL to paste into your Google Cloud Console. (Docs:
     <https://docs.n8n.io/integrations/builtin/credentials/google/>.)
3. Back in the node: set **Document** to your spreadsheet (pick from list or paste its URL/ID),
   set **Sheet** to **Sheet1**, and confirm **Operation = Append**.
4. Leave **Mapping** as **Map Automatically** (the field names already match your headers).

### c. Email  →  node **"Send Hot Lead Email"**

Using Gmail SMTP:

1. In your Google account, create an **App Password** (Google Account ▸ Security ▸
   2-Step Verification ▸ App passwords). You'll get a 16-character password.
2. Open the **Send Hot Lead Email** node ▸ **Credential** ▸ **+ Create new credential**
   (type **SMTP**):
   - **User:** your full Gmail address
   - **Password:** the 16-char app password
   - **Host:** `smtp.gmail.com`
   - **Port:** `465`   **SSL/TLS:** on   (or Port `587` with STARTTLS)
3. In the node body, set **From Email** and **To Email** to your address
   (they're placeholders right now — `you@yourdomain.com`).

---

## STEP 3 — Test it

### Option A — quick test from the editor (recommended first)
1. Open the **Webhook** node ▸ click **Listen for test event**.
2. In a terminal, POST to the **test** URL the node shows
   (`http://localhost:5678/webhook-test/osc-lead`):

   ```bash
   curl -X POST http://localhost:5678/webhook-test/osc-lead \
     -H "Content-Type: application/json" \
     -d '{"name":"Aarti Designs","type":"interior designer","area":"Jubilee Hills","contact":"+91 90000 00000","notes":"renovating 2 villas, needs laminates and WPC"}'
   ```
3. Watch the nodes light up in the editor. Open each to inspect its output.

### Option B — live / production
1. Toggle the workflow **Active** (top-right switch).
2. The **production** webhook URL is:
   `http://localhost:5678/webhook/osc-lead`
3. Send a lead:

   ```bash
   curl -X POST http://localhost:5678/webhook/osc-lead \
     -H "Content-Type: application/json" \
     -d '{"name":"Aarti Designs","type":"interior designer","area":"Jubilee Hills","contact":"+91 90000 00000","notes":"renovating 2 villas, needs laminates and WPC"}'
   ```

**Confirm:**
- A new **row appears in your Google Sheet** (timestamp, name, type, area, contact,
  classification, note).
- If the lead is classified **hot**, you receive the **email**:
  `HOT LEAD: Aarti Designs (interior designer, Jubilee Hills) — …`

> Production-webhook executions don't animate in the editor. To see them, open
> **Executions** in the left sidebar, or use **Option A** while building/debugging.

---

## Webhook payload

```json
{
  "name":    "Aarti Designs",
  "type":    "interior designer",
  "area":    "Jubilee Hills",
  "contact": "+91 90000 00000",
  "notes":   "renovating 2 villas, needs laminates and WPC"
}
```

n8n exposes these to the workflow as `$json.body.name`, `$json.body.type`, etc.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `model_decommissioned` from Groq | The model was retired; update `model` in the HTTP node (see the model note above). |
| HTTP node 401 / invalid API key | Header value must be `Bearer gsk_…` (keep the `Bearer ` prefix). |
| Sheet row is blank / mis-aligned | Header row must match the field names exactly: `timestamp,name,type,area,contact,classification,note`. |
| Google OAuth redirect error | Add `http://localhost:5678/rest/oauth2-credential/callback` as an authorized redirect URI in Google Cloud. |
| No email on hot leads | Check the SMTP credential, and that the IF node received `classification = "hot"` (inspect the Code node output). |
| Node shows version warning | Open it and re-select the operation — wiring is preserved. |

---

*AI automation workflow for Om Sales Corp — webhook → Groq classification → Google Sheets → conditional email alert.*
