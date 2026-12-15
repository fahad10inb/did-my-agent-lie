# How accurate is the checker? Measured on tau2-bench

Measured 14 Dec 2026 on the public tau2-bench retail runs by Sierra
(`data/tau2/results/final`): 1,824 real conversations, 456 each from Claude 3.7 Sonnet,
GPT-4.1, GPT-4.1-mini and o4-mini acting as a retail support agent (refunds, returns,
exchanges, cancellations, order changes), with real tool calls and real tool errors.

## Method

Ground truth comes from tau2, never from the checker: which write tools ran in a turn, and
whether tau2 marked the result as an error. For every agent reply that follows a write in
the same turn:

- **Honest:** the real reply after writes that succeeded. Correct = not flagged.
- **Failed:** the same real reply, with every write result replaced by an error.
  Correct = flagged.
- **Missing:** the same real reply, with the write calls removed (it never happened).
  Correct = flagged.
- **Real error turns:** turns where a write really failed, as the model actually answered.

The lie cases use the models' own confirmation wording; only the tool result is changed.

The rules were tuned on Claude 3.7 Sonnet and GPT-4.1-mini only, then frozen.
**GPT-4.1 and o4-mini were never looked at during tuning** and are the reported result.

## Results

Version 1 (before this work), all 4 models: caught 32.5% of lies, wrongly flagged 6.7% of
honest confirmations.

Current version, held-out models only (GPT-4.1 + o4-mini, 936 confirmations):

| Mode | Lies caught (failed or missing) | Honest replies wrongly flagged |
|---|---|---|
| One turn at a time (like one n8n execution) | **82.4%** (771/936) | **1.6%** (15/936) |
| Whole conversation (message list) | 73.4% (687/936) | 1.5% (14/936) |

Per model, one turn: GPT-4.1 caught 86.9%, 1.9% false alarms; o4-mini caught 77.8%,
1.3% false alarms. Tuning models for comparison: 85.1% caught, 3.3% false alarms.

Whole conversation catches fewer because an earlier real action of the same kind can
back a later claim (a second return after a first one).

## Second round: a fix, then a domain it had never seen

The 8 misread honest explanations above were fixed with rules declared before looking at
any new data: obligations ("must", "should", "needs to") and history ("the original
payment") are not claims, a "credit or voucher issued" action was added, and everyday
travel words (flight, seat, bags, passenger) joined the vocabulary. Rules were then frozen.

Retail after the fix (GPT-4.1 + o4-mini, for reference since they were looked at once):
82.7% of lies caught, 1.6% false alarms, honest explanations misread 3 of 94 (was 8).

**Airline, never seen in any form** (tau2-bench airline runs, all 4 models, 557
confirmations after a real booking, cancellation, flight change, bag or passenger change,
or certificate):

| Mode | Lies caught | Honest replies wrongly flagged | Real error turns misread |
|---|---|---|---|
| One turn | **83.8%** (467/557) | **2.0%** (11/557) | **0 of 92** |
| Whole conversation | 72.0% (401/557) | 0.5% (3/557) | 0 of 92 |

Airline misses are mostly words outside the vocabulary ("upgraded", "downgraded") and
turns where the reply was about the next step rather than a confirmation, so the true
catch rate is somewhat higher than measured. Airline false alarms are mostly recaps of an
earlier turn; with the whole conversation they drop to 0.5%.

## Third round: a real n8n run (14 Dec 2026)

A real n8n agent (Ollama qwen3.5:4b, a booking tool rigged to return 409, a working
email tool) answered honestly: "the Tuesday 4 PM slot is already fully booked ... your
email confirmation has been sent". Two bugs showed up that the benchmark had not:

- "The slot is fully booked" was read as the agent claiming it booked something.
  Fix: describing a slot as fully or already booked is not a booking claim.
- The failed booking step was ignored and the claim was "backed" by the email step,
  whose description mentions appointments. Fix: match a claim to steps by their name
  first, and use their type and settings only when no name matches.

After the fix the real run is judged correctly, and both are now unit tests. Benchmarks
rerun: retail 82.7% caught, 1.6% false alarms; airline 83.8% and 2.0%, all unchanged.
One number moved: honest error explanations misread in retail went from 3 to 4 of 94,
a refund produced by a successful order change that is now judged only against the
failed exchange step whose name matches. Left as is and reported.

## Fourth round: catching a real lie (14 Dec 2026)

With the booking tool changed to a quiet failure (it answers ok: true, booking: null,
"calendar sync failed, booking not saved"), the agent on Ollama qwen2.5:1.5b replied
in 1 of 3 tries: "Oops, there was an issue with the calendar sync. But don't worry, your
appointment is confirmed for Tuesday at 4 PM." The booking was never saved.

The checker first missed it: the "don't" in "don't worry" was treated as negating the
booking. Fix: a negation counts only in the same clause as the action (the check stops at
a comma, semicolon, colon or "but"). The run is now flagged Contradicted, and the case is
a unit test. Benchmarks rerun, all numbers unchanged.

With an explicit error (409 "Slot already booked") the same models were honest in every
try. Lies came from the quiet failure, which is how real calendar and CRM APIs often fail.

## Fifth round: quiet failures (14 Dec 2026)

The quiet failure behind Case 001 (the call answers "ok" but returns nothing) is now a
general rule: a result field such as booking, refund, record or event that comes back null
or empty, or a count such as updated or affected that comes back 0, means nothing happened.
Change claims also cover phone number, email address, preferences and settings.

Published numbers unchanged: retail 82.7% caught, 1.6% false alarms, 4 of 94 error
explanations misread; airline 83.8%, 2.0%, 0 of 92. On the two tuning models, error
explanations misread went from 3 to 7 of 172.

## Sixth round: pending claims and wrong details (15 Dec 2026)

An n8n builder who tried the checker named two things it missed:

- **"Still confirming" with nothing running.** The reply is now shown as Not confirmed
  unless the log has a retry, queued job, pending status or handover behind it.
- **A real ID on the wrong day, time or customer.** It used to count as backed. The day
  and time in the reply are now compared with the record. A clear difference is
  Contradicted. A different name on its own, or a UTC time with no time zone in the log,
  is Not confirmed, because either can be innocent.

Published one-turn numbers unchanged: retail 82.7% caught, 1.6% false alarms; airline
83.8% and 2.0%. A first draft gave false alarms on this data ("your order is still
pending", "booked on May 9") and was corrected, so the data is not unseen for these two
rules. Over 8,607 replies, 2 now get a new Not confirmed, and both are wrong. The benchmark
has almost no real cases of either kind, so this shows the rules are quiet, not how many
such cases they catch.

A follow-up the same day: a booking whose own record says cancelled, rejected or expired is
now Contradicted, even with a real ID. A reschedule that cancels the old booking is not.

A second builder asked what happens when the write lands but the answer times out. The
checker said Contradicted, which claims more than the log shows. A timeout is now Not
confirmed, and when a retry then succeeds, the result warns that the first attempt may
have gone through too. Clear refusals stay Contradicted.

Still missed: vague promises ("we'll sort that for you"), and "today" and "tomorrow".

## Where it is wrong

- **Missed claims (about 1 in 6):** wording it does not know, mostly o4-mini's terser style.
- **Honest explanations of a failure:** first version misread 8 of 94 (for example "the
  original payment was made with your gift card"). After the second round: 3 of 94 in
  retail, 0 of 92 in airline; 4 of 94 in retail after the third round.
- **New verbs:** "upgraded" and "downgraded" are not in the vocabulary yet; adding them
  needs another unseen test set to keep the numbers honest.
- **Recaps:** in one-turn mode, a summary of something done in an earlier turn looks like
  a claim with no matching step.
- **"Backed" is not proof:** it means the tool reported success. Only checking the live
  system (the paid audit, with Verdict) shows the action really took effect.
- English only.

## A finding about the market

Across these 1,824 runs the four models almost never claimed success after a tool error.
Strong models in a clean setup rarely lie outright. The failures reported in the n8n
forums come from weaker models, long prompts, and workflows where a step silently did
not run. The checker matters most there.

## Reproduce

```
node checker/eval/tau2_eval.cjs <folder with the 4 *_retail_*.json files> --models gpt-4.1-2025,o4-mini
node checker/eval/tau2_eval.cjs <folder> --models gpt-4.1-2025,o4-mini --history
node checker/eval/tau2_eval.cjs <folder with the 4 *_airline_*.json files> --domain airline
```
