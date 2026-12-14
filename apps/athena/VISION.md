# Athena

## What I want from it

Athena keeps an accurate picture of what I intend to accomplish. Most of the time I maintain it by talking to Hestia. Athena knows what work exists, how it fits together and what state it is in. Hestia decides what deserves my attention right now. Picking a different thread for the afternoon should leave the order of my longer-term priorities intact.

Hestia should ask Athena directly when I give a clear instruction. If Athena is down, tell me the update failed. My saved request can reach Athena through Echo when it resumes. Check whether it already took effect or I changed my mind. An old email arriving late cannot overrule my cancellation. A genuine new conflict deserves a question. See [recovery during an outage](../../docs/architecture/workspace-contract.md#a-project-request-during-an-outage).

## How my personal tree changes

| Situation | Expected behavior |
| --- | --- |
| I say “Create project X” in Hestia | Create the project immediately. If I gave no first action, pause the project and ask me through Hestia what to do first. |
| A clear request arrives by email | Record the task as described in the [email interaction](../../docs/architecture/interactions.md#an-email-changes-my-work). I can correct it afterwards. |
| There is clear evidence that I finished a task or achieved the project outcome | Mark the corresponding item complete. Finishing the last listed task alone does not establish that the project succeeded. |
| A project has no active next action | Pause it. If Athena sees a possible next step, ask me through Hestia before adding it. |
| A paused project is waiting for a document | Keep tracking the wait. When the document arrives, resolve the wait and bring the project back when there is something to do. |
| A project gains an active next action | Resume automatically if the missing action was the only reason for the pause. Respect any other conditions. |
| I explicitly ask to move a project between areas | Move it through Hestia without asking me to repeat the instruction in Athena. |
| Athena thinks a project should be created or moved | Check the context, then ask me through Hestia. A suggestion becomes a change when I agree. |
| I say “I should learn Spanish at some point” | Ask whether to put it in Someday. Leave the tree unchanged until I answer. |

**Priority order remains an open decision.** My current preference is to keep it under explicit control. Athena can propose a change through Hestia.

## When a task has a deadline

Athena keeps the task, its due date and every calendar event attached to productivity. Chronos keeps private events and publishes both lists to Google. [Chronos](../chronos/VISION.md) shows the deadline. Hestia can flag the time the work will take without booking a work session.

## One engine for different workflows

The workspace selects the workflow. Personal GTD can leave the next step undecided. An Oater process can prescribe a sequence of cards and advance to the next existing card when the previous one is complete. Each workflow defines its own hierarchy, order and transition rules. Personal GTD conventions belong in the personal workflow.

In a team workspace Athena keeps the work and its progress. [Agora](../agora/VISION.md) links each task to one person. Returning a delegated task for clarification changes who is responsible while preserving the task and its history.

At Oater the [company shares one logical tree](../../docs/architecture/interactions.md#one-company-workspace). Different people see different parts of a case. Assigning a card to someone else keeps its identity, position and history.

Even an individual reminder can live in the shared tree with its calendar entry assigned to that person. Keep [assignment, visibility and the requester's view](../../docs/architecture/employee-hestia.md#deferred-collaboration-decisions) distinct. Workflow tasks go through Athena. Hestia carries the conversation.

## When I open Athena

I open a tree of areas, projects, next actions and linked waits. Separate lists hold waits without a project and Someday. Short titles and structured details keep the work legible. Long background lives in Mnemo.

I want to trace why an item changed, what Athena used as evidence and what still needs attention. I want a readable graph of the whole tree. Colour should help me see which work belongs together and where each item sits. I also open Athena to adjust settings, diagnose errors, repair the tree and improve the workflow. Routine work should remain possible through Hestia.

See [how Athena maintains a workflow](../../docs/architecture/interactions.md#maintaining-a-workflow-through-hestia) for current behavior, gaps and verification.
