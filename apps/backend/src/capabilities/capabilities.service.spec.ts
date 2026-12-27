import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapabilitiesService } from './capabilities.service.js';

function serviceFor(ownerUserId: string | null) {
  const row = {
    capability: {
      key: 'orders-read',
      name: 'Orders',
      version: 1,
      enabled: true,
      manifest: { inputSchema: [], outputs: [] },
    },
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

function actor(
  identityMode: 'application' | 'user_delegated',
  user: string | undefined,
  app = 'app-1',
) {
  return {
    getIdentityMode: () => identityMode,
    userId: () => user,
    getApplicationId: () => app,
  } as never;
}

function snapshot(inputSchema: unknown[]) {
  return {
    canvas: {
      nodes: [
        { id: 'start', kind: 'start' },
        { id: 'end', kind: 'end' },
      ],
    },
    business: {
      nodes: {
        start: { kind: 'start', inputSchema },
        end: { kind: 'end', outputs: [] },
      },
    },
  };
}

function compatibilityService(
  previousInputSchema: unknown[],
  latestInputSchema: unknown[],
) {
  const capability = {
    id: '00000000-0000-4000-8000-000000000001',
    workflowId: '00000000-0000-4000-8000-000000000002',
    key: 'orders-read',
    name: 'Orders',
    version: 1,
    enabled: true,
    snapshot: snapshot(previousInputSchema),
    manifest: { inputSchema: [], outputs: [] },
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const query = {
    from: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi
      .fn()
      .mockResolvedValue([
        { capability, workflowName: 'Orders', ownerUserId: 'owner-1' },
      ]),
  };
  const db = { select: vi.fn().mockReturnValue(query) };
  const workflows = {
    requireRow: vi.fn().mockResolvedValue({
      id: capability.workflowId,
      name: 'Orders',
      publishedVersion: 2,
      publishedSnapshot: snapshot(latestInputSchema),
    }),
  };
  return new CapabilitiesService(db as never, workflows as never, {} as never);
}

describe('open capability authorization', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('requires an actor and limits delegated users to the workflow owner', async () => {
    const service = serviceFor('owner-1');
    await expect(
      service.getOpenCapability('orders-read'),
    ).rejects.toMatchObject({
      response: { code: 'CAPABILITY_ACTOR_REQUIRED' },
    });
    await expect(
      service.getOpenCapability(
        'orders-read',
        actor('user_delegated', 'other-user'),
      ),
    ).rejects.toMatchObject({
      response: { code: 'CAPABILITY_OWNER_REQUIRED' },
    });
    await expect(
      service.getOpenCapability(
        'orders-read',
        actor('user_delegated', 'owner-1'),
      ),
    ).resolves.toMatchObject({
      key: 'orders-read',
    });
  });

  it('requires an explicit owner and application grant, and fails closed on malformed config', async () => {
    const service = serviceFor('owner-1');
    const appActor = actor('application', undefined);
    vi.stubEnv('WORKFLOW_CAPABILITY_APP_GRANTS', '[]');
    await expect(
      service.getOpenCapability('orders-read', appActor),
    ).rejects.toMatchObject({
      response: { code: 'CAPABILITY_APPLICATION_NOT_GRANTED' },
    });
    vi.stubEnv('WORKFLOW_CAPABILITY_APP_GRANTS', '{bad json');
    await expect(
      service.getOpenCapability('orders-read', appActor),
    ).rejects.toMatchObject({
      response: { code: 'CAPABILITY_APPLICATION_NOT_GRANTED' },
    });
    vi.stubEnv(
      'WORKFLOW_CAPABILITY_APP_GRANTS',
      JSON.stringify([
        {
          capabilityKey: 'orders-read',
          ownerUserId: 'owner-1',
          appId: 'app-1',
        },
      ]),
    );
    await expect(
      service.getOpenCapability('orders-read', appActor),
    ).resolves.toMatchObject({ key: 'orders-read' });
  });
});

describe('capability input compatibility', () => {
  const capabilityId = '00000000-0000-4000-8000-000000000001';

  it('compares nested object arrays and rejects itemType changes from the actual snapshots', async () => {
    const previousSchema = [
      {
        name: 'orders',
        type: 'array',
        required: true,
        itemType: 'object',
        fields: [{ name: 'id', type: 'string', required: true }],
      },
    ];
    const latestSchema = [
      { name: 'orders', type: 'array', required: true, itemType: 'string' },
    ];
    const compatibility = await compatibilityService(
      previousSchema,
      latestSchema,
    ).getCapabilityCompatibility(capabilityId);
    expect(compatibility.compatible).toBe(false);
    expect(compatibility.differences).toContain(
      '输入字段 orders 数组元素类型变化: object → string',
    );

    const nestedCompatibility = await compatibilityService(
      [
        {
          name: 'orders',
          type: 'array',
          itemType: 'object',
          fields: [
            {
              name: 'region',
              type: 'string',
              required: true,
              defaultValue: 'CN',
            },
          ],
        },
      ],
      [
        {
          name: 'orders',
          type: 'array',
          itemType: 'object',
          fields: [{ name: 'region', type: 'string', required: true }],
        },
      ],
    ).getCapabilityCompatibility(capabilityId);
    expect(nestedCompatibility.compatible).toBe(false);
    expect(nestedCompatibility.differences).toContain(
      '输入字段 orders[].region 由可省略变为必填且无默认值',
    );
  });

  it('rejects losing an old required field default and adding a required nested field without a default', async () => {
    const previousSchema = [
      {
        name: 'order',
        type: 'object',
        required: true,
        defaultValue: { id: 'legacy' },
        fields: [{ name: 'id', type: 'string', required: true }],
      },
    ];
    const latestSchema = [
      {
        name: 'order',
        type: 'object',
        required: true,
        fields: [
          { name: 'id', type: 'string', required: true },
          { name: 'region', type: 'string', required: true },
        ],
      },
    ];
    const compatibility = await compatibilityService(
      previousSchema,
      latestSchema,
    ).getCapabilityCompatibility(capabilityId);
    expect(compatibility.compatible).toBe(false);
    expect(compatibility.differences).toContain(
      '输入字段 order 由可省略变为必填且无默认值',
    );
    expect(compatibility.differences).toContain(
      '新增必填输入字段 order.region 没有默认值',
    );
  });
});
