# Agora

## Why I want it

When several people work in one Atlas workspace, each should be able to open Hestia and see the work they are responsible for. They can draw on the same company knowledge, while their roles determine which parts they may use. A colleague taking care of one question should leave everyone else free to continue their own work.

Agora is optional. I want to keep my personal workspace simple and try the team experience with Oater when there are people to coordinate. I would open Agora to see the graph of roles and employees, check their status or investigate a problem.

## Who owns what

A person can hold several roles. Each piece of work has one responsible individual. A role helps find that individual. I lean towards automatic assignment with an option for the role lead to decide. The default is still open. If the right person is unclear, the role lead owns the task until someone decides. If no lead is known, the administrator owns it.

Agora keeps the links between people and the work, conversations, calendar entries, files and knowledge in the other apps. Each app keeps its own records. For example, Athena knows a machine needs a repair and tracks its progress. Agora knows who is responsible. Hermes can know the supplier’s contact details without making the supplier a workspace member.

When someone joins, the administrator can choose to start them with a copy of the administrator’s [Daedalus instructions](../deadalus/VISION.md). Each employee develops their own preferences. Copying instructions gives no access to the underlying conversations.

## Delegating through Hestia

Max asks Anna to check a part of his project. She gets a separate task in her own inbox. Max keeps his original thread. He can share a summary or the full thread with Anna. Hestia checks the proposed context for potentially confidential information and asks Max whether to leave it out or send it anyway. Max makes that decision for this handoff.

If Anna needs clarification, she sends the task back with a question. Max owns it until he clarifies it. Then the same task returns to Anna. They can repeat this exchange without losing earlier answers.

## What someone can see

The administrator defines access by role. A rule on a folder applies to its contents unless a more specific rule overrides it. One document can be restricted inside an accessible folder, or available inside a restricted folder. Resolve those rules for each role first. If any of my roles grants access, I have it.

I can know restricted material exists. Hestia must respect the same limits when it searches, reads a file, prepares a summary or asks another app to act on my behalf.

In the [company workspace](../../docs/architecture/interactions.md#one-company-workspace), Agora applies the same rules to a shared Athena tree, one Mnemo brain and the company overview in Hestia.

## Running the workspace

There is one administrator. I want to manage Agora from Hestia, including inviting someone with their GitHub account and initial roles, or assigning a role to an existing employee. Apply a clear instruction immediately. If the person, account, role or intended change is ambiguous, ask me to clarify before acting.

When the administrator explicitly disables Agora, the inboxes come together and I can use Hestia without employee sign-in. Keep the records, assignments and rules unless explicitly purged. When Agora is enabled again, assign the existing combined inbox to the administrator. If the service is merely unreachable, pause operations that depend on it until it recovers.

See [working together through Agora](../../docs/architecture/interactions.md#working-together-through-agora) for the current implementation, missing interfaces and checks.
