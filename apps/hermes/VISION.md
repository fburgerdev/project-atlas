# Hermes

## What I want from it

Hermes is my phone book and my communication history. I want to look up a person once and find our conversations across accounts and channels, including my side of each exchange. I want to be able to search that history years later, even after clearing the inbox.

On a normal day I handle professional communication in Hestia. Hermes connects to the channels, receives messages, keeps the originals and delivers the replies I approve. I open Hermes for settings, troubleshooting or to check a gap in what Hestia saw.

[Ktesios](../ktesios/VISION.md) can file useful attachments from these conversations. Hermes keeps the correspondence and its context. Filing a document does not give anyone else access to it.

In a company, [access follows the connection](../../docs/architecture/company-workspace.md#connections-and-mcp-tools). I can retrieve both sides of conversations on my assigned mailboxes and numbers. A combined contact view must respect those boundaries. I can address a message to anyone from an authorized channel. Hestia can advise me about responsibilities. Who handles a shared inbox request remains open.

## What gets my attention

I want a short summary in Hestia several times a day covering all incoming professional messages, including ones that need no reply. The exact timing is open. A button to request a fresh summary is an option. I should be able to tell what arrived, what the system already handled and where it needs me. Seeing a message in that overview and being asked to act on it are separate things.

- When the contract I was waiting for arrives, Athena closes the matching wait. If the sender also asks for a review by Friday, Athena records that task. Show both changes in the digest and interrupt me only if I need to decide something. If an important delivery has no matching record, Hestia brings it to me directly.
- A newsletter about something important to a current project can deserve a prompt even if there is nothing to reply to.
- An ordinary group update or bank statement can stay in the data for Mnemo to use later without interrupting me.

For now I still want to read and write messages to friends and family myself in the original app. Hermes can collect those conversations as context too. Leave them out of the digest and let me handle replies myself. A work conversation can happen in the same messaging app as a private one.

## Who decides

I decide what leaves Atlas. Every outgoing message needs my explicit approval in Hestia. I click **Send** for an ordinary message. Asking for a draft, agreeing to a task or reaching a follow-up date never authorizes delivery. For a proposed meeting, **Choose & Send** in Hestia authorizes the displayed reply and books the selected time. Hermes delivers the message. Calendar invitations have a separate path. I confirm them in Hestia and [Chronos](../chronos/VISION.md) sends them.

If the connection drops after I click Send, check whether the message went out. If we still cannot tell, show me the uncertainty and ask before risking a duplicate. See [recovery across apps](../../docs/architecture/workspace-contract.md#a-project-request-during-an-outage).

Hermes keeps the contact details and evidence of what we said. Mnemo keeps the understanding that follows from it, including which channel someone prefers, whether we are losing touch and who might help with a project. Athena tracks what I owe people and what I am waiting for.

See [communication through Hestia](../../docs/architecture/interactions.md#communication-through-hestia) for current behavior, gaps and verification.
