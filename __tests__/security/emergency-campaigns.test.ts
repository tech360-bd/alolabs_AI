// @vitest-environment node
/**
 * Emergency controls on bulk outbound campaigns.
 *
 * A campaign runs as a loop over recipients in the background of the request
 * that created it. A stop that arrives while the loop is running must end the
 * campaign at the next recipient — checking only when the campaign is created
 * would let a stop be spent past for the whole list.
 *
 * Real SQLite database, real route modules, real control service. Only the
 * WhatsApp transport is replaced (there is no Meta endpoint to talk to here).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { createRealDb, seedCompany, type RealDb } from '../helpers/real-db';

const headerStore = vi.hoisted(() => ({ current: new Headers() }));
vi.mock('next/headers', () => ({
  headers: async () => headerStore.current,
  cookies: async () => ({ get: () => undefined }),
}));

const transport = vi.hoisted(() => ({
  sent: [] as string[],
  onSend: undefined as undefined | ((phone: string) => Promise<void>),
}));
vi.mock('@/lib/whatsapp/config', () => ({
  getWhatsAppClient: async () => ({
    client: {
      sendTemplate: async (phone: string) => {
        transport.sent.push(phone);
        if (transport.onSend) await transport.onSend(phone);
        return { success: true, messageId: `wamid-${transport.sent.length}` };
      },
    },
  }),
}));

// Static imports: `createRealDb()` resets the module registry, so a route
// imported afterwards would get its own copy of the emergency-state module —
// and its own cache — instead of the one the control service resets.
import * as whatsappCampaigns from '@/app/api/whatsapp/campaigns/route';
import * as smsCampaigns from '@/app/api/sms/campaigns/route';
import { createSessionToken } from '@/lib/auth';
import { setEmergencyControl } from '@/lib/governance/emergency';
import { resetGovernanceStateCache } from '@/lib/governance/emergency-state';

interface StoredCampaign {
  id: string;
  status: string;
  error?: string;
  recipients: Array<{ phone: string; status?: string }>;
  stats: { total: number; sent: number; failed: number };
}

let real: RealDb;
let db: PrismaClient;
let companyId: string;
let token: string;

const OWNER = { userId: 'campaign-owner', role: 'super_admin', name: 'Platform Owner' };

async function readCampaign(prefix: string): Promise<StoredCampaign | null> {
  const rows = await db.settings.findMany({ where: { key: { startsWith: prefix } } });
  if (rows.length === 0) return null;
  return JSON.parse(rows[0].value) as StoredCampaign;
}

async function waitForCampaign(prefix: string): Promise<StoredCampaign> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const campaign = await readCampaign(prefix);
    if (campaign && (campaign.status === 'failed' || campaign.status === 'completed')) return campaign;
    if (Date.now() > deadline) {
      throw new Error(`campaign did not settle: ${JSON.stringify(campaign)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function post(route: string, body: unknown): NextRequest {
  return new NextRequest(`https://alolabs.test${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

const whatsappBody = {
  name: 'Incident drill',
  template: { name: 'welcome', language: 'en', components: [] },
  phoneNumberId: 'phone-1',
  recipients: [{ phone: '15550000001' }, { phone: '15550000002' }, { phone: '15550000003' }],
};

const smsBody = {
  name: 'Incident drill',
  messageTemplate: 'Hello',
  recipients: [{ phone: '15550000001' }, { phone: '15550000002' }, { phone: '15550000003' }],
};

beforeAll(async () => {
  real = await createRealDb('emergency-campaigns');
  db = real.db;
  await db.user.create({
    data: { id: OWNER.userId, email: 'owner@alolabs.test', passwordHash: 'x', name: 'Owner', role: 'super_admin' },
  });
  const company = await seedCompany(db, 'Campaign Co');
  companyId = company.id;
  await db.companyUser.create({ data: { companyId, userId: OWNER.userId, role: 'owner' } });
});

afterAll(async () => {
  await real.cleanup();
});

beforeEach(async () => {
  await db.settings.deleteMany({
    where: {
      OR: [
        { key: { startsWith: 'emergency' } },
        { key: { startsWith: 'whatsapp:campaign:' } },
        { key: { startsWith: 'sms:campaign:' } },
        { key: { startsWith: 'sms:message:' } },
      ],
    },
  });
  await db.settings.upsert({
    where: { key: 'whatsapp:numbers' },
    update: {
      value: JSON.stringify([{ phoneNumberId: 'phone-1', companyId, isDefault: true }]),
    },
    create: {
      key: 'whatsapp:numbers',
      type: 'json',
      value: JSON.stringify([{ phoneNumberId: 'phone-1', companyId, isDefault: true }]),
    },
  });
  await db.auditLog.deleteMany({});
  token = await createSessionToken(OWNER.userId);
  headerStore.current = new Headers({ authorization: `Bearer ${token}` });
  transport.sent = [];
  transport.onSend = undefined;
  resetGovernanceStateCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetGovernanceStateCache();
});

describe('WhatsApp campaigns', () => {
  it('completes a campaign while no control is engaged', async () => {
    const response = await whatsappCampaigns.POST(post('/api/whatsapp/campaigns', whatsappBody));
    expect(response.status).toBe(200);

    const campaign = await waitForCampaign('whatsapp:campaign:');
    expect(campaign.status).toBe('completed');
    expect(campaign.stats.sent).toBe(3);
    expect(transport.sent).toEqual(['15550000001', '15550000002', '15550000003']);
  });

  it('refuses to start a campaign while communication is stopped', async () => {
    await setEmergencyControl({ control: 'stop_communication', enabled: true, actor: OWNER });

    const response = await whatsappCampaigns.POST(post('/api/whatsapp/campaigns', whatsappBody));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'emergency_stop', details: { control: 'stop_communication' } },
    });
    // No campaign row, no message.
    expect(await readCampaign('whatsapp:campaign:')).toBeNull();
    expect(transport.sent).toEqual([]);
  });

  it('halts a running campaign at the next recipient when the stop arrives', async () => {
    transport.onSend = async () => {
      // The stop arrives while the first message is in flight.
      await setEmergencyControl({ control: 'stop_communication', enabled: true, actor: OWNER });
    };

    const response = await whatsappCampaigns.POST(post('/api/whatsapp/campaigns', whatsappBody));
    expect(response.status).toBe(200);

    const campaign = await waitForCampaign('whatsapp:campaign:');
    expect(campaign.status).toBe('failed');
    expect(campaign.error).toMatch(/communication is suspended/i);
    expect(transport.sent).toEqual(['15550000001']);
    expect(campaign.recipients.map((recipient) => recipient.status)).toEqual(['sent', 'pending', 'pending']);
  });

  it('halts a running campaign when a global stop arrives', async () => {
    transport.onSend = async () => {
      await setEmergencyControl({ control: 'global_stop', enabled: true, actor: OWNER });
    };

    await whatsappCampaigns.POST(post('/api/whatsapp/campaigns', whatsappBody));

    const campaign = await waitForCampaign('whatsapp:campaign:');
    expect(campaign.status).toBe('failed');
    expect(campaign.error).toMatch(/global emergency stop/i);
    expect(transport.sent).toEqual(['15550000001']);
  });
});

describe('SMS campaigns', () => {
  it('completes a campaign while no control is engaged', async () => {
    const response = await smsCampaigns.POST(post('/api/sms/campaigns', smsBody));
    expect(response.status).toBe(200);

    const campaign = await waitForCampaign('sms:campaign:');
    expect(campaign.status).toBe('completed');
    expect(campaign.stats.sent).toBe(3);
    expect(await db.settings.count({ where: { key: { startsWith: 'sms:message:' } } })).toBe(3);
  });

  it('refuses to start a campaign while communication is stopped', async () => {
    await setEmergencyControl({ control: 'stop_communication', enabled: true, actor: OWNER });

    const response = await smsCampaigns.POST(post('/api/sms/campaigns', smsBody));
    expect(response.status).toBe(503);
    expect(await readCampaign('sms:campaign:')).toBeNull();
    expect(await db.settings.count({ where: { key: { startsWith: 'sms:message:' } } })).toBe(0);
  });

  it('halts a running campaign at the next recipient when the stop arrives', async () => {
    // The SMS loop records each message as it sends. Engage the stop from the
    // first record, which is the moment the first recipient has been served.
    const originalUpsert = db.settings.upsert.bind(db.settings);
    let engaged = false;
    const intercept = async (args: { where?: { key?: string } }): Promise<unknown> => {
      const result = await originalUpsert(args as Parameters<typeof originalUpsert>[0]);
      const key = args.where?.key ?? '';
      if (!engaged && key.startsWith('sms:message:')) {
        engaged = true;
        await setEmergencyControl({ control: 'stop_communication', enabled: true, actor: OWNER });
      }
      return result;
    };
    vi.spyOn(db.settings, 'upsert').mockImplementation(intercept as unknown as typeof db.settings.upsert);

    const response = await smsCampaigns.POST(post('/api/sms/campaigns', smsBody));
    expect(response.status).toBe(200);

    const campaign = await waitForCampaign('sms:campaign:');
    expect(campaign.status).toBe('failed');
    expect(campaign.error).toMatch(/communication is suspended/i);
    expect(campaign.recipients.map((recipient) => recipient.status)).toEqual(['sent', 'pending', 'pending']);
    expect(await db.settings.count({ where: { key: { startsWith: 'sms:message:' } } })).toBe(1);
  });
});
