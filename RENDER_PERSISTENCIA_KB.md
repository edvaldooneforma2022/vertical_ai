# Persistência Durável no Render — Knowledge Base (Documentos)

## Status

Esta fase implementa hardening local da persistência de metadados e documentos da Knowledge Base. **Não houve deploy, criação de disco no Render, alteração de ambiente de produção ou teste contra produção.** A configuracao do Render abaixo é procedimento futuro, não estado verificado.

O código não afirma que a produção está configurada nem que a persistência foi provada no Render. A prova disponível é local/isolada, com diretórios temporários e mocks.

## Arquitetura de armazenamento

`knowledge-base.js` usa:

- **Metadados da KB**: um JSON por chatbot em `dataPath`, nomeado pela chave de armazenamento (`<storageKey>.json`). A chave canônica é `tenant_uuid__assistant_id`; rotas geram esse formato. Leituras também aceitam a forma legada com `:` quando o arquivo correspondente existe; novas escritas usam a chave canônica ou a variante segura para filesystem. Chaves legadas curtas são aceitas para compatibilidade.
- **Documentos**: arquivos físicos em `documentsPath`, nomeados como `<fileId>_<nomeSeguro>`. O JSON de metadados aponta para `fileName`.
- **PostgreSQL (opcional)**: espelho dos metadados em `tenant_knowledge` quando `DATABASE_URL`/PostgreSQL está configurado. Os bytes do documento não ficam no PostgreSQL.

Caminhos padrão local:

- `dataPath = <repo>/data/knowledge`
- `documentsPath = <repo>/data/documents`
- Banco operacional: `data/linkmagico.db` quando não há `DATABASE_URL` (ver correção abaixo).

Variáveis:

| Variável | Padrão | Descrição |
|---|---|---|
| `LM_KNOWLEDGE_DATA_PATH` | `<repo>/data/knowledge` | Diretório de metadados. |
| `LM_DOCUMENTS_PATH` | `<repo>/data/documents` | Diretório de arquivos físicos. |
| `LM_PERSISTENCE_REQUIRED` | `false` | `true` ativa modo fail-closed e validação de mount. |
| `LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS` | `false` | Escape apenas para teste local no Windows; não usar como prova de produção. |

Os dois diretórios devem ser distintos. Metadados e documentos no mesmo diretório são rejeitados em modo obrigatório.

## Modo obrigatório e validação de mount

Com `LM_PERSISTENCE_REQUIRED=true`:

1. Os caminhos devem ser absolutos. Caminhos relativos são rejeitados.
2. No Linux, o app lê `/proc/self/mountinfo` e localiza o mount dedicado que contém cada diretório.
3. Rejeita mount de raiz (`/`) e filesystems efêmeros/especiais (`overlay`, `tmpfs`, `ramfs`, `devtmpfs`, `proc`, `sysfs`, etc.).
4. Só cria diretórios dentro do mount verificado. Criação fora do mount ou em caminho sem mount dedicado falha.
5. Executa probe de escrita com arquivo temporário, `fsync` e remoção.
6. Aplica `0700` nos diretórios (POSIX). Se não conseguir e o modo é obrigatório, falha.
7. Falha na inicialização se qualquer requisito não for atendido. Não há fallback silencioso para disco efêmero.

No Windows, a checagem de mount POSIX não é aplicável. O modo obrigatório exige caminho absoluto, existência e gravabilidade, mas não verifica mount. A variável `LM_PERSISTENCE_ALLOW_UNVERIFIED_WINDOWS=true` permite contornar isso apenas em teste local; não substitui a validação de mount nem deve ser usada como prova em produção.

Limitações: permissões POSIX não equivalem a ACLs do Windows; `fsync` de diretório é best-effort em algumas plataformas; a atomicidade do rename é garantida pelo sistema de arquivos, não por transação distribuída.

## Procedimento futuro no Render (não executado)

1. Criar um Persistent Disk no serviço Render e montá-lo em um caminho dedicado, por exemplo `/opt/render/project/data` (ajustar ao caminho real escolhido no painel).
2. Definir, no serviço:
   - `LM_KNOWLEDGE_DATA_PATH=/opt/render/project/data/knowledge`
   - `LM_DOCUMENTS_PATH=/opt/render/project/data/documents`
   - `LM_PERSISTENCE_REQUIRED=true`
3. Garantir que o disco está montado e que os dois subdiretórios estão dentro dele. O app cria os diretórios dentro do mount validado, mas o mount precisa existir antes do boot.
4. Fazer redeploy e verificar os logs de inicialização: não deve haver erro de mount efêmero, caminho relativo, diretório não gravável ou permissão.
5. Executar um teste isolado de upload/lista/substituição/exclusão e reinício do processo, confirmando arquivo e metadados.
6. Somente então considerar a configuração validada nesse ambiente. Não presumir que um deploy anterior a esta fase tinha disco.

Se `LM_PERSISTENCE_REQUIRED` não for `true`, o app pode seguir com os caminhos padrão locais. No Render, isso significa filesystem efêmero e perda em redeploy/reinício; não é configuração de persistência durável.

## Árvore esperada

```text
<disk>/
└── data/
    ├── knowledge/
    │   ├── <tenantUuid>__<assistantId>.json
    │   └── ...
    └── documents/
        ├── <fileId>_<nomeSeguro>
        └── ...
```

Não coloque `linkmagico.db`, WAL, SHM, backups ou dados de usuários dentro desses diretórios como parte do fluxo de documentos. O banco SQLite é separado.

## Comportamento sem disco persistente

- Render sem disco: sistema de arquivos efêmero; alterações podem desaparecer em redeploy/reinício.
- Com `LM_PERSISTENCE_REQUIRED=true`: a aplicação deve falhar na inicialização em vez de operar sobre disco efêmero.
- Sem a flag: o app pode iniciar e funcionar em memória/FS local, mas documentos e metadados não têm garantia durável. Isso é falha de configuração, não comportamento suportado para produção.

## Atomicidade e consistência

Metadados:

- Gravação em temporário no mesmo `dataPath`, sem sufixo `.json`, modo `0600` (POSIX), `write` + `fsync`, `rename` atômico sobre o antigo, limpeza do temporário e `fsync` de diretório best-effort.
- O metadado antigo permanece até o rename; falhas antes do rename não substituem o conteúdo final.
- Limitações: rename é atômico dentro do mesmo sistema de arquivos; em Windows a semântica/permissões pode diferir; não há journal distribuído.

Documentos e operações:

- **Adicionar**: valida/extrai o arquivo, escreve o novo arquivo com temp+rename, commita metadados (FS + PG quando habilitado) e, em falha, remove o novo arquivo e faz rollback.
- **Substituir**: escreve o novo arquivo primeiro, commita metadados, e só depois remove o arquivo antigo. Em falha antes do commit, remove o novo e restaura o antigo; o antigo não é apagado antes da confirmação do novo.
- **Excluir**: desloca o arquivo antigo para trash oculto, commita a remoção de metadado (FS + PG), restaura o trash em falha e remove o trash apenas no sucesso.
- Não há transação distribuída atômica entre FS e PostgreSQL. A estratégia é FS como ponto de commit com espelho PG, com rollback/compensação e falha explícita. Se o rollback de FS falhar, pode restar inconsistência; o app falha e a recuperação requer reconciliação/manual.
- `saveKnowledgeBase()` usado por atualizações não-documentais grava FS de forma síncrona e aguarda PG de forma fire-and-forget. Portanto, atualizações de FAQ/manual/URL podem ter PG defasado; as operações documentais (`addDocumentFromFile`, `deleteDocument`, `replaceDocument`, `removeEntry('document')`) usam commit ordenado e rollback.

Diagnóstico/reconciliação:

- `reconcileDocuments({ dryRun: true })` relata documentos órfãos (arquivo sem referência), temporários (`tmp_*`, `.trash-*`, `.tmp-*`, probes, `.tmp`) e metadados que referenciam arquivos inexistentes. Não apaga nada automaticamente e não remove metadado válido.
- Limpeza automática foi desabilitada deliberadamente para evitar apagar arquivos ainda referenciados ou em falha intermediária. Use o relatório para decisão manual.

## Backups e limitações

- Faça backup com a aplicação parada ou com snapshot consistente. Copiar `linkmagico.db` junto com `-wal`/`-shm` enquanto o SQLite está aberto pode produzir cópia inconsistente; não use WAL/SHM isolados e não os restaurate como se fossem o banco.
- Metadados e documentos são arquivos; backup coletivo do disco é o mais simples, mas mantenha separado do banco e de segredos.
- Não há versionamento de schema documental além do JSON atual; migrações de metadados precisam ser testadas isoladamente.
- Não são cobertos por esta fase: analytics, audit_logs, conversions, learning, tenants, leads, `api_keys.json`, `feature_flags.json`, `usage.json`, logs e o banco SQLite operacional. Eles têm seus próprios backups/limitações e não foram migrados atomicamente com documentos.
- Permissões: POSIX `0700`/`0600`; Windows usa ACLs do sistema e a code não define ACLs. Contêineres com usuário diferente do proprietário podem precisar ajuste de permissão/mount.
- Instância única: disco local/duplo attachement não escala horizontalmente. Múltiplas instâncias compartilhando o mesmo disco exigem locking/consciência de concorrência; múltiplas instâncias com discos separados terão visões divergentes. Render disk normalmente é anexado a uma instância; não trate como store compartilhado sem validação.
- O banco SQLite padrão (`data/linkmagico.db`) é o banco operacional/gravado quando não há `DATABASE_URL`; **não é "somente leitura para diagnóstico"**. Ele não é o armazenamento dos bytes dos documentos e não foi alterado nesta fase. A afirmação antiga de SQLite somente leitura está corrigida aqui.

## Verificação

Local, isolado, sem `data/linkmagico.db*`. Use um caminho dentro do disco/mount dedicado; `/tmp` costuma ser tmpfs/efêmero e não serve para modo obrigatório.

```bash
export LM_DISK=/mnt/lm-persistencia   # exemplo dentro do disco montado; ajuste ao real
LM_PERSISTENCE_REQUIRED=true \
LM_KNOWLEDGE_DATA_PATH="$LM_DISK/knowledge" \
LM_DOCUMENTS_PATH="$LM_DISK/documents" \
node -e "const {KnowledgeBaseManager}=require('./knowledge-base'); const kb=new KnowledgeBaseManager(); console.log('persistent storage ok');"
```

No Linux, verifique mount e permissões:

```bash
findmnt -T "$LM_DISK/knowledge"
stat -c '%a %U:%G %n' "$LM_DISK/knowledge" "$LM_DISK/documents"
touch "$LM_DISK/documents/.write-probe" && rm "$LM_DISK/documents/.write-probe"
```

Testes A2.9 usam diretórios temporários, mocks de PostgreSQL e, quando aplicável, stubs de mount. Eles não iniciam servidor que abra o banco real e não contam SKIP como PASS. No Windows, a validação de mount POSIX é simulada/ignorada conforme o caso; teste de mount real exigiría Linux ou ambiente com `/proc/self/mountinfo`.

Build/imagens: `.dockerignore` exclui dados runtime, banco/WAL/SHM, segredos, logs, artefatos e testes, preservando aplicação e estáticos. Não foi construída ou publicada imagem nesta fase.