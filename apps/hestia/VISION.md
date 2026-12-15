# Hestia

## Where I spend my day

On a normal day I barely open another app. I work through Hestia, where I can ask a question, make a decision, give an instruction or correct something that happened elsewhere. Hestia brings in the relevant context and uses the other apps to carry out my intent.

In a [company workspace](../../docs/architecture/interactions.md#one-company-workspace) I sign in through my browser. A button opens a read-only overview built from the Atlas records I can access. I handle suggestions and decisions in inbox threads.

In my personal workspace I choose when each app updates. Keep the controls together in Hestia’s inbox sidebar, with Update Brain for Mnemo and an individual update for each other app that has a review or sync to run.

Whenever Atlas asks me to make a decision, give me a recommendation and the main reason for it. If the evidence is weak, tell me what you would check or why you would wait. Keep the [recommendation I actually saw](../../docs/architecture/workspace-contract.md#every-decision-includes-a-recommendation) alongside my choice so we can learn from the difference.

## What my interventions teach Atlas

I want to get through my work without having to document the same decision again or fill in a feedback form. In one conversation I can tell Atlas something it didn't know about a project and show it how to help me better next time.

Mnemo keeps useful knowledge about the work. Daedalus keeps examples of my choices in context, including corrections to how another app worked, even when the thread produced no document. When I explicitly say how I want an app to behave from now on, update the relevant instructions. A decision about this one case stays local to the case. See [what Atlas learns in Hestia](../../docs/architecture/interactions.md#what-atlas-learns-in-hestia).

## Earning my trust

When I give a clear instruction, ask the owner directly. Tell me when it failed, what was saved and what can still happen on the next review. I can ask what changed automatically for one project and have Hestia reverse it across apps. Explain dependencies and suggest a narrower correction when that is safer. Respect my choice to proceed where possible.

If I keep approving the same thing, suggest a precise rule change. Keep asking until I agree. My approval applies only to the proposed action in that context. See the [workspace contract](../../docs/architecture/workspace-contract.md).

## An inbox I can trust

My inbox belongs to me. I can close or delete any conversation, including a question another app asked, without providing an answer. Routine polling must respect that choice. The app can reconsider its own question when it next reads Echo. Let it interpret my instructions in context without special phrases or a prescribed follow-up sequence.

Prefer giving Hestia an MCP tool over adding a dedicated form. Let Hestia choose which tools to use to check the facts, make a recommendation and carry out my instructions. Keep decisions in the [ordinary conversation](../../docs/architecture/interactions.md#working-through-the-hestia-inbox). I can answer Yes or No inline, ask why or correct several recommendations in one sentence.

Suggestions are work. Give each batch a conversation in my inbox where I can ask questions, decide on some items and return to the rest. Calendar assignments and proposed contacts get separate threads. Settings are for configuring the app.

I want to work through the inbox one item at a time. Today I often scan the side panel and choose threads manually. Some of the most important items are the ones I cannot deal with right now. Leaving them at the front blocks the queue. Closing them feels risky because I cannot tell whether I will get the context back in time.

Hestia should use my calendar, available time, energy, priorities, ongoing projects and goals to suggest what deserves attention next. If I say I want to work on a particular project instead, that choice takes precedence.

I want to set a thread aside in one click and go straight to the next item. Hestia suggests when it will return. I can see and change that time. When it arrives, the same thread comes back with the conversation and work intact.

## Staying on top of messages

When I request a review, I want a short summary of all incoming professional messages, including what Athena already handled. A resolved wait can appear there without interrupting me. Keep conversations with friends and family available for context and out of the summary. I read and answer them myself.

I click **Send** here for outgoing messages. [Hermes](../hermes/VISION.md) handles delivery. I also confirm calendar invitations here and [Chronos](../chronos/VISION.md) sends them. See [communication through Hestia](../../docs/architecture/interactions.md#communication-through-hestia) for the current gaps.

## Maintaining my work through conversation

I can tell Hestia to create a project or move it to another area. [Athena](../athena/VISION.md) applies my decision to the tree. When Athena needs clarification, Hestia shows the question in context and returns my answer. Reordering the inbox for today is independent of reordering the tree.

## Working with colleagues

With [Agora](../agora/VISION.md) enabled, I have [my own Hestia](../../docs/architecture/employee-hestia.md) across devices. I can turn features on and off, adapt the interface and set my own workflows and autonomy. My `AGENT.md` is read alongside the company instructions. My workflows override company defaults. My assistant works with my access inside an isolated environment.

I can delegate a separate Athena task with selected context. Hestia flags potentially confidential material and asks whether to omit it or send it anyway. The recipient gets their own inbox thread. My thread stays mine. We can clarify the same task without sharing either conversation. See [the delegation example](../../docs/architecture/interactions.md#a-handoff-that-needs-clarification).

When someone assigns me work, my Hestia can research, calculate and prepare a draft before I open the inbox. Lasting changes and delivery need the applicable approval. Both app events and scheduled personal checks can start preparation.

## Looking after my files

I can ask Hestia to find, organize and share files or configure [Ktesios](../ktesios/VISION.md). Hestia can show me cleanup suggestions at my next update. Leave them pending until I answer. I can also ask Hestia to bring changes from an editable shared copy back to the original. Sharing with another person requires my explicit approval. See [keeping useful files](../../docs/architecture/interactions.md#keeping-useful-files).

## When the calendar changes

A confirmed meeting goes straight onto my calendar. For proposed times I see each reply and click **Choose & Send** once to book the slot and send the reply. Hestia warns about tentative overlaps without blocking those slots, tells me when a meeting is cancelled and flags an overloaded day. If a Friday deadline will take four hours of work, Hestia brings that to me and leaves the calendar alone. See [how Chronos keeps the calendar current](../../docs/architecture/interactions.md#keeping-the-calendar-current).

## What a thread means

A thread is a unit of work. It starts with a question or task. It ends when the work is done or when I have decided what to do with the unfinished parts. I can finish one part, defer another and still close the current conversation. Preserve the results in Mnemo and put outstanding commitments in the responsible app.

For example, I can finish a proposal today and put off asking for feedback. Later, I need the proposal, the decision behind it and the outstanding request together. I should never have to reconstruct the task from its title.

## When Hestia takes the initiative

When Hestia suggests an outreach opportunity, the card gives me a short paragraph explaining who the person or group is, why Hestia chose them for my project and what contacting them could achieve. I read that context above the draft.

Look for work that would take something off my shoulders. Before starting a task Hestia picked out for itself, show me a short card so I can decide. Routine preparation for calendar events should continue automatically.

Athena can record a clear request to review a document by Friday without interrupting me. If Hestia offers to do the review, I decide whether it starts. An example card might read “I can review the document against the project brief and flag decisions for you. Start review?”

## Improving how we work together

Periodically show me how many examples [Daedalus](../deadalus/VISION.md) has collected for each kind of work. If I approve a round, update that type’s instructions and show me what changed afterwards. If the instructions start to branch too much, Hestia can suggest separating the contexts. I can tell Hestia when a change made things worse. See [learning from my work](../../docs/architecture/interactions.md#learning-from-my-work).

## Reflecting on my decisions

Mnemo keeps my current decisions and the lessons behind them available. Hestia can use that history to notice when my actions seem inconsistent with my stated values and raise the question with me. A change in my behavior can be a reason to start a conversation. It does not by itself establish that I changed my values.

## Planning a change to Atlas

Help me work through the design, check the affected apps and turn our decisions into a self-contained Markdown plan I can give to Codex. Keep revisions together in the same thread. An unfinished [Talos](../talos/VISION.md) plan should never get in the way. See the [handoff](../../docs/architecture/interactions.md#planning-and-implementing-a-change).

## Combining work

A spin-off lets me take a conversation in two directions. When two threads converge, I choose which one to continue and fold the other’s context into it. If my plan is in one thread and the feedback is in another, I can keep working in the plan thread and ask Hestia to revise it using the feedback.

See the [interaction map](../../docs/architecture/interactions.md#working-through-the-hestia-inbox) for current behavior, gaps and verification, and the [workspace vision](../../docs/vision.md) for exceptions and recovery.
