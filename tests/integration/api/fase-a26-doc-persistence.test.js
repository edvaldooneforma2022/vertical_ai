const path = require('path');
const fs = require('fs');
const os = require('os');

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'a26-'));
process.env.LM_DOCUMENTS_PATH = path.join(tmpBase, 'documents');
process.env.LM_KNOWLEDGE_DATA_PATH = path.join(tmpBase, 'data');
fs.mkdirSync(process.env.LM_DOCUMENTS_PATH, { recursive: true });
fs.mkdirSync(process.env.LM_KNOWLEDGE_DATA_PATH, { recursive: true });

const { knowledgeBaseManager: kbManager } = require('../../../knowledge-base');

const KB = 'kb_persistence_test';

describe('A2.6 persistência documental (arquivo + metadados)', () => {
  let docId;

  beforeAll(() => {
    kbManager.dataPath = process.env.LM_KNOWLEDGE_DATA_PATH;
    kbManager.documentsPath = process.env.LM_DOCUMENTS_PATH;
    kbManager.knowledgeBases.clear();
    kbManager.loadKnowledgeBases();
  });

  afterAll(() => {
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch (_) {}
  });

  test('upload persiste arquivo físico e metadados no disco', async () => {
    const content = 'Conteudo de teste para persistencia.\nLinha 2.';
    const buf = Buffer.from(content, 'utf8');
    const res = await kbManager.addDocumentFromFile(KB, buf, 'nota.txt', 'text/plain', buf.length);
    expect(res.document).toBeDefined();
    docId = res.document.id;

    const stored = path.join(kbManager.documentsPath, res.document.fileName);
    expect(fs.existsSync(stored)).toBe(true);
    expect(fs.readFileSync(stored, 'utf8')).toBe(content);

    const list = kbManager.getDocumentList(KB);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(docId);
    expect(list[0].originalName).toBe('nota.txt');
  });

  test('simula reinício: reload do disco recupera documento e bytes', () => {
    // Simula restart: perde memória, recarrega do filesystem.
    kbManager.knowledgeBases.clear();
    kbManager.loadKnowledgeBases();

    const list = kbManager.getDocumentList(KB);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(docId);
    expect(list[0].originalName).toBe('nota.txt');

    const stored = path.join(kbManager.documentsPath, fs.readdirSync(kbManager.documentsPath).find((f) => f.endsWith('_nota.txt')));
    expect(fs.existsSync(stored)).toBe(true);
  });
});
