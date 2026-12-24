'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { KnowledgeBaseManager } = require('../../knowledge-base');

function tempDirs() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-faq-conv-'));
    return { data: path.join(base, 'knowledge'), documents: path.join(base, 'documents'), base };
}

describe('A6.4 — validação funcional (conversacional + isolamento)', () => {
    let tmpBase, data, documents, kb;

    beforeAll(() => {
        tmpBase = tempDirs();
        data = tmpBase.data;
        documents = tmpBase.documents;
        process.env.LM_KNOWLEDGE_DATA_PATH = data;
        process.env.LM_DOCUMENTS_PATH = documents;
        kb = new KnowledgeBaseManager();
    });

    afterAll(() => {
        process.env.LM_KNOWLEDGE_DATA_PATH = undefined;
        process.env.LM_DOCUMENTS_PATH = undefined;
        try { fs.rmSync(tmpBase.base, { recursive: true, force: true }); } catch (_) {}
    });

    test('FAQ ativa é recuperável via search()', () => {
        const chatbotId = 'assistente_conv_a';
        kb.addFAQ(chatbotId, 'Qual o horário de funcionamento?', 'Funcionamos das 9h às 18h.', 'geral');
        const results = kb.search(chatbotId, 'horário de funcionamento', 3);
        expect(Array.isArray(results)).toBe(true);
        expect(results.length).toBeGreaterThan(0);
        expect(results[0].type).toBe('faq');
        expect(results[0].data.answer).toContain('9h');
    });

    test('FAQ inativa não é recuperável via search()', async () => {
        const chatbotId = 'assistente_conv_b';
        const faq = kb.addFAQ(chatbotId, 'Política de troca?', 'Troca em 7 dias.', 'garantia');
        const before = kb.search(chatbotId, 'política de troca', 3);
        expect(before.some(r => r.data.id === faq.id)).toBe(true);

        await kb.updateFAQ(chatbotId, faq.id, { active: false });
        const after = kb.search(chatbotId, 'política de troca', 3);
        expect(after.some(r => r.data && r.data.id === faq.id)).toBe(false);
    });

    test('alteração da resposta reflete-se na busca', async () => {
        const chatbotId = 'assistente_conv_c';
        const faq = kb.addFAQ(chatbotId, 'Prazo de entrega?', 'Entrega em 5 dias.', 'entrega');
        await kb.updateFAQ(chatbotId, faq.id, { answer: 'Entrega em 2 dias úteis.' });
        const results = kb.search(chatbotId, 'prazo de entrega', 3);
        expect(results.length).toBeGreaterThan(0);
        expect(results[0].data.answer).toContain('2 dias');
        expect(results[0].data.answer).not.toContain('5 dias');
    });

    test('isolamento: duas assistentes/tenants não se cruzam', async () => {
        const idA = 'tenantA_assistente1';
        const idB = 'tenantB_assistente2';
        const faqA = kb.addFAQ(idA, 'Pergunta do A', 'Resposta exclusiva do A.', 'geral');
        const faqB = kb.addFAQ(idB, 'Pergunta do B', 'Resposta exclusiva do B.', 'geral');

        const resA = kb.search(idA, 'Pergunta do A', 3);
        const resB = kb.search(idB, 'Pergunta do B', 3);

        expect(resA.some(r => r.data && r.data.id === faqA.id)).toBe(true);
        expect(resA.some(r => r.data && r.data.id === faqB.id)).toBe(false);
        expect(resB.some(r => r.data && r.data.id === faqB.id)).toBe(true);
        expect(resB.some(r => r.data && r.data.id === faqA.id)).toBe(false);

        const kbA = kb.getKnowledgeBase(idA);
        const kbB = kb.getKnowledgeBase(idB);
        expect(kbA.faqs.find(f => f.id === faqB.id)).toBeUndefined();
        expect(kbB.faqs.find(f => f.id === faqA.id)).toBeUndefined();
    });
});
