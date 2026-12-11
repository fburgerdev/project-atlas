# Atlas Managing Director

The [director coordinator](../../apps/atlas/director.mjs) records the current owner, ownership epoch and pending transfer on each device. It drains admitted work before fencing the source. The receiver persists its activation receipt before acknowledging the transfer. Replaying a matching activation after a lost reply returns that receipt.

The [peer transport](../../apps/atlas/director-transport.mjs) authenticates director control requests. Each device keeps its own journal outside the replicated data home so restoring application data cannot roll back its fence.

[Hestia's lease client](../../apps/hestia/server/atlaslease.js) remembers pairing in a device-local `director-paired` file next to Atlas's configuration. A paired Hestia checks live director authority and lease ownership for repository work, including after a disconnected restart.
