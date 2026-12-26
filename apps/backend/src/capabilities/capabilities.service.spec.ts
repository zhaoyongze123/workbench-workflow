import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapabilitiesService } from './capabilities.service.js';

function serviceFor(ownerUserId: string | null) {
  const row = {
    capability: { key: 'orders-read', name: 'Orders', version: 1, enabled: true, manifest: { inputSchema: [], outputs: [] } },
    ownerUserId,
  };
  const query = {
    from: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue([row]),
  };
  const db = { select: vi.fn().mockReturnValue(query) };
  return new CapabilitiesService(db as never, {} as never, {} as never);
}

function actor(identityMode: 'application' | 'user_delegated', user: string | undefined, app = 'app-1') {
  return {
    getIdentityMode: () => identityMode,
    userId: () => user,
    getApplicationId: () => app,
  } as never;
}

describe('open capability authorization', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('requires an actor and limits delegated users to the workflow owner', async () => {
    const service = serviceFor('owner-1');
    await expect(service.getOpenCapability('orders-read')).rejects.toMatchObject({
      response: { code: 'CAPABILITY_ACTOR_REQUIRED' },
    });
    await expect(service.getOpenCapability('orders-read', actor('user_delegated', 'other-user'))).rejects.toMatchObject({
      response: { code: 'CAPABILITY_OWNER_REQUIRED' },
    });
    await expect(service.getOpenCapability('orders-read', actor('user_delegated', 'owner-1'))).resolves.toMatchObject({
      key: 'orders-read',
    });
  });

  it('requires an explicit owner and application grant, and fails closed on malformed config', async () => {
    const service = serviceFor('owner-1');
    const appActor = actor('application', undefined);
    vi.stubEnv('WORKFLOW_CAPABILITY_APP_GRANTS', '[]');
    await expect(service.getOpenCapability('orders-read', appActor)).rejects.toMatchObject({
      response: { code: 'CAPABILITY_APPLICATION_NOT_GRANTED' },
    });
    vi.stubEnv('WORKFLOW_CAPABILITY_APP_GRANTS', '{bad json');
    await expect(service.getOpenCapability('orders-read', appActor)).rejects.toMatchObject({
      response: { code: 'CAPABILITY_APPLICATION_NOT_GRANTED' },
    });
    vi.stubEnv(
      'WORKFLOW_CAPABILITY_APP_GRANTS',
      JSON.stringify([{ capabilityKey: 'orders-read', ownerUserId: 'owner-1', appId: 'app-1' }]),
    );
    await expect(service.getOpenCapability('orders-read', appActor)).resolves.toMatchObject({ key: 'orders-read' });
  });
});
