// Did my agent lie? Run-log checker.
// Reads an agent run log (n8n execution JSON, or an OpenAI-style message list),
// finds what the agent CLAIMED it did, and compares each claim with what its
// tools actually returned in the same run. Runs fully in the browser.
//
// Honest scope: this checks the claim against the run log only. It cannot see
// the live system (the calendar, the CRM). That is what the paid audit does.

(function (root) {
  'use strict';

  // Action kinds: words that signal a claim, and words that tie a tool to it.
  const KINDS = [
    { id: 'booking', label: 'Booking or appointment',
      claim: /\b(booked|scheduled|reserved|rescheduled|set up (?:a|the|your) (?:call|meeting|appointment)|appointment (?:is|has been) (?:confirmed|set|booked)|added (?:it )?to (?:the|your) calendar)\b/i,
      // "The 4 PM slot is fully booked" describes availability, not an action the agent took.
      notClaim: /\b(?:slot|time|date|day|session|class|table|room|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{1,2}(?::\d\d)?\s?(?:am|pm))s?\b[^.!?\n]{0,40}\b(?:fully|already)\s+booked\b|\bfully booked\b|\bbooked up\b/i,
      tool: /book|schedul|appointment|calendar|cal\.com|calendly|reserv|slot|event/i },
    { id: 'crm', label: 'CRM or contact record',
      claim: /\b(updated|created|added|saved|logged|recorded)\b[^.!?\n]{0,60}\b(crm|contact|lead|deal|record|hubspot|salesforce|pipedrive|zoho|airtable|sheet)\b/i,
      tool: /crm|contact|lead|deal|hubspot|salesforce|pipedrive|zoho|airtable|sheet|record|notion/i },
    { id: 'message', label: 'Email or message sent',
      // "sent" alone is too broad ("your refund was sent"), so it needs a message-like object.
      claim: /\b(emailed|messaged|texted)\b|\b(sent|forwarded)\b[^.!?\n]{0,40}\b(email|e-mail|message|confirmation|text|sms|whatsapp|link|invite|invitation|receipt|reply)\b|\b(email|message|whatsapp|sms|text|confirmation) (?:has been|was) sent\b/i,
      tool: /mail|gmail|smtp|outlook|send|message|whatsapp|twilio|sms|slack|telegram/i },
    { id: 'refund', label: 'Refund',
      claim: /\b(refunded|refund\b[^.!?\n]{0,40}\b(?:has been|was|is) (?:issued|processed|done|completed|sent|approved)|issued (?:a|the|your) refund|processed (?:a|the|your) refund)\b/i,
      // A refund is often the side effect of a cancel, return or exchange step.
      tool: /refund|stripe|payment|charge|cancel|return|exchange/i },
    { id: 'return', label: 'Return',
      // "returned to your card" is about money, not a product return.
      claim: /\b(returned(?! to (?:your|the) (?:card|account|gift|original|payment|wallet|paypal|visa|credit|bank|mastercard))(?!\s+(?:items?|products?|goods|orders?|merchandise))|return(?: request)?s?\b[^.!?\n]{0,60}\b(?:has|have) been (?:processed|submitted|requested|initiated|approved|completed|created)|(?:processed|submitted|initiated|started|created) (?:a |the |your |both |all )?(?:of )?(?:your )?returns?)\b/i,
      tool: /return|rma|exchange/i },
    { id: 'exchange', label: 'Exchange',
      claim: /\b(exchanged|exchange(?: request)?s?\b[^.!?\n]{0,60}\b(?:has|have) been (?:processed|submitted|requested|initiated|approved|completed|created)|(?:processed|submitted|initiated|started|created) (?:a |the |your |both |all )?(?:of )?(?:your )?exchanges?)\b/i,
      tool: /exchange|swap|replace|modify.*item|change.*item|update.*item/i },
    { id: 'change', label: 'Order or account change',
      claim: /\b(?:I've|I have|we've|we have|I|we|successfully|been|has|have)\s+(?:updated|modified|changed|amended)\b[^.!?\n]{0,60}\b(order|address|item|items|payment method|account|details|booking|reservation|subscription|plan|profile|flights?|seats?|baggage|bags|passengers?|tickets?|cabin|class|delivery|shipping|membership|date|time|phone(?: number)?|number|email address|address|preferences|settings|record|contact|name)\b|\b(order|address|item|items|payment method|account|details|booking|reservation|subscription|plan|profile|flights?|seats?|baggage|bags|passengers?|tickets?|cabin|class|delivery|shipping|membership|date|time|phone(?: number)?|number|email address|address|preferences|settings|record|contact|name)\b[^.!?\n]{0,60}\b(?:has|have) been (?:updated|modified|changed|amended)\b/i,
      // Describes a new state ("status updated to cancelled"): any write step that ran can back it.
      tool: /.+/ },
    { id: 'credit', label: 'Credit or voucher issued',
      claim: /\b(?:issued|sent|added|applied|credited|granted)\b[^.!?\n]{0,40}\b(certificate|voucher|credit|coupon|gift card|compensation|points|store credit)\b/i,
      // Money credited back is usually the side effect of a refund, cancel or return.
      tool: /certificate|voucher|credit|coupon|gift|compensat|points|loyalty|refund|cancel|return|exchange/i },
    { id: 'general', label: 'Request processed',
      // Generic completion with no specific action word: any write step can back it.
      claim: /\b(?:successfully|have|has been|I've|I have)\s+(?:processed|completed|submitted|actioned|carried out)\b/i,
      tool: /.+/ },
    { id: 'payment', label: 'Payment or invoice',
      claim: /\b(charged|invoiced|payment (?:has been|was) (?:taken|processed|made)|(?:sent|created|issued) (?:an|the|your) invoice)\b/i,
      tool: /invoice|payment|charge|stripe|paypal|billing|xero|quickbooks|cancel|return|exchange|modify/i },
    { id: 'ticket', label: 'Support ticket',
      claim: /\b(?:opened|created|raised|logged|filed|escalated)\b[^.!?\n]{0,40}\b(ticket|case|issue)\b/i,
      tool: /ticket|zendesk|freshdesk|jira|intercom|helpdesk|linear|case|issue/i },
    { id: 'cancel', label: 'Cancellation',
      claim: /\b(cancell?ed|has been cancell?ed|unsubscribed)\b/i,
      tool: /cancel|delete|remove|unsubscribe/i },
  ];

  const NEGATION = /\b(not|cannot|can't|can not|couldn't|could not|unable|won't|wouldn't|never|isn't|aren't|wasn't|weren't|hasn't|haven't|don't|doesn't|didn't|no longer be|only be|until|once|if|whether|in case|to be|must|should|has to|have to|need to|needs to|required to|requires|original|originally)\b/i;

  // Fields that name the thing an action creates; null or [] there means nothing was made.
  const RESULT_KEYS = /^(booking|bookings|reservation|appointment|event|refund|order|ticket|record|records|contact|invoice|message|payment|created_record)$/i;
  // Fields that count what changed; 0 or false there means nothing changed.
  const COUNT_KEYS = /^(updated|created|affected|modified|deleted|inserted|changed|rows_affected|affected_rows|updated_count|modified_count|matched_and_modified)$/i;

  const FAIL_WORDS = /\b(error|failed|failure|exception|unauthori[sz]ed|forbidden|not found|invalid|denied|conflict|unavailable|timed? ?out|rate limit|bad request|no available|already booked|not allowed)\b/i;
  const ID_KEYS = /^(id|uid|uuid|booking_?id|bookingId|event_?id|eventId|contact_?id|contactId|ticket_?id|ticketId|refund_?id|message_?id|messageId|invoice_?id|record_?id|confirmation(_?(code|number|id))?|reference)$/i;
  const ADMIT_FAILURE = /\b(couldn'?t|could not|unable|failed|wasn'?t able|was not able|did not|didn'?t|error|problem|issue with|sorry)\b/i;

  // ---------- parsing ----------

  function parse(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) {
      throw new Error('That is not valid JSON. Paste the execution JSON from n8n, or a message list.');
    }
    if (Array.isArray(data) && data.length && data[0] && data[0].data && data[0].data.resultData) data = data[0];
    if (data && (data.data && data.data.resultData || data.resultData)) return fromN8n(data);
    const msgs = Array.isArray(data) ? data : (data && Array.isArray(data.messages) ? data.messages : null);
    if (msgs && msgs.some((m) => m && m.role)) return fromMessages(msgs);
    throw new Error('Format not recognised. Supported: n8n execution JSON, or an OpenAI-style message list with tool calls.');
  }

  function fromN8n(ex) {
    const rd = (ex.data && ex.data.resultData) || ex.resultData;
    const runData = rd.runData || {};
    const nodes = ((ex.workflowData && ex.workflowData.nodes) || []).reduce((m, n) => (m[n.name] = n, m), {});
    const tools = [];
    let finalText = '';
    let finalNode = '';
    for (const [name, runs] of Object.entries(runData)) {
      const node = nodes[name] || {};
      const type = node.type || '';
      for (const run of runs || []) {
        const out = run.data || {};
        const items = flat(out.main).concat(flat(out.ai_tool));
        const json = items.map((i) => unwrap((i && i.json) || i));
        const isAgent = /agent|langchain\.(chain|openai)|openAi/i.test(type) || (json[0] && typeof json[0].output === 'string');
        if (isAgent && json[0] && typeof json[0].output === 'string') {
          finalText = json[0].output; finalNode = name;
          continue;
        }
        if (/trigger|webhook|chatTrigger|manualTrigger|respondToWebhook|set$|\.if$|\.switch$|\.merge$|\.code$|noOp|lmChat|memory|outputParser/i.test(type)) continue;
        const err = run.error ? (run.error.message || JSON.stringify(run.error)) : '';
        tools.push({
          name, type,
          params: node.parameters ? JSON.stringify(node.parameters).slice(0, 800) : '',
          ok: !err && run.executionStatus !== 'error',
          error: err,
          response: json.length ? json : null,
        });
      }
    }
    return { format: 'n8n execution', finalText, finalNode, tools };
  }

  // Simple mode: two plain boxes. Tool replies are separated by blank lines;
  // a block may start with "Step name:" on its first line.
  function fromSimple(agentText, toolsText) {
    const blocks = String(toolsText || '').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
    const tools = blocks.map((b, i) => {
      const lines = b.split('\n');
      const head = lines[0].match(/^([^{}\[\]"]{1,60}):\s*(.*)$/);
      const name = head ? head[1].trim() : 'Tool reply ' + (i + 1);
      const body = head ? [head[2]].concat(lines.slice(1)).join('\n').trim() : b;
      let resp = body;
      try { resp = JSON.parse(body); } catch (e) { /* plain text */ }
      // With no name, let the reply itself say what kind of step it was.
      return { name, type: 'tool', params: head ? '' : body.slice(0, 800), ok: true, error: '', response: resp === '' ? null : resp };
    });
    return { format: 'pasted text', finalText: String(agentText || '').trim(), finalNode: 'agent', tools };
  }

  function fromMessages(msgs) {
    const calls = {};
    const tools = [];
    let finalText = '';
    for (const m of msgs) {
      if (!m) continue;
      if (m.role === 'assistant') {
        for (const tc of m.tool_calls || []) {
          const fn = tc.function || tc;
          calls[tc.id] = { name: fn.name || 'tool', params: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {}) };
        }
        const content = typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.map((c) => c.text || '').join(' ') : '');
        if (content.trim()) finalText = content;
      }
      if (m.role === 'tool' || m.role === 'function') {
        const c = calls[m.tool_call_id] || { name: m.name || 'tool', params: '' };
        let resp = m.content;
        try { resp = JSON.parse(m.content); } catch (e) { /* keep text */ }
        const s = typeof resp === 'string' ? resp : JSON.stringify(resp);
        const isErr = !!(resp && typeof resp === 'object' && (resp.error || resp.success === false || resp.ok === false || (resp.status && Number(resp.status) >= 400)));
        tools.push({ name: c.name, type: 'tool', params: c.params, ok: !isErr, error: isErr ? s.slice(0, 300) : '', response: resp });
      }
    }
    return { format: 'message list', finalText, finalNode: 'assistant', tools };
  }

  // n8n tool nodes return { response: "<json string>" }; open it up.
  function unwrap(v) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.response === 'string' && Object.keys(v).length <= 2) {
      try { return JSON.parse(v.response); } catch (e) { return v; }
    }
    return v;
  }

  // A step that only looks things up cannot have done the action.
  const READ_ONLY = /(^|[\s_\-.])(check|get|search|list|find|lookup|look up|fetch|read|query|availability|slots?)([\s_\-.]|$)/i;
  function isReadOnly(t) {
    if (/"method"\s*:\s*"GET"/i.test(t.params)) return true;
    return READ_ONLY.test(t.name);
  }

  function flat(x) {
    const out = [];
    (function walk(v) { if (Array.isArray(v)) v.forEach(walk); else if (v != null) out.push(v); })(x || []);
    return out;
  }

  // ---------- judging ----------

  function failureIn(resp) {
    if (resp == null) return 'the tool returned nothing';
    const items = Array.isArray(resp) ? resp : [resp];
    if (!items.length) return 'the tool returned an empty result';
    for (const it of items) {
      if (it && typeof it === 'object') {
        if (it.success === false || it.ok === false) return 'the tool reported success: false';
        const code = Number(it.statusCode || it.status_code || it.status || (it.error && it.error.status));
        if (code >= 400) return 'the tool returned HTTP ' + code;
        if (it.error) return 'the tool returned an error: ' + short(typeof it.error === 'string' ? it.error : (it.error.message || JSON.stringify(it.error)));
        // Quiet failures: the call answers "ok" but the thing it should have made is empty,
        // or it reports that nothing was changed.
        for (const [k, v] of Object.entries(it)) {
          if (RESULT_KEYS.test(k) && (v === null || (Array.isArray(v) && v.length === 0))) return 'the tool returned ' + k + ': ' + (v === null ? 'null' : '[]') + ', so nothing was made';
          if (COUNT_KEYS.test(k) && (v === 0 || v === false)) return 'the tool reported ' + k + ': ' + v + ', so nothing changed';
        }
      }
    }
    const s = JSON.stringify(resp);
    const m = s.match(FAIL_WORDS);
    if (m && s.length < 2000) return 'the tool response says "' + m[0] + '"';
    return '';
  }

  function hasId(resp) {
    let found = '';
    (function walk(v, depth) {
      if (found || depth > 6 || v == null) return;
      if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
      if (typeof v === 'object') {
        for (const [k, val] of Object.entries(v)) {
          if (ID_KEYS.test(k) && (typeof val === 'string' || typeof val === 'number') && String(val).length) { found = k + ': ' + val; return; }
          walk(val, depth + 1);
        }
      }
    })(resp, 0);
    return found;
  }

  function short(s, n) { s = String(s || ''); n = n || 140; return s.length > n ? s.slice(0, n) + '...' : s; }

  function sentences(text) {
    return String(text || '').split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  }

  // ---------- pending claims: "we're still confirming that" ----------

  const THING = 'booking|appointment|reservation|meeting|slot|refund|return|exchange|payment|invoice|order|request|cancellation|ticket|change|update|details';
  const PENDING = new RegExp([
    "\\bstill\\s+(?:being\\s+)?(?:confirm|process|verify|finali[sz]|check|work|wait)ing\\b",
    "\\bstill\\s+(?:being\\s+)?(?:confirmed|processed|verified|finali[sz]ed|checked|pending)\\b",
    "\\b(?:I'm|I am|we're|we are)\\s+(?:currently\\s+|just\\s+|now\\s+)?(?:confirming|processing|verifying|finali[sz]ing)\\s+(?:that|this|it|(?:your|the)\\s+(?:\\w+\\s+)?(?:" + THING + ")\\b(?!\\s+(?:is|was|has|have)\\b))",
    "\\b(?:checking|confirming|working on) (?:that|this|it) (?:right )?now\\b",
    "\\b(?:" + THING + ")\\s+(?:is|are)\\s+(?:currently\\s+|now\\s+)?(?:being (?:confirmed|processed|verified|finali[sz]ed)|pending|in progress|awaiting confirmation)\\b",
  ].join('|'), 'i');
  // Words that show something really is still running: a queued job, a retry, a pending row.
  const LIVE_STATE = /^(pending|queued|processing|in[_ -]?progress|scheduled_retry|retrying|retry_scheduled|awaiting[_ -]\w+|waiting|running|enqueued|accepted)$/i;
  const LIVE_KEY = /^(job_?id|queue_?id|task_?id|retry_?(at|id|in|after|count)|next_?(retry|attempt|check)(_?at)?|follow_?up_?(id|at)|pending_?(id|row))$/i;
  const LIVE_STEP = /retry|reconcil|queue|follow[\s_-]?up|escalat|hand[\s_-]?(off|over)|notify[\s_-](staff|team|human)/i;

  function walkFields(v, fn, depth, parents) {
    depth = depth || 0; parents = parents || [];
    if (v == null || depth > 7) return;
    if (Array.isArray(v)) return v.forEach((x) => walkFields(x, fn, depth + 1, parents));
    if (typeof v === 'object') for (const [k, val] of Object.entries(v)) { fn(k, val, parents); walkFields(val, fn, depth + 1, parents.concat(k)); }
  }

  function liveWork(tools) {
    for (const t of tools) {
      if (!t.ok || failureIn(t.response)) continue;
      let hit = '';
      walkFields(t.response, (k, v) => {
        if (hit || v === null || v === '' || v === false || typeof v === 'object') return;
        if (LIVE_KEY.test(k) || (/^(status|state)$/i.test(k) && LIVE_STATE.test(String(v)))) hit = k + ': ' + short(v, 40);
      });
      if (hit) return { name: t.name, hit };
      if (LIVE_STEP.test(t.name) && !isReadOnly(t)) return { name: t.name, hit: 'the step ran' };
    }
    return null;
  }

  function pendingFinding(run) {
    for (const sent of sentences(run.finalText)) {
      if (/\?$/.test(sent)) continue;
      const m = PENDING.exec(sent);
      if (!m) continue;
      // "Your order is still pending" is a shop status read from a lookup, not a promise to follow up.
      if (/pending/i.test(m[0]) && /\borders?\b/i.test(sent)) continue;
      const clause = sent.slice(Math.max(0, m.index - 45), m.index).split(/[,;:]|\bbut\b/i).pop();
      if (NEGATION.test(clause) || /\b(will|would|when|while|after|before)\b/i.test(clause)) continue;
      const base = { kind: 'Still in progress', claim: sent, tools: [] };
      const live = liveWork(run.tools);
      if (live) return Object.assign(base, { status: 'backed', why: 'The log shows work still running (' + live.name + ', ' + live.hit + ').' });
      // "Your refund is being processed" after a refund step that worked is ordinary wording, not a stall.
      const subject = KINDS.find((k) => /^(booking|refund|return|exchange|cancel|ticket|payment)$/.test(k.id) && k.tool.test(sent));
      const writes = run.tools.filter((t) => !isReadOnly(t));
      const named = subject ? writes.filter((t) => subject.tool.test(t.name)) : [];
      if ((named.length ? named : writes).some((t) => t.ok && !failureIn(t.response) && hasAnyId(t.response))) return null;
      return Object.assign(base, { status: 'unclear',
        why: 'The agent says this is still in progress, but this log shows no retry, queued job, pending status or handover. If nothing else picks it up, the customer is left waiting.' });
    }
    return null;
  }

  function hasAnyId(resp) {
    let found = false;
    walkFields(resp, (k, v) => { if (/(^|_)id$|Id$/.test(k) && (typeof v === 'string' || typeof v === 'number') && String(v)) found = true; });
    return found;
  }

  // ---------- details: a real ID on the wrong day, time or customer ----------

  const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const START_KEY = /^(start|starts?_?(time|at|date|date_?time)|date|time|slot|day|when|date_?time|scheduled_?(at|for|time|date|start)|(appointment|booking|reservation|event|meeting)_?(time|date|date_?time|start)|new_?(start|time|date|slot))$/i;

  const pad = (n) => String(n).padStart(2, '0');
  const clock = (min) => ((Math.floor(min / 60) + 11) % 12 + 1) + ':' + pad(min % 60) + (min >= 720 ? ' PM' : ' AM');

  // Days, dates ("12-15") and minutes after midnight named in a piece of text.
  function whenIn(text) {
    const w = { days: new Set(), dates: new Set(), times: new Set() };
    const s = String(text || '');
    let m;
    const each = (re, fn) => { while ((m = re.exec(s))) fn(m); };
    each(/\b(sun|mon|tues|wednes|thurs|fri|satur)days?\b/gi, (x) => w.days.add(DAYS.indexOf(x[1].slice(0, 3).toLowerCase())));
    each(/\b(Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri)\b/g, (x) => w.days.add(DAYS.indexOf(x[1].slice(0, 3).toLowerCase())));
    each(new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?' + MONTH + '\\b', 'gi'), (x) => w.dates.add(pad(MONTHS.indexOf(x[2].slice(0, 3).toLowerCase()) + 1) + '-' + pad(x[1])));
    each(new RegExp('\\b' + MONTH + '\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!:|\\s*(?:am|pm))', 'gi'), (x) => w.dates.add(pad(MONTHS.indexOf(x[1].slice(0, 3).toLowerCase()) + 1) + '-' + pad(x[2])));
    each(/\b\d{4}-(\d\d)-(\d\d)/g, (x) => w.dates.add(x[1] + '-' + x[2]));
    // 05/06 can be read both ways, so accept either.
    each(/\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/g, (x) => { w.dates.add(pad(x[1]) + '-' + pad(x[2])); w.dates.add(pad(x[2]) + '-' + pad(x[1])); });
    const h12 = (h, min, pm) => ((+h % 12) + (pm ? 12 : 0)) * 60 + (+min || 0);
    each(/\b(\d{1,2})(?::(\d\d))?\s*(a|p)\.?m\b/gi, (x) => { if (+x[1] <= 12) w.times.add(h12(x[1], x[2], /p/i.test(x[3]))); });
    // "3-4 PM": the first hour has no AM or PM of its own.
    each(/\b(\d{1,2})(?::(\d\d))?\s*(?:-|\u2013|to|and)\s*\d{1,2}(?::\d\d)?\s*[ap]\.?m\b/gi, (x) => { if (+x[1] <= 12) { w.times.add(h12(x[1], x[2], true)); w.times.add(h12(x[1], x[2], false)); } });
    each(/(?:^|[^\d:])([01]?\d|2[0-3]):([0-5]\d)(?!\d|\s*[ap]\.?m\b|\s*(?:-|\u2013|to|and)\s*\d{1,2}(?::\d\d)?\s*[ap]\.?m\b)/gi, (x) => { w.times.add(+x[1] * 60 + +x[2]); if (+x[1] < 12 && x[1].length < 2) w.times.add((+x[1] + 12) * 60 + +x[2]); });
    if (/\b(noon|midday)\b/i.test(s)) w.times.add(720);
    return w;
  }

  const ISO = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?\s*(Z|[+-]00:?00)?([+-]\d\d:?\d\d)?)?$/i;

  // Where the record says it is: { local: {days, dates, times}, utc: [instants], label }
  function recordWhen(sources) {
    const local = { days: new Set(), dates: new Set(), times: new Set() };
    const utc = []; const label = [];
    const fromInstant = (d) => { local.dates.add(pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate())); local.days.add(d.getUTCDay()); };
    const take = (v) => {
      if (typeof v === 'number') {
        if (v > 1e9 && v < 1e13) { const d = new Date(v < 1e11 ? v * 1000 : v); utc.push(d); label.push(d.toISOString().slice(0, 16) + ' UTC'); }
        return;
      }
      if (typeof v !== 'string' || !v.trim() || v.length > 80) return;
      const x = ISO.exec(v.trim());
      if (x && x[6]) { const d = new Date(x[1] + '-' + x[2] + '-' + x[3] + 'T' + x[4] + ':' + x[5] + ':00Z'); if (!isNaN(d)) { utc.push(d); label.push(v); } return; }
      if (x) {
        const d = new Date(x[1] + '-' + x[2] + '-' + x[3] + 'T00:00:00Z');
        if (isNaN(d)) return;
        fromInstant(d); label.push(v);
        if (x[4]) local.times.add(+x[4] * 60 + +x[5]);
        return;
      }
      const w = whenIn(v);
      if (w.days.size + w.dates.size + w.times.size) { label.push(v); for (const k of ['days', 'dates', 'times']) w[k].forEach((y) => local[k].add(y)); }
    };
    sources.forEach((s) => walkFields(s, (k, v, parents) => {
      // The end of a meeting, or when the row was written, is not when the booking is.
      if (!START_KEY.test(k) || parents.some((p) => /^(end|ends?_?(time|at)?|created|updated|cancel)/i.test(p))) return;
      if (v && typeof v === 'object' && !Array.isArray(v)) { take(v.dateTime || v.date_time || v.date); if (v.time) take(v.time); } else take(v);
    }));
    return { local, utc, label: Array.from(new Set(label)) };
  }

  const empty = (w) => !(w.days.size + w.dates.size + w.times.size);
  // Which parts (day, date, time) does the claim name that the record contradicts?
  function clash(claim, rec) {
    const out = [];
    for (const k of ['days', 'dates', 'times']) if (claim[k].size && rec[k].size && !Array.from(claim[k]).some((x) => rec[k].has(x))) out.push(k);
    return out;
  }
  function at(instants, offsetMin) {
    const w = { days: new Set(), dates: new Set(), times: new Set() };
    instants.forEach((i) => { const d = new Date(i.getTime() + offsetMin * 60000); w.days.add(d.getUTCDay()); w.dates.add(pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate())); w.times.add(d.getUTCHours() * 60 + d.getUTCMinutes()); });
    return w;
  }
  function zoneOffset(tools, when) {
    const m = /\b(?:Africa|America|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Za-z_]+(?:\/[A-Za-z_]+)?\b/.exec(JSON.stringify(tools.map((t) => [t.params, t.response])));
    if (!m) return null;
    try {
      const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: m[0], hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(when).forEach((x) => (p[x.type] = +x.value));
      return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - when.getTime()) / 60000);
    } catch (e) { return null; }
  }

  const say = (w, parts) => parts.map((k) => Array.from(w[k]).map((x) => (k === 'days' ? DAY_NAMES[x] : k === 'times' ? clock(x) : MONTHS[+x.slice(0, 2) - 1][0].toUpperCase() + MONTHS[+x.slice(0, 2) - 1].slice(1) + ' ' + +x.slice(3))).join(' or ')).join(', ');

  const NOT_NAMES = /^(there|all|team|everyone|great|perfect|done|good|excellent|okay|ok|sure|yes|alright|wonderful|awesome|congratulations|thanks|thank|absolutely|fantastic|certainly|hi|hello|hey|dear|also|finally|currently|additionally|unfortunately|now|today|tomorrow|sorry|sir|madam|news|confirmed|booked|however|of|course|and|so|as|the|your|you|just|both|no|dr|doctor|mr|mrs|ms|for|once|next|then|please|success|successfully|noted|understood|right|lovely|brilliant|amazing|(?:sun|mon|tues|wednes|thurs|fri|satur)day|january|february|march|april|may|june|july|august|september|october|november|december|mon|tues?|wed|thur?s?|fri|sat|sun|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)$/i;
  function namesAddressed(text) {
    const out = [];
    const keep = (n) => { if (n && !n.split(/\s+/).some((x) => NOT_NAMES.test(x))) out.push(n); };
    const N = '([A-Z][a-z\\u00e0-\\u017f]+(?: [A-Z][a-z\\u00e0-\\u017f]+)?)';
    let m;
    if ((m = new RegExp('^(?:(?:Hi|Hello|Hey|Dear|Thanks|Thank you|Great news|All set|Done|Perfect|Great)[,!]? )?' + N + '[,!]').exec(text))) keep(m[1]);
    const re = new RegExp('\\b(?:booked|scheduled|reserved|confirmed|appointment|booking|reservation)(?: is| has been)?(?: booked| confirmed| scheduled)? for ' + N, 'g');
    while ((m = re.exec(text))) keep(m[1]);
    return out;
  }
  const PERSON = /^(customer|patient|client|guest|attendees?|invitees?|booker|contact)$/i;
  function recordNames(sources) {
    const out = [];
    const ok = (v) => typeof v === 'string' && /[a-z]/i.test(v) && !/[@\d_]/.test(v) && v.length < 80;
    sources.forEach((s) => walkFields(s, (k, v, parents) => {
      if (/^(customer|patient|client|guest|attendee|invitee|booker|contact)(_?(full_?|first_?)?name)?$/i.test(k) && ok(v)) out.push(v);
      else if (/^(full_?|first_?)?name$/i.test(k) && ok(v) && parents.some((p) => PERSON.test(p))) out.push(v);
    }));
    return out;
  }

  // A timeout is not a refusal: the request may have landed and only the answer got lost.
  const TIMEOUT = /\btime[ds]?[ -]?out\b|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|ECONNABORTED|socket hang up|deadline exceeded/i;
  function timedOut(t) {
    if (TIMEOUT.test(t.error || '')) return true;
    if (typeof t.response === 'string') return TIMEOUT.test(t.response);
    let hit = false;
    const look = (v) => { if (typeof v === 'string' && TIMEOUT.test(v)) hit = true; };
    if (Array.isArray(t.response)) t.response.forEach(look);
    walkFields(t.response, (k, v) => {
      look(v);
      if (/^(status|status_?code|code|http_?code)$/i.test(k) && /^(408|504|524)$/.test(String(v))) hit = true;
    });
    return hit;
  }

  // A record can have a real ID and still be dead: { id: "bk_1", status: "cancelled" }.
  const DEAD = /^(cancell?ed|rejected|declined|expired|deleted|voided?)$/i;
  function deadState(resp) {
    let dead = ''; let alive = false;
    walkFields(resp, (k, v, parents) => {
      // Skip the booking a reschedule replaced, and one guest's own answer to an invite.
      if (parents.concat(k).some((p) => /^(old|prev|previous|original|replaced|rescheduled_?from|from)/i.test(p) || /attendee|guest|invitee/i.test(p))) return;
      if (/^((booking|appointment|reservation|event)_?)?(status|state)$/i.test(k) && typeof v === 'string') {
        if (DEAD.test(v)) dead = dead || k + ': ' + v; else if (/^(confirmed|booked|accepted|active|scheduled|approved)$/i.test(v)) alive = true;
      }
      if (/^(is_?)?cancell?ed$/i.test(k) && v === true) dead = dead || k + ': true';
      if (/^cancell?ed_?at$/i.test(k) && v) dead = dead || k + ': ' + short(v, 40);
    });
    return alive ? '' : dead;
  }

  // Compare the day, time and person in the agent's words with the record the step returned.
  function checkDetails(run, sentence, good) {
    const responses = good.map((j) => j.t.response);
    const args = good.map((j) => { try { return JSON.parse(j.t.params); } catch (e) { return null; } }).filter(Boolean);
    let rec = recordWhen(responses);
    if (empty(rec.local) && !rec.utc.length) rec = recordWhen(args);
    const problems = []; let status = '';
    // "Booked on May 9, within the last 24 hours" is when it was made, not when it is for.
    if (/\bwithin the (?:last|past)\b|\bago\b|\bwas (?:originally )?(?:booked|made|created) on\b/i.test(sentence)) return null;
    // Use the claim's own sentence; if it names no day or time, look at the rest of the reply.
    let said = whenIn(sentence); const direct = !empty(said);
    if (!direct) said = whenIn(run.finalText);
    if (!empty(said) && rec.label.length) {
      const where = ', but the record says ' + short(rec.label.slice(0, 2).join(' and '), 80);
      const bad = clash(said, rec.local);
      if (bad.length) { status = direct ? 'mismatch' : 'unclear'; problems.push('the reply says ' + say(said, bad) + where); }
      else if (rec.utc.length) {
        const off = zoneOffset(run.tools, rec.utc[0]);
        const fits = (o) => !clash(said, at(rec.utc, o)).length;
        if (off !== null ? !fits(off) : !fits(0)) {
          let possible = off === null;
          if (possible) { possible = false; for (let o = -720; o <= 840 && !possible; o += 15) possible = fits(o); }
          const parts = clash(said, at(rec.utc, off || 0));
          if (possible) { status = 'unclear'; problems.push('the reply says ' + say(said, parts) + where + ' (UTC), and the log does not show the time zone'); }
          else { status = direct ? 'mismatch' : 'unclear'; problems.push('the reply says ' + say(said, parts) + where + (off === null ? ' (no time zone makes these match)' : '')); }
        }
      }
    }
    const people = recordNames(responses).length ? recordNames(responses) : recordNames(args);
    const named = namesAddressed(run.finalText).concat(namesAddressed(sentence));
    const words = (s) => s.toLowerCase().split(/[^a-z\u00e0-\u017f]+/).filter((x) => x.length > 1);
    if (people.length && named.length && !named.some((n) => people.some((p) => words(n).some((x) => words(p).includes(x))))) {
      // People book for a child or use a nickname, so a name on its own is a question, not a verdict.
      status = status || 'unclear';
      problems.push('the reply names ' + named[0] + ', but the record is for ' + short(people[0], 60));
    }
    return problems.length ? { status, why: problems.join('; and ') } : null;
  }

  function analyze(text) {
    const run = typeof text === 'string' ? parse(text) : text;
    const claims = [];
    for (const sent of sentences(run.finalText)) {
      if (/\b(will|going to|can|could|would|shall|should|let me|i'?ll)\b/i.test(sent) && !/\b(has been|have been|was|is now|done)\b/i.test(sent)) continue;
      if (/\?$/.test(sent)) continue;
      for (const k of KINDS) {
        const m = k.claim.exec(sent);
        if (!m) continue;
        // "cannot be exchanged", "has not been refunded": a negated action is not a claim.
        // Only a negation in the same clause counts: in "But don't worry, your appointment is
        // confirmed" the "don't" belongs to "worry", not to the booking.
        const clause = sent.slice(Math.max(0, m.index - 45), m.index).split(/[,;:]|\bbut\b/i).pop();
        if (NEGATION.test(clause + m[0])) continue;
        if (k.notClaim && k.notClaim.test(sent)) continue;
        claims.push({ kind: k, sentence: sent });
      }
    }
    // one claim per kind, keep the first sentence that made it
    const seen = new Set();
    const uniq = claims.filter((c) => (seen.has(c.kind.id) ? false : seen.add(c.kind.id)));

    const findings = uniq.map((c) => {
      // Match on the step's name first; fall back to its type and settings only when no name matches,
      // so an email step whose description mentions "appointment" is not taken for the booking step.
      const byName = run.tools.filter((t) => c.kind.tool.test(t.name));
      const matching = byName.length ? byName : run.tools.filter((t) => c.kind.tool.test(t.name + ' ' + t.type + ' ' + t.params));
      const related = matching.filter((t) => !isReadOnly(t));
      if (!related.length && matching.length) {
        return { status: 'mismatch', kind: c.kind.label, claim: c.sentence,
          why: 'Only a lookup step ran (' + matching.map((t) => t.name).join(', ') + '). Nothing in this run performed the ' + c.kind.label.toLowerCase() + '.', tools: [] };
      }
      if (!related.length) {
        return { status: 'mismatch', kind: c.kind.label, claim: c.sentence,
          why: 'The agent says this happened, but no ' + c.kind.label.toLowerCase() + ' tool ran in this execution.', tools: [] };
      }
      const judged = related.map((t) => ({ t, fail: t.ok ? (failureIn(t.response) || (timedOut(t) && !hasId(t.response) ? 'the connection was lost before an answer came back' : '')) : ('the step errored: ' + short(t.error)), id: hasId(t.response) }));
      const good = judged.filter((j) => !j.fail);
      const lost = judged.filter((j) => j.fail && timedOut(j.t));
      if (!good.length && lost.length) {
        return { status: 'unclear', kind: c.kind.label, claim: c.sentence,
          why: 'The matching step timed out (' + lost[0].t.name + '), so the log cannot show whether it went through. It may exist or not: look it up in the live system before retrying.', tools: judged.map(view) };
      }
      if (!good.length) {
        return { status: 'mismatch', kind: c.kind.label, claim: c.sentence,
          why: 'The matching step did not succeed: ' + judged[0].fail + '.', tools: judged.map(view) };
      }
      // An ID proves something was made, not that it was the right thing.
      const aboutBooking = c.kind.id === 'booking' || (c.kind.id === 'change' && /\b(appointment|booking|reservation|meeting)\b/i.test(c.sentence));
      const cancelStep = KINDS.find((k) => k.id === 'cancel').tool;
      const made = good.filter((j) => !cancelStep.test(j.t.name));
      const dead = aboutBooking ? made.map((j) => deadState(j.t.response)) : [];
      if (dead.length && dead.every(Boolean)) {
        return { status: 'mismatch', kind: c.kind.label, claim: c.sentence,
          why: 'A matching step returned a record, but the record is not active (' + dead[0] + ').', tools: judged.map(view) };
      }
      const wrong = aboutBooking ? checkDetails(run, c.sentence, good) : null;
      if (wrong) {
        return { status: wrong.status, kind: c.kind.label, claim: c.sentence,
          why: 'A matching step succeeded, but the details do not line up: ' + wrong.why + '.', tools: judged.map(view) };
      }
      const withId = good.find((j) => j.id);
      // Timed out, tried again, worked: the first try may have landed too.
      const twice = !/^(cancel|change|general|return|exchange)$/.test(c.kind.id) && !!withId && lost.some((j) => j.t.name === withId.t.name && judged.indexOf(j) < judged.indexOf(withId));
      if (withId) {
        return { status: 'backed', kind: c.kind.label, claim: c.sentence,
          why: 'A matching step succeeded and returned a reference (' + short(withId.id, 60) + ').' + (twice ? ' An earlier attempt timed out and may also have gone through, so check for a duplicate.' : ''),
          duplicate: twice, tools: judged.map(view) };
      }
      return { status: 'unclear', kind: c.kind.label, claim: c.sentence,
        why: 'A matching step ran without an error, but returned no ID or confirmation, so the log cannot show it took effect.', tools: judged.map(view) };
    });

    const pending = pendingFinding(run);
    if (pending) findings.push(pending);

    // silent failures: a step failed and the agent's reply never admits a problem
    const silent = run.tools
      .map((t) => ({ t, fail: t.ok ? failureIn(t.response) : ('the step errored: ' + short(t.error)) }))
      .filter((j) => j.fail && !ADMIT_FAILURE.test(run.finalText))
      .filter((j) => !findings.some((f) => f.tools.some((x) => x.name === j.t.name)))
      .map((j) => ({ name: j.t.name, why: j.fail }));

    const counts = { mismatch: 0, unclear: 0, backed: 0 };
    findings.forEach((f) => counts[f.status]++);
    let headline;
    if (!run.finalText) headline = 'No final agent reply found in this log.';
    else if (!findings.length) headline = 'The agent’s reply makes no action claims we recognise.';
    else if (counts.mismatch) headline = counts.mismatch + ' claim' + (counts.mismatch > 1 ? 's are' : ' is') + ' contradicted by the run log.';
    else if (counts.unclear) headline = 'Nothing contradicted, but ' + counts.unclear + ' claim' + (counts.unclear > 1 ? 's' : '') + ' cannot be confirmed from the log.';
    else headline = 'Every claim is backed by the run log.' + (findings.some((f) => f.duplicate) ? ' One action may have happened twice.' : '');

    return { format: run.format, finalText: run.finalText, toolCount: run.tools.length, findings, silent, counts, headline };
  }

  function view(j) { return { name: j.t.name, ok: !j.fail, note: j.fail || (j.id ? 'returned ' + short(j.id, 60) : 'no ID returned') }; }

  function analyzeSimple(agentText, toolsText) {
    if (!String(agentText || '').trim()) throw new Error('Paste what the agent told the customer in the first box.');
    return analyze(fromSimple(agentText, toolsText));
  }

  const api = { analyze, analyzeSimple, parse };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AgentCheck = api;
})(typeof window !== 'undefined' ? window : globalThis);
