import type { Briefing } from "./types.js";

export const DEMO_BRIEFING: Briefing = {
  goal:
    "Criar o plano de lançamento do Saldo, um app de finanças pessoais para jovens profissionais que querem organizar a vida financeira sem planilhas.",
  context:
    "O app terá versão gratuita e assinatura premium. O lançamento deve acontecer em 6 semanas, com equipe enxuta, foco em produto, conteúdo orgânico e uma primeira comunidade. O público tem entre 24 e 35 anos, renda variável e pouca paciência para educação financeira tradicional.",
  constraints: [
    "Equipe de 4 pessoas e orçamento inicial limitado",
    "Sem investimento em mídia paga na primeira semana",
    "Lançamento em português do Brasil",
  ],
  deliverables: [
    "Plano de lançamento executável em 6 semanas",
    "Posicionamento, narrativa e textos prontos",
    "Painel de métricas e checklist de go-live",
  ],
  successCriteria: [
    "Ativação acima de 40% na primeira semana",
    "Primeiros 100 usuários recorrentes",
    "Time consegue executar o plano sem dependências externas",
  ],
};
