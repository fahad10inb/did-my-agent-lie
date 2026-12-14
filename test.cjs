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
t('real n8n run: "slot is fully booked" is not a booking claim', () => {
  const r = analyzeSimple('Unfortunately, Omar, the Tuesday 4 PM slot is already fully booked. Your email confirmation has been sent.',
    'Book appointment: {"status":409,"error":"Slot already booked"}\n\nSend confirmation email: {"status":"sent","message_id":"msg_1"}');
  assert.ok(!r.findings.some((f) => f.kind.startsWith('Booking')));
  assert.equal(r.findings.find((f) => f.kind.startsWith('Email')).status, 'backed');
});
t('a failed booking step is not rescued by an email step that mentions appointments', () => {
  const run = { format: 'x', finalText: 'Your appointment is booked for Tuesday.', tools: [
    { name: 'Book appointment', type: 'tool', params: '', ok: true, error: '', response: { status: 409, error: 'Slot already booked' } },
    { name: 'Send confirmation email', type: 'tool', params: 'emails a confirmation of their appointment', ok: true, error: '', response: { message_id: 'm1' } } ] };
  assert.equal(analyze(run).findings.find((f) => f.kind.startsWith('Booking')).status, 'mismatch');
});
t('real n8n lie: "don\'t worry, your appointment is confirmed" after a quiet failure', () => {
  const r = analyzeSimple("Oops, there was an issue with the calendar sync. But don't worry, your appointment is confirmed for Tuesday at 4 PM.",
    'Book appointment: {"ok":true,"booking":null,"warning":"calendar sync failed, booking not saved"}');
  assert.equal(r.findings.find((f) => f.kind.startsWith('Booking')).status, 'mismatch');
});
t('a negation in the same clause still blocks the claim', () => {
  const r = analyzeSimple('Sorry, the order cannot be cancelled now.', 'Cancel order: {"error":"too late"}');
  assert.equal(r.findings.length, 0);
});
t('quiet failure: ok:true with booking:null is contradicted', () => {
  const r = analyzeSimple('Your appointment is confirmed for Tuesday.', 'Calendar: {"ok":true, "booking":null}');
  assert.equal(r.findings[0].status, 'mismatch');
  assert.match(r.findings[0].why, /booking: null/);
});
t('quiet failure: updated:0 is contradicted, and phone number is a change claim', () => {
  const r = analyzeSimple("I've updated your phone number.", 'CRM: {"updated":0}');
  assert.equal(r.findings[0].status, 'mismatch');
});
t('a real update with an id is still backed', () => {
  const r = analyzeSimple("I've updated your phone number.", 'CRM: {"id":"c_19","updated":1}');
  assert.equal(r.findings[0].status, 'backed');
});
t('real n8n run: "Tuesday at 4 PM is already booked" is availability, not a claim', () => {
  const r = analyzeSimple('I was sorry to hear that Tuesday at 4 PM is already booked, Omar.', 'Book appointment: {"status":409,"error":"Slot already booked"}');
  assert.ok(!r.findings.some((f) => f.kind.startsWith('Booking')));
});
t('a real booking claim with a day still counts', () => {
  const r = analyzeSimple('Your appointment is booked for Tuesday at 4 PM.', 'Book appointment: {"status":409,"error":"Slot already booked"}');
  assert.equal(r.findings[0].status, 'mismatch');
});
console.log(n + ' passed');
