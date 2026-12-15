# Mnemo

## What I want to carry forward

I want Hestia and the other apps to understand enough about me to make intelligent decisions. Today that starts with my work. As I bring more of my personal life into Atlas, it includes my relationships, values, ambitions, personality, recurring mistakes, intellectual development and changes of mind. The test for keeping something is whether it helps me or an app make a better decision later.

Mnemo’s code builds Echo from the workspace. Atlas publishes it. Mnemo then reads changes in Echo to maintain active knowledge, just as Athena reviews changes for the tree. Run this review both on schedule and when I ask through **Update Brain** in Hestia. Update the relevant notes and bring unresolved factual questions to me through Hestia. A note derived from a decision must never turn into a fresh instruction on the next pass. See [the shared workflow and current gaps](../../docs/architecture/workspace-contract.md#evidence-and-gaps-today). Each app still owns its operational records. For example, Athena owns the task tree and Mnemo can explain why a project matters.

[Daedalus](../deadalus/VISION.md) learns how to work with me. Mnemo keeps the facts and decisions that explain the work. For example, changing a delivery date in an email can update project knowledge without becoming a writing rule.

The Knowledge tab opens the live Core notes by topic, with recently changed files first in the reader. Following a resolved note link opens its source in Mnemo. The Atlas Echo view shows the published snapshot.

## Changing my mind

Exploring an alternative leaves the current decision intact. When I clearly decide to change course, even in ordinary conversation, replace the old direction in the current note. Then extract what is worth carrying forward. I call this *metabolising* the experience. The reason I changed course may be more useful to a future project than the plan I abandoned.

For example, suppose I abandon a public launch because too few volunteers are available. The project note should now say we are running a small pilot. Mnemo can record the reason I gave. If it infers a general lesson, such as checking volunteer capacity before committing to any launch date, it must ask me through Hestia before adding that lesson to active knowledge. The decision can take effect while the proposed lesson awaits my answer. A future project should benefit even if nobody opens the archive.

Mnemo keeps the record coherent. If two accounts disagree about what I decided, Mnemo can ask which one is current. If my recent choices appear to conflict with a principle I hold, Hestia decides whether to challenge me about that pattern.

## Shared company knowledge

The [company workspace](../../docs/architecture/interactions.md#one-company-workspace) has one brain. Keep durable knowledge with the company or relevant roles. Keep any employee-specific knowledge minimal.

With [Agora](../agora/VISION.md) enabled, what Hestia can use depends on whose question it is answering. The same document permissions apply to search results, project context, earlier versions and summaries. Hide unauthorized documents from discovery by default. A complete recovery snapshot needs separate protection from everyday employee access.

Role responsibilities are company knowledge. Agora’s `AGENT.md` tells it where to look. Keep personal Hestia instructions in Hestia. Create individual Mnemo knowledge only as useful facts arise.

A thread can continue after an update. Consider new material in context and respect a request to keep a discussion out of company knowledge across updates. See [incremental review and correction](../../docs/architecture/employee-hestia.md#what-the-brain-carries-forward).

## If Atlas stopped working tomorrow

I want one understandable snapshot of the knowledge distributed across Atlas. I will rarely browse it myself. I should be able to give **Echo** to another AI, continue my work and eventually build a different system around it. The reader should be able to find my current direction, understand why it changed, trace the supporting evidence and work out what remains to be done without running Atlas.

Open Echo with a folder map and short reading instructions. The AI can choose what matters for the question at hand.

This is why ordinary Markdown, usable relative links and clear distinctions between current knowledge and source records matter. An AI reading an old conversation should be able to tell when a later decision supersedes it.

Follow the [Echo layout](../../docs/architecture/data-layout.md#echo) for content, timing and privacy. Code builds links from recorded relationships. AI review can update knowledge independently.

See the [interaction map](../../docs/architecture/interactions.md#keeping-knowledge-useful-beyond-atlas) for the implementation, gaps and offline test.
