# Project Atlas

## One workspace that shares context

I want to tell Atlas something once and have it matter wherever it is useful. If a message changes my plans, I should be able to act on it without carrying the details from my inbox to my task list and back. I also want to steer what happens next.

Hestia is my main way to steer Atlas. The more work I can do there, the more opportunities Atlas has to [learn from my decisions](architecture/interactions.md#what-atlas-learns-in-hestia). It can build a better picture of my work and improve how it helps me. I should see the benefit the next time a similar situation arises.

### Design from Hestia outward

Atlas began with the idea that I could work in one place. Names like Athena and Hermes help us think about [what each part does](architecture/interactions.md#how-an-app-gets-work-done). Calling something an app creates no obligation to give it a separate interface or service.

When designing a capability, first imagine Hestia is the only app I open and [Echo](architecture/data-layout.md#echo) is how I see all the information available to me. What would I still need a separate view for? A project tree might reveal a missing next action at a glance. An inspector might explain why an update failed. Either view could open inside Hestia.

Keep that single-app design open for future discussion. Today Echo is a generated snapshot. The apps still own their live records and validate changes.

### Autonomy has to be earned

If I have to remember what might have gone wrong and check it all myself, automation has given me more work. Start cautiously where the rules are unclear. Seeing Hestia consistently propose what I would have done builds confidence. It can suggest relaxing a rule. I decide, and my approval applies only to the precise action and context it described.

I want to open a utility app like Athena or Hermes and understand what it knows, what it changed and why. As I come to trust it, I expect to spend almost all my time in Hestia. Keep the ability to check for myself.

In a [company](architecture/company-workspace.md), I get the same Hestia in my browser on my laptop and phone. I want to work from one shared picture of the company while keeping my conversations, preferences and working files separate from my colleagues’. I can inspect what happened through Hestia without needing server or repository access. My assistant only sees what I can see.

I can ask Hestia to review and undo automatic changes across apps. If a broad reversal could break something, explain the risk and propose a narrower correction through the apps’ own APIs. If I still want the wider undo, proceed wherever possible and tell me what remains. See the [workspace contract](architecture/workspace-contract.md).

### When information comes in

A supplier sends the document I was waiting for and asks me to review it by Friday. Hermes reads the email. Athena closes the wait and creates the review task with its deadline. I can correct the task afterwards.

When the request is clear and the apps agree, Hestia includes the changes in my next digest without interrupting me. I can inspect the history to see what changed. If a decision is needed, Hestia explains the situation in [the conversation](architecture/interactions.md#working-through-the-hestia-inbox) and recommends a next step. Prefer giving Hestia an MCP tool over building a new form for each workflow.

### When I take the initiative

I ask Hestia to do something. Hestia can use the other apps as tools, drawing on the context they already hold. For example, I can ask it to add an appointment to my calendar and Chronos can handle the calendar change. I can start from what I want to accomplish without deciding which service to call.

### When a rule gets in my way

I want to control the workspace through Hestia, including when an app gets stuck. I can tell Hestia to make a one-off exception to the usual workflow and fix the specific problem. For example, if GitHub already shows that a plan was merged but the queue still thinks it is building, I can ask Hestia to clear the blocker. I should be able to do that from the conversation where I noticed it.

If the merge cannot be verified and I explicitly say to unblock it anyway, preserve the work, release the blocker and record my exception. The history must still say that the merge is unverified.

## App visions

[Atlas](../apps/atlas/VISION.md) is where I set up and repair the workspace, manage devices and connections, install apps and move them between devices.

[Hestia](../apps/hestia/VISION.md) is my everyday interface to the workspace. It helps me decide what deserves attention, asks before taking on new work it proposes, and brings postponed conversations back when I need them. Routine meeting preparation continues automatically.

[Mnemo](../apps/mnemo/VISION.md) maintains current knowledge and distils useful lessons when I change course. Echo gives me a portable snapshot that another AI can use even if Atlas disappears.

[Athena](../apps/athena/VISION.md) maintains the work I intend to accomplish. I can change the tree through Hestia. Each workspace can define its own workflow.

[Hermes](../apps/hermes/VISION.md) keeps my contacts and conversation history. Hestia summarizes incoming professional messages several times a day. Conversations with friends and family remain available as context and stay out of the digest. I approve outgoing messages with **Send** in Hestia and Hermes delivers them.

[Chronos](../apps/chronos/VISION.md) keeps my fixed commitments, deadlines, travel and events I might attend in view. Hestia helps me decide what to do with my time. I confirm calendar invitations in Hestia and Chronos sends them.

[Agora](../apps/agora/VISION.md) is optional for teams. It connects each piece of work to one responsible person and determines access across apps. Everyone works through their own Hestia inbox using the company knowledge their roles permit.

[Daedalus](../apps/deadalus/VISION.md) learns how I want Hestia to work with me. It keeps the examples behind individual lessons so an improvement round can discover patterns across the original work. I decide in Hestia when to run a round.

[Ktesios](../apps/ktesios/VISION.md) keeps the useful files from Hestia and Hermes in an ordinary folder hierarchy. I can find them without Atlas. Hestia waits for my decision on proposed cleanup and asks before sharing with anyone.

[Odysseus](../apps/odysseus/VISION.md) is my everyday browser. It organizes tabs around my work, respects my arrangements and lets me watch or take over Hestia’s browser when it is idle. Sensitive visits leave no history.

[Talos](../apps/talos/VISION.md) keeps old plans available for inspection. I can plan in Hestia and implement in Codex without a running coordinator. Eventually Talos could help independent sessions see where their work overlaps.

Lyra and Dio are side projects. Their app visions are deferred. They remain part of the [app inventory](architecture/README.md).

## How this guides development

A fresh coding session should be able to explain the intended experience, say where the implementation falls short and identify which apps a change could affect. The [interaction map](architecture/interactions.md) connects these experiences to the current interfaces and tests. The [architecture index](architecture/README.md) lists all 13 apps and their entry points.

An explicit product decision belongs on main as soon as it is made, even when the code comes later. Keep the decision visible while the implementation catches up. Label unresolved choices and describe current behavior separately so another chat can tell the difference.

For work across several chats, follow the [parallel development guide](architecture/development.md#working-in-parallel).
