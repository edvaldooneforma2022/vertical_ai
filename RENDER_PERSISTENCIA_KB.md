# Persistência Durável no Render — Knowledge Base (Documentos)

## Contexto

O gerenciador de Knowledge Base (`knowledge-base.js`) armazena:
1. **Metadados da KB** (FAQs, lista de documentos, estatísticas) — gravados em `dataPath` via `saveKnowledgeBase()`.
2. **Arquivos físicos dos documentos** — gravados em `documentsPath` via `fs.writeFileSync`.

Caminhos padrão (sem env vars):
- `documentsPath = path.join(__dirname, 'data', 'documents')`
- `dataPath = path.join(__dirname, 'data')`

No Render, o sistema de arquivos é **efêmero**: alterações são perdidas a cada redeploy/reinício. Sem disco persistente, documentos enviados via upload são perdidos.

## Variáveis de ambiente

| Variável | Padrão | Descrição |
|---|---|---|
| `LM_DOCUMENTS_PATH` | `<cwd>/data/documents` | Pasta onde os arquivos físicos dos documentos são armazenados. |
| `LM_KNOWLEDGE_DATA_PATH` | `<cwd>/data` | Pasta onde os metadados da KB (JSON) são salvos. |

## Procedimento no Render (não alterar produção)

Para garantir persistência durável de documentos no Render:

1. **Criar um Disque Persistente (Persistent Disk)** no painel do Render, montado em um caminho fixo, por exemplo `/opt/render/project/data`.

2. **Definir variáveis de ambiente** no serviço Render:
   - `LM_DOCUMENTS_PATH=/opt/render/project/data/documents`
   - `LM_KNOWLEDGE_DATA_PATH=/opt/render/project/data`

3. **Garantir que o diretório exista** no disco antes da aplicação iniciar (Dockerfile ou script de start pode criar os diretórios).

4. **Não usar `data/linkmagico.db` para documentos** — o banco SQLite é apenas leitura para diagnóstico e não deve ser modificado em produção. Os documentos são armazenados como arquivos físicos, não no SQLite.

## Arquivos relevantes (sem alterações de produção)

- `knowledge-base.js:28` — `documentsPath` controlado por `LM_DOCUMENTS_PATH`.
- `knowledge-base.js` — `dataPath` controlado por `LM_KNOWLEDGE_DATA_PATH`.
- `knowledge-base.js:addDocumentFromFile()` — grava arquivo físico em `documentsPath`.
- `knowledge-base.js:saveKnowledgeBase()` — grava metadados em `dataPath`.
- `routes.js:2064` — `GET /api/knowledge/:chatbotId/documents` lista documentos.
- `routes.js:2004` — `POST /api/knowledge/:chatbotId/document/upload` faz upload.
- `routes.js:2130` — `POST /api/knowledge/:chatbotId/document/:docId/replace` substitui atômico.
- `routes.js:2090` — `DELETE /api/knowledge/:chatbotId/document/:docId` exclui.

## Verificação

- Após configurar `LM_DOCUMENTS_PATH` apontando para disco persistente, documentos sobrevivem a reinícios do serviço.
- Sem o disco persistente, documentos são perdidos a cada redeploy (comportamento esperado do Render ephemeral filesystem).

## ⚠️ Restrições

- Este documento é apenas referência de configuração. Não alterar produção, não criar infraestrutura no Render, não modificar `data/linkmagico.db*`.
- O teste de persistência real no Render exigiria deploy, que não está autorizado neste escopo. A persistência local foi comprovada nos testes A2.6 (reinício do manager com `LM_DOCUMENTS_PATH` temp → documento sobrevive).
