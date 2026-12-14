# Design plan: Did my agent lie?

## Who visits and what they need
1. **Agency owner or builder** sent a link: needs to understand in 5 seconds what this is,
   then try it in under a minute.
2. **Someone who got a share link:** sees a result, needs to know what it means and how to
   check their own agent.
3. **A buyer deciding whether to trust it:** needs the numbers, the limits, and a person
   to talk to.

## Page order (pattern from cruip/open-react-template, Simple Light, ixartz SaaS-Boilerplate)
1. **Nav** (sticky): wordmark, How it works, Accuracy, FAQ, "Book a call".
2. **Hero** (dark band): one promise, one line of detail, two buttons
   ("Check a run" primary, "See an example" secondary). On the right, a picture of the
   product working: what the agent said next to what the tool replied, stamped CONTRADICTED.
3. **Proof strip:** four numbers that answer "should I trust this?"
4. **The checker** (the product itself, high on the page, not buried).
5. **How it works:** three steps, plus the three verdicts with their meaning.
6. **Accuracy:** retail vs airline table, the known limits, link to the full method.
7. **Who it is for:** agencies, and teams running booking or support agents.
8. **Audit band** (dark): what the paid audit adds, what you get, book a call.
9. **FAQ:** privacy, what to paste, what "backed" means, is it AI, languages.
10. **Footer:** contact, source code, made by Verdict.

## Colour (roles, following GitHub Primer: fg, bg, accent, success, attention, danger)
| Role | Light | Dark | Use |
|---|---|---|---|
| bg | #f7f8fb | #0b1020 | page |
| surface | #ffffff | #121a2e | cards |
| line | #e3e8ef | #26314a | borders |
| fg | #0f172a | #e7ecf5 | text |
| muted | #55627a | #9aa7bd | secondary text |
| accent | #4f46e5 | #8b93ff | buttons, links, focus (one brand colour only) |
| ink (hero, audit band) | #0b1020 | #070b16 | dark bands in both themes |
| danger | #c0262d on #fdeced | #ff8a85 on #3a1518 | Contradicted only |
| attention | #8a5a00 on #fff4d6 | #f2c14e on #33280c | Not confirmed only |
| success | #1a7f37 on #e7f6ec | #5fd67c on #10301b | Backed only |

Red, amber and green are reserved for the three verdicts, and each verdict always shows an
icon and a word, so colour is never the only signal. Body text never uses a verdict colour.

## Type and spacing
System font stack (no web fonts: the page promises nothing is loaded from elsewhere).
H1 52px / 34px mobile, weight 750, tight tracking. H2 32px. Body 17px, line height 1.6.
Small caps eyebrow labels, 12px, letter-spaced. Content width 1120px, sections 88px apart
(56px on phones), cards 14px radius, 1px borders, soft shadow only on the checker card.

## Behaviour kept from the current page
Two input modes, examples, copy report, share link (result only), shared-result view,
audit call to action after a result, copy email. All element IDs used by the script stay.

## Accessibility
Contrast AA in both themes, visible focus rings, tabs with proper roles, results announced
with aria-live, no information carried by colour alone, works without horizontal scroll at
360px.
