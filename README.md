# Did my agent lie?

A free page that checks one run of an AI agent: it reads what the agent told the customer
("your appointment is booked", "your refund has been processed") and compares each claim
with what the agent's own tools actually returned.

**Try it:** https://fahad10inb.github.io/did-my-agent-lie/

- **Runs in your browser.** Nothing you paste is uploaded or stored. No server, no AI model:
  plain, fixed rules, so the same input always gives the same answer.
- **Two ways in:** paste two plain boxes (what the agent said, what its tools replied), or
  an n8n execution / OpenAI-style message list as JSON.
- **Share:** copy a text report, or a link that carries only the result, never your log.

## How accurate is it?

Measured on the public runs in [tau2-bench](https://github.com/sierra-research/tau2-bench),
where Claude 3.7 Sonnet, GPT-4.1, GPT-4.1-mini and o4-mini act as support agents. Rules
were tuned on retail, frozen, then run once on airline conversations they had never seen:

| | Retail | Airline (never seen) |
|---|---|---|
| False "done" messages caught | 82.7% | 83.8% |
| Honest confirmations wrongly flagged | 1.6% | 2.0% |

Method, every number and the known weak spots: [eval/RESULTS.md](eval/RESULTS.md).

**What "backed by the log" does not mean:** that the action really took effect. It means
the tool reported success. Proving it took effect needs a check against the live system.

## Run the tests

```
node test.cjs
node eval/tau2_eval.cjs <folder with tau2-bench *_retail_*.json files> --models gpt-4.1-2025,o4-mini
node eval/tau2_eval.cjs <folder with tau2-bench *_airline_*.json files> --domain airline
```

Made by Verdict.
