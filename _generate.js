// Generates osc-lead-qualifier.workflow.json — a valid n8n importable workflow.
// Run: node _generate.js   (emits the .json next to this file)
const fs = require('fs');
const path = require('path');

// --- Groq classification request (sent by the HTTP Request node) -------------
// NOTE: the model is NO LONGER PINNED. Groq retires models on a rolling basis --
// llama-3.1-70b-versatile went first, then llama-3.3-70b-versatile and
// llama-3.1-8b-instant, and a pinned dead model 404s every execution. The
// workflow now asks GET /v1/models what exists, picks from a preference list,
// and keeps a second model in reserve on the HTTP node's error output.
const systemPrompt =
  'You are a lead-qualification assistant for an interior-products supplier that ' +
  'sells plywood, laminates and WPC boards. Classify each inbound lead as "hot", ' +
  '"warm", or "cold". hot = strong buying intent, a large or imminent project, or a ' +
  'decision-maker ready to transact. warm = genuine interest but early-stage, smaller, ' +
  'or needs nurturing. cold = poor fit, vague, or just browsing. Reply with ONLY a JSON ' +
  'object of the form {"classification": "hot|warm|cold", "note": "one short sentence ' +
  'giving the reason and the suggested next action"}.';

// User message is built at runtime from the webhook POST body. JSON.stringify keeps it
// valid even if a field contains quotes; single-line (no \n inside the JS string literal)
// so the n8n expression parser stays happy.
const userContentExpr =
  '{{ JSON.stringify("Lead details — Name: " + ($(\'Webhook\').first().json.body.name || "") + ' +
  '"; Business type: " + ($(\'Webhook\').first().json.body.type || "") + ' +
  '"; Area: " + ($(\'Webhook\').first().json.body.area || "") + ' +
  '"; Contact: " + ($(\'Webhook\').first().json.body.contact || "") + ' +
  '"; Notes: " + ($(\'Webhook\').first().json.body.notes || "")) }}';

// jsonBody is a single n8n expression string (leading "="). The static system prompt is
// pre-escaped with JSON.stringify at generation time; the user content stays a runtime expr.
const buildBody = (modelExpr) =>
  '={\n' +
  '  "model": "' + modelExpr + '",\n' +
  '  "temperature": 0.2,\n' +
  '  "response_format": { "type": "json_object" },\n' +
  '  "messages": [\n' +
  '    { "role": "system", "content": ' + JSON.stringify(systemPrompt) + ' },\n' +
  '    { "role": "user", "content": ' + userContentExpr + ' }\n' +
  '  ]\n' +
  '}';

// Primary uses the model the resolver chose; the reserve node reads the second
// choice off the resolver directly, because on the error branch $json is the
// failed HTTP response, not the resolver's output.
const jsonBody = buildBody('{{ $json.model }}');
const jsonBodyFallback = buildBody("{{ $('Pick Live Model').first().json.fallback_model }}");

// --- Code node: resolve a model Groq actually serves -------------------------
const pickModelCode = `// Choose a chat model Groq is serving RIGHT NOW.
//
// Pinning a model is what broke this workflow: llama-3.3-70b-versatile was
// retired and every run 404'd. Preference order is honoured when available, and
// if the catalogue call itself failed we fall back to a static default rather
// than stopping the run.
const PREFERRED = [
  'llama-3.3-70b-versatile',
  'llama-3.1-70b-versatile',
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'qwen/qwen3.6-27b',
  'openai/gpt-oss-20b',
  'llama-3.1-8b-instant'
];
const RESERVE = [
  'llama-3.1-8b-instant',
  'openai/gpt-oss-20b',
  'qwen/qwen3.6-27b',
  'openai/gpt-oss-120b'
];
// Models on the same endpoint that cannot serve chat completions.
const NON_CHAT = ['whisper', 'orpheus', 'prompt-guard', 'tts', 'embed', 'safeguard'];
const STATIC_PRIMARY = 'openai/gpt-oss-120b';
const STATIC_RESERVE = 'openai/gpt-oss-20b';

const res = $input.first().json;
let catalogue = [];
try {
  const rows = (res && res.data) || [];
  catalogue = rows
    .map(m => m && m.id)
    .filter(id => id && !NON_CHAT.some(p => String(id).toLowerCase().includes(p)));
} catch (err) {
  catalogue = [];
}

function pick(prefs, exclude) {
  for (const p of prefs) if (catalogue.includes(p) && p !== exclude) return p;
  for (const c of catalogue) if (c !== exclude) return c;   // unknown-but-live beats nothing
  return '';
}

const model = pick(PREFERRED, '') || STATIC_PRIMARY;
let fallback_model = pick(RESERVE, model);
if (!fallback_model) fallback_model = (model === STATIC_RESERVE) ? STATIC_PRIMARY : STATIC_RESERVE;

return [{ json: {
  model,
  fallback_model,
  catalogue_size: catalogue.length,
  resolved_from: catalogue.length ? 'live catalogue' : 'static default (catalogue unreachable)'
}}];`;

// --- Code node: parse Groq's JSON and merge with the original lead -----------
const jsCode = `// Parse Groq's JSON classification and merge it with the original lead.
const res = $input.first().json;

let classification = 'unclassified';
let note = '';

try {
  let content = (res.choices && res.choices[0] && res.choices[0].message)
    ? res.choices[0].message.content
    : '{}';
  content = String(content).trim();
  // Be tolerant: pull out the JSON object even if code fences or prose slipped in.
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) {
    content = content.slice(start, end + 1);
  }
  const parsed = JSON.parse(content);
  classification = String(parsed.classification || 'unclassified').toLowerCase().trim();
  note = String(parsed.note || '');
} catch (err) {
  classification = 'unclassified';
  note = 'Could not parse Groq response: ' + err.message;
}

// If BOTH the primary and reserve model failed, the item reaching us is the
// HTTP error rather than a completion. Say so plainly -- an unexplained
// "unclassified" row is what made the 404 hard to spot in the first place.
if (classification === 'unclassified' && res && res.error) {
  const e = res.error;
  note = 'Groq request failed (' + (e.code || e.type || 'error') + '): ' +
         (e.message || JSON.stringify(e));
}
// Report the model that ACTUALLY answered, not the one we first tried. Groq
// echoes it back on the completion, so when the reserve node rescues a 404 the
// logged row names the reserve model rather than the dead one.
const resolver = ($('Pick Live Model').first().json) || {};
const modelUsed = {
  model: (res && res.model) || resolver.model || '',
  resolved_from: resolver.resolved_from || '',
  attempted: resolver.model || '',
};
modelUsed.used_reserve = Boolean(modelUsed.model && modelUsed.attempted &&
                                 modelUsed.model !== modelUsed.attempted);

// The original lead arrived on the Webhook node (POST body).
const lead = ($('Webhook').first().json.body) || {};

return [{
  json: {
    timestamp: new Date().toISOString(),
    name: lead.name || '',
    type: lead.type || '',
    area: lead.area || '',
    contact: lead.contact || '',
    classification: classification,
    note: note,
    model: modelUsed.model || '',
    model_source: modelUsed.resolved_from || '',
    used_reserve_model: modelUsed.used_reserve || false
  }
}];`;

// --- Nodes -------------------------------------------------------------------
const nodes = [
  {
    parameters: {
      httpMethod: 'POST',
      path: 'osc-lead',
      responseMode: 'onReceived',
      options: {}
    },
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Webhook',
    type: 'n8n-nodes-base.webhook',
    typeVersion: 2,
    position: [240, 300],
    webhookId: 'osc-lead-webhook'
  },
  {
    parameters: {
      method: 'GET',
      url: 'https://api.groq.com/openai/v1/models',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: {}
    },
    id: '88888888-8888-4888-8888-888888888888',
    name: 'List Groq Models',
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position: [460, 300],
    // Never fatal: if the catalogue is unreachable the resolver falls back to a
    // static default and the run continues.
    onError: 'continueRegularOutput',
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 2000,
    credentials: {
      httpHeaderAuth: { id: 'REPLACE_WITH_YOUR_GROQ_CREDENTIAL', name: 'Groq' }
    }
  },
  {
    parameters: { jsCode: pickModelCode },
    id: '99999999-9999-4999-8999-999999999999',
    name: 'Pick Live Model',
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [680, 300]
  },
  {
    parameters: {
      method: 'POST',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendHeaders: true,
      headerParameters: {
        parameters: [{ name: 'Content-Type', value: 'application/json' }]
      },
      sendBody: true,
      specifyBody: 'json',
      jsonBody: jsonBody,
      options: {}
    },
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Classify Lead (Groq)',
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position: [900, 300],
    // retryOnFail absorbs transient 5xx / timeouts. Anything still failing after
    // that (a 404 for a retired model, a 5xx that persists) leaves on the error
    // output and is retried once on the reserve model.
    onError: 'continueErrorOutput',
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 2000,
    credentials: {
      httpHeaderAuth: { id: 'REPLACE_WITH_YOUR_GROQ_CREDENTIAL', name: 'Groq' }
    }
  },
  {
    parameters: {
      method: 'POST',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendHeaders: true,
      headerParameters: {
        parameters: [{ name: 'Content-Type', value: 'application/json' }]
      },
      sendBody: true,
      specifyBody: 'json',
      jsonBody: jsonBodyFallback,
      options: {}
    },
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Classify (Reserve Model)',
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position: [1120, 460],
    // Last line of defence: pass whatever comes back to the parser, which
    // reports the error rather than dropping the lead.
    onError: 'continueRegularOutput',
    retryOnFail: true,
    maxTries: 2,
    waitBetweenTries: 2000,
    credentials: {
      httpHeaderAuth: { id: 'REPLACE_WITH_YOUR_GROQ_CREDENTIAL', name: 'Groq' }
    }
  },
  {
    parameters: { jsCode: jsCode },
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Parse Classification',
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [1340, 300]
  },
  {
    parameters: {
      operation: 'append',
      documentId: { __rl: true, value: 'REPLACE_WITH_YOUR_SPREADSHEET_ID', mode: 'id' },
      sheetName: { __rl: true, value: 'Sheet1', mode: 'name' },
      columns: {
        mappingMode: 'autoMapInputData',
        value: {},
        matchingColumns: [],
        schema: [],
        attemptToConvertTypes: false,
        convertFieldsToString: true
      },
      options: {}
    },
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Append to Google Sheet',
    type: 'n8n-nodes-base.googleSheets',
    typeVersion: 4.5,
    position: [1560, 300],
    credentials: {
      googleSheetsOAuth2Api: {
        id: 'REPLACE_WITH_YOUR_GOOGLE_SHEETS_CREDENTIAL',
        name: 'Google Sheets account'
      }
    }
  },
  {
    parameters: {
      conditions: {
        options: { caseSensitive: false, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [
          {
            id: '77777777-7777-4777-8777-777777777777',
            leftValue: '={{ $json.classification }}',
            rightValue: 'hot',
            operator: { type: 'string', operation: 'equals' }
          }
        ],
        combinator: 'and'
      },
      options: {}
    },
    id: '55555555-5555-4555-8555-555555555555',
    name: 'Is Hot Lead?',
    type: 'n8n-nodes-base.if',
    typeVersion: 2.2,
    position: [1780, 300]
  },
  {
    parameters: {
      fromEmail: 'you@yourdomain.com',
      toEmail: 'you@yourdomain.com',
      subject: '=HOT LEAD: {{ $json.name }} ({{ $json.type }}, {{ $json.area }})',
      emailFormat: 'text',
      text: '=HOT LEAD: {{ $json.name }} ({{ $json.type }}, {{ $json.area }}) — {{ $json.note }}\n\nContact: {{ $json.contact }}\nLogged: {{ $json.timestamp }}',
      options: {}
    },
    id: '66666666-6666-4666-8666-666666666666',
    name: 'Send Hot Lead Email',
    type: 'n8n-nodes-base.emailSend',
    typeVersion: 2.1,
    position: [2000, 200],
    credentials: {
      smtp: { id: 'REPLACE_WITH_YOUR_SMTP_CREDENTIAL', name: 'Gmail SMTP' }
    }
  }
];

// --- Connections -------------------------------------------------------------
//   Webhook -> List Models -> Pick Model -> Classify -> Parse -> Sheets -> IF -> Email
//                                              |
//                                    (error output 1)
//                                              v
//                                    Classify (Reserve Model) -> Parse
const connections = {
  Webhook: { main: [[{ node: 'List Groq Models', type: 'main', index: 0 }]] },
  'List Groq Models': { main: [[{ node: 'Pick Live Model', type: 'main', index: 0 }]] },
  'Pick Live Model': { main: [[{ node: 'Classify Lead (Groq)', type: 'main', index: 0 }]] },
  'Classify Lead (Groq)': {
    main: [
      [{ node: 'Parse Classification', type: 'main', index: 0 }],      // 0 = success
      [{ node: 'Classify (Reserve Model)', type: 'main', index: 0 }]   // 1 = error
    ]
  },
  'Classify (Reserve Model)': { main: [[{ node: 'Parse Classification', type: 'main', index: 0 }]] },
  'Parse Classification': { main: [[{ node: 'Append to Google Sheet', type: 'main', index: 0 }]] },
  'Append to Google Sheet': { main: [[{ node: 'Is Hot Lead?', type: 'main', index: 0 }]] },
  'Is Hot Lead?': {
    main: [
      [{ node: 'Send Hot Lead Email', type: 'main', index: 0 }], // output 0 = true
      []                                                          // output 1 = false
    ]
  }
};

const workflow = {
  name: 'OSC Lead Qualifier',
  nodes: nodes,
  connections: connections,
  active: false,
  settings: { executionOrder: 'v1' },
  pinData: {}
};

const out = path.join(__dirname, 'osc-lead-qualifier.workflow.json');
fs.writeFileSync(out, JSON.stringify(workflow, null, 2) + '\n');
console.log('Wrote ' + out);
