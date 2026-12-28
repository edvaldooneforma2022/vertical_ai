'use strict';

const express = require('express');
const store = require('./chat-vendedor-store');

function createStandaloneChatRoutes(deps) {
  const router = express.Router();

  const SENSITIVE_PAGE_DATA_KEYS = new Set([
    'tenantId', 'visitorId', 'conversationId', 'identityKey',
    '_internalApiKey', 'apiKey', 'shortCode', 'salesUrl', 'instructions'
  ]);

  function sanitizeUntrustedPageData(value, seen) {
    if (value === null || typeof value !== 'object') return value;
    const visited = seen || new WeakSet();
    if (visited.has(value)) return Array.isArray(value) ? [] : {};
    visited.add(value);
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeUntrustedPageData(item, visited));
    }
    const result = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_PAGE_DATA_KEYS.has(key)) continue;
      result[key] = sanitizeUntrustedPageData(val, visited);
    }
    return result;
  }

  function storageReady(res) {
    try {
      store.ensureStorage();
      return true;
    } catch (error) {
      return res.status(503).json({ success: false, error: 'Armazenamento indisponível.' }) && false;
    }
  }

  function resolveAuth(req, res, next) {
    const token = req.get('x-public-chat-token')
      || (req.body && req.body.publicChatToken)
      || req.query.publicChatToken
      || '';
    const shortCode = req.get('x-short-code')
      || (req.body && req.body.shortCode)
      || req.query.shortCode
      || req.query.wlId
      || req.query.chatbotId
      || '';

    if (req.cliente && req.cliente.id && !token && !shortCode) {
      if (!req._publicAssistantContext) {
        req._publicAssistantContext = {
          valid: true,
          tenantId: req.cliente.id,
          _internalApiKey: req.cliente.apiKey || req.billingApiKey || null,
          robotName: req.cliente.name || 'Assistente IA',
          instructions: '',
          salesUrl: ''
        };
      }
      return next();
    }

    const resolve = deps.resolvePublicAssistantContext || deps.resolveContext;
    const resolveToken = deps.resolveFromPublicChatToken;

    Promise.resolve()
      .then(async () => {
        if (token && resolveToken) return resolveToken(token, deps);
        if (shortCode && resolve) return resolve(shortCode, deps);
        if (req.cliente && req.cliente.id) {
          return {
            valid: true,
            tenantId: req.cliente.id,
            _internalApiKey: req.cliente.apiKey || req.billingApiKey || null,
            robotName: req.cliente.name || 'Assistente IA',
            instructions: '',
            salesUrl: ''
          };
        }
        return null;
      })
      .then((ctx) => {
        if (!ctx || !ctx.valid) {
          return res.status(ctx && ctx.status ? ctx.status : 401).json({
            success: false,
            error: ctx && ctx.error ? ctx.error : 'Autenticação obrigatória.'
          });
        }
        if (req.cliente && req.cliente.id && ctx.tenantId && ctx.tenantId !== req.cliente.id) {
          return res.status(403).json({ success: false, error: 'Identidade de tenant divergente.' });
        }
        req.cliente = req.cliente && req.cliente.id ? req.cliente : { id: ctx.tenantId, apiKey: ctx._internalApiKey };
        req._publicAssistantContext = ctx;
        return next();
      })
      .catch(() => res.status(503).json({
        success: false,
        error: 'Serviço temporariamente indisponível.'
      }));
  }

  function readIds(req, res) {
    const body = req.body || {};
    const visitorId = req.get('x-visitor-id') || body.visitorId || req.query.visitorId || '';
    const conversationId = req.get('x-conversation-id') || body.conversationId || req.query.conversationId || '';

    if (!store.isValidVisitor(visitorId) || !store.isValidConversation(conversationId)) {
      res.status(400).json({
        success: false,
        error: 'Identificação de visitante ou conversa inválida.'
      });
      return null;
    }

    return { visitorId, conversationId };
  }

  function sendStorageError(res, error) {
    if (error && error.status) {
      return res.status(error.status).json({
        success: false,
        error: error.message,
        code: error.code
      });
    }
    return res.status(500).json({ success: false, error: 'Falha no armazenamento da conversa.' });
  }

  router.post('/attachment', resolveAuth, express.raw({ type: () => true, limit: '11mb' }), async (req, res) => {
    if (!storageReady(res)) return;
    const ids = readIds(req, res);
    if (!ids) return;

    const buffer = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buffer || buffer.length === 0) {
      return res.status(400).json({ success: false, error: 'O anexo está vazio.' });
    }
    if (buffer.length > store.MAX_FILE_SIZE) {
      return res.status(413).json({ success: false, error: 'O anexo excede o limite de 10 MB.' });
    }

    try {
      const attachment = store.storeAttachment({
        buffer,
        originalName: req.get('x-filename') || 'anexo',
        tenantId: req.cliente.id,
        conversationId: ids.conversationId,
        visitorId: ids.visitorId
      });
      return res.status(201).json({ success: true, attachment });
    } catch (error) {
      return sendStorageError(res, error);
    }
  });

  router.get('/history', resolveAuth, async (req, res) => {
    if (!storageReady(res)) return;
    const ids = readIds(req, res);
    if (!ids) return;

    try {
      const messages = store.getHistory(req.cliente.id, ids.conversationId, ids.visitorId);
      return res.json({ success: true, messages });
    } catch (error) {
      return sendStorageError(res, error);
    }
  });

  router.get('/attachment/:id', resolveAuth, async (req, res) => {
    if (!storageReady(res)) return;
    const ids = readIds(req, res);
    if (!ids) return;

    try {
      const { metadata, buffer } = store.readAttachment(req.params.id, {
        tenantId: req.cliente.id,
        conversationId: ids.conversationId,
        visitorId: ids.visitorId
      });

      res.setHeader('Content-Type', metadata.mime);
      res.setHeader('Content-Length', buffer.length);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      const disposition = metadata.mime === 'application/pdf' ? 'attachment' : 'inline';
      res.setHeader('Content-Disposition', `${disposition}; filename="${metadata.downloadName}"`);
      return res.send(buffer);
    } catch (error) {
      return sendStorageError(res, error);
    }
  });

  router.delete('/attachment/:id', resolveAuth, async (req, res) => {
    if (!storageReady(res)) return;
    const ids = readIds(req, res);
    if (!ids) return;

    try {
      const deleted = store.deleteAttachment(req.params.id, {
        tenantId: req.cliente.id,
        conversationId: ids.conversationId,
        visitorId: ids.visitorId
      });
      if (!deleted) {
        return res.status(404).json({ success: false, error: 'Anexo não encontrado.' });
      }
      return res.json({ success: true });
    } catch (error) {
      return sendStorageError(res, error);
    }
  });

  router.post('/', express.json({ limit: '1mb' }), resolveAuth, async (req, res) => {
    if (!storageReady(res)) return;
    const ids = readIds(req, res);
    if (!ids) return;

    const body = req.body || {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      return res.status(400).json({ success: false, error: 'Mensagem é obrigatória.' });
    }
    if (message.length > 5000) {
      return res.status(413).json({ success: false, error: 'A mensagem excede o limite de 5000 caracteres.' });
    }

    if (Array.isArray(body.attachments) && body.attachments.length > store.MAX_ATTACHMENTS) {
      return res.status(400).json({ success: false, error: 'Máximo de 3 anexos por mensagem.' });
    }

    const attachments = [];
    const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
    for (const item of rawAttachments) {
      const attachmentId = typeof item === 'string' ? item : item && item.id;
      if (!store.isValidId(attachmentId)) {
        return res.status(400).json({ success: false, error: 'Anexo inválido.' });
      }
      try {
        const { metadata } = store.readAttachment(attachmentId, {
          tenantId: req.cliente.id,
          conversationId: ids.conversationId,
          visitorId: ids.visitorId
        });
        attachments.push(store.publicAttachment(metadata));
      } catch (error) {
        return sendStorageError(res, error);
      }
    }

    const rawPageData = body.pageData && typeof body.pageData === 'object' ? body.pageData : {};
    const sanitizedPageData = sanitizeUntrustedPageData(rawPageData);

    const pageData = sanitizedPageData;
    const urlPolicy = deps.resolveSafeChatUrlPolicy
      ? deps.resolveSafeChatUrlPolicy({
          isPublicVisitor: true,
          trustedSalesUrl: req._publicAssistantContext && req._publicAssistantContext.salesUrl,
          requestedUrl: body.url || null,
          requestedPageUrl: pageData.url || null
        })
      : {};
    const processedPageData = deps.prepareSanitizedChatPageData
      ? deps.prepareSanitizedChatPageData(pageData, urlPolicy, true)
      : pageData;

    const instructions = (req._publicAssistantContext && req._publicAssistantContext.instructions) || '';
    const robotName = (req._publicAssistantContext && req._publicAssistantContext.robotName) || 'Assistente IA';
    const requestedLeadId = typeof body.leadId === 'string' && body.leadId.trim() ? body.leadId.trim() : null;
    const tenantUuid = req._publicAssistantContext && typeof req._publicAssistantContext.tenantId === 'string'
      ? req._publicAssistantContext.tenantId.trim()
      : null;
    const isUuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
    let leadId = null;
    if (requestedLeadId && isUuid(tenantUuid) && deps.DatabaseHelpers && typeof deps.DatabaseHelpers.getLeadByIdAndTenant === 'function') {
      try {
        const lead = await deps.DatabaseHelpers.getLeadByIdAndTenant(tenantUuid, requestedLeadId);
        if (lead) leadId = requestedLeadId;
      } catch (error) {
        leadId = null;
      }
    }
    const apiKey = (req._publicAssistantContext && req._publicAssistantContext._internalApiKey)
      || req.cliente.apiKey;
    const tenantId = req.cliente.id;
    const identityKey = deps.resolveIdentityKey(tenantId, leadId, ids.conversationId);

    let aiResponse;
    try {
      aiResponse = await deps.generateAIResponse(
        message,
        processedPageData || {},
        [],
        instructions,
        leadId,
        apiKey,
        robotName,
        tenantId,
        identityKey
      );
    } catch (error) {
      return res.status(502).json({
        success: false,
        error: 'Não foi possível gerar a resposta. Tente novamente.'
      });
    }

    const responseText = String(aiResponse || '').trim() || 'Não foi possível gerar a resposta. Tente novamente.';
    const userMessage = {
      role: 'user',
      content: message,
      attachments: attachments.map(store.publicAttachment),
      createdAt: new Date().toISOString()
    };
    const botMessage = {
      role: 'assistant',
      content: responseText,
      attachments: [],
      createdAt: new Date().toISOString()
    };

    try {
      store.appendMessage(tenantId, ids.conversationId, ids.visitorId, userMessage);
      store.appendMessage(tenantId, ids.conversationId, ids.visitorId, botMessage);
    } catch (error) {
      return sendStorageError(res, error);
    }

    return res.json({
      success: true,
      response: responseText,
      attachments,
      conversationId: ids.conversationId,
      visitorId: ids.visitorId
    });
  });

  router.use((error, req, res, next) => {
    if (error && error.type === 'entity.too.large') {
      return res.status(413).json({ success: false, error: 'O anexo excede o limite permitido.' });
    }
    return next(error);
  });

  return router;
}

module.exports = { createStandaloneChatRoutes };