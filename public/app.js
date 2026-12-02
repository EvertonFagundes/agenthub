"use strict";

/* ------------------------------------------------------------------ helpers */

const $ = (selector, root = document) => root.querySelector(selector);

const ROLE_LABELS = {
  planner: "Planejamento",
  research: "Pesquisa",
  analysis: "Análise",
  writing: "Conteúdo",
  build: "Execução",
  design: "Design & UX",
  reviewer: "Revisão",
  synthesizer: "Síntese",
  all: "Compartilhado",
};

const ROLE_COLORS = {
  planner: "#8b5cf6",
  research: "#38bdf8",
  analysis: "#fbbf24",
  writing: "#f472b6",
  build: "#34d399",
  design: "#fb923c",
  reviewer: "#f87171",
  synthesizer: "#60a5fa",
  all: "#a3e635",
};

const AGENT_NAMES = {
  planner: "Atlas",
  research: "Nova",
  analysis: "Kepler",
  writing: "Lumen",
  build: "Forge",
  design: "Iris",
  reviewer: "Vega",
  synthesizer: "Orion",
  all: "Todo o time",
};

const DOC_LIMITS = {
  maxDocuments: 12,
  maxCharsPerDocument: 60_000,
  maxTotalChars: 240_000,
  maxFilenameLength: 160,
};

const DOC_EXTENSIONS = /\.(md|markdown|txt|csv|json|ya?ml|xml)$/i;

const MIN_APPROVAL_SCORE = 85;

const RUN_STATUS = {
  planning: "planejando",
  running: "em execução",
  synthesizing: "sintetizando",
  completed: "concluída",
  failed: "falhou",
  cancelled: "cancelada",
};

const TASK_STATUS = {
  pending: "na fila",
  running: "executando",
  reviewing: "em revisão",
  revising: "revisando",
  done: "aprovada",
  failed: "falhou",
};

const EFFORT_LABELS = {
  auto: "automático",
  low: "baixo",
  medium: "médio",
  high: "alto",
};

const AGENT_STATUS = {
  idle: "standby",
  working: "trabalhando",
  reviewing: "revisando",
  done: "concluído",
  error: "falhou",
};

const TERMINAL = new Set(["completed", "failed", "cancelled"]);

const app = {
  run: null,
  runs: [],
  health: null,
  source: null,
  openRunId: null,
  autoscroll: true,
  artifactCache: new Map(),
  starting: false,
  toastTimer: null,
  documents: [],
};

function escapeHtml(value) {
  const escapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value ?? "").replace(/[&<>"']/g, (character) => escapes[character]);
}

function safeColor(value) {
  return /^#[0-9a-f]{3,8}$/i.test(String(value ?? "")) ? value : "#8b5cf6";
}

function isTerminal(status) {
  return TERMINAL.has(status);
}

function compactNumber(value) {
  const number = Number(value) || 0;
  if (number >= 1_000_000) return `${(number / 1_000_000).toFixed(1)}m`;
  if (number >= 1_000) return `${(number / 1_000).toFixed(1)}k`;
  return String(number);
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  return `${(value / 1024).toFixed(1)} KB`;
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString("pt-BR", { hour12: false });
  } catch {
    return "—";
  }
}

function formatDateTime(iso) {
  try {
    return new Date(iso).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "—";
  }
}

function formatElapsed(startedAt, finishedAt) {
  const end = finishedAt ? Date.parse(finishedAt) : Date.now();
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "—";
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const DEFAULT_DOC_HINT =
  "Arquivos de texto até 60 KB cada, 12 por missão. Escolha um agente específico ou compartilhe com todos.";

function setDocHint(message, isError = false) {
  const hint = $("#doc-hint");
  if (!hint) return;
  hint.textContent = message;
  hint.classList.toggle("error", isError);
}

function renderDocumentList() {
  const list = $("#doc-list");
  if (!list) return;

  if (!app.documents.length) {
    list.innerHTML = "";
    return;
  }

  list.innerHTML = app.documents
    .map((doc) => {
      const shared = doc.role === "all";
      const tone = safeColor(ROLE_COLORS[doc.role]);
      const agent = AGENT_NAMES[doc.role] ?? roleLabel(doc.role);
      const audience = shared ? "lido por todos os agentes" : roleLabel(doc.role);
      return `
        <div class="doc-item">
          <span class="doc-badge ${shared ? "doc-badge-all" : ""}" style="--tone: ${tone}" aria-hidden="true">${shared ? "ALL" : escapeHtml(initials(agent))}</span>
          <span class="doc-copy">
            <span class="doc-name" title="${escapeHtml(doc.filename)}">${escapeHtml(doc.filename)}</span>
            <span class="doc-meta">${escapeHtml(agent)} · ${escapeHtml(audience)} · ${escapeHtml(formatBytes(doc.bytes))}</span>
          </span>
          <button type="button" class="doc-remove" data-doc-remove="${escapeHtml(doc.id)}" aria-label="Remover ${escapeHtml(doc.filename)}">×</button>
        </div>
      `;
    })
    .join("");
}

function documentId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `doc_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

async function addDocuments(fileList, role) {
  const files = [...(fileList ?? [])];
  if (!files.length) return;

  let totalChars = app.documents.reduce((sum, doc) => sum + doc.content.length, 0);
  let added = 0;
  let hadError = false;

  for (const file of files) {
    if (app.documents.length >= DOC_LIMITS.maxDocuments) {
      setDocHint(`Limite de ${DOC_LIMITS.maxDocuments} documentos por missão atingido.`, true);
      hadError = true;
      break;
    }
    if (!DOC_EXTENSIONS.test(file.name)) {
      setDocHint(`"${file.name}" não é texto. Use .md, .txt, .csv, .json, .yml ou .xml.`, true);
      hadError = true;
      continue;
    }

    let content;
    try {
      content = (await file.text()).replace(/^\uFEFF/, "");
    } catch {
      setDocHint(`Não foi possível ler "${file.name}".`, true);
      hadError = true;
      continue;
    }

    if (!content.trim()) {
      setDocHint(`"${file.name}" está vazio.`, true);
      hadError = true;
      continue;
    }
    if (content.includes("\u0000")) {
      setDocHint(`"${file.name}" parece binário. Envie apenas texto.`, true);
      hadError = true;
      continue;
    }
    if (content.length > DOC_LIMITS.maxCharsPerDocument) {
      setDocHint(`"${file.name}" tem mais de 60.000 caracteres. Divida o arquivo.`, true);
      hadError = true;
      continue;
    }
    if (totalChars + content.length > DOC_LIMITS.maxTotalChars) {
      setDocHint("O total de documentos passou de 240.000 caracteres. Remova algum arquivo.", true);
      hadError = true;
      break;
    }

    app.documents.push({
      id: documentId(),
      role,
      filename: file.name.slice(0, DOC_LIMITS.maxFilenameLength),
      content,
      bytes: new Blob([content]).size,
    });
    totalChars += content.length;
    added += 1;
  }

  renderDocumentList();
  if (added > 0 && !hadError) {
    setDocHint(
      role === "all"
        ? `${app.documents.length} documento(s) de apoio anexado(s). O conteúdo será compartilhado com todos os agentes.`
        : `${app.documents.length} documento(s) de apoio anexado(s). O conteúdo será enviado ao agente selecionado.`,
    );
  }
}

function clearDocuments() {
  app.documents = [];
  renderDocumentList();
  setDocHint(DEFAULT_DOC_HINT);
}

async function loadBriefingFile(input) {
  const target = input?.dataset.fillTarget;
  const field = target ? document.getElementById(target) : null;
  const file = input?.files?.[0];
  const hint = $("#form-hint");
  if (!field || !file) return;

  const label = target === "goal" ? "objetivo" : "contexto";
  const limit = field.maxLength > 0 ? field.maxLength : Number.POSITIVE_INFINITY;

  const fail = (message) => {
    if (hint) {
      hint.textContent = message;
      hint.classList.add("error");
    }
    input.value = "";
  };

  if (!DOC_EXTENSIONS.test(file.name)) {
    fail(`"${file.name}" não é texto. Use .md, .txt, .csv, .json, .yml ou .xml.`);
    return;
  }

  let content;
  try {
    content = (await file.text()).replace(/^\uFEFF/, "").trim();
  } catch {
    fail(`Não foi possível ler "${file.name}".`);
    return;
  }

  if (!content) {
    fail(`"${file.name}" está vazio.`);
    return;
  }
  if (content.includes("\u0000")) {
    fail(`"${file.name}" parece binário. Envie apenas texto.`);
    return;
  }
  if (content.length > limit) {
    fail(
      `"${file.name}" tem ${content.length.toLocaleString("pt-BR")} caracteres; o limite do ${label} é ${limit.toLocaleString("pt-BR")}.`,
    );
    return;
  }

  field.value = content;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.focus();
  input.value = "";
  if (hint) {
    hint.textContent = `"${file.name}" carregado no ${label}.`;
    hint.classList.remove("error");
  }
}

function renderMissionDocuments(state) {
  const box = $("#mission-docs");
  if (!box) return;

  const documents = Array.isArray(state.documents) ? state.documents : [];
  box.classList.toggle("hidden", documents.length === 0);
  box.innerHTML = documents
    .map((doc) => {
      const shared = doc.role === "all";
      const agent = AGENT_NAMES[doc.role] ?? roleLabel(doc.role);
      return `<span class="doc-chip ${shared ? "doc-chip-all" : ""}" title="${escapeHtml(doc.filename)} · ${escapeHtml(formatBytes(doc.bytes))}${shared ? " · lido por todos os agentes" : ""}"><span class="doc-chip-role">${escapeHtml(agent)}</span>${escapeHtml(doc.filename)}</span>`;
    })
    .join("");
}

function agentColor(state, role) {
  const agent = state.agents?.find((candidate) => candidate.role === role);
  return safeColor(agent?.color ?? ROLE_COLORS[role] ?? "#8b5cf6");
}

function roleLabel(role) {
  return ROLE_LABELS[role] ?? role;
}

function initials(name) {
  return String(name ?? "?")
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function toast(message, type = "") {
  const element = $("#toast");
  if (!element) return;
  element.textContent = message;
  element.className = `toast ${type}`.trim();
  clearTimeout(app.toastTimer);
  app.toastTimer = setTimeout(() => element.classList.add("hidden"), 4600);
}

/* ------------------------------------------------------------------ markdown */

function inline(text) {
  let value = escapeHtml(text);

  const codeSpans = [];
  value = value.replace(/`([^`]+)`/g, (_, code) => {
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });

  value = value.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g,
    (_, label, url) =>
      `<a href="${url}" target="_blank" rel="noreferrer noopener">${label}</a>`,
  );

  value = value.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  value = value.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?:;])/g, "$1<em>$2</em>");
  value = value.replace(/~~([^~]+)~~/g, "<del>$1</del>");

  value = value.replace(/\u0000(\d+)\u0000/g, (_, index) => codeSpans[Number(index)] ?? "");
  return value;
}

function listItem(text) {
  const checkbox = text.match(/^\[( |x|X)\]\s+(.*)$/);
  if (checkbox) {
    const checked = checkbox[1].toLowerCase() === "x" ? "checked" : "";
    return `<span class="checkbox ${checked}"></span>${inline(checkbox[2])}`;
  }
  return inline(text);
}

function renderMarkdown(markdown) {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const output = [];

  let paragraph = [];
  let list = null;
  let tableLines = null;
  let code = null;

  function flushParagraph() {
    if (!paragraph.length) return;
    output.push(`<p>${inline(paragraph.join(" "))}</p>`);
    paragraph = [];
  }

  function flushList() {
    if (!list) return;
    const tag = list.ordered ? "ol" : "ul";
    const items = list.items.map((item) => `<li>${listItem(item)}</li>`).join("");
    output.push(`<${tag}>${items}</${tag}>`);
    list = null;
  }

  function flushTable() {
    if (!tableLines) return;
    const rows = tableLines.map((line) =>
      line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim()),
    );
    tableLines = null;
    if (!rows.length) return;

    const header = rows[0] ?? [];
    const separator = rows[1]?.every((cell) => /^:?-{3,}:?$/.test(cell));
    const body = separator ? rows.slice(2) : rows.slice(1);
    const headHtml = header.map((cell) => `<th>${inline(cell)}</th>`).join("");
    const bodyHtml = body
      .map(
        (row) =>
          `<tr>${header.map((_, index) => `<td>${inline(row[index] ?? "")}</td>`).join("")}</tr>`,
      )
      .join("");
    output.push(
      `<table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`,
    );
  }

  function flushAll() {
    flushParagraph();
    flushList();
    flushTable();
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();

    if (code) {
      if (trimmed.startsWith("```")) {
        output.push(`<pre><code>${escapeHtml(code.lines.join("\n"))}</code></pre>`);
        code = null;
      } else {
        code.lines.push(line);
      }
      continue;
    }

    if (trimmed.startsWith("```")) {
      flushAll();
      code = { lines: [] };
      continue;
    }

    if (!trimmed) {
      flushAll();
      continue;
    }

    if (tableLines && !trimmed.startsWith("|")) flushTable();

    if (trimmed.startsWith("|")) {
      flushParagraph();
      flushList();
      tableLines = tableLines ?? [];
      tableLines.push(trimmed);
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      output.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      flushAll();
      output.push("<hr />");
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      flushParagraph();
      flushList();
      flushTable();
      const quote = [];
      while (index < lines.length && /^>\s?/.test(lines[index].trim())) {
        quote.push(lines[index].trim().replace(/^>\s?/, ""));
        index += 1;
      }
      index -= 1;
      output.push(`<blockquote><p>${inline(quote.join(" "))}</p></blockquote>`);
      continue;
    }

    const listMatch = line.match(/^\s*([-*+]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      flushParagraph();
      flushTable();
      const ordered = /^\d+\.$/.test(listMatch[1]);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push(listMatch[2]);
      continue;
    }

    flushList();
    flushTable();
    paragraph.push(trimmed);
  }

  if (code) output.push(`<pre><code>${escapeHtml(code.lines.join("\n"))}</code></pre>`);
  flushAll();
  return output.join("\n");
}

/* ------------------------------------------------------------------ connection */

function setConnection(mode) {
  const pill = $("#conn-pill");
  const label = $(".pill-label", pill);
  if (!pill || !label) return;

  const config = {
    idle: ["pill-idle", "pronto"],
    connecting: ["pill-idle", "conectando"],
    retrying: ["pill-error", "reconectando"],
    live: ["pill-live", "ao vivo"],
    completed: ["pill-done", "concluída"],
    failed: ["pill-error", "falhou"],
    cancelled: ["pill-done", "cancelada"],
  };
  const [className, text] = config[mode] ?? config.idle;
  pill.className = `pill ${className}`;
  label.textContent = text;
}

function connectionForStatus(status) {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  return "live";
}

function closeEvents() {
  if (app.source) {
    app.source.close();
    app.source = null;
  }
}

function connectEvents(runId) {
  closeEvents();
  setConnection("connecting");

  const source = new EventSource(`/api/runs/${encodeURIComponent(runId)}/events`);
  app.source = source;

  source.addEventListener("open", () => {
    if (app.openRunId === runId) setConnection("live");
  });

  source.addEventListener("state", (event) => {
    if (app.openRunId !== runId) return;
    try {
      const state = JSON.parse(event.data);
      handleRunState(state);
    } catch {
      // evento inválido é ignorado
    }
  });

  source.addEventListener("error", () => {
    if (app.openRunId !== runId) return;
    if (app.run && app.run.status === "failed") {
      setConnection(app.run.autoRetryAt ? "retrying" : "failed");
    } else if (app.run && isTerminal(app.run.status)) {
      setConnection(connectionForStatus(app.run.status));
    } else {
      setConnection("retrying");
    }
  });
}

function handleRunState(state) {
  const wasTerminal = app.run ? isTerminal(app.run.status) : false;
  app.run = state;
  upsertSummary(state);
  renderRunList();
  renderMission(state);

  // Falha não fecha o stream: o servidor pode reiniciar a missão sozinho e o
  // navegador precisa receber o estado novo sem recarregar a página.
  if (state.status === "failed") {
    setConnection(state.autoRetryAt ? "retrying" : "failed");
    if (!wasTerminal) void loadRuns();
    return;
  }

  if (isTerminal(state.status)) {
    setConnection(connectionForStatus(state.status));
    closeEvents();
    if (!wasTerminal) void loadRuns();
  } else {
    setConnection("live");
  }
}

/* ------------------------------------------------------------------ data */

async function loadHealth() {
  try {
    const response = await fetch("/api/health");
    if (!response.ok) return;
    app.health = await response.json();

    const provider = $("#provider");
    const openaiOption = provider?.querySelector('option[value="openai"]');
    const opencodeOption = provider?.querySelector('option[value="opencode"]');
    const available = Boolean(app.health?.providers?.openai);
    const opencodeAvailable = Boolean(app.health?.providers?.opencode);

    if (openaiOption && !available) {
      openaiOption.textContent = "OpenAI (sem chave)";
      openaiOption.disabled = true;
    }

    if (opencodeOption && !opencodeAvailable) {
      opencodeOption.textContent = "OpenCode (não configurado)";
      opencodeOption.disabled = true;
    }

    if (app.health?.defaults) {
      const defaults = app.health.defaults;
      if (provider) {
        if (defaults.provider === "openai" && available) provider.value = "openai";
        else if (defaults.provider === "opencode" && opencodeAvailable) provider.value = "opencode";
        else provider.value = "mock";
      }
      const concurrency = $("#concurrency");
      if (concurrency) concurrency.value = String(defaults.concurrency ?? 3);
      const effort = $("#effort");
      if (effort && ["auto", "low", "medium", "high"].includes(defaults.effort)) {
        effort.value = defaults.effort;
      }
      const model = $("#model");
      if (model) model.value = defaults.model ?? "";
    }

    syncProviderFields();
  } catch {
    // health é opcional para a interface funcionar
  }
}

async function loadRuns() {
  try {
    const response = await fetch("/api/runs");
    if (!response.ok) throw new Error("falha ao carregar missões");
    const data = await response.json();
    app.runs = Array.isArray(data.runs) ? data.runs : [];
    renderRunList();
  } catch {
    const list = $("#run-list");
    if (list && app.runs.length === 0) {
      list.innerHTML = '<p class="muted small">Não foi possível carregar o histórico.</p>';
    }
  }
}

function upsertSummary(state) {
  if (!state) return;
  const summary = {
    id: state.id,
    goal: state.briefing?.goal ?? "Missão sem título",
    status: state.status,
    provider: state.provider,
    model: state.model,
    effort: state.effort,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    tasksDone: state.tasks?.filter((task) => task.status === "done").length ?? 0,
    tasksTotal: state.tasks?.length ?? 0,
  };

  const index = app.runs.findIndex((run) => run.id === state.id);
  if (index >= 0) app.runs[index] = summary;
  else app.runs.unshift(summary);

  app.runs.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
}

function renderRunList() {
  const list = $("#run-list");
  if (!list) return;

  if (!app.runs.length) {
    list.innerHTML = '<p class="muted small">Nenhuma missão ainda. Rode a demonstração para ver o time em ação.</p>';
    return;
  }

  list.innerHTML = app.runs
    .map((run) => {
      const active = run.id === app.openRunId ? " active" : "";
      const current = run.id === app.openRunId ? ' aria-current="true"' : "";
      const progress =
        run.tasksTotal > 0 ? `${run.tasksDone}/${run.tasksTotal}` : "—";
      return `
        <button class="run-item${active}" type="button"${current} data-run-id="${escapeHtml(run.id)}" title="${escapeHtml(run.goal)}">
          <span class="run-item-top">
            <span class="run-state state-${escapeHtml(run.status)}">${escapeHtml(RUN_STATUS[run.status] ?? run.status)}</span>
            <span class="run-progress">${escapeHtml(progress)}</span>
          </span>
          <span class="run-goal">${escapeHtml(run.goal)}</span>
          <span class="run-date">${escapeHtml(formatDateTime(run.startedAt))} · ${escapeHtml(run.provider)}</span>
        </button>
      `;
    })
    .join("");
}

/* ------------------------------------------------------------------ navigation */

function runIdFromLocation() {
  const match = location.pathname.match(/^\/r\/([^/]+)\/?$/);
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  }
  const query = new URLSearchParams(location.search).get("run");
  return query || null;
}

async function openRun(runId, push = true) {
  if (!runId) return;

  if (push && location.pathname !== `/r/${runId}`) {
    history.pushState({ run: runId }, "", `/r/${runId}`);
  }

  app.openRunId = runId;
  app.autoscroll = true;
  app.artifactCache.clear();
  setConnection("connecting");
  closeEvents();
  renderRunList();

  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(runId)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "missão não encontrada");

    app.run = data.run;
    upsertSummary(app.run);
    renderRunList();
    renderMission(app.run);

    if (isTerminal(app.run.status)) {
      setConnection(connectionForStatus(app.run.status));
    } else {
      connectEvents(runId);
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : "Missão não encontrada.", "error");
    showHome(false);
    history.replaceState({}, "", "/");
  }
}

function showHome(push = true) {
  if (push && location.pathname !== "/") history.pushState({}, "", "/");
  closeEvents();
  app.run = null;
  app.openRunId = null;
  $("#empty-state")?.classList.remove("hidden");
  $("#mission-view")?.classList.add("hidden");
  $("#run-provider")?.classList.add("hidden");
  setConnection("idle");
  document.title = "AgentHub — Central de trabalho multiagente";
  renderRunList();
}

function focusMissionForm() {
  showHome(true);
  const goal = $("#goal");
  goal?.scrollIntoView({ behavior: "smooth", block: "center" });
  goal?.focus({ preventScroll: true });
}

/* ------------------------------------------------------------------ mission render */

function renderMission(state) {
  $("#empty-state")?.classList.add("hidden");
  const view = $("#mission-view");
  view?.classList.remove("hidden");

  const status = $("#mission-status");
  if (status) {
    status.className = `status-pill status-${state.status}`;
    status.textContent = RUN_STATUS[state.status] ?? state.status;
  }

  $("#mission-id").textContent = state.id;
  $("#mission-goal").textContent = state.briefing.goal;

  const context = state.briefing.context ?? "";
  const contextElement = $("#mission-context");
  contextElement.textContent = context;
  contextElement.classList.toggle("hidden", !context);

  $("#mission-provider").textContent = `${state.provider} · ${state.model}`;

  const effort = state.effort ?? "auto";
  const effortPill = $("#mission-effort");
  if (effortPill) {
    effortPill.className = `effort-pill effort-${effort}`;
    effortPill.textContent = `esforço ${EFFORT_LABELS[effort] ?? effort}`;
  }

  const providerPill = $("#run-provider");
  providerPill.textContent = `${state.provider} · ${state.model} · ${state.concurrency}× · esforço ${EFFORT_LABELS[effort] ?? effort}`;
  providerPill.classList.remove("hidden");

  renderMissionDocuments(state);

  const terminal = isTerminal(state.status);
  $("#cancel-btn").classList.toggle("hidden", terminal);
  const canRetry = state.status === "failed" || state.status === "cancelled";
  $("#retry-btn")?.classList.toggle("hidden", !canRetry);

  const final = state.artifacts.find((artifact) => artifact.id === state.finalArtifactId);
  $("#open-final-btn").classList.toggle("hidden", !final);

  document.title = `${state.briefing.goal.slice(0, 70)} · AgentHub`;

  renderStats(state);
  renderPipeline(state);
  renderAgents(state);
  renderBoard(state);
  renderTimeline(state);
  renderArtifacts(state);
}

function renderStats(state) {
  const total = state.tasks.length;
  const done = state.tasks.filter((task) => task.status === "done").length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const revisions = state.stats.revisions ?? state.tasks.reduce((sum, task) => sum + task.attempts, 0);
  const tokens = (state.stats.inputTokens ?? 0) + (state.stats.outputTokens ?? 0);

  $("#stat-row").innerHTML = `
    <div class="stat">
      <div class="stat-value">${percent}%</div>
      <div class="stat-label">Progresso</div>
    </div>
    <div class="stat">
      <div class="stat-value">${done}/${total || "—"}</div>
      <div class="stat-label">Aprovadas</div>
    </div>
    <div class="stat">
      <div class="stat-value" id="stat-elapsed">${escapeHtml(formatElapsed(state.startedAt, state.finishedAt))}</div>
      <div class="stat-label">Tempo</div>
    </div>
    <div class="stat">
      <div class="stat-value">${revisions}</div>
      <div class="stat-label">Revisões</div>
    </div>
    <div class="stat">
      <div class="stat-value">${compactNumber(tokens)}</div>
      <div class="stat-label">Tokens</div>
    </div>
  `;
}

function renderPipeline(state) {
  const tasks = state.tasks;
  const total = tasks.length;
  const done = tasks.filter((task) => task.status === "done").length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const finishedTasks = tasks.filter(
    (task) => task.status === "done" || task.status === "failed",
  ).length;
  const reviewed = tasks.filter((task) => Boolean(task.review)).length;
  const hasReviewing = tasks.some(
    (task) => task.status === "reviewing" || task.status === "revising",
  );

  const planDone = total > 0 || !["planning"].includes(state.status);
  const planActive = state.status === "planning";
  const executionDone =
    total > 0 && finishedTasks === total && !["planning", "running"].includes(state.status);
  const executionActive = state.status === "running";
  const reviewDone =
    total > 0 &&
    reviewed === total &&
    !hasReviewing &&
    ["synthesizing", "completed"].includes(state.status);
  const reviewActive = hasReviewing;
  const synthesisDone = Boolean(state.finalArtifactId);
  const synthesisActive = state.status === "synthesizing";

  const steps = [
    {
      title: "Planejar",
      detail: total > 0 ? `${total} tarefas · 1 plano` : planActive ? "lendo o briefing" : "aguardando",
      done: planDone,
      active: planActive,
    },
    {
      title: "Executar",
      detail: total > 0 ? `${done}/${total} aprovadas` : "aguardando plano",
      done: executionDone,
      active: executionActive,
    },
    {
      title: "Revisar",
      detail: total > 0 ? `${reviewed}/${total} revisadas` : "aguardando entregas",
      done: reviewDone,
      active: reviewActive,
    },
    {
      title: "Consolidar",
      detail: synthesisDone ? "entregável publicado" : synthesisActive ? "costurando o documento" : "aguardando",
      done: synthesisDone,
      active: synthesisActive,
    },
  ];

  $("#pipeline").innerHTML = steps
    .map((step, index) => {
      const classes = ["pipe-step"];
      if (step.done) classes.push("done");
      if (step.active) classes.push("active");
      const mark = step.done ? "✓" : step.active ? "●" : "○";
      return `
        <div class="${classes.join(" ")}">
          <span class="pipe-index">${String(index + 1).padStart(2, "0")}</span>
          <span class="pipe-copy">
            <strong>${step.title}</strong>
            <small>${escapeHtml(step.detail)}</small>
          </span>
          <span class="pipe-mark">${mark}</span>
        </div>
      `;
    })
    .join("");

  $("#pipeline-progress").textContent = `${percent}% concluído`;
  $("#progress-bar").style.width = `${percent}%`;
}

function renderAgents(state) {
  const team = $("#agent-grid");
  if (!team) return;

  const working = state.agents.filter(
    (agent) => agent.status === "working" || agent.status === "reviewing",
  ).length;

  $("#team-count").textContent = `${state.agents.length} especialistas · ${working} em atividade`;

  team.innerHTML = state.agents
    .map((agent) => {
      const tone = safeColor(agent.color);
      const task = agent.currentTaskId
        ? state.tasks.find((candidate) => candidate.id === agent.currentTaskId)
        : null;
      const statusClass =
        agent.status === "working" || agent.status === "reviewing"
          ? "working"
          : agent.status === "done"
            ? "done"
            : agent.status === "error"
              ? "error"
              : "";
      return `
        <article class="agent-card ${statusClass}" style="--tone: ${tone}" title="${escapeHtml(agent.tagline ?? "")}">
          <div class="agent-top">
            <span class="avatar">${escapeHtml(initials(agent.name))}</span>
            <span class="agent-identity">
              <span class="agent-name">${escapeHtml(agent.name)}</span>
              <span class="agent-role">${escapeHtml(roleLabel(agent.role))}</span>
            </span>
          </div>
          <div class="agent-status-line">
            <span class="agent-status-dot"></span>
            <span>${escapeHtml(AGENT_STATUS[agent.status] ?? agent.status)}</span>
          </div>
          ${task ? `<div class="agent-task">${escapeHtml(task.title)}</div>` : ""}
          <div class="agent-stats">
            <span>${agent.completedTasks} entrega(s)</span>
            <span>${agent.status === "error" ? "atenção" : agent.status === "working" ? "agora" : agent.status === "done" ? "ok" : "—"}</span>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderBoard(state) {
  const columns = [
    { key: "pending", title: "A fazer", statuses: ["pending"] },
    { key: "active", title: "Em execução", statuses: ["running", "revising"] },
    { key: "review", title: "Em revisão", statuses: ["reviewing"] },
    { key: "done", title: "Concluído", statuses: ["done", "failed"] },
  ];

  const done = state.tasks.filter((task) => task.status === "done").length;
  const revisions = state.stats.revisions;
  $("#board-summary").textContent = state.tasks.length
    ? `${done}/${state.tasks.length} aprovadas · ${revisions} ${revisions === 1 ? "revisão" : "revisões"}`
    : "aguardando o plano";

  $("#task-board").innerHTML = columns
    .map((column) => {
      const tasks = state.tasks.filter((task) => column.statuses.includes(task.status));
      return `
        <div class="board-column">
          <div class="column-header">
            <span class="column-title">${column.title}</span>
            <span class="column-count">${tasks.length}</span>
          </div>
          <div class="column-body">
            ${
              tasks.length
                ? tasks.map((task) => renderTaskCard(state, task)).join("")
                : '<div class="column-empty">—</div>'
            }
          </div>
        </div>
      `;
    })
    .join("");
}

function renderTaskCard(state, task) {
  const tone = agentColor(state, task.role);
  const effort =
    task.effort ?? (state.effort && state.effort !== "auto" ? state.effort : "medium");
  const attempt = task.attempts > 0 ? `<span class="task-attempt">R${task.attempts + 1}</span>` : "";
  const score = task.review
    ? `<span class="task-score">${task.review.score}/100</span>`
    : `<span class="task-status-label">${escapeHtml(TASK_STATUS[task.status] ?? task.status)}</span>`;
  const dependencies = task.dependsOn.length
    ? `↳ ${task.dependsOn.map((id) => escapeHtml(id)).join(", ")}`
    : "raiz";
  const title = task.error ? `${task.title} — ${task.error}` : task.title;

  return `
    <button type="button" class="task-card ${task.status === "failed" ? "failed" : ""}" data-task-id="${escapeHtml(task.id)}" title="${escapeHtml(title)}">
      <span class="task-card-top">
        <span class="task-role" style="--tone: ${escapeHtml(tone)}">${escapeHtml(roleLabel(task.role))}</span>
        <span class="task-effort effort-${escapeHtml(effort)}" title="Esforço ${escapeHtml(EFFORT_LABELS[effort] ?? effort)}">${escapeHtml(EFFORT_LABELS[effort] ?? effort)}</span>
        ${attempt}
      </span>
      <span class="task-title">${escapeHtml(task.title)}</span>
      <span class="task-foot">
        <span class="task-dep">${dependencies}</span>
        ${score}
      </span>
    </button>
  `;
}

function renderTimeline(state) {
  const timeline = $("#timeline");
  if (!timeline) return;

  const nearBottom =
    timeline.dataset.ready !== "1" ||
    timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 36;

  const events = state.events.slice(-140);
  timeline.innerHTML = events
    .map(
      (event) => `
        <li class="timeline-item ${escapeHtml(event.level)}">
          <span class="timeline-dot"></span>
          <div class="timeline-time">${escapeHtml(formatTime(event.at))}</div>
          <div class="timeline-message">${escapeHtml(event.message)}</div>
        </li>
      `,
    )
    .join("");

  timeline.dataset.ready = "1";
  if (nearBottom || app.autoscroll) timeline.scrollTop = timeline.scrollHeight;
}

function renderArtifacts(state) {
  const container = $("#artifact-list");
  if (!container) return;

  const priority = { final: 0, report: 1, task: 2 };
  const artifacts = [...state.artifacts].sort((a, b) => {
    const kind = (priority[a.kind] ?? 3) - (priority[b.kind] ?? 3);
    if (kind !== 0) return kind;
    return String(a.createdAt).localeCompare(String(b.createdAt));
  });

  $("#artifact-count").textContent = `${artifacts.length} documento(s)`;

  if (!artifacts.length) {
    container.innerHTML = '<p class="empty-inline">Os documentos aparecem aqui conforme o time entrega.</p>';
    return;
  }

  container.innerHTML = artifacts
    .map((artifact) => {
      const icon = artifact.kind === "final" ? "◆" : artifact.kind === "report" ? "▦" : "▤";
      const kindLabel =
        artifact.kind === "final"
          ? "Entregável final"
          : artifact.kind === "report"
            ? "Relatório"
            : roleLabel(artifact.role);
      const version = artifact.version > 1 ? ` · v${artifact.version}` : "";
      return `
        <button type="button" class="artifact-item ${artifact.kind === "final" ? "final" : ""}" data-artifact-id="${escapeHtml(artifact.id)}">
          <span class="artifact-icon">${icon}</span>
          <span class="artifact-copy">
            <span class="artifact-title">${escapeHtml(artifact.title)}</span>
            <span class="artifact-meta">${escapeHtml(kindLabel)} · ${escapeHtml(formatBytes(artifact.bytes))}${version}</span>
          </span>
          <span class="artifact-arrow">→</span>
        </button>
      `;
    })
    .join("");
}

/* ------------------------------------------------------------------ modal */

let modalReturnFocus = null;

function focusableInModal() {
  const modal = $("#modal");
  if (!modal) return [];
  return [
    ...modal.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((element) => !element.classList.contains("hidden") && element.offsetParent !== null);
}

function openModal() {
  const modal = $("#modal");
  if (!modal) return;

  if (modal.classList.contains("hidden")) {
    modalReturnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }

  modal.classList.remove("hidden");
  document.body.classList.add("modal-open");

  const target = $(".modal-header [data-close-modal]") ?? focusableInModal()[0];
  target?.focus({ preventScroll: true });
}

function closeModal() {
  const modal = $("#modal");
  if (!modal || modal.classList.contains("hidden")) return;

  modal.classList.add("hidden");
  document.body.classList.remove("modal-open");

  const returnTo = modalReturnFocus;
  modalReturnFocus = null;
  if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
}

function trapModalFocus(event) {
  if (event.key !== "Tab") return;
  const modal = $("#modal");
  if (!modal || modal.classList.contains("hidden")) return;

  const focusable = focusableInModal();
  if (!focusable.length) return;

  const first = focusable[0];
  const last = focusable[focusable.length - 1];

  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function setModalLoading(title, eyebrow) {
  $("#modal-title").textContent = title;
  $("#modal-eyebrow").textContent = eyebrow;
  $("#modal-download").classList.add("hidden");
  $("#modal-body").innerHTML = `
    <div class="loading-block">
      <div class="loading-line"></div>
      <div class="loading-line"></div>
      <div class="loading-line"></div>
    </div>
  `;
  openModal();
}

async function openArtifact(artifact) {
  if (!app.run || !artifact) return;

  setModalLoading(artifact.title, artifact.kind === "final" ? "Entregável final" : "Artefato");

  const download = $("#modal-download");
  download.href = `/api/runs/${encodeURIComponent(app.run.id)}/artifacts/${encodeURIComponent(artifact.id)}?download=1`;
  download.classList.remove("hidden");

  const cacheKey = `${app.run.id}:${artifact.id}:${artifact.version}`;
  try {
    let content = app.artifactCache.get(cacheKey);
    if (!content) {
      const response = await fetch(
        `/api/runs/${encodeURIComponent(app.run.id)}/artifacts/${encodeURIComponent(artifact.id)}`,
      );
      if (!response.ok) throw new Error("não foi possível abrir o artefato");
      content = await response.text();
      app.artifactCache.set(cacheKey, content);
    }
    $("#modal-body").innerHTML = renderMarkdown(content);
    $("#modal-body").scrollTop = 0;
  } catch (error) {
    $("#modal-body").innerHTML = `<p class="muted">${escapeHtml(
      error instanceof Error ? error.message : "Erro ao abrir o artefato.",
    )}</p>`;
  }
}

function openTask(task) {
  if (!app.run || !task) return;

  setModalLoading(task.title, `Tarefa · ${roleLabel(task.role)}`);
  $("#modal-body").innerHTML = renderMarkdown(taskMarkdown(task));
  $("#modal-body").scrollTop = 0;
}

function taskMarkdown(task) {
  const effort =
    task.effort ??
    (app.run?.effort && app.run.effort !== "auto" ? app.run.effort : "medium");
  const lines = [
    `# ${task.title}`,
    "",
    task.description || "Sem descrição.",
    "",
    `**Papel:** ${roleLabel(task.role)}  `,
    `**Esforço:** ${EFFORT_LABELS[effort] ?? effort}  `,
    `**Estado:** ${TASK_STATUS[task.status] ?? task.status}  `,
    `**Tentativas:** ${task.attempts + 1}/${task.maxAttempts}  `,
    `**Dependências:** ${task.dependsOn.length ? task.dependsOn.join(", ") : "nenhuma"}`,
  ];

  if (task.acceptanceCriteria.length) {
    lines.push("", "## Critérios de aceite", "");
    for (const criterion of task.acceptanceCriteria) lines.push(`- ${criterion}`);
  }

  if (task.review) {
    lines.push("", "## Revisão", "");
    lines.push(
      `**Nota:** ${task.review.score}/100 · **Mínimo para aprovação:** ${MIN_APPROVAL_SCORE}/100 · **Veredito:** ${task.review.verdict === "approve" ? "aprovado" : "revisar"}`,
    );
    lines.push("", task.review.feedback);
  } else {
    lines.push(
      "",
      `**Padrão de aprovação:** ${MIN_APPROVAL_SCORE}/100 ou mais, com todos os critérios de aceite comprovados e sem placeholders.`,
    );
  }

  if (task.error) {
    lines.push("", "## Falha", "", task.error);
  }

  return lines.join("\n");
}

/* ------------------------------------------------------------------ actions */

async function startMission(payload) {
  if (app.starting) return;
  app.starting = true;

  const startButton = $("#start-btn");
  const demoButton = $("#demo-btn");
  const emptyDemo = $("#empty-demo-btn");
  const docRole = $("#doc-role");
  const docFiles = $("#doc-files");
  const hint = $("#form-hint");
  const buttonText = startButton?.textContent;

  for (const control of [startButton, demoButton, emptyDemo, docRole, docFiles]) {
    if (control) control.disabled = true;
  }
  if (startButton) startButton.textContent = "Criando missão…";
  if (hint) {
    hint.textContent = "Montando o time e o briefing…";
    hint.classList.remove("error");
  }

  try {
    const response = await fetch("/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "não foi possível criar a missão");

    $("#goal").value = "";
    $("#context").value = "";
    if (!payload.demo) clearDocuments();
    upsertSummary(data.run);
    renderRunList();
    await openRun(data.run.id);
    toast("Missão iniciada. O time já está trabalhando.", "success");
    if (hint) {
      hint.classList.remove("error");
      syncProviderFields();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro ao criar a missão.";
    if (hint) {
      hint.textContent = message;
      hint.classList.add("error");
    }
    toast(message, "error");
  } finally {
    app.starting = false;
    for (const control of [startButton, demoButton, emptyDemo, docRole, docFiles]) {
      if (control) control.disabled = false;
    }
    if (startButton && buttonText) startButton.textContent = buttonText;
  }
}

async function cancelMission() {
  if (!app.run || isTerminal(app.run.status)) return;
  const button = $("#cancel-btn");
  if (button) button.disabled = true;

  try {
    const response = await fetch(
      `/api/runs/${encodeURIComponent(app.run.id)}/cancel`,
      { method: "POST" },
    );
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "não foi possível cancelar");
    handleRunState(data.run);
    toast("Missão cancelada. O que já foi produzido está preservado.", "error");
  } catch (error) {
    toast(error instanceof Error ? error.message : "Erro ao cancelar.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function retryMission() {
  if (!app.run) return;
  if (app.run.status !== "failed" && app.run.status !== "cancelled") return;

  const confirmed = window.confirm(
    "Reiniciar esta missão?\n\nAs tarefas aprovadas e os artefatos já produzidos serão preservados. O que falhou volta para a fila.",
  );
  if (!confirmed) return;

  const button = $("#retry-btn");
  if (button) button.disabled = true;

  try {
    const response = await fetch(
      `/api/runs/${encodeURIComponent(app.run.id)}/retry`,
      { method: "POST" },
    );
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "não foi possível reiniciar");

    handleRunState(data.run);
    connectEvents(data.run.id);
    toast("Missão reiniciada. O trabalho aprovado foi preservado.", "success");
  } catch (error) {
    toast(error instanceof Error ? error.message : "Erro ao reiniciar a missão.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

function syncProviderFields() {
  const provider = $("#provider")?.value ?? "mock";
  $("#model-field")?.classList.toggle("hidden", provider !== "openai");
  const hint = $("#form-hint");
  if (!hint) return;

  const hasKey = Boolean(app.health?.providers?.openai);
  if (provider === "openai" && !hasKey) {
    hint.textContent = "OPENAI_API_KEY não configurada no servidor. Use a simulação ou configure a chave.";
    hint.classList.add("error");
  } else if (provider === "openai") {
    hint.textContent = "Usa a OPENAI_API_KEY e a OPENAI_BASE_URL configuradas no servidor.";
    hint.classList.remove("error");
  } else if (provider === "opencode" && !app.health?.providers?.opencode) {
    hint.textContent =
      "OpenCode sem agentes configurados. Defina AGENTHUB_OPENCODE_AGENT ou AGENTHUB_OPENCODE_AGENTS no servidor.";
    hint.classList.add("error");
  } else if (provider === "opencode") {
    hint.textContent =
      "Usa os agentes mapeados no servidor. Cada tarefa abre uma sessão própria no OpenCode.";
    hint.classList.remove("error");
  } else {
    hint.textContent = "O modo simulação funciona sem chave de API e mostra todo o fluxo.";
    hint.classList.remove("error");
  }
}

/* ------------------------------------------------------------------ events */

function bindEvents() {
  $("#mission-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const goal = $("#goal").value.trim();
    if (goal.length < 3) {
      const hint = $("#form-hint");
      hint.textContent = "Descreva o objetivo com pelo menos 3 caracteres.";
      hint.classList.add("error");
      $("#goal").focus();
      return;
    }

    const provider = $("#provider").value;
    const openaiAvailable = Boolean(app.health?.providers?.openai);
    if (provider === "openai" && !openaiAvailable) {
      const hint = $("#form-hint");
      hint.textContent = "Configure OPENAI_API_KEY no servidor para usar este provider.";
      hint.classList.add("error");
      return;
    }

    if (provider === "opencode" && !app.health?.providers?.opencode) {
      const hint = $("#form-hint");
      hint.textContent =
        "Configure AGENTHUB_OPENCODE_AGENT ou AGENTHUB_OPENCODE_AGENTS no servidor para usar seus agentes.";
      hint.classList.add("error");
      return;
    }

    const payload = {
      goal,
      context: $("#context").value.trim() || undefined,
      provider,
      concurrency: Number($("#concurrency").value) || 3,
      effort: $("#effort").value || "auto",
    };

    if (provider === "openai") {
      payload.model = $("#model").value.trim() || undefined;
    }

    if (app.documents.length) {
      payload.documents = app.documents.map(({ role, filename, content }) => ({
        role,
        filename,
        content,
      }));
    }

    void startMission(payload);
  });

  const runDemo = () => {
    const concurrency = Number($("#concurrency")?.value) || 3;
    void startMission({ demo: true, concurrency });
  };

  $("#demo-btn")?.addEventListener("click", runDemo);
  $("#empty-demo-btn")?.addEventListener("click", runDemo);

  $("#empty-new-btn")?.addEventListener("click", focusMissionForm);
  $("#new-mission-btn")?.addEventListener("click", focusMissionForm);

  $("#provider")?.addEventListener("change", syncProviderFields);

  $("#doc-files")?.addEventListener("change", (event) => {
    const input = event.target;
    const role = $("#doc-role")?.value ?? "planner";
    void addDocuments(input.files, role);
    input.value = "";
  });

  document.querySelectorAll("[data-fill-target]").forEach((input) => {
    input.addEventListener("change", () => void loadBriefingFile(input));
  });

  $("#doc-list")?.addEventListener("click", (event) => {
    const remove = event.target.closest("[data-doc-remove]");
    if (!remove) return;
    app.documents = app.documents.filter((doc) => doc.id !== remove.dataset.docRemove);
    renderDocumentList();
    setDocHint(
      app.documents.length
        ? `${app.documents.length} documento(s) de apoio anexado(s).`
        : DEFAULT_DOC_HINT,
    );
  });

  $("#refresh-runs-btn")?.addEventListener("click", () => void loadRuns());

  $("#run-list")?.addEventListener("click", (event) => {
    const item = event.target.closest("[data-run-id]");
    if (item) void openRun(item.dataset.runId);
  });

  $("#cancel-btn")?.addEventListener("click", () => void cancelMission());
  $("#retry-btn")?.addEventListener("click", () => void retryMission());

  $("#open-final-btn")?.addEventListener("click", () => {
    if (!app.run) return;
    const final = app.run.artifacts.find((artifact) => artifact.id === app.run.finalArtifactId);
    if (final) void openArtifact(final);
    else toast("O entregável final ainda não foi publicado.", "error");
  });

  $("#task-board")?.addEventListener("click", (event) => {
    const card = event.target.closest("[data-task-id]");
    if (!card || !app.run) return;
    const task = app.run.tasks.find((candidate) => candidate.id === card.dataset.taskId);
    if (!task) return;

    if (task.artifactId) {
      const artifact = app.run.artifacts.find((candidate) => candidate.id === task.artifactId);
      if (artifact) {
        void openArtifact(artifact);
        return;
      }
    }
    openTask(task);
  });

  $("#artifact-list")?.addEventListener("click", (event) => {
    const item = event.target.closest("[data-artifact-id]");
    if (!item || !app.run) return;
    const artifact = app.run.artifacts.find(
      (candidate) => candidate.id === item.dataset.artifactId,
    );
    if (artifact) void openArtifact(artifact);
  });

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-close-modal]")) closeModal();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeModal();
    trapModalFocus(event);
  });

  $("#jump-live")?.addEventListener("click", () => {
    app.autoscroll = true;
    const timeline = $("#timeline");
    if (timeline) timeline.scrollTop = timeline.scrollHeight;
  });

  $("#timeline")?.addEventListener("scroll", () => {
    const timeline = $("#timeline");
    if (!timeline) return;
    app.autoscroll =
      timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 36;
  });

  document.querySelector('[data-nav="home"]')?.addEventListener("click", (event) => {
    event.preventDefault();
    showHome(true);
  });

  window.addEventListener("popstate", () => {
    const runId = runIdFromLocation();
    if (runId) void openRun(runId, false);
    else showHome(false);
  });
}

/* ------------------------------------------------------------------ init */

async function init() {
  bindEvents();
  setConnection("idle");
  renderDocumentList();
  setDocHint(DEFAULT_DOC_HINT);

  await Promise.all([loadHealth(), loadRuns()]);

  const runId = runIdFromLocation();
  if (runId) await openRun(runId, false);

  setInterval(() => {
    if (app.run && !isTerminal(app.run.status)) {
      const elapsed = $("#stat-elapsed");
      if (elapsed) {
        elapsed.textContent = formatElapsed(app.run.startedAt, app.run.finishedAt);
      }
    }
  }, 1000);

  setInterval(() => {
    if (!document.hidden) void loadRuns();
  }, 30_000);
}

void init();
