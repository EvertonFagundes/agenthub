import type { AgentInfo, Role } from "./types.js";

export interface AgentProfile {
  name: string;
  role: Role;
  tagline: string;
  color: string;
  initials: string;
}

export const AGENT_PROFILES: Record<Role, AgentProfile> = {
  planner: {
    name: "Atlas",
    role: "planner",
    tagline: "Divide o objetivo em um plano executável",
    color: "#8b5cf6",
    initials: "AT",
  },
  research: {
    name: "Nova",
    role: "research",
    tagline: "Transforma contexto em insights",
    color: "#38bdf8",
    initials: "NO",
  },
  analysis: {
    name: "Kepler",
    role: "analysis",
    tagline: "Decide com dados e critérios",
    color: "#fbbf24",
    initials: "KE",
  },
  writing: {
    name: "Lumen",
    role: "writing",
    tagline: "Dá voz à estratégia",
    color: "#f472b6",
    initials: "LU",
  },
  build: {
    name: "Forge",
    role: "build",
    tagline: "Converte plano em execução",
    color: "#34d399",
    initials: "FO",
  },
  design: {
    name: "Iris",
    role: "design",
    tagline: "Desenha a experiência",
    color: "#fb923c",
    initials: "IR",
  },
  reviewer: {
    name: "Vega",
    role: "reviewer",
    tagline: "Exige excelência e devolve o que não está pronto",
    color: "#f87171",
    initials: "VE",
  },
  synthesizer: {
    name: "Orion",
    role: "synthesizer",
    tagline: "Consolida o entregável final",
    color: "#60a5fa",
    initials: "OR",
  },
};

const ROSTER_ORDER: Role[] = [
  "planner",
  "research",
  "analysis",
  "writing",
  "build",
  "design",
  "reviewer",
  "synthesizer",
];

export function createAgentRoster(): AgentInfo[] {
  return ROSTER_ORDER.map((role) => {
    const profile = AGENT_PROFILES[role];
    return {
      id: `agent_${role}`,
      name: profile.name,
      role,
      tagline: profile.tagline,
      color: profile.color,
      status: "idle",
      completedTasks: 0,
    };
  });
}
