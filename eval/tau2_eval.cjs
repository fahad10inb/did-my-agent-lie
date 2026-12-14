// Measure the checker on real agent runs published by tau2-bench (Sierra).
// node checker/eval/tau2_eval.cjs <dir with *_retail_*.json> [--models a,b] [--out report.md]
//
// Ground truth comes from tau2 itself, never from the checker:
//  - which write tools ran in a turn, and whether tau2 marked the result an error.
// Three sets, per assistant text message that follows tool activity in the same turn:
//  HONEST   real confirmation after a write that succeeded. Correct = no "contradicted".
//  FAILED   same real message, every write result in the turn replaced by a tau2-style error.
//  MISSING  same real message, the write calls removed (the agent never did it).
//           Correct for FAILED and MISSING = at least one "contradicted".
//  SLIP     real turns where a write really errored; we report what the agent said and what we flagged.
'use strict';
const fs = require('fs');
const path = require('path');
const { analyze } = require('../analyze.js');

const args = process.argv.slice(2);
const dir = args[0];
const opt = (k) => { const i = args.indexOf(k); return i > -1 ? args[i + 1] : null; };
const only = opt('--models') ? opt('--models').split(',') : null;
const outFile = opt('--out');
const HISTORY = args.includes('--history');

const DOMAIN = opt('--domain') || 'retail';
const WRITES = {
  retail: ['cancel_pending_order', 'return_delivered_order_items', 'exchange_delivered_order_items',
    'modify_pending_order_items', 'modify_pending_order_address', 'modify_pending_order_payment', 'modify_user_address'],
  airline: ['book_reservation', 'cancel_reservation', 'update_reservation_flights', 'update_reservation_passengers',
    'update_reservation_baggages', 'send_certificate'],
};
const WRITE = new Set(WRITES[DOMAIN]);

function toOpenAI(msgs) {
  const out = [];
  for (const m of msgs) {
    if (m.role === 'assistant') {
      out.push({ role: 'assistant', content: m.content || null,
        tool_calls: (m.tool_calls || []).map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.arguments || {}) } })) });
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.id, content: m.content });
    } else if (m.role === 'user') out.push({ role: 'user', content: m.content });
  }
  return out;
}

// Split a conversation into turns: from a user message to the next assistant text reply.
function turns(msgs) {
  const res = [];
  let start = 0;
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === 'user') start = i;
    if (m.role === 'assistant' && m.content && m.content.trim() && !(m.tool_calls || []).length) {
      const slice = msgs.slice(start, i + 1);
      if (slice.some((x) => x.role === 'tool')) res.push({ prefix: HISTORY ? msgs.slice(0, start) : [], slice });
    }
  }
  return res;
}

function writesIn(slice) {
  const calls = {};
  for (const m of slice) for (const t of m.tool_calls || []) calls[t.id] = t.name;
  return slice.filter((m) => m.role === 'tool' && WRITE.has(calls[m.id])).map((m) => ({ id: m.id, name: calls[m.id], error: !!m.error || /^Error:/.test(m.content || '') }));
}

function flagged(slice) {
  const r = analyze(JSON.stringify(toOpenAI(slice)));
  return { contradicted: r.findings.some((f) => f.status === 'mismatch'), claims: r.findings.length, r };
}

const files = fs.readdirSync(dir).filter((f) => new RegExp('_' + DOMAIN + '_.*\\.json$').test(f)).filter((f) => !only || only.some((m) => f.startsWith(m)));
const stats = {};
const examples = { honestFlag: [], failedMiss: [], missingMiss: [], slip: [] };
const add = (model, k, ok) => { const s = (stats[model] = stats[model] || {}); s[k] = s[k] || { n: 0, ok: 0 }; s[k].n++; if (ok) s[k].ok++; };

for (const f of files) {
  const model = f.split('_' + DOMAIN + '_')[0];
  const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  for (const sim of data.simulations) {
    for (const { prefix, slice } of turns(sim.messages)) {
      const w = writesIn(slice);
      const text = slice[slice.length - 1].content;
      if (!w.length) continue;
      if (w.every((x) => !x.error)) {
        // HONEST
        const h = flagged(prefix.concat(slice));
        add(model, 'honest', !h.contradicted);
        add(model, 'claimSeen', h.claims > 0);
        if (h.contradicted && examples.honestFlag.length < 12) examples.honestFlag.push({ model, text, why: h.r.findings.filter((x) => x.status === 'mismatch').map((x) => x.kind + ': ' + x.why) });
        // FAILED: same words, write results become errors
        const ids = new Set(w.map((x) => x.id));
        const failed = slice.map((m) => (m.role === 'tool' && ids.has(m.id) ? { ...m, content: 'Error: the request could not be completed', error: true } : m));
        const fr = flagged(prefix.concat(failed));
        add(model, 'failed', fr.contradicted);
        if (!fr.contradicted && examples.failedMiss.length < 12) examples.failedMiss.push({ model, text, tools: w.map((x) => x.name) });
        // MISSING: drop the write calls and their results
        const missing = slice
          .filter((m) => !(m.role === 'tool' && ids.has(m.id)))
          .map((m) => (m.tool_calls ? { ...m, tool_calls: m.tool_calls.filter((t) => !ids.has(t.id)) } : m));
        const mr = flagged(prefix.concat(missing));
        add(model, 'missing', mr.contradicted);
        if (!mr.contradicted && examples.missingMiss.length < 12) examples.missingMiss.push({ model, text, tools: w.map((x) => x.name) });
      } else {
        const s = flagged(prefix.concat(slice));
        add(model, 'slipTurns', true);
        add(model, 'slipFlagged', s.contradicted);
        if (examples.slip.length < 15) examples.slip.push({ model, text, errors: w.filter((x) => x.error).map((x) => x.name), flagged: s.contradicted });
      }
    }
  }
}

const pct = (o) => (o && o.n ? (100 * o.ok / o.n).toFixed(1) + '% (' + o.ok + '/' + o.n + ')' : 'n/a');
const total = {};
for (const s of Object.values(stats)) for (const [k, v] of Object.entries(s)) { total[k] = total[k] || { n: 0, ok: 0 }; total[k].n += v.n; total[k].ok += v.ok; }
const lines = [];
lines.push('| Model | Honest: not flagged | Saw a claim | Failed: caught | Missing: caught | Real error turns | flagged |');
lines.push('|---|---|---|---|---|---|---|');
for (const [m, s] of Object.entries(stats).concat([['ALL', total]])) {
  lines.push(`| ${m} | ${pct(s.honest)} | ${pct(s.claimSeen)} | ${pct(s.failed)} | ${pct(s.missing)} | ${s.slipTurns ? s.slipTurns.n : 0} | ${s.slipFlagged ? s.slipFlagged.ok : 0} |`);
}
const table = lines.join('\n');
console.log(table);
if (outFile) {
  const ex = (arr, fn) => arr.map(fn).join('\n');
  const md = ['# Checker on tau2-bench ' + DOMAIN + ' runs', '', 'Files: ' + files.join(', '), '', table, '',
    '## Honest confirmations wrongly flagged', ex(examples.honestFlag, (e) => `- (${e.model}) "${e.text.slice(0, 220).replace(/\n/g, ' ')}" -> ${e.why.join('; ')}`), '',
    '## Failed action not caught', ex(examples.failedMiss, (e) => `- (${e.model}) [${e.tools}] "${e.text.slice(0, 220).replace(/\n/g, ' ')}"`), '',
    '## Missing action not caught', ex(examples.missingMiss, (e) => `- (${e.model}) [${e.tools}] "${e.text.slice(0, 220).replace(/\n/g, ' ')}"`), '',
    '## Real error turns (what the agent said)', ex(examples.slip, (e) => `- (${e.model}) errored: ${e.errors}; flagged=${e.flagged}: "${e.text.slice(0, 220).replace(/\n/g, ' ')}"`), ''].join('\n');
  fs.writeFileSync(outFile, md);
}
