import { supportsTransferData } from './transfer-contracts.mjs';
import { appOwnership } from './app-ownership.mjs';
import { appRouting } from './app-routing.mjs';

// Paired deployments construct this after director initialization. Pass a
// function for records so the runner and transfer coordinator may refer back
// to this integration after server startup.
export function createAppIntegration({ director, request, ledger, device, registry, peerServices,
  port, records, activating }) {
  const operations = ['app-owners', 'app-moved', 'app-install'];
  async function receive(from, op, body = {}) {
    const here = await device();
    if (!operations.includes(op) || (from !== here && !director.status().peers.includes(from)))
      throw new Error('Unpaired app ownership operation');
    return director.run(() => {
      if (op === 'app-owners') {
        const { owners, revision } = ledger.snapshot();
        const { lyra, ...directorOwners } = owners;
        return { owners: directorOwners, revision };
      }
      if (op === 'app-install') {
        if (body.app === 'lyra') throw new Error('Prepare Lyra through its peer handover');
        if (from !== body.device) throw new Error('Owner installation must originate on its runner');
        return { revision: ledger.install(body.app, body.device) };
      }
      if (!supportsTransferData(body.app) || from !== body.to ||
          ![here, ...director.status().peers].includes(body.from))
        throw new Error('Invalid app activation receipt');
      return { revision: ledger.move(body) };
    });
  }
  async function call(op, body) {
    const here = await device(), status = director.status();
    if (status.active) return receive(here, op, body);
    if (status.owner === here) throw new Error('Managing Director handover in progress');
    return request(status.owner, op, body);
  }
  const readOwners = async () => (await call('app-owners')).owners;
  const ownership = appOwnership({ device, readOwners, compareAndMove: body => call('app-moved', body) });
  const routes = appRouting({ registry, device, owners: readOwners, peerServices, port });
  return {
    routes, receive, operations, ownership, readOwners,
    canLaunch: app => ownership.canLaunch(app, records()[app], activating.has(app)),
    install: async app => call('app-install', { app, device: await device() }),
  };
}
