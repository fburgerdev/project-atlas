# Project Atlas

## One workspace that shares context

I want to tell Atlas something once and have it matter wherever it is useful. If a message changes my plans, I should be able to act on it without carrying the details from my inbox to my task list and back. I also want to steer what happens next.

### When information comes in

An email arrives. Hermes reads it. Athena uses the information to update my productivity tree. Hestia brings me a relevant card. I can pick up the work there without finding the original email and explaining it all over again.

### When I take the initiative

I ask Hestia to do something. Hestia can use the other apps as tools, drawing on the context they already hold. For example, I can ask it to put time on my calendar and Chronos can handle the calendar change. I can start from what I want to accomplish without deciding which service to call.

## How this guides development

A fresh coding session should be able to explain the intended experience, say where the implementation falls short and identify which apps a change could affect. The [interaction map](architecture/interactions.md) connects these experiences to the current interfaces and tests. The [architecture index](architecture/README.md) lists all 13 apps and their entry points.

An explicit product decision belongs on main as soon as it is made, even when the code comes later. Keep the decision visible while the implementation catches up. Label unresolved choices and describe current behavior separately so another chat can tell the difference.

These first workspace decisions were made on 12 December 2026. Individual app visions are still under discussion.
