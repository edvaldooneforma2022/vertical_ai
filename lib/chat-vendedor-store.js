'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 3;
const MAX_MESSAGES = 200;
const ALLOWED_MIME = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['application/pdf', '.pdf']
]);
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const VISITOR_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const CONVERSATION_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

class ChatVendedorError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ChatVendedorError';
    this.code = code;
    this.status = status;
  }
}

function rootDir() {
  return path.resolve(process.env.LM_CHAT_VENDEDOR_DATA || path.join(__dirname, '..', 'data', 'chat-vendedor'));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700); } catch (_) {}
  }
}

function ensureStorage() {
  ensureDir(rootDir());
}

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function conversationDir(tenantId, conversationId) {
  return path.join(rootDir(), hash(tenantId).slice(0, 64), hash(conversationId).slice(0, 64));
}

function historyPath(tenantId, conversationId) {
  return path.join(conversationDir(tenantId, conversationId), 'history.json');
}

function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isValidVisitor(value) {
  return typeof value === 'string' && VISITOR_PATTERN.test(value);
}

function isValidConversation(value) {
  return typeof value === 'string' && CONVERSATION_PATTERN.test(value);
}

function detectMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  return null;
}

function safeDisplayName(value) {
  const base = path.basename(String(value || ''))
    .replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 180);
  return base || 'anexo';
}

function safeDownloadName(value, mime) {
  const ext = ALLOWED_MIME.get(mime) || '.bin';
  const base = path.basename(safeDisplayName(value)).replace(/\.[^.]+$/, '');
  return `${base || 'anexo'}${ext}`.slice(0, 180);
}

function writeFileAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const tmp = path.join(dir, `.tmp-${process.pid}-${crypto.randomBytes(8).toString('hex')}`);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function publicAttachment(metadata) {
  return {
    id: metadata.id,
    name: metadata.displayName,
    mime: metadata.mime,
    size: metadata.size,
    downloadName: metadata.downloadName,
    createdAt: metadata.createdAt
  };
}

function storeAttachment({ buffer, originalName, tenantId, conversationId, visitorId }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ChatVendedorError('EMPTY_FILE', 'O anexo está vazio.');
  }
  if (buffer.length > MAX_FILE_SIZE) {
    throw new ChatVendedorError('FILE_TOO_LARGE', 'O anexo excede o limite de 10 MB.');
  }
  if (!isValidVisitor(visitorId)) throw new ChatVendedorError('INVALID_VISITOR', 'Identificação de visitante inválida.');
  if (!isValidConversation(conversationId)) throw new ChatVendedorError('INVALID_CONVERSATION', 'Conversa inválida.');

  const mime = detectMime(buffer);
  if (!mime || !ALLOWED_MIME.has(mime)) {
    throw new ChatVendedorError('INVALID_FILE_TYPE', 'Envie uma imagem PNG, JPEG, WebP ou um PDF.');
  }

  const displayName = safeDisplayName(originalName);
  const id = `att_${crypto.randomBytes(24).toString('hex')}`;
  const extension = ALLOWED_MIME.get(mime);
  const dir = conversationDir(tenantId, conversationId);
  ensureDir(dir);
  const fileName = `${id}${extension}`;
  const filePath = path.join(dir, fileName);
  const metaPath = path.join(dir, `${id}.json`);

  writeFileAtomic(filePath, buffer);

  const metadata = {
    id,
    tenantId,
    conversationId,
    visitorId,
    displayName,
    downloadName: safeDownloadName(originalName, mime),
    fileName,
    mime,
    size: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    createdAt: new Date().toISOString()
  };

  try {
    writeFileAtomic(metaPath, JSON.stringify(metadata, null, 2));
  } catch (error) {
    try { fs.unlinkSync(filePath); } catch (_) {}
    throw error;
  }

  return publicAttachment(metadata);
}

function readAttachment(attachmentId, { tenantId, conversationId, visitorId }) {
  if (!isValidId(attachmentId)) throw new ChatVendedorError('INVALID_ATTACHMENT', 'Anexo inválido.');
  if (!isValidVisitor(visitorId)) throw new ChatVendedorError('INVALID_VISITOR', 'Identificação de visitante inválida.');
  if (!isValidConversation(conversationId)) throw new ChatVendedorError('INVALID_CONVERSATION', 'Conversa inválida.');

  const dir = conversationDir(tenantId, conversationId);
  const metaPath = path.join(dir, `${attachmentId}.json`);
  if (!fs.existsSync(metaPath)) throw new ChatVendedorError('NOT_FOUND', 'Anexo não encontrado.');

  let metadata;
  try {
    metadata = readJson(metaPath);
  } catch (_) {
    throw new ChatVendedorError('CORRUPT', 'Não foi possível ler o anexo.');
  }

  if (metadata.tenantId !== tenantId ||
      metadata.conversationId !== conversationId ||
      metadata.visitorId !== visitorId) {
    throw new ChatVendedorError('FORBIDDEN', 'Acesso negado ao anexo.');
  }

  const filePath = path.join(dir, metadata.fileName);
  let buffer;
  try {
    buffer = fs.readFileSync(filePath);
  } catch (_) {
    throw new ChatVendedorError('NOT_FOUND', 'Anexo não encontrado.');
  }

  if (buffer.length !== metadata.size ||
      crypto.createHash('sha256').update(buffer).digest('hex') !== metadata.sha256) {
    throw new ChatVendedorError('CORRUPT', 'O anexo está corrompido ou incompleto.');
  }

  return { metadata, buffer };
}

function deleteAttachment(attachmentId, { tenantId, conversationId, visitorId }) {
  try {
    const { metadata } = readAttachment(attachmentId, { tenantId, conversationId, visitorId });
    const dir = conversationDir(tenantId, conversationId);
    fs.unlinkSync(path.join(dir, metadata.fileName));
    fs.unlinkSync(path.join(dir, `${attachmentId}.json`));
    return true;
  } catch (error) {
    if (error instanceof ChatVendedorError) return false;
    throw error;
  }
}

function normalizeMessage(message) {
  if (!message || typeof message !== 'object') throw new ChatVendedorError('INVALID_MESSAGE', 'Mensagem inválida.');
  if (message.role !== 'user' && message.role !== 'assistant') {
    throw new ChatVendedorError('INVALID_MESSAGE', 'Papel de mensagem inválido.');
  }
  if (typeof message.content !== 'string' || message.content.length === 0) {
    throw new ChatVendedorError('INVALID_MESSAGE', 'Conteúdo de mensagem inválido.');
  }
  if (message.content.length > 10000) {
    throw new ChatVendedorError('MESSAGE_TOO_LONG', 'A mensagem é muito longa.');
  }
  const attachments = Array.isArray(message.attachments) ? message.attachments.slice(0, MAX_ATTACHMENTS) : [];
  return {
    role: message.role,
    content: message.content,
    attachments: attachments.map(publicAttachment),
    createdAt: typeof message.createdAt === 'string' ? message.createdAt : new Date().toISOString()
  };
}

function readHistory(tenantId, conversationId, visitorId) {
  if (!isValidVisitor(visitorId)) throw new ChatVendedorError('INVALID_VISITOR', 'Identificação de visitante inválida.');
  if (!isValidConversation(conversationId)) throw new ChatVendedorError('INVALID_CONVERSATION', 'Conversa inválida.');

  const filePath = historyPath(tenantId, conversationId);
  if (!fs.existsSync(filePath)) {
    return { version: 1, tenantId, conversationId, visitorId, messages: [] };
  }

  let history;
  try {
    history = readJson(filePath);
  } catch (_) {
    throw new ChatVendedorError('CORRUPT', 'Não foi possível ler o histórico.');
  }

  if (history.visitorId !== visitorId) {
    throw new ChatVendedorError('FORBIDDEN', 'Histórico não pertence a este visitante.');
  }
  if (!Array.isArray(history.messages)) {
    throw new ChatVendedorError('CORRUPT', 'Histórico inválido.');
  }

  return {
    version: 1,
    tenantId,
    conversationId,
    visitorId,
    messages: history.messages.slice(-MAX_MESSAGES).map(normalizeMessage)
  };
}

function getHistory(tenantId, conversationId, visitorId) {
  return readHistory(tenantId, conversationId, visitorId).messages;
}

function appendMessage(tenantId, conversationId, visitorId, message) {
  const history = readHistory(tenantId, conversationId, visitorId);
  const normalized = normalizeMessage(message);
  history.messages.push(normalized);
  if (history.messages.length > MAX_MESSAGES) history.messages.splice(0, history.messages.length - MAX_MESSAGES);
  writeFileAtomic(historyPath(tenantId, conversationId), JSON.stringify(history, null, 2));
  return normalized;
}

module.exports = {
  MAX_ATTACHMENTS,
  MAX_FILE_SIZE,
  ChatVendedorError,
  appendMessage,
  deleteAttachment,
  getHistory,
  isValidConversation,
  isValidId,
  isValidVisitor,
  publicAttachment,
  readAttachment,
  storeAttachment,
  ensureStorage
};