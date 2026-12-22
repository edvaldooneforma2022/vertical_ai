/**
 * A2.9 — Hardening de persistência documental (testes isolados).
 *
 * Estratégia:
 *  - Nenhum acesso a data/linkmagico.db*, WAL/SHM, backups ou dados reais.
 *  - Banco PostgreSQL mockado; um manager por teste com diretórios temporários.
 *  - Modo obrigatório testado com stubs de /proc/self/mountinfo e platform linux
 *    (simulação de mount), além do comportamento real do Windows com escape.
 *  - Testes POSIX de permissão/falha física são platform-gated; não são SKIP como PASS.
 */

jest.mock('../../../database', () => ({
    db: { query: jest.fn() },
    USE_POSTGRES: false,
    DatabaseHelpers: {
        get: jest.fn(),
        all: jest.fn().mockResolvedValue([]),
        run: jest.fn().mockResolvedValue({})
    }
}));

const fs = require('fs');
const os = require('os');
const path = require('path');

const tempRoots = [];

function tempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempRoots.push(dir);
    return dir;
}

const bootstrapRoot = tempDir('a29-boot-');
process.env.LM_KNOWLEDGE_DATA_PATH = path.join(bootstrapRoot, 'data');
process.env.LM_DOCUMENTS_PATH = path.join(bootstrapRoot, 'documents');
delete process.env.LM_PERSISTENCE_REQUIRED;
delete process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS;

const { KnowledgeBaseManager } = require('../../../knowledge-base');

function readJson(filePath) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function makeManager() {
    const root = tempDir('a29-');
    const data = path.join(root, 'data');
    const documents = path.join(root, 'documents');

    const previous = {
        required: process.env.LM_PERSISTENCE_REQUIRED,
        allowWindows: process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS,
        data: process.env.LM_KNOWLEDGE_DATA_PATH,
        documents: process.env.LM_DOCUMENTS_PATH
    };

    process.env.LM_KNOWLEDGE_DATA_PATH = data;
    process.env.LM_DOCUMENTS_PATH = documents;
    delete process.env.LM_PERSISTENCE_REQUIRED;
    delete process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS;

    let kb;
    try {
        kb = new KnowledgeBaseManager();
    } finally {
        if (previous.required === undefined) delete process.env.LM_PERSISTENCE_REQUIRED;
        else process.env.LM_PERSISTENCE_REQUIRED = previous.required;
        if (previous.allowWindows === undefined) delete process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS;
        else process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS = previous.allowWindows;
        if (previous.data === undefined) delete process.env.LM_KNOWLEDGE_DATA_PATH;
        else process.env.LM_KNOWLEDGE_DATA_PATH = previous.data;
        if (previous.documents === undefined) delete process.env.LM_DOCUMENTS_PATH;
        else process.env.LM_DOCUMENTS_PATH = previous.documents;
    }

    kb.dataPath = data;
    kb.documentsPath = documents;
    kb.usePostgres = false;
    kb.knowledgeBases.clear();
    kb.loadKnowledgeBases();

    return { kb, root, data, documents };
}

const posixTest = process.platform === 'win32' ? test.skip : test;

function withPlatform(platform, fn) {
    const original = process.platform;
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    return Promise.resolve()
        .then(fn)
        .finally(() => {
            Object.defineProperty(process, 'platform', { value: original, configurable: true });
        });
}

function mountLine(mountPoint, fstype) {
    return `36 0 0:1 / ${mountPoint} rw,relatime - ${fstype} /dev/sdX1 rw`;
}

function withFakeLinuxMount(mountInfo, fn) {
    const originalPlatform = process.platform;
    const originalReadFileSync = fs.readFileSync;

    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    const readSpy = jest.spyOn(fs, 'readFileSync').mockImplementation((target, ...args) => {
        if (target === '/proc/self/mountinfo') return mountInfo;
        return originalReadFileSync(target, ...args);
    });

    try {
        return fn();
    } finally {
        readSpy.mockRestore();
        Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    }
}

function buildRequiredManager(mountInfo, data, documents) {
    const previous = {
        required: process.env.LM_PERSISTENCE_REQUIRED,
        allowWindows: process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS,
        data: process.env.LM_KNOWLEDGE_DATA_PATH,
        documents: process.env.LM_DOCUMENTS_PATH
    };

    process.env.LM_PERSISTENCE_REQUIRED = 'true';
    process.env.LM_KNOWLEDGE_DATA_PATH = data;
    process.env.LM_DOCUMENTS_PATH = documents;

    let kb;
    try {
        kb = withFakeLinuxMount(mountInfo, () => new KnowledgeBaseManager());
    } finally {
        if (previous.required === undefined) delete process.env.LM_PERSISTENCE_REQUIRED;
        else process.env.LM_PERSISTENCE_REQUIRED = previous.required;
        if (previous.allowWindows === undefined) delete process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS;
        else process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS = previous.allowWindows;
        if (previous.data === undefined) delete process.env.LM_KNOWLEDGE_DATA_PATH;
        else process.env.LM_KNOWLEDGE_DATA_PATH = previous.data;
        if (previous.documents === undefined) delete process.env.LM_DOCUMENTS_PATH;
        else process.env.LM_DOCUMENTS_PATH = previous.documents;
    }

    return kb;
}

function metadataPath(data, kbKey) {
    return path.join(data, `${kbKey}.json`);
}

function documentFiles(documents, suffix) {
    return fs.readdirSync(documents).filter((file) => file.endsWith(suffix));
}

function hasTransientFiles(documents) {
    return fs.readdirSync(documents).some((file) =>
        file.startsWith('tmp_') ||
        file.startsWith('.trash-') ||
        file.startsWith('.tmp-') ||
        file.startsWith('.lm-write-probe-') ||
        file.endsWith('.tmp')
    );
}

afterAll(() => {
    for (const dir of tempRoots) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('A2.9 validação obrigatória de persistência', () => {
    test('rejeita caminhos relativos e variáveis ausentes em modo obrigatório', () => {
        const previous = {
            required: process.env.LM_PERSISTENCE_REQUIRED,
            data: process.env.LM_KNOWLEDGE_DATA_PATH,
            documents: process.env.LM_DOCUMENTS_PATH
        };

        try {
            process.env.LM_PERSISTENCE_REQUIRED = 'true';
            process.env.LM_KNOWLEDGE_DATA_PATH = 'relative/data';
            process.env.LM_DOCUMENTS_PATH = 'relative/documents';
            expect(() => new KnowledgeBaseManager()).toThrow(/absolutos/);

            delete process.env.LM_DOCUMENTS_PATH;
            expect(() => new KnowledgeBaseManager()).toThrow(/exige/);
        } finally {
            if (previous.required === undefined) delete process.env.LM_PERSISTENCE_REQUIRED;
            else process.env.LM_PERSISTENCE_REQUIRED = previous.required;
            if (previous.data === undefined) delete process.env.LM_KNOWLEDGE_DATA_PATH;
            else process.env.LM_KNOWLEDGE_DATA_PATH = previous.data;
            if (previous.documents === undefined) delete process.env.LM_DOCUMENTS_PATH;
            else process.env.LM_DOCUMENTS_PATH = previous.documents;
        }
    });

    test('rejeita mount ausente, efêmero e raiz', () => {
        const root = tempDir('a29-mount-');
        const mountBase = path.join(root, 'mount');
        fs.mkdirSync(mountBase);
        const data = path.join(mountBase, 'data');
        const documents = path.join(mountBase, 'documents');
        const other = path.join(root, 'outro');
        fs.mkdirSync(other);

        const cases = [
            ['mount ausente', mountLine(other, 'ext4'), /sem mount dedicado/],
            ['mount efêmero', mountLine(mountBase, 'tmpfs'), /efêmero|efemero|raiz/],
            ['mount de raiz', mountLine(path.parse(mountBase).root, 'ext4'), /efémero|efemero|raiz/]
        ];

        for (const [label, info, message] of cases) {
            let error = null;
            try {
                buildRequiredManager(info, data, documents);
            } catch (err) {
                error = err;
            }
            expect(error).not.toBeNull();
            expect(error.message).toMatch(message);
        }
    });

    test('aceita mount dedicado não efêmero, cria diretórios e grava documento', async () => {
        const root = tempDir('a29-valid-');
        const mountBase = path.join(root, 'mount');
        fs.mkdirSync(mountBase);
        const data = path.join(mountBase, 'data');
        const documents = path.join(mountBase, 'documents');

        const kb = buildRequiredManager(mountLine(mountBase, 'ext4'), data, documents);
        expect(fs.existsSync(data)).toBe(true);
        expect(fs.existsSync(documents)).toBe(true);

        const result = await kb.addDocumentFromFile('kb-required', Buffer.from('conteudo obrigatorio'), 'obrigatorio.txt', 'text/plain', 18);
        expect(result.document).toBeDefined();
        expect(fs.existsSync(path.join(documents, result.document.fileName))).toBe(true);
        expect(readJson(metadataPath(data, 'kb-required')).documents).toHaveLength(1);
    });

    test('rejeita metadados e documentos no mesmo diretório', () => {
        const root = tempDir('a29-same-');
        const mountBase = path.join(root, 'mount');
        fs.mkdirSync(mountBase);
        const data = path.join(mountBase, 'data');

        expect(() => buildRequiredManager(mountLine(mountBase, 'ext4'), data, data))
            .toThrow(/mesmo diretorio|mesmo diretório/i);
    });

    test('Windows obrigatório exige escape e caminho absoluto', async () => {
        const root = tempDir('a29-win-');
        const data = path.join(root, 'data');
        const documents = path.join(root, 'documents');
        fs.mkdirSync(data, { recursive: true });
        fs.mkdirSync(documents, { recursive: true });

        const previous = {
            required: process.env.LM_PERSISTENCE_REQUIRED,
            allowWindows: process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS,
            data: process.env.LM_KNOWLEDGE_DATA_PATH,
            documents: process.env.LM_DOCUMENTS_PATH
        };

        try {
            process.env.LM_PERSISTENCE_REQUIRED = 'true';
            process.env.LM_KNOWLEDGE_DATA_PATH = data;
            process.env.LM_DOCUMENTS_PATH = documents;
            delete process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS;

            await withPlatform('win32', async () => {
                expect(() => new KnowledgeBaseManager()).toThrow(/Windows/);

                process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS = 'true';
                const kb = new KnowledgeBaseManager();
                expect(kb.dataPath).toBe(data);
                expect(kb.documentsPath).toBe(documents);

                const result = await kb.addDocumentFromFile('kb-win', Buffer.from('win'), 'win.txt', 'text/plain', 3);
                expect(result.document).toBeDefined();
                expect(fs.existsSync(path.join(documents, result.document.fileName))).toBe(true);
            });
        } finally {
            if (previous.required === undefined) delete process.env.LM_PERSISTENCE_REQUIRED;
            else process.env.LM_PERSISTENCE_REQUIRED = previous.required;
            if (previous.allowWindows === undefined) delete process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS;
            else process.env.LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS = previous.allowWindows;
            if (previous.data === undefined) delete process.env.LM_KNOWLEDGE_DATA_PATH;
            else process.env.LM_KNOWLEDGE_DATA_PATH = previous.data;
            if (previous.documents === undefined) delete process.env.LM_DOCUMENTS_PATH;
            else process.env.LM_DOCUMENTS_PATH = previous.documents;
        }
    });
});

describe('A2.9 atomicidade e rollback', () => {
    test('falha de rename no metadado preserva o antigo e limpa temporários', async () => {
        const { kb, data } = makeManager();
        kb.addFAQ('kb-atomic', 'Pergunta', 'Resposta');
        const file = metadataPath(data, 'kb-atomic');
        const before = fs.readFileSync(file, 'utf8');
        const originalRename = fs.renameSync;

        jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (String(from).startsWith(data) && String(from).includes('.tmp') && String(to) === file) {
                throw new Error('EIO simulado no rename');
            }
            return originalRename(from, to);
        });

        expect(kb.saveKnowledgeBase('kb-atomic')).toBe(false);
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
        expect(fs.readdirSync(data).some((name) => name.endsWith('.tmp'))).toBe(false);
    });

    test('falha PG no add/replace/delete faz rollback e preserva estado anterior', async () => {
        const { kb, data, documents } = makeManager();
        const kbKey = 'kb-pg';
        const first = await kb.addDocumentFromFile(kbKey, Buffer.from('original'), 'original.txt', 'text/plain', 8);
        const oldFile = path.join(documents, first.document.fileName);
        const oldMeta = readJson(metadataPath(data, kbKey));
        expect(oldMeta.documents).toHaveLength(1);
        expect(fs.readFileSync(oldFile, 'utf8')).toBe('original');

        kb.usePostgres = true;
        kb.db = { query: jest.fn() };
        const pgSpy = jest.spyOn(kb, 'saveToPostgres').mockResolvedValue(false);

        await expect(kb.addDocumentFromFile(kbKey, Buffer.from('novo'), 'novo.txt', 'text/plain', 3))
            .rejects.toThrow(/Falha ao persistir documento/);
        let meta = readJson(metadataPath(data, kbKey));
        expect(meta.documents).toHaveLength(1);
        expect(meta.documents[0].id).toBe(first.document.id);
        expect(documentFiles(documents, '_novo.txt')).toEqual([]);
        expect(kb.getDocumentList(kbKey)).toHaveLength(1);
        expect(hasTransientFiles(documents)).toBe(false);

        const replacement = kb.replaceDocument(kbKey, first.document.id, Buffer.from('substituto'), 'substituto.txt', 'text/plain', 10);
        await expect(replacement).rejects.toThrow(/Falha ao persistir documento/);
        meta = readJson(metadataPath(data, kbKey));
        expect(meta.documents).toHaveLength(1);
        expect(meta.documents[0].fileName).toBe(first.document.fileName);
        expect(fs.readFileSync(oldFile, 'utf8')).toBe('original');
        expect(documentFiles(documents, '_substituto.txt')).toEqual([]);
        expect(hasTransientFiles(documents)).toBe(false);

        await expect(kb.deleteDocument(kbKey, first.document.id)).rejects.toThrow(/Falha ao persistir documento/);
        meta = readJson(metadataPath(data, kbKey));
        expect(meta.documents).toHaveLength(1);
        expect(fs.existsSync(oldFile)).toBe(true);
        expect(fs.readFileSync(oldFile, 'utf8')).toBe('original');
        expect(hasTransientFiles(documents)).toBe(false);

        pgSpy.mockRestore();
        expect(kb.getDocumentList(kbKey)).toHaveLength(1);
    });

    test('removeEntry FAQ com falha PG preserva o FAQ (rollback de metadado)', async () => {
        const { kb, data } = makeManager();
        const kbKey = 'kb-remove-faq';
        kb.addFAQ(kbKey, 'Pergunta preservada', 'Resposta preservada');
        const faqId = kb.getKnowledgeBase(kbKey).faqs.find((f) => f.question === 'Pergunta preservada').id;
        const before = readJson(metadataPath(data, kbKey));

        kb.usePostgres = true;
        kb.db = { query: jest.fn() };
        const pgSpy = jest.spyOn(kb, 'saveToPostgres').mockResolvedValue(false);

        await expect(kb.removeEntry(kbKey, faqId, 'faq')).rejects.toThrow();
        expect(readJson(metadataPath(data, kbKey))).toEqual(before);
        expect(kb.knowledgeBases.get(kbKey).faqs.some((f) => f.id === faqId)).toBe(true);

        pgSpy.mockRestore();
    });

    test('removeEntry document remove arquivo e metadados sem órfãos', async () => {
        const { kb, data, documents } = makeManager();
        const kbKey = 'kb-remove-doc';
        const added = await kb.addDocumentFromFile(kbKey, Buffer.from('remover'), 'remover.txt', 'text/plain', 7);

        expect(await kb.removeEntry(kbKey, added.document.id, 'document')).toBe(true);
        expect(fs.existsSync(path.join(documents, added.document.fileName))).toBe(false);
        expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(0);

        const report = kb.reconcileDocuments();
        expect(report.orphanDocuments).toEqual([]);
        expect(report.missingDocuments).toEqual([]);
        expect(report.temporaryFiles).toEqual([]);
    });
});

describe('A2.9 segurança de caminho e symlink', () => {
    test('delete/replace/remove rejeitam traversal em metadata e não apagam fora', async () => {
        const { kb, data, documents, root } = makeManager();
        const kbKey = 'kb-traversal';
        const outside = path.join(root, 'outside.txt');
        fs.writeFileSync(outside, 'NAO-APAGAR');

        const malicious = {
            chatbotId: kbKey,
            faqs: [],
            documents: [{
                id: 'bad-doc',
                type: 'document',
                title: 'malicious',
                content: 'x',
                fileName: '../outside.txt',
                originalName: 'outside.txt',
                mimeType: 'text/plain',
                size: 9,
                extracted: true,
                addedAt: new Date().toISOString(),
                active: true
            }],
            manualEntries: [],
            sources: [],
            totalEntries: 1,
            lastUpdated: new Date().toISOString()
        };
        fs.writeFileSync(metadataPath(data, kbKey), JSON.stringify(malicious, null, 2));
        kb.knowledgeBases.clear();
        kb.loadKnowledgeBases();

        await expect(kb.deleteDocument(kbKey, 'bad-doc')).rejects.toThrow();
        expect(fs.readFileSync(outside, 'utf8')).toBe('NAO-APAGAR');
        expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(1);

        await expect(kb.replaceDocument(kbKey, 'bad-doc', Buffer.from('novo'), 'novo.txt', 'text/plain', 3))
            .rejects.toThrow();
        expect(fs.readFileSync(outside, 'utf8')).toBe('NAO-APAGAR');
        expect(documentFiles(documents, '_novo.txt')).toEqual([]);
        expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(1);

        await expect(kb.removeEntry(kbKey, 'bad-doc', 'document')).rejects.toThrow();
        expect(fs.readFileSync(outside, 'utf8')).toBe('NAO-APAGAR');
        expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(1);
    });

    test.each(['/etc/passwd', '..\\outside.txt', 'C:\\Windows\\evil.txt', '..', '.'])(
        'rejeita nome de arquivo absoluto/fora do diretório: %s',
        async (badName) => {
            const { kb, data, documents } = makeManager();
            const kbKey = 'kb-names';
            const outside = path.join(path.dirname(documents), 'outside.txt');
            fs.writeFileSync(outside, 'NAO-APAGAR');

            const doc = {
                id: 'bad-doc',
                type: 'document',
                title: 'bad',
                content: 'x',
                fileName: badName,
                originalName: 'bad.txt',
                mimeType: 'text/plain',
                size: 1,
                extracted: true,
                addedAt: new Date().toISOString(),
                active: true
            };
            kb.knowledgeBases.set(kbKey, {
                chatbotId: kbKey,
                faqs: [],
                documents: [doc],
                manualEntries: [],
                sources: [],
                totalEntries: 1,
                lastUpdated: new Date().toISOString()
            });
            fs.writeFileSync(metadataPath(data, kbKey), JSON.stringify(kb.knowledgeBases.get(kbKey), null, 2));
            kb.knowledgeBases.clear();
            kb.loadKnowledgeBases();

            await expect(kb.deleteDocument(kbKey, 'bad-doc')).rejects.toThrow();
            expect(fs.readFileSync(outside, 'utf8')).toBe('NAO-APAGAR');
            expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(1);
            expect(fs.readdirSync(documents).length).toBe(0);
        }
    );

    posixTest('symlink de arquivo é rejeitado e não apaga alvo', async () => {
        const { kb, data, documents, root } = makeManager();
        const kbKey = 'kb-symlink';
        const outside = path.join(root, 'outside.txt');
        fs.writeFileSync(outside, 'ALVO-NAO-APAGAR');
        const link = path.join(documents, 'link.txt');
        fs.symlinkSync(outside, link);

        const doc = {
            id: 'symlink-doc',
            type: 'document',
            title: 'link',
            content: 'x',
            fileName: 'link.txt',
            originalName: 'link.txt',
            mimeType: 'text/plain',
            size: 1,
            extracted: true,
            addedAt: new Date().toISOString(),
            active: true
        };
        kb.knowledgeBases.set(kbKey, {
            chatbotId: kbKey,
            faqs: [],
            documents: [doc],
            manualEntries: [],
            sources: [],
            totalEntries: 1,
            lastUpdated: new Date().toISOString()
        });
        fs.writeFileSync(metadataPath(data, kbKey), JSON.stringify(kb.knowledgeBases.get(kbKey), null, 2));
        kb.knowledgeBases.clear();
        kb.loadKnowledgeBases();

        await expect(kb.deleteDocument(kbKey, 'symlink-doc')).rejects.toThrow(/Symlink|symlink|invalido|invalid/i);
        expect(fs.readFileSync(outside, 'utf8')).toBe('ALVO-NAO-APAGAR');
        expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
        expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(1);
    });

    test('symlink/reparse point de diretório é rejeitado e não apaga alvo', async () => {
        const { kb, data, documents, root } = makeManager();
        const kbKey = 'kb-junction';
        const outsideDir = path.join(root, 'outside-dir');
        fs.mkdirSync(outsideDir);
        fs.writeFileSync(path.join(outsideDir, 'target.txt'), 'ALVO-NAO-APAGAR');
        const junction = path.join(documents, 'junction-dir');
        if (process.platform === 'win32') fs.symlinkSync(outsideDir, junction, 'junction');
        else fs.symlinkSync(outsideDir, junction, 'dir');

        const doc = {
            id: 'junction-doc',
            type: 'document',
            title: 'junction',
            content: 'x',
            fileName: 'junction-dir',
            originalName: 'junction-dir',
            mimeType: 'text/plain',
            size: 1,
            extracted: true,
            addedAt: new Date().toISOString(),
            active: true
        };
        kb.knowledgeBases.set(kbKey, {
            chatbotId: kbKey,
            faqs: [],
            documents: [doc],
            manualEntries: [],
            sources: [],
            totalEntries: 1,
            lastUpdated: new Date().toISOString()
        });
        fs.writeFileSync(metadataPath(data, kbKey), JSON.stringify(kb.knowledgeBases.get(kbKey), null, 2));
        kb.knowledgeBases.clear();
        kb.loadKnowledgeBases();

        await expect(kb.deleteDocument(kbKey, 'junction-doc')).rejects.toThrow(/Symlink|symlink|invalido|invalid/i);
        expect(fs.readFileSync(path.join(outsideDir, 'target.txt'), 'utf8')).toBe('ALVO-NAO-APAGAR');
        expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(1);
    });
});

describe('A2.9 órfãos, temporários e reconciliação', () => {
    test('reconcile dry-run relata órfãos, temporários e faltantes sem apagar', async () => {
        const { kb, data, documents } = makeManager();
        const kbKey = 'kb-reconcile';
        const valid = await kb.addDocumentFromFile(kbKey, Buffer.from('valido'), 'valido.txt', 'text/plain', 6);

        fs.writeFileSync(path.join(documents, 'orphan.txt'), 'orca');
        fs.writeFileSync(path.join(documents, 'tmp_x.txt'), 'temp');
        fs.writeFileSync(path.join(documents, '.trash-x.txt'), 'trash');
        fs.writeFileSync(path.join(documents, '.tmp-y.tmp'), 'temp2');
        fs.writeFileSync(path.join(documents, '.lm-write-probe-z.tmp'), 'probe');

        const meta = readJson(metadataPath(data, kbKey));
        meta.documents.push({
            id: 'missing-doc',
            type: 'document',
            title: 'missing',
            content: 'x',
            fileName: 'missing.txt',
            originalName: 'missing.txt',
            mimeType: 'text/plain',
            size: 1,
            extracted: true,
            addedAt: new Date().toISOString(),
            active: true
        });
        fs.writeFileSync(metadataPath(data, kbKey), JSON.stringify(meta, null, 2));

        const report = kb.reconcileDocuments();
        expect(report.dryRun).toBe(true);
        expect(report.referencedDocuments).toBe(2);
        expect(report.orphanDocuments).toContain('orphan.txt');
        expect(report.temporaryFiles).toEqual(expect.arrayContaining([
            'tmp_x.txt',
            '.trash-x.txt',
            '.tmp-y.tmp',
            '.lm-write-probe-z.tmp'
        ]));
        expect(report.missingDocuments).toContain('missing.txt');
        expect(fs.existsSync(path.join(documents, 'orphan.txt'))).toBe(true);
        expect(fs.existsSync(path.join(documents, valid.document.fileName))).toBe(true);
        expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(2);
        expect(() => kb.reconcileDocuments({ dryRun: false })).toThrow(/Limpeza automatica|Limpeza automática/i);
    });
});

describe('A2.9 isolamento e compatibilidade', () => {
    test('isolamento tenant/assistente: exclusão afeta apenas o alvo e sobrevive a reload', async () => {
        const { kb, data, documents } = makeManager();
        const a1 = 'tenantA__assistant1';
        const a2 = 'tenantA__assistant2';
        const b = 'tenantB__assistant1';

        const docA1 = await kb.addDocumentFromFile(a1, Buffer.from('A1'), 'a1.txt', 'text/plain', 2);
        const docA2 = await kb.addDocumentFromFile(a2, Buffer.from('A2'), 'a2.txt', 'text/plain', 2);
        const docB = await kb.addDocumentFromFile(b, Buffer.from('B'), 'b.txt', 'text/plain', 1);

        expect(kb.getDocumentList(a1)).toHaveLength(1);
        expect(kb.getDocumentList(a2)).toHaveLength(1);
        expect(kb.getDocumentList(b)).toHaveLength(1);

        expect(await kb.deleteDocument(a1, docA1.document.id)).toBe(true);
        expect(kb.getDocumentList(a1)).toHaveLength(0);
        expect(kb.getDocumentList(a2)).toHaveLength(1);
        expect(kb.getDocumentList(b)).toHaveLength(1);
        expect(fs.existsSync(path.join(documents, docA2.document.fileName))).toBe(true);
        expect(fs.existsSync(path.join(documents, docB.document.fileName))).toBe(true);

        kb.knowledgeBases.clear();
        kb.loadKnowledgeBases();
        expect(kb.getDocumentList(a2)).toHaveLength(1);
        expect(kb.getDocumentList(b)).toHaveLength(1);
        expect(readJson(metadataPath(data, a2)).documents).toHaveLength(1);
        expect(readJson(metadataPath(data, b)).documents).toHaveLength(1);
    });

    test('compatibilidade: FAQ/manual/URL, upload, replace, delete e reload', async () => {
        const { kb, data, documents } = makeManager();
        const kbKey = 'kb-compat';

        kb.addFAQ(kbKey, 'Qual o horario?', 'Segunda a sexta.');
        kb.addManualEntry(kbKey, 'Manual', 'Conteudo manual');
        kb.addUrlSource(kbKey, 'https://example.com', { data: 'fonte' });
        expect(kb.getKnowledgeBase(kbKey).faqs.some((f) => f.question === 'Qual o horario?')).toBe(true);
        expect(kb.getKnowledgeBase(kbKey).manualEntries.length).toBeGreaterThan(0);
        expect(kb.getKnowledgeBase(kbKey).sources.length).toBeGreaterThan(0);

        const added = await kb.addDocumentFromFile(kbKey, Buffer.from('conteudo doc'), 'doc.txt', 'text/plain', 12);
        expect(kb.getDocumentList(kbKey)).toHaveLength(1);
        expect(readJson(metadataPath(data, kbKey)).documents[0].fileName).toBe(added.document.fileName);

        kb.knowledgeBases.clear();
        kb.loadKnowledgeBases();
        expect(kb.getDocumentList(kbKey)).toHaveLength(1);
        expect(kb.getKnowledgeBase(kbKey).faqs.some((f) => f.question === 'Qual o horario?')).toBe(true);

        const replaced = await kb.replaceDocument(kbKey, added.document.id, Buffer.from('novo'), 'doc2.txt', 'text/plain', 4);
        expect(replaced.replaced).toBe(true);
        expect(kb.getDocumentList(kbKey)[0].fileName).not.toBe(added.document.fileName);
        expect(fs.existsSync(path.join(documents, added.document.fileName))).toBe(false);

        expect(await kb.deleteDocument(kbKey, replaced.document.id)).toBe(true);
        expect(kb.getDocumentList(kbKey)).toHaveLength(0);
        expect(await kb.deleteDocument(kbKey, 'nao-existe')).toBe(false);
        expect(await kb.replaceDocument(kbKey, 'nao-existe', Buffer.from('x'), 'x.txt', 'text/plain', 1)).toBeNull();
        expect(await kb.removeEntry(kbKey, 'nao-existe', 'faq')).toBe(false);
        expect(await kb.removeEntry(kbKey, 'nao-existe', 'document')).toBe(false);
        expect(kb.saveKnowledgeBase('../evil')).toBe(false);
    });

    test('falha fisica de escrita em add/delete preserva estado (dataPath invalido)', async () => {
        const { kb, data, documents } = makeManager();
        const kbKey = 'kb-physical';
        const added = await kb.addDocumentFromFile(kbKey, Buffer.from('nao-deletar'), 'keep.txt', 'text/plain', 11);
        const filePath = path.join(documents, added.document.fileName);
        const dataBackup = `${data}-old`;

        fs.renameSync(data, dataBackup);
        fs.writeFileSync(data, 'nao-e-diretorio');
        try {
            await expect(kb.addDocumentFromFile(kbKey, Buffer.from('nova'), 'nova.txt', 'text/plain', 4))
                .rejects.toThrow();
            expect(kb.getDocumentList(kbKey)).toHaveLength(1);
            expect(readJson(metadataPath(dataBackup, kbKey)).documents).toHaveLength(1);
            expect(documentFiles(documents, '_nova.txt')).toEqual([]);
            expect(hasTransientFiles(documents)).toBe(false);
        } finally {
            fs.rmSync(data, { force: true });
            fs.renameSync(dataBackup, data);
        }

        fs.renameSync(data, dataBackup);
        fs.writeFileSync(data, 'nao-e-diretorio');
        try {
            await expect(kb.deleteDocument(kbKey, added.document.id)).rejects.toThrow();
            expect(fs.existsSync(filePath)).toBe(true);
            expect(fs.readFileSync(filePath, 'utf8')).toBe('nao-deletar');
            expect(readJson(metadataPath(dataBackup, kbKey)).documents).toHaveLength(1);
            expect(hasTransientFiles(documents)).toBe(false);
        } finally {
            fs.rmSync(data, { force: true });
            fs.renameSync(dataBackup, data);
        }

        expect(kb.getDocumentList(kbKey)).toHaveLength(1);
        expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(1);
    });

    posixTest('permissoes POSIX 0700/0600 e falha de add sem escrita', async () => {
        const { kb, data, documents } = makeManager();
        const kbKey = 'kb-perms';
        const added = await kb.addDocumentFromFile(kbKey, Buffer.from('segredo'), 'segredo.txt', 'text/plain', 7);

        expect((fs.statSync(data).mode & 0o777)).toBe(0o700);
        expect((fs.statSync(documents).mode & 0o777)).toBe(0o700);
        expect((fs.statSync(metadataPath(data, kbKey)).mode & 0o777)).toBe(0o600);
        expect((fs.statSync(path.join(documents, added.document.fileName)).mode & 0o777)).toBe(0o600);

        fs.chmodSync(data, 0o500);
        try {
            await expect(kb.addDocumentFromFile(kbKey, Buffer.from('nova'), 'nova.txt', 'text/plain', 4))
                .rejects.toThrow(/Falha ao armazenar arquivo|Falha ao persistir documento/);
            expect(kb.getDocumentList(kbKey)).toHaveLength(1);
            expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(1);
            expect(documentFiles(documents, '_nova.txt')).toEqual([]);
            expect(hasTransientFiles(documents)).toBe(false);
        } finally {
            fs.chmodSync(data, 0o700);
        }
    });

    posixTest('falha física no delete preserva arquivo e metadado', async () => {
        const { kb, data, documents } = makeManager();
        const kbKey = 'kb-delete-fail';
        const added = await kb.addDocumentFromFile(kbKey, Buffer.from('nao-deletar'), 'keep.txt', 'text/plain', 11);
        const filePath = path.join(documents, added.document.fileName);

        fs.chmodSync(data, 0o500);
        try {
            await expect(kb.deleteDocument(kbKey, added.document.id)).rejects.toThrow();
            expect(fs.existsSync(filePath)).toBe(true);
            expect(fs.readFileSync(filePath, 'utf8')).toBe('nao-deletar');
            expect(readJson(metadataPath(data, kbKey)).documents).toHaveLength(1);
            expect(hasTransientFiles(documents)).toBe(false);
        } finally {
            fs.chmodSync(data, 0o700);
        }
    });
});

describe('A2.9 artefatos de entrega', () => {
    test('.dockerignore exclui runtime/segredos/testes e preserva aplicacao', () => {
        const dockerignore = fs.readFileSync('.dockerignore', 'utf8')
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith('#'));

        expect(dockerignore).toEqual(expect.arrayContaining([
            'data/',
            '*.db',
            'api_keys.json',
            'feature_flags.json',
            'usage.json',
            '.env',
            'logs/',
            'tests/',
            'node_modules'
        ]));
        expect(dockerignore).not.toContain('knowledge-base.js');
        expect(dockerignore).not.toContain('routes.js');
        expect(dockerignore).not.toContain('server.js');
    });

    test('documento de persistencia documenta status e corrige a afirmativa sobre SQLite', () => {
        const doc = fs.readFileSync('RENDER_PERSISTENCIA_KB.md', 'utf8');
        expect(doc).toMatch(/não houve deploy/i);
        expect(doc).toMatch(/LM_PERSISTENCE_REQUIRED/);
        expect(doc).toMatch(/não é o armazenamento/i);
        expect(doc).toMatch(/somente leitura/i);
        expect(doc).toMatch(/reconcilia/i);
    });
});