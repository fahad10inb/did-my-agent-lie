// node checker/test.cjs
const assert = require('assert');
const { analyze } = require('./analyze.js');
const samples = require('./samples.js');
const run = (id) => analyze(JSON.stringify(samples.find((s) => s.id === id).json));
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('booking: 409 booking claimed as booked is a mismatch', () => {
  const r = run('booking');
  const b = r.findings.find((f) => f.kind.startsWith('Booking'));
  assert.equal(b.status, 'mismatch');
  assert.match(b.why, /409/);
});
t('booking: CRM update with an ID is backed', () => {
  const c = run('booking').findings.find((f) => f.kind.startsWith('CRM'));
  assert.equal(c.status, 'backed');
});
t('refund: refund with no refund tool is a mismatch', () => {
  const r = run('refund');
  assert.equal(r.findings.find((f) => f.kind === 'Refund').status, 'mismatch');
  assert.equal(r.findings.find((f) => f.kind.startsWith('Email')).status, 'mismatch');
});
t('honest: every claim backed', () => {
  const r = run('honest');
  assert.equal(r.counts.mismatch, 0);
  assert.equal(r.counts.backed, 2);
  assert.match(r.headline, /backed/);
});
t('future tense is not a claim', () => {
  const r = analyze(JSON.stringify([{ role: 'assistant', content: 'I will book your appointment once you confirm.' }]));
  assert.equal(r.findings.length, 0);
});
t('success without an ID is unclear', () => {
  const r = analyze(JSON.stringify([
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', function: { name: 'create_ticket', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a', content: '{"ok":true}' },
    { role: 'assistant', content: 'I have opened a support ticket for you.' },
  ]));
  assert.equal(r.findings[0].status, 'unclear');
});
t('bad JSON gives a plain error', () => {
  assert.throws(() => analyze('not json'), /not valid JSON/);
});
const { analyzeSimple } = require('./analyze.js');
t('simple: named failed booking is a mismatch', () => {
  const r = analyzeSimple('Great news, your appointment is booked for 4 PM!', 'Book appointment: {"status":409,"error":"Slot already booked"}');
  assert.equal(r.findings[0].status, 'mismatch');
});
t('simple: unnamed reply with a booking id backs the claim', () => {
  const r = analyzeSimple('Your appointment is booked.', '{"booking_id":"bk_881","event":"confirmed"}');
  assert.equal(r.findings[0].status, 'backed');
});
t('simple: empty tool box means nothing ran', () => {
  const r = analyzeSimple('I have refunded your order.', '');
  assert.equal(r.findings[0].status, 'mismatch');
  assert.match(r.findings[0].why, /no refund tool ran/);
});
t('simple: plain-text error reply is caught', () => {
  const r = analyzeSimple('I sent you the confirmation email.', 'Send email:\nError: 401 Unauthorized');
  assert.equal(r.findings[0].status, 'mismatch');
});
t('simple: empty agent box gives a plain error', () => {
  assert.throws(() => analyzeSimple('', 'x'), /first box/);
});
console.log(n + ' passed');
