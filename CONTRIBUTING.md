# Contribuindo

Obrigado pelo interesse em melhorar o AgentHub. O projeto é pequeno e prioriza
mudanças focadas, com testes e sem dependências de runtime.

## Ambiente

Requisitos:

- Node.js 20.3 ou superior;
- npm.

```bash
npm install
npm run check      # typecheck + testes + build
npm run demo       # missão de demonstração, sem chave de API
```

Antes de abrir um pull request, rode `npm run check`. O mesmo pipeline roda no
GitHub Actions em Node 20 e 22.

## Estrutura

- `src/` — orquestrador, servidor, CLI, providers e persistência;
- `public/` — dashboard em HTML/CSS/JS puro, sem framework;
- `test/` — testes com o runner nativo do Node (`node:test`);
- `docs/` — arquitetura e integração com o OpenCode.

Guias detalhados:

- [Arquitetura](docs/architecture.md)
- [Integração com OpenCode](docs/opencode.md)

## Estilo

- TypeScript estrito, ESM e imports com sufixo `.js`;
- respostas e mensagens de interface em português;
- nomes de variáveis, funções e arquivos em inglês;
- sem `any` novo sem necessidade; prefira tipos explícitos nas bordas;
- mudanças de comportamento merecem teste em `test/`;
- commits no formato `tipo: resumo curto` (`feat`, `fix`, `docs`, `test`, `ci`,
  `refactor`).

## Segurança

Não inclua chaves de API, estados de missão ou artefatos gerados em commits. Leia
[SECURITY.md](SECURITY.md) antes de reportar uma vulnerabilidade.
