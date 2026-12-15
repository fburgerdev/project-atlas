# Atlas

## Why I open it

I open Atlas to set up a workspace, install an app, hand it over to another device, manage devices and connections, or investigate and repair a problem. When everything works, I can go straight to the app I want.

## What should stay true

- Opening Atlas takes me straight to Apps. Each tab shows placeholder cards while its list loads, and a direct link opens the requested view.
- I can run independent workspaces on the same computer. Each can use the same or a different app repository. Each has its own data, Echo, settings and local ports.
- Installing an app on another device prepares it. Handing it over changes where it runs. The same controls should mean the same thing for every app that supports those operations.
- On Laptop and Hub, I can keep using the same local bookmark for a managed web app after handover. Atlas handles the private connection to the device running it.
- When a remote app is unreachable, its usual address tells me which app cannot be reached. Give a likely reason when there is evidence and a direct link to investigate in this workspace’s Atlas.

## When the workspace has a team

The [company workspace](../../docs/architecture/interactions.md#one-company-workspace) should run on company infrastructure and keep working when the administrator shuts down their laptop. Employees sign in to Hestia through their browsers.

Give employees a single private Tailscale HTTPS entry to Hestia. Keep server operation, peer connections and dashboard access separate. The company can follow its own app mirror. I want to select the automatic update branch per installation. See [deployment and current limits](../../docs/architecture/company-workspace.md#deployment-and-updates).

[Agora](../agora/VISION.md) is optional. If it is enabled, losing the connection to it pauses work that requires its access decisions. Only an explicit administrator action can switch back to a combined inbox without employee sign-in. That choice belongs to the workspace and must survive an app handover.

## A broken connection

Hestia is running on Hub. I open its usual address on Laptop while Laptop cannot reach Hub. An example of useful wording is “Can’t reach Hestia. This laptop couldn’t connect to Hub.” The page offers **Investigate in Atlas**. If Atlas only knows that Hestia failed to respond, it should say that much. A failed request alone cannot establish that Hub is offline.

When the connection returns I can use the same bookmark again. This scenario calls for an explanation and a route to repair. It leaves ownership on Hub.

## What a developer should check

| Concern | Current implementation and limits |
| --- | --- |
| Separate workspaces | The [installer guide](../../docs/architecture/instances.md) covers one-command installation, startup, Linux Hub pairing from Devices and the limits of standby operation. |
| Install and hand over | The [dashboard](public/app.js) uses the [catalogue](catalogue.mjs) and app capabilities. The [transfer rules](transfer-contracts.mjs) distinguish portable app state from device-local files and logins. See [device coordination](../../docs/architecture/director.md). |
| Manage connections | See accounts and app assignments on the same Connections page. [ChatGPT](docs/chatgpt-connections.md) starts with Hestia. [Gmail access](docs/gmail-access.md) keeps its existing grants. |
| Investigate an outage | The [local relay](app-relay.mjs) can return a generic “App route unavailable” or pass through a peer error. The browser experience described above is a gap. See the [interaction map](../../docs/architecture/interactions.md#an-app-on-another-device-stops-responding). |

The [workspace vision](../../docs/vision.md) describes why the apps share context and how I steer them through Hestia. Even if Hestia itself is unavailable, I need a way into Atlas to investigate.
