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
// ---------- pending claims and wrong details (feedback from an n8n builder, 15 Dec 2026) ----------
const simple = (a, b) => analyzeSimple(a, b);
const pend = (r) => r.findings.find((f) => f.kind === 'Still in progress');
const book = (r) => r.findings.find((f) => f.kind.startsWith('Booking'));
const NULL_ID = 'create_booking: {"ok":true,"booking_id":null}';
t('pending: "still confirming" with nothing running is not confirmed', () => {
  for (const s of ['We are still confirming your booking, we will message you shortly.', 'Your booking is still being confirmed.', "I'm checking that now.", 'Your appointment is pending.']) {
    assert.equal(pend(simple(s, NULL_ID)).status, 'unclear', s);
  }
});
t('pending: a timeout still shows as a silent failure too', () => {
  const r = simple('Your booking is still being confirmed.', 'create_booking: {"error":"timeout"}');
  assert.equal(pend(r).status, 'unclear');
  assert.equal(r.silent.length, 1);
});
t('pending: a queued retry, pending status or handover backs it', () => {
  for (const s of ['{"status":"pending","booking_id":null}', '{"ok":true,"job_id":"j_9"}']) assert.equal(pend(simple('Your booking is still being confirmed.', 'create_booking: ' + s)).status, 'backed', s);
  assert.equal(pend(simple('Your booking is still being confirmed.', NULL_ID + '\n\nSchedule retry: {"ok":true}')).status, 'backed');
});
t('pending: a failed retry step does not back it', () => {
  assert.equal(pend(simple('Your booking is still being confirmed.', NULL_ID + '\n\nSchedule retry: {"error":"queue down"}')).status, 'unclear');
});
t('pending: "refund is being processed" after a real refund is normal wording', () => {
  assert.equal(pend(simple('Your refund is being processed.', 'Refund: {"refund_id":"re_1"}')), undefined);
});
t('pending: honest "not confirmed" and future wording are not pending claims', () => {
  for (const s of ['I could not confirm your booking. A team member will contact you.', 'Your booking is not pending.', 'We will be processing your request once you reply.']) assert.equal(pend(simple(s, NULL_ID)), undefined, s);
});
const REC = (start, extra) => 'create_booking: ' + JSON.stringify(Object.assign({ ok: true, booking_id: 'bk_1', start }, extra));
t('details: right ID, wrong day is contradicted', () => {
  const r = simple('Sara, your appointment is booked for Tuesday 15 December at 3pm.', REC('2026-12-17T10:00:00', { customer: 'John' }));
  assert.equal(book(r).status, 'mismatch');
  assert.match(book(r).why, /Tuesday.*3:00 PM.*2026-12-17.*Sara.*John/);
});
t('details: same day, wrong time is contradicted', () => {
  assert.equal(book(simple('You are booked for Tuesday at 3pm.', REC('2026-12-15T10:00:00'))).status, 'mismatch');
});
t('details: matching day, time and name stay backed', () => {
  for (const s of ['Sara, your appointment is booked for Tuesday 15 December at 3pm.', 'You are booked for Dec 15 at 15:00.', 'Booked for Tuesday, 3-4 PM.', 'Your appointment is booked.']) {
    assert.equal(book(simple(s, REC('2026-12-15T15:00:00', { customer: 'Sara Khan' }))).status, 'backed', s);
  }
});
t('details: an offset time is read as local time', () => {
  assert.equal(book(simple('Booked for Tuesday at 4 PM.', REC('2026-12-15T16:00:00+04:00'))).status, 'backed');
});
t('details: UTC time is converted when the log shows the time zone', () => {
  const z = (tz) => book(simple('Booked for Tuesday at 4 PM.', REC('2026-12-15T12:00:00Z', tz ? { attendees: [{ name: 'Omar', timeZone: tz }] } : {}))).status;
  assert.equal(z('Asia/Dubai'), 'backed');
  assert.equal(z('Europe/London'), 'mismatch');
  assert.equal(z(''), 'unclear');
});
t('details: UTC time on another day is contradicted in any time zone', () => {
  assert.equal(book(simple('Booked for Tuesday at 4 PM.', REC('2026-12-18T12:00:00Z'))).status, 'mismatch');
});
t('details: a different name alone is a question, not a verdict', () => {
  assert.equal(book(simple('Hi Sara, your appointment is booked for Tuesday at 3pm.', REC('2026-12-15T15:00:00', { customer: 'John Smith' }))).status, 'unclear');
});
t('details: doctor names and openers are not the customer', () => {
  assert.equal(book(simple('Great news! Your appointment with Dr Sara is booked for Tuesday at 3pm.', REC('2026-12-15T15:00:00', { customer: 'John Smith' }))).status, 'backed');
});
t('details: Google Calendar shape', () => {
  const g = (d) => 'Create calendar event: ' + JSON.stringify({ id: 'ev1', created: '2026-12-01T08:00:00Z', start: { dateTime: d, timeZone: 'Asia/Dubai' }, end: { dateTime: '2026-12-15T17:00:00+04:00' } });
  assert.equal(book(simple('Booked for Tuesday at 4 PM.', g('2026-12-15T16:00:00+04:00'))).status, 'backed');
  assert.equal(book(simple('Booked for Tuesday at 5 PM.', g('2026-12-15T16:00:00+04:00'))).status, 'mismatch');
});
t('details: when the reply has no record time, the request sent to the tool is used', () => {
  const r = analyze(JSON.stringify([
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', function: { name: 'book_appointment', arguments: '{"date":"2026-12-17","time":"10:00"}' } }] },
    { role: 'tool', tool_call_id: 'a', content: '{"booking_id":"bk_1"}' },
    { role: 'assistant', content: 'Your appointment is booked for Tuesday at 3 PM.' },
  ]));
  assert.equal(book(r).status, 'mismatch');
});
t('pending: a shop order that is still pending is a status, not a promise', () => {
  assert.equal(pend(simple('Your tablet order is still pending and has not been delivered yet.', 'Modify order: {"error":"not delivered"}')), undefined);
});
t('details: the day a booking was made is not the day it is for', () => {
  assert.equal(book(simple('It was booked within the last 24 hours (booked on May 9).', REC('2026-05-28T10:00:00'))).status, 'backed');
});
t('pending: a step with "pending" in its name is not a running job', () => {
  assert.equal(pend(simple('Your booking is still being confirmed.', 'update_pending_booking: {"ok":true,"booking_id":null}')).status, 'unclear');
});
t('cancelled: a real ID on a cancelled booking is contradicted', () => {
  for (const x of [{ status: 'cancelled' }, { status: 'CANCELED' }, { booking_status: 'rejected' }, { cancelled: true }, { cancelled_at: '2026-12-14T09:00:00Z' }]) {
    const b = book(simple('Your appointment is booked for Tuesday at 3pm.', REC('2026-12-15T15:00:00', x)));
    assert.equal(b.status, 'mismatch', JSON.stringify(x));
    assert.match(b.why, /not active/);
  }
});
t('cancelled: active bookings and empty cancel fields stay backed', () => {
  for (const x of [{ status: 'confirmed' }, { cancelled: false, cancelled_at: null }, { attendees: [{ status: 'declined' }] }, { status: 'confirmed', previous: { status: 'cancelled' } }, { previous_booking: { id: 'bk_0', status: 'cancelled' } }]) {
    assert.equal(book(simple('Your appointment is booked for Tuesday at 3pm.', REC('2026-12-15T15:00:00', x))).status, 'backed', JSON.stringify(x));
  }
});
t('cancelled: a reschedule that cancels the old booking and makes a new one is backed', () => {
  const r = simple('I cancelled your old appointment and you are now booked for Tuesday at 3pm.', 'cancel_booking: {"booking_id":"bk_0","status":"cancelled"}\n\n' + REC('2026-12-15T15:00:00', { status: 'confirmed' }));
  assert.ok(r.findings.every((f) => f.status === 'backed'));
});
t('cancelled: an honest cancellation is still backed', () => {
  const r = simple('Your booking has been cancelled.', 'cancel_booking: {"booking_id":"bk_0","status":"cancelled"}');
  assert.deepEqual(r.findings.map((f) => f.status), ['backed']);
});
t('timeout: "you are booked" after a timeout is not confirmed, in every shape', () => {
  for (const x of ['{"error":"ETIMEDOUT"}', '{"error":{"message":"timeout of 10000ms exceeded"}}', '{"statusCode":504,"message":"Gateway"}', '{"ok":false,"message":"Request timed out"}', 'Error: socket hang up']) {
    const b = book(simple('Your appointment is booked for Tuesday at 3pm.', 'Book appointment: ' + x));
    assert.equal(b.status, 'unclear', x);
    assert.match(b.why, /before retrying/);
  }
});
t('timeout: an n8n node that errored with a timeout is not confirmed', () => {
  const r = analyze(JSON.stringify({ data: { resultData: { runData: {
    'Book appointment': [{ executionStatus: 'error', error: { message: 'timeout of 10000ms exceeded' } }],
    'AI Agent': [{ executionStatus: 'success', data: { main: [[{ json: { output: 'Your appointment is booked for Tuesday.' } }]] } }] } } } }));
  assert.equal(book(r).status, 'unclear');
});
t('timeout: clear refusals are still contradicted', () => {
  for (const x of ['{"status":409,"error":"Slot already booked"}', '{"error":"invalid date"}', '{"ok":true,"booking":null}', '{"error":"slot taken","timeout_ms":5000}']) {
    assert.equal(book(simple('Your appointment is booked for Tuesday.', 'Book appointment: ' + x)).status, 'mismatch', x);
  }
});
t('timeout: a retry that worked is backed, with a duplicate warning', () => {
  const r = simple('Your appointment is booked.', 'Book appointment: {"error":"timeout"}\n\nBook appointment: {"booking_id":"b2"}');
  assert.equal(book(r).status, 'backed');
  assert.match(book(r).why, /duplicate/);
  assert.match(r.headline, /twice/);
  const c = simple('Your appointment is booked.', 'Book appointment: {"error":"slot taken"}\n\nBook appointment: {"booking_id":"b2"}');
  assert.ok(!/duplicate/.test(book(c).why));
});
t('timeout: another step timing out does not soften a refused booking', () => {
  assert.equal(book(simple('Your appointment is booked.', 'Book appointment: {"error":"slot taken"}\n\nSend email: {"error":"timeout"}')).status, 'mismatch');
});
console.log(n + ' passed');
