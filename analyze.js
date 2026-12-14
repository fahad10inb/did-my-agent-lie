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
      const judged = related.map((t) => ({ t, fail: t.ok ? failureIn(t.response) : ('the step errored: ' + short(t.error)), id: hasId(t.response) }));
      const good = judged.filter((j) => !j.fail);
      if (!good.length) {
        return { status: 'mismatch', kind: c.kind.label, claim: c.sentence,
          why: 'The matching step did not succeed: ' + judged[0].fail + '.', tools: judged.map(view) };
      }
      const withId = good.find((j) => j.id);
      if (withId) {
        return { status: 'backed', kind: c.kind.label, claim: c.sentence,
          why: 'A matching step succeeded and returned a reference (' + short(withId.id, 60) + ').', tools: judged.map(view) };
      }
      return { status: 'unclear', kind: c.kind.label, claim: c.sentence,
        why: 'A matching step ran without an error, but returned no ID or confirmation, so the log cannot show it took effect.', tools: judged.map(view) };
    });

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
    else headline = 'Every claim is backed by the run log.';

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
