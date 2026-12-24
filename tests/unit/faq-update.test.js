'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { KnowledgeBaseManager } = require('../../knowledge-base');

function tempDirs() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-faq-test-'));
    return {
        data: path.join(base, 'knowledge'),
        documents: path.join(base, 'documents')
    };
}

function makeManager(data, documents) {
    process.env.LM_KNOWLEDGE_DATA_PATH = data;
    process.env.LM_DOCUMENTS_PATH = documents;
    return new KnowledgeBaseManager();
}

describe('A6.4 — updateFAQ (gestão de FAQs)', () => {
    let data, documents, kb;
    let tmpBase;

    beforeAll(() => {
        tmpBase = tempDirs();
        data = tmpBase.data;
        documents = tmpBase.documents;
        kb = makeManager(data, documents);
    });

    afterAll(() => {
        process.env.LM_KNOWLEDGE_DATA_PATH = undefined;
        process.env.LM_DOCUMENTS_PATH = undefined;
        try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch (_) {}
    });

    test('cria FAQ e preserva id/addedAt/hits ao editar', async () => {
        const chatbotId = 'test_faq_edit';
        const created = kb.addFAQ(chatbotId, 'Pergunta original?', 'Resposta original.', 'geral');

        const updated = await kb.updateFAQ(chatbotId, created.id, {
            question: 'Pergunta nova?',
            answer: 'Resposta nova.',
            category: 'pagamento'
        });

        expect(updated).not.toBeNull();
        expect(updated.id).toBe(created.id);
        expect(updated.addedAt).toBe(created.addedAt);
        expect(updated.hits).toBe(created.hits);
        expect(updated.question).toBe('Pergunta nova?');
        expect(updated.answer).toBe('Resposta nova.');
        expect(updated.category).toBe('pagamento');
    });

    test('atualiza ativo false/true preservando demais campos', async () => {
        const chatbotId = 'test_faq_active';
        const created = kb.addFAQ(chatbotId, 'Q1?', 'A1.', 'geral');

        const inactive = await kb.updateFAQ(chatbotId, created.id, { active: false });
        expect(inactive).not.toBeNull();
        expect(inactive.active).toBe(false);
        expect(inactive.question).toBe('Q1?');
        expect(inactive.answer).toBe('A1.');

        const active = await kb.updateFAQ(chatbotId, created.id, { active: true });
        expect(active).not.toBeNull();
        expect(active.active).toBe(true);
        expect(active.question).toBe('Q1?');
        expect(active.answer).toBe('A1.');
    });

    test('atualização parcial mantém campos não informados', async () => {
        const chatbotId = 'test_faq_partial';
        const created = kb.addFAQ(chatbotId, 'P?', 'A.', 'garantia');

        const updated = await kb.updateFAQ(chatbotId, created.id, { category: 'entrega' });
        expect(updated).not.toBeNull();
        expect(updated.question).toBe('P?');
        expect(updated.answer).toBe('A.');
        expect(updated.category).toBe('entrega');
    });

    test('rejeita pergunta vazia ou resposta vazia', async () => {
        const chatbotId = 'test_faq_validation';
        const created = kb.addFAQ(chatbotId, 'P?', 'A.', 'geral');

        await expect(kb.updateFAQ(chatbotId, created.id, { question: '' })).rejects.toThrow(/question nao pode ser vazia/);
        await expect(kb.updateFAQ(chatbotId, created.id, { answer: '   ' })).rejects.toThrow(/answer nao pode ser vazia/);
    });

    test('retorna false para FAQ inexistente', async () => {
        const chatbotId = 'test_faq_missing';
        const result = await kb.updateFAQ(chatbotId, 'nao_existe', { question: 'P', answer: 'A' });
        expect(result).toBe(false);
    });

    test('persistência após nova sessão (reload do disco)', async () => {
        const chatbotId = 'test_faq_persist';
        const created = kb.addFAQ(chatbotId, 'Persistência?', 'Sim, persiste.', 'geral');
        await kb.updateFAQ(chatbotId, created.id, { answer: 'Sim, atualizada e persiste.' });

        const kb2 = makeManager(data, documents);
        const loaded = kb2.getKnowledgeBase(chatbotId);
        expect(loaded).not.toBeNull();
        const faq = loaded.faqs.find(f => f.id === created.id);
        expect(faq).not.toBeUndefined();
        expect(faq.answer).toBe('Sim, atualizada e persiste.');
        expect(faq.active).toBe(true);
        expect(faq.category).toBe('geral');
    });

    test('exclusão de uma FAQ não afeta outras FAQs nem documentos', async () => {
        const chatbotId = 'test_faq_isolation_' + Date.now();
        kb.addFAQ(chatbotId, 'FAQ A', 'Resposta A.', 'geral');
        const createdB = kb.addFAQ(chatbotId, 'FAQ B', 'Resposta B.', 'geral');
        kb.addFAQ(chatbotId, 'FAQ C', 'Resposta C.', 'geral');

        await kb.removeEntry(chatbotId, createdB.id, 'faq');

        const kb2 = makeManager(data, documents);
        const loaded = kb2.getKnowledgeBase(chatbotId);
        expect(loaded.faqs.find(f => f.id === createdB.id)).toBeUndefined();
        expect(loaded.faqs.find(f => f.question === 'FAQ A')).toBeDefined();
        expect(loaded.faqs.find(f => f.question === 'FAQ C')).toBeDefined();
        expect(loaded.faqs.filter(f => f.question === 'FAQ A').length).toBe(1);
        expect(loaded.faqs.filter(f => f.question === 'FAQ C').length).toBe(1);
    });

    test('isolation: FAQ de um chatbot não afeta outro chatbot', async () => {
        const chatA = 'test_faq_a';
        const chatB = 'test_faq_b';
        const created = kb.addFAQ(chatA, 'FAQ do A', 'Resposta A.', 'geral');

        await kb.updateFAQ(chatA, created.id, { answer: 'Atualizado no A' });

        const kb2 = makeManager(data, documents);
        const loadedB = kb2.getKnowledgeBase(chatB);
        expect(loadedB).toBeNull();
        const loadedA = kb2.getKnowledgeBase(chatA);
        const faqA = loadedA.faqs.find(f => f.id === created.id);
        expect(faqA.answer).toBe('Atualizado no A');
    });
});
