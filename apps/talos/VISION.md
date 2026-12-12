# Talos

## Today

I want to keep developing Atlas even when part of Atlas breaks. For now, keep Talos execution retired. Let me inspect old plans, conversations and build history without starting any work. A stuck plan must never hold up a new change.

I can explore an idea in Hestia and revise a Markdown plan there. I can also start in Codex. Once I decide how something should work, put that decision on main so every coding session can use it, even when implementation comes later. Codex implements the change, tests it and merges it to main. I should never have to visit Talos to move that process along.

## A future coordinator

Eventually I want Talos to help several coding sessions work together. Given a change to an app’s vision, it should identify which interactions are affected, compare the decision with the code and show where work is missing. It should flag dependencies between changes and explain which ones can proceed independently. Codex would still implement them.

For example, one session changes how Athena resolves a wait and another changes what Hestia shows me afterwards. They might edit different files while relying on the same definition of a resolved wait. Show them the shared decision and the check that needs to pass across both apps. An unrelated improvement to the browser should be free to continue.

## What would justify more autonomy

Only consider letting Talos organize and execute development itself once the workspace is mature enough to run reliably over time. If I regularly have to drop my work to fix the system that builds it, it is too early. I want evidence from ordinary use that it can recover from interruptions and recognize completed work. I need a way to continue independently when it fails.

These are separate decisions. A useful coordinator would not by itself authorize autonomous development. There is no agreed uptime threshold or automatic switch.

See the [current development workflow](../../docs/architecture/development.md) and [the handoff between Hestia and Codex](../../docs/architecture/interactions.md#planning-and-implementing-a-change).
