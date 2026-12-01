# Política de segurança

## Versões suportadas

O AgentHub é um projeto local-first em desenvolvimento ativo. Apenas a versão
mais recente da branch `main` recebe correções de segurança.

## Como reportar

Não abra uma issue pública para vulnerabilidades. Use o canal privado do GitHub:

1. acesse a aba **Security** do repositório;
2. clique em **Report a vulnerability**;
3. descreva o impacto, os passos para reproduzir e a versão afetada.

Você receberá uma confirmação assim que possível. Correções são publicadas na
branch `main` e, quando aplicável, documentadas no changelog da release.

## Escopo

O AgentHub foi desenhado para rodar em `127.0.0.1`, sem autenticação. São
considerados dentro do escopo:

- execução remota de código pelo dashboard ou pela API local;
- travessia de diretório na leitura de artefatos e arquivos estáticos;
- injeção de HTML/script no renderer Markdown;
- vazamento de chaves de API em logs, artefatos ou respostas HTTP;
- bypass da validação de `Host` quando o servidor escuta em loopback.

Expor a porta na internet sem autenticação, TLS e limites de requisição não é um
uso suportado. Problemas que dependem de o atacante já ter controle do ambiente
local geralmente não são tratados como vulnerabilidade.
