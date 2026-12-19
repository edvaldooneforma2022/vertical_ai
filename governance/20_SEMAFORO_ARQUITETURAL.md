# SEMÁFORO ARQUITETURAL

Toda investigação deverá terminar neste formato.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Responsabilidade

Intent

Autoridade

✔ Confirmada

Consumidores

✔ Identificados

Contrato

✔ Existe

Business Rule

✔ Existe

Teste

✔ Existe

Bug

🔴 Confirmado

Ação

Pode corrigir

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

ou

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Responsabilidade

Checkout

Autoridade

⚠ Não confirmada

Consumidores

✔ Identificados

Contrato

❌ Não existe

Business Rule

⚠ Parcial

Teste

🟡 Parcial

Bug

🟡 Hipótese

Ação

Investigar

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

O objetivo é impedir correções baseadas apenas em interpretação.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

STATUS DE AUTORIDADES — FASE 3 (Consolidação, 19/12/2026)

Cada autoridade abaixo segue o critério de aceitação: exatamente uma autoridade,
consumidores, validadores, observadores e sem outro módulo alterando silenciosamente
a decisão. Todas as autoridades ★★★★★/★★★★☆ da Matriz (03_MATRIZ_DE_AUTORIDADE.md)
estão confirmadas na Fase 3.

Responsabilidade            Autoridade                Contrato  Teste   Status
-------------------------- -----------------------  --------  ------  -----
Intenção Conversacional     Conversational Intent      004       85      ✔ Confirmada
Estratégia Conversacional   Strategy Authority         004       17      ✔ Confirmada
CTA                         CTA Authority              004       38      ✔ Confirmada
Checkout                    Checkout Authority         004       76      ✔ Confirmada
Resolução de Links          Link Authority             004       50      ✔ Confirmada
Extração Inteligente        Extraction Authority (V18) 006       49      ✔ Confirmada
Conhecimento                Knowledge Authority        004       15      ✔ Confirmada
Buyer Stage                 Buyer Stage Authority      008       53      ✔ Confirmada
Lead Capture                Lead Capture Authority      004       23      ✔ Confirmada

Módulos de suporte (não são autoridade; apenas consomem/observam):
- knowledge-builder.js (consumido pela Knowledge Authority)
- lead-capture-score.js (consumido pela Lead Capture Authority)
- emocional.js / super-inteligencia.js (consumidos pela Strategy Authority)

Bugs: 🟢 Nenhum bug arquitetural novo confirmado na Fase 3.
Regressão Jest: 32/34 suítes passam; 2 falhas pré-existentes
(meta-cloud-api, etapa3-scheduling-persistence — desligadas/no-op).
Total de testes de autoridade: 406 (53+76+85+38+49+15+23+50+17), todos passando.

Ação: Nenhuma. Fase 3 encerrada; próximas decisões (se houver) seguem
a Matriz e exigem registro explícito de aprovação.