// Generates osc-lead-qualifier.workflow.json — a valid n8n importable workflow.
// Run: node _generate.js   (emits the .json next to this file)
const fs = require('fs');
const path = require('path');

// --- Groq classification request (sent by the HTTP Request node) -------------
// NOTE: model is llama-3.3-70b-versatile. The originally-requested
// llama-3.1-70b-versatile was DECOMMISSIONED by Groq and now 400s with
// "model_decommissioned"; 3.3 is the drop-in 70B replacement on the same endpoint.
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
  '{{ JSON.stringify("Lead details — Name: " + ($json.body.name || "") + ' +
  '"; Business type: " + ($json.body.type || "") + ' +
  '"; Area: " + ($json.body.area || "") + ' +
  '"; Contact: " + ($json.body.contact || "") + ' +
  '"; Notes: " + ($json.body.notes || "")) }}';

// jsonBody is a single n8n expression string (leading "="). The static system prompt is
// pre-escaped with JSON.stringify at generation time; the user content stays a runtime expr.
const jsonBody =
  '={\n' +
  '  "model": "llama-3.3-70b-versatile",\n' +
  '  "temperature": 0.2,\n' +
  '  "response_format": { "type": "json_object" },\n' +
  '  "messages": [\n' +
  '    { "role": "system", "content": ' + JSON.stringify(systemPrompt) + ' },\n' +
  '    { "role": "user", "content": ' + userContentExpr + ' }\n' +
  '  ]\n' +
  '}';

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
    note: note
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
    position: [520, 300],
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
    position: [800, 300]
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
    position: [1080, 300],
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
    position: [1360, 300]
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
    position: [1640, 200],
    credentials: {
      smtp: { id: 'REPLACE_WITH_YOUR_SMTP_CREDENTIAL', name: 'Gmail SMTP' }
    }
  }
];

// --- Connections (Webhook -> HTTP -> Set -> Sheets -> IF -> (true) Email) -----
const connections = {
  Webhook: { main: [[{ node: 'Classify Lead (Groq)', type: 'main', index: 0 }]] },
  'Classify Lead (Groq)': { main: [[{ node: 'Parse Classification', type: 'main', index: 0 }]] },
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
