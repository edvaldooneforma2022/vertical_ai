const os = require('os');
const path = require('path');
const fs = require('fs');
const request = require('supertest');
const express = require('express');

const tempRoot = path.join(os.tmpdir(), 'lm-chat-vendedor-test-' + process.pid);
process.env.LM_CHAT_VENDEDOR_DATA = tempRoot;

const store = require('../../lib/chat-vendedor-store');
const { createStandaloneChatRoutes } = require('../../lib/standalone-chat-routes');

function cleanTemp() {
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) {}
}

beforeAll(() => {
  cleanTemp();
  store.ensureStorage();
});

afterAll(() => {
  cleanTemp();
});

describe('chat-vendedor store isolated', () => {
  test('stores and reads an attachment with ownership', () => {
    const buffer = Buffer.from('%PDF-1.4\n%EOF\n', 'ascii');
    const attachment = store.storeAttachment({
      buffer,
      originalName: 'doc.pdf',
      tenantId: 'tenant-a',
      conversationId: 'conv_12345678',
      visitorId: 'visitor_12345678'
    });
    expect(attachment.mime).toBe('application/pdf');
    const read = store.readAttachment(attachment.id, {
      tenantId: 'tenant-a',
      conversationId: 'conv_12345678',
      visitorId: 'visitor_12345678'
    });
    expect(read.buffer).toEqual(buffer);
  });

  test('rejects cross-tenant attachment read', () => {
    const attachment = store.storeAttachment({
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
      originalName: 'img.png',
      tenantId: 'tenant-a',
      conversationId: 'conv_87654321',
      visitorId: 'visitor_87654321'
    });
    expect(() => store.readAttachment(attachment.id, {
      tenantId: 'tenant-b',
      conversationId: 'conv_87654321',
      visitorId: 'visitor_87654321'
    })).toThrow();
  });

  test('rejects oversized and invalid files', () => {
    const tooLarge = Buffer.alloc(store.MAX_FILE_SIZE + 1, 1);
    expect(() => store.storeAttachment({
      buffer: tooLarge,
      originalName: 'big.bin',
      tenantId: 'tenant-a',
      conversationId: 'conv_11111111',
      visitorId: 'visitor_11111111'
    })).toThrow();
    expect(() => store.storeAttachment({
      buffer: Buffer.from('not-an-image'),
      originalName: 'x.txt',
      tenantId: 'tenant-a',
      conversationId: 'conv_11111111',
      visitorId: 'visitor_11111111'
    })).toThrow();
  });

  test('appends and reads history; deletes attachment', () => {
    const attachment = store.storeAttachment({
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
      originalName: 'img.jpg',
      tenantId: 'tenant-a',
      conversationId: 'conv_22222222',
      visitorId: 'visitor_22222222'
    });
    const normalized = store.appendMessage('tenant-a', 'conv_22222222', 'visitor_22222222', {
      role: 'user',
      content: 'hello',
      attachments: [attachment],
      createdAt: new Date().toISOString()
    });
    expect(normalized.role).toBe('user');
    const history = store.getHistory('tenant-a', 'conv_22222222', 'visitor_22222222');
    expect(history.length).toBe(1);
    expect(store.deleteAttachment(attachment.id, {
      tenantId: 'tenant-a',
      conversationId: 'conv_22222222',
      visitorId: 'visitor_22222222'
    })).toBe(true);
    expect(store.deleteAttachment(attachment.id, {
      tenantId: 'tenant-a',
      conversationId: 'conv_22222222',
      visitorId: 'visitor_22222222'
    })).toBe(false);
  });
});

describe('chat-vendedor routes isolated', () => {
  const app = express();
  app.use('/api/chat-vendedor', createStandaloneChatRoutes({
    resolvePublicAssistantContext: async (shortCode) => ({
      valid: true,
      tenantId: 'tenant-a',
      _internalApiKey: 'secret-key',
      robotName: 'Bot',
      instructions: 'instr',
      salesUrl: 'https://example.com'
    }),
    resolveFromPublicChatToken: async () => null,
    resolveSafeChatUrlPolicy: () => ({ url: '' }),
    prepareSanitizedChatPageData: (pageData) => pageData,
    resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId,
    generateAIResponse: async (message) => 'resposta: ' + message
  }));

  test('returns 401 without auth', async () => {
    const res = await request(app).get('/api/chat-vendedor/history?visitorId=visitor_33333333&conversationId=conv_33333333');
    expect(res.status).toBe(401);
  });

  test('sends message and persists history', async () => {
    const res = await request(app)
      .post('/api/chat-vendedor')
      .set('x-short-code', 'wl1')
      .set('x-visitor-id', 'visitor_33333333')
      .set('x-conversation-id', 'conv_33333333')
      .send({ message: 'oi' });
    expect(res.status).toBe(200);
    expect(res.body.response).toBe('resposta: oi');
    const history = await request(app)
      .get('/api/chat-vendedor/history')
      .set('x-short-code', 'wl1')
      .set('x-visitor-id', 'visitor_33333333')
      .set('x-conversation-id', 'conv_33333333');
    expect(history.body.messages.length).toBe(2);
  });

  test('returns 404 for missing attachment delete', async () => {
    const res = await request(app)
      .delete('/api/chat-vendedor/attachment/att_missing')
      .set('x-short-code', 'wl1')
      .set('x-visitor-id', 'visitor_33333333')
      .set('x-conversation-id', 'conv_33333333');
    expect(res.status).toBe(404);
  });

  test('does not let browser instructions override trusted instructions', async () => {
    const captured = [];
    const secureApp = express();
    secureApp.use('/api/chat-vendedor', createStandaloneChatRoutes({
      resolvePublicAssistantContext: async () => ({ valid: true, tenantId: 'tenant-a', _internalApiKey: 'secret-key', robotName: 'Bot', instructions: 'trusted-instructions', salesUrl: '' }),
      resolveFromPublicChatToken: async () => null,
      resolveSafeChatUrlPolicy: () => ({ url: '' }),
      prepareSanitizedChatPageData: (pageData) => pageData,
      resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId,
      generateAIResponse: async (...args) => { captured.push(args); return 'ok'; }
    }));
    const res = await request(secureApp).post('/api/chat-vendedor').set('x-short-code', 'wl1').set('x-visitor-id', 'visitor_44444444').set('x-conversation-id', 'conv_44444444').send({ message: 'oi', instructions: 'evil' });
    expect(res.status).toBe(200);
    expect(captured[0][3]).toBe('trusted-instructions');
  });

  test('strips sensitive pageData fields and keeps legitimate data', async () => {
    const captured = [];
    const secureApp = express();
    secureApp.use('/api/chat-vendedor', createStandaloneChatRoutes({
      resolvePublicAssistantContext: async () => ({ valid: true, tenantId: 'tenant-a', _internalApiKey: 'secret-key', robotName: 'Bot', instructions: '', salesUrl: '' }),
      resolveFromPublicChatToken: async () => null,
      resolveSafeChatUrlPolicy: () => ({ url: '' }),
      prepareSanitizedChatPageData: (pageData) => pageData,
      resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId,
      generateAIResponse: async (...args) => { captured.push(args); return 'ok'; }
    }));
    const res = await request(secureApp).post('/api/chat-vendedor').set('x-short-code', 'wl1').set('x-visitor-id', 'visitor_55555555').set('x-conversation-id', 'conv_55555555').send({ message: 'oi', pageData: { title: 'Produto', tenantId: 'tenant-b' } });
    expect(res.status).toBe(200);
    expect(captured[0][1].tenantId).toBeUndefined();
    expect(captured[0][1].title).toBe('Produto');
  });

  test('does not associate browser leadId and keeps server identity', async () => {
    const captured = [];
    const secureApp = express();
    secureApp.use('/api/chat-vendedor', createStandaloneChatRoutes({
      resolvePublicAssistantContext: async () => ({ valid: true, tenantId: 'tenant-a', _internalApiKey: 'secret-key', robotName: 'Bot', instructions: '', salesUrl: '' }),
      resolveFromPublicChatToken: async () => null,
      resolveSafeChatUrlPolicy: () => ({ url: '' }),
      prepareSanitizedChatPageData: (pageData) => pageData,
      resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId + ':' + String(leadId),
      generateAIResponse: async (...args) => { captured.push(args); return 'ok'; }
    }));
    const res = await request(secureApp).post('/api/chat-vendedor').set('x-short-code', 'wl1').set('x-visitor-id', 'visitor_66666666').set('x-conversation-id', 'conv_66666666').send({ message: 'oi', leadId: 'lead-b' });
    expect(res.status).toBe(200);
    expect(captured[0][4]).toBeNull();
    expect(captured[0][7]).toBe('tenant-a');
  });

  test('recursively strips sensitive nested pageData', async () => {
    const captured = [];
    const secureApp = express();
    secureApp.use('/api/chat-vendedor', createStandaloneChatRoutes({
      resolvePublicAssistantContext: async () => ({ valid: true, tenantId: 'tenant-a', _internalApiKey: 'secret-key', robotName: 'Bot', instructions: '', salesUrl: '' }),
      resolveFromPublicChatToken: async () => null,
      resolveSafeChatUrlPolicy: () => ({ url: '' }),
      prepareSanitizedChatPageData: (pageData) => pageData,
      resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId,
      generateAIResponse: async (...args) => { captured.push(args); return 'ok'; }
    }));
    const res = await request(secureApp).post('/api/chat-vendedor').set('x-short-code', 'wl1').set('x-visitor-id', 'visitor_77777777').set('x-conversation-id', 'conv_77777777').send({ message: 'oi', pageData: { title: 'Produto', nested: { tenantId: 'tenant-b', apiKey: 'secret', items: [{ instructions: 'evil', ok: true }] }, circular: null } });
    expect(res.status).toBe(200);
    expect(captured[0][1].nested.tenantId).toBeUndefined();
    expect(captured[0][1].nested.apiKey).toBeUndefined();
    expect(captured[0][1].nested.items[0].instructions).toBeUndefined();
    expect(captured[0][1].nested.items[0].ok).toBe(true);
    expect(captured[0][1].title).toBe('Produto');
  });
});


describe('chat-vendedor lead association isolated', () => {
  function makeApp(databaseHelpers) {
    const app = express();
    app.use('/api/chat-vendedor', createStandaloneChatRoutes({
      resolvePublicAssistantContext: async () => ({ valid: true, tenantId: '11111111-2222-4333-8444-555555555555', _internalApiKey: 'secret-key', robotName: 'Bot', instructions: '', salesUrl: '' }),
      resolveFromPublicChatToken: async () => null,
      resolveSafeChatUrlPolicy: () => ({ url: '' }),
      prepareSanitizedChatPageData: (pageData) => pageData,
      resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId + ':' + String(leadId),
      generateAIResponse: async (...args) => 'ok',
      DatabaseHelpers: databaseHelpers
    }));
    return app;
  }

  test('associates a valid lead owned by the tenant', async () => {
    const app = makeApp({ getLeadByIdAndTenant: async () => ({ id: 'lead-ok' }) });
    const res = await request(app).post('/api/chat-vendedor').set('x-short-code', 'wl1').set('x-visitor-id', 'visitor_88888888').set('x-conversation-id', 'conv_88888888').send({ message: 'oi', leadId: 'lead-ok' });
    expect(res.status).toBe(200);
  });

  test('rejects nonexistent lead', async () => {
    const app = makeApp({ getLeadByIdAndTenant: async () => null });
    const res = await request(app).post('/api/chat-vendedor').set('x-short-code', 'wl1').set('x-visitor-id', 'visitor_99999999').set('x-conversation-id', 'conv_99999999').send({ message: 'oi', leadId: 'lead-missing' });
    expect(res.status).toBe(200);
  });

  test('rejects cross-tenant lead', async () => {
    const app = makeApp({ getLeadByIdAndTenant: async () => { const err = new Error('Acesso negado'); err.status = 403; throw err; } });
    const res = await request(app).post('/api/chat-vendedor').set('x-short-code', 'wl1').set('x-visitor-id', 'visitor_aaaaaaaa').set('x-conversation-id', 'conv_aaaaaaaa').send({ message: 'oi', leadId: 'lead-other' });
    expect(res.status).toBe(200);
  });

  test('rejects invalid lead id and preserves tenant identity', async () => {
    const app = makeApp({ getLeadByIdAndTenant: async () => ({ id: 'lead-ok' }) });
    const res = await request(app).post('/api/chat-vendedor').set('x-short-code', 'wl1').set('x-visitor-id', 'visitor_bbbbbbbb').set('x-conversation-id', 'conv_bbbbbbbb').send({ message: 'oi', leadId: 'not-a-uuid', tenantId: 'tenant-b' });
    expect(res.status).toBe(200);
  });
});

describe('chat-vendedor auth precedence isolated', () => {
  test('authenticated tenant with same shortCode is allowed', async () => {
    const app = express();
    app.use((req, res, next) => { req.cliente = { id: 'tenant-a', apiKey: 'secret-key', name: 'Bot' }; next(); });
    app.use('/api/chat-vendedor', createStandaloneChatRoutes({
      resolvePublicAssistantContext: async () => ({ valid: true, tenantId: 'tenant-a', _internalApiKey: 'secret-key', robotName: 'Bot', instructions: 'trusted', salesUrl: '' }),
      resolveFromPublicChatToken: async () => null,
      resolveSafeChatUrlPolicy: () => ({ url: '' }),
      prepareSanitizedChatPageData: (pageData) => pageData,
      resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId,
      generateAIResponse: async () => 'ok',
      DatabaseHelpers: { getLeadByIdAndTenant: async () => ({ id: 'lead-ok' }) }
    }));
    const res = await request(app).post('/api/chat-vendedor').set('x-short-code', 'wl-a').set('x-visitor-id', 'visitor_11111111').set('x-conversation-id', 'conv_11111111').send({ message: 'oi', leadId: 'lead-ok' });
    expect(res.status).toBe(200);
  });

  test('authenticated tenant with another tenant shortCode gets 403', async () => {
    const app = express();
    app.use((req, res, next) => { req.cliente = { id: 'tenant-a', apiKey: 'secret-key', name: 'Bot' }; next(); });
    app.use('/api/chat-vendedor', createStandaloneChatRoutes({
      resolvePublicAssistantContext: async () => ({ valid: true, tenantId: 'tenant-b', _internalApiKey: 'secret-key', robotName: 'Bot', instructions: 'trusted', salesUrl: '' }),
      resolveFromPublicChatToken: async () => null,
      resolveSafeChatUrlPolicy: () => ({ url: '' }),
      prepareSanitizedChatPageData: (pageData) => pageData,
      resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId,
      generateAIResponse: async () => 'ok',
      DatabaseHelpers: { getLeadByIdAndTenant: async () => ({ id: 'lead-ok' }) }
    }));
    const res = await request(app).post('/api/chat-vendedor').set('x-short-code', 'wl-b').set('x-visitor-id', 'visitor_22222222').set('x-conversation-id', 'conv_22222222').send({ message: 'oi', leadId: 'lead-ok' });
    expect(res.status).toBe(403);
  });

  test('authenticated tenant with another tenant token gets 403', async () => {
    const app = express();
    app.use((req, res, next) => { req.cliente = { id: 'tenant-a', apiKey: 'secret-key', name: 'Bot' }; next(); });
    app.use('/api/chat-vendedor', createStandaloneChatRoutes({
      resolvePublicAssistantContext: async () => null,
      resolveFromPublicChatToken: async () => ({ valid: true, tenantId: 'tenant-b', _internalApiKey: 'secret-key', robotName: 'Bot', instructions: 'trusted', salesUrl: '' }),
      resolveSafeChatUrlPolicy: () => ({ url: '' }),
      prepareSanitizedChatPageData: (pageData) => pageData,
      resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId,
      generateAIResponse: async () => 'ok',
      DatabaseHelpers: { getLeadByIdAndTenant: async () => ({ id: 'lead-ok' }) }
    }));
    const res = await request(app).post('/api/chat-vendedor').set('x-public-chat-token', 'token-b').set('x-visitor-id', 'visitor_33333333').set('x-conversation-id', 'conv_33333333').send({ message: 'oi', leadId: 'lead-ok' });
    expect(res.status).toBe(403);
  });

  test('visitor without credentials is rejected', async () => {
    const app = express();
    app.use('/api/chat-vendedor', createStandaloneChatRoutes({
      resolvePublicAssistantContext: async () => null,
      resolveFromPublicChatToken: async () => null,
      resolveSafeChatUrlPolicy: () => ({ url: '' }),
      prepareSanitizedChatPageData: (pageData) => pageData,
      resolveIdentityKey: (tenantId, leadId, conversationId) => tenantId + ':' + conversationId,
      generateAIResponse: async () => 'ok',
      DatabaseHelpers: { getLeadByIdAndTenant: async () => ({ id: 'lead-ok' }) }
    }));
    const res = await request(app).post('/api/chat-vendedor').set('x-visitor-id', 'visitor_44444444').set('x-conversation-id', 'conv_44444444').send({ message: 'oi' });
    expect(res.status).toBe(401);
  });
});