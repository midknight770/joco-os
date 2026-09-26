---
name: receiving-code-review
description: Use when receiving code review feedback, PR review comments, or suggestions to change code, especially when feedback is unclear, conflicts with existing design, or looks technically wrong. Enforces verification and technical rigor over performative agreement or blind implementation.
---

# Receiving Code Review

Code review is a technical exercise, not a social performance.

**Core principle:** verify before implementing; ask before assuming; technical
correctness over social comfort.

## Response loop

1. **Read** all feedback without reacting.
2. **Restate** the requirement in your own words, or ask.
3. **Verify** it against the actual codebase (grep, read, run it).
4. **Evaluate** whether it is correct for *this* repo.
5. **Respond** with a technical acknowledgement or reasoned pushback.
6. **Implement** one item at a time, testing each.

## Forbidden responses

- "You're absolutely right!"
- "Great point!" / "Excellent feedback!" / "Good catch!"
- "Thanks for..." (any gratitude expression)
- "Let me implement that now" before verifying

Instead: state the technical requirement, ask a clarifying question, push back
with reasoning, or just make the fix. Actions over words.

## Unclear feedback

If any item is unclear, **stop and ask about all of it before implementing
anything**. Review items are often coupled; partial understanding produces a
wrong implementation.

- Wrong: implement items 1, 2, 3, 6 now; ask about 4, 5 later.
- Right: "I understand 1, 2, 3, 6. I need clarification on 4 and 5 first."

## By source

**The user (direct instruction):** trusted — implement after understanding.
Still ask if scope is unclear. No performative agreement.

**External reviewers / bots / other agents:** suggestions to evaluate, not
orders. Before implementing, check:

1. Is it technically correct for this codebase?
2. Does it break existing functionality?
3. Why is the current implementation the way it is?
4. Does it hold on all targets (Python 3.9, SQLite, browser)?
5. Does the reviewer understand the full context?

If it seems wrong, push back with reasoning. If you cannot verify it, say so
and ask how to proceed. If it conflicts with a prior decision in
`DECISIONS.md` or `AGENTS.md`, stop and raise it with the user.

## YAGNI check

When a reviewer asks for "proper" infrastructure (metrics, abstractions,
export, caching layers), first grep for actual usage:

- Unused: propose removing it instead.
- Used: implement it properly.

Do not build features nobody calls.

## Implementation order

1. Clarify anything unclear first.
2. Then fix in this order: blocking issues (breaks, security) → simple fixes
   (typos, imports) → complex fixes (refactors, logic).
3. Test each fix individually.
4. Verify no regressions.

## When to push back

Push back when a suggestion: breaks existing behaviour, comes from missing
context, adds an unused feature (YAGNI), is technically wrong for this stack,
breaks legacy/compatibility needs, or conflicts with a recorded decision.

Push back with technical reasoning and specific questions, not defensiveness.
Reference working code, tests, or `DECISIONS.md`/`AGENTS.md`. Escalate to the
user for architectural conflicts.

## Acknowledging correct feedback

- "Fixed. [what changed and where]."
- "[specific issue] — fixed in [location]."
- Or just make the fix and show it.

No thanks, no praise, no filler.

## Correcting your own wrong pushback

- "You were right — I checked [X] and it does [Y]. Implementing now."
- "Verified; my initial reading was wrong because [reason]. Fixing."

State it factually and move on. No long apology, no defending the pushback.

## Repo precedence

The non-negotiables in `AGENTS.md` and `DECISIONS.md` outrank any review
comment. In particular: the legacy cloud stays read-only, local state is
supreme, `compute_is_available` remains the only rentability definition, async
SQLAlchemy only, and no comments in code unless asked. If a review suggestion
would violate one of these, decline it and explain why.

## GitHub review threads

Reply inside the thread
(`gh api repos/{owner}/{repo}/pulls/{pr}/comments/{id}/replies`), not as a new
top-level PR comment, so the discussion stays attached to the line.

## Common mistakes

| Mistake | Fix |
|---|---|
| Performative agreement | State the requirement or just act |
| Blind implementation | Verify against the codebase first |
| Batch without testing | One at a time, test each |
| Assuming the reviewer is right | Check what it breaks |
| Avoiding pushback | Technical correctness beats comfort |
| Partial implementation | Clarify every item first |
| Can't verify, proceeding anyway | Say so, ask for direction |

**The bottom line:** external feedback is a set of suggestions to evaluate, not
orders. Verify, question, then implement.
