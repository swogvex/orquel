// Writes the README diagrams (en + es) in the banner's style: `node scripts/readme-diagrams.mjs`.
// Text lives here so both languages share one geometry; edit the copy below, then re-run.
import { writeFileSync } from 'node:fs';

const C = {
  bg: '#0b0c0d',
  box: '#131416',
  line: '#2c2f34',
  ink: '#e8e6e1',
  mute: '#8d8f94',
  teal: '#5eead4',
  you: '#e8a66a',
  claude: '#d9a07a',
  gpt: '#9ad0a0',
  gemini: '#8fb4ff',
  deepseek: '#a9a3e8',
  ollama: '#b9bbc0',
};
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const style = `<style>
    text { font-family: ui-monospace, 'JetBrains Mono', SFMono-Regular, Consolas, monospace; }
    .cap { font-size: 14px; fill: ${C.mute}; }
    .box { fill: ${C.box}; stroke: ${C.line}; stroke-width: 1.5; }
    .wire { fill: none; stroke: ${C.line}; stroke-width: 1.5; }
    .pulse { fill: none; stroke: ${C.teal}; stroke-width: 2; stroke-dasharray: 10 230; stroke-dashoffset: 240; animation: flow 2.4s linear infinite; }
    .cursor { animation: blink 1.1s steps(1) infinite; }
    .now { animation: ping 1.8s ease-out infinite; transform-origin: center; transform-box: fill-box; }
    @keyframes flow { to { stroke-dashoffset: 0; } }
    @keyframes blink { 50% { opacity: 0; } }
    @keyframes ping { from { opacity: .9; transform: scale(1); } to { opacity: 0; transform: scale(2.4); } }
    @media (prefers-reduced-motion: reduce) { .pulse, .cursor, .now { animation: none; } .pulse { stroke-dasharray: none; stroke-dashoffset: 0; stroke: #2f7f74; } .now { opacity: 0; } }
  </style>`;
const svg = (w, h, label, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(label)}">
  ${style}
  <rect width="${w}" height="${h}" fill="${C.bg}"/>
${body}
</svg>
`;

// ── how it works: models → orquel (four jobs) → your pc
function howItWorks(t) {
  const rowY = (i) => 64 + i * 70; // boxes 56 high, centres at +28
  const hub = { x: 450, y: 64, w: 300, h: 336 };
  const entry = (i) => 232 + (i - 2) * 14;
  const wireIn = (i) =>
    `M280 ${rowY(i) + 28} C365 ${rowY(i) + 28} 365 ${entry(i)} ${hub.x} ${entry(i)}`;
  const wireOut = (i) =>
    `M${hub.x + hub.w} ${entry(i)} C835 ${entry(i)} 835 ${rowY(i) + 28} 932 ${rowY(i) + 28}`;
  let b = `  <text class="cap" x="40" y="44">── ${t.capModels}</text>
  <text class="cap" x="${hub.x}" y="44">── orquel</text>
  <text class="cap" x="940" y="44">── ${t.capPc}</text>\n`;
  t.models.forEach(([name, sub, color], i) => {
    const y = rowY(i);
    b += `  <rect class="box" x="40" y="${y}" width="240" height="56"/><rect x="56" y="${y + 16}" width="8" height="8" fill="${color}"/>
  <text x="74" y="${y + 25}" font-size="17" fill="${C.ink}">${esc(name)}</text><text x="74" y="${y + 45}" font-size="13" fill="${C.mute}">${esc(sub)}</text>\n`;
  });
  for (let i = 0; i < 5; i++)
    b += `  <path class="wire" d="${wireIn(i)}"/><path class="wire" d="${wireOut(i)}"/>\n`;
  for (let i = 0; i < 5; i++)
    b += `  <path class="pulse" style="animation-delay:${(-0.48 * i).toFixed(2)}s" d="${wireIn(i)}"/><path class="pulse" style="animation-delay:${(-1.2 - 0.48 * i).toFixed(2)}s" d="${wireOut(i)}"/>\n`;
  b += `  <rect class="box" x="${hub.x}" y="${hub.y}" width="${hub.w}" height="${hub.h}" style="stroke:#4a4d53"/>
  <text x="474" y="106" font-size="26" font-weight="700" fill="${C.ink}">orquel<tspan class="cursor" fill="${C.teal}">_</tspan></text>
  <line x1="474" y1="124" x2="726" y2="124" stroke="${C.line}"/>\n`;
  t.jobs.forEach(([glyph, title, sub], i) => {
    const y = 162 + i * 56;
    b += `  <text x="474" y="${y}" font-size="16" fill="${C.teal}">${glyph}</text><text x="500" y="${y}" font-size="16" fill="${C.ink}">${esc(title)}</text>
  <text x="500" y="${y + 20}" font-size="13" fill="${C.mute}">${esc(sub)}</text>\n`;
  });
  b += `  <text x="474" y="384" font-size="13" fill="${C.mute}">${esc(t.footer)}</text>\n`;
  t.targets.forEach(([name, sub, color], i) => {
    const y = rowY(i);
    b += `  <polygon points="932,${y + 23} 940,${y + 28} 932,${y + 33}" fill="${C.mute}"/>
  <rect class="box" x="940" y="${y}" width="220" height="56"/><text x="956" y="${y + 25}" font-size="17" font-weight="700" fill="${color ?? C.ink}">${esc(name)}</text><text x="956" y="${y + 45}" font-size="13" fill="${C.mute}">${esc(sub)}</text>\n`;
  });
  return svg(1200, 430, t.label, b);
}

// ── one request, two models: a sequence drawn in the same style
function taskFlow(t) {
  const lanes = [
    { x: 120, name: t.you, color: C.you },
    { x: 500, name: 'orquel_', color: C.ink },
    { x: 820, name: 'claude', color: C.claude },
    { x: 1080, name: 'gpt-5', color: C.gpt },
  ];
  const top = 130,
    step = 40,
    h = top + (t.steps.length - 1) * step + 50;
  let b = `  <text class="cap" x="40" y="28">── ${esc(t.caption)}</text>\n`;
  for (const l of lanes)
    b += `  <rect class="box" x="${l.x - 75}" y="48" width="150" height="40"/><text x="${l.x}" y="74" font-size="16" font-weight="700" text-anchor="middle" fill="${l.color}">${esc(l.name)}</text>
  <line x1="${l.x}" y1="88" x2="${l.x}" y2="${h - 20}" stroke="${C.line}" stroke-width="1.5" stroke-dasharray="4 5"/>\n`;
  t.steps.forEach(([from, to, text, kind], i) => {
    const y = top + i * step,
      a = lanes[from].x,
      z = lanes[to].x,
      dir = Math.sign(z - a);
    const color = kind === 'ask' ? C.you : kind === 'end' ? C.teal : C.mute;
    const reply = kind === 'reply';
    const mid = (a + z) / 2,
      w = text.length * 7.9 + 14;
    b += `  <line x1="${a + dir * 12}" y1="${y}" x2="${z - dir * 9}" y2="${y}" stroke="${color}" stroke-width="1.5"${reply ? ' stroke-dasharray="5 4"' : ''}/>
  <polygon points="${z - dir * 9},${y - 5} ${z - dir},${y} ${z - dir * 9},${y + 5}" fill="${color}"/>
  <rect x="${mid - w / 2}" y="${y - 25}" width="${w}" height="18" fill="${C.bg}"/><text x="${mid}" y="${y - 11}" font-size="13" text-anchor="middle" fill="${kind === 'ask' || kind === 'end' ? color : C.ink}">${esc(text)}</text>
  <circle cx="${a}" cy="${y}" r="10" fill="${C.box}" stroke="${C.teal}" stroke-width="1.5"/><text x="${a}" y="${y + 4}" font-size="11" text-anchor="middle" fill="${C.ink}">${i + 1}</text>\n`;
  });
  return svg(1200, h, t.label, b);
}

// ── roadmap: five phases on one axis, status from docs/ai/27-milestones.md
function roadmap(t) {
  const colX = (i) => 40 + i * 226;
  const current = t.phases.findIndex((p) => p.state === 'now');
  let b = `  <line x1="52" y1="60" x2="${colX(current) + 12}" y2="60" stroke="${C.teal}" stroke-width="2"/>
  <line x1="${colX(current) + 12}" y1="60" x2="1150" y2="60" stroke="${C.line}" stroke-width="2"/>
  <polygon points="1150,54 1160,60 1150,66" fill="${C.line}"/>\n`;
  t.phases.forEach((p, i) => {
    const x = colX(i),
      done = p.state === 'done',
      now = p.state === 'now';
    b += done
      ? `  <circle cx="${x + 12}" cy="60" r="7" fill="${C.teal}"/>\n`
      : now
        ? `  <circle class="now" cx="${x + 12}" cy="60" r="7" fill="none" stroke="${C.teal}" stroke-width="2"/><circle cx="${x + 12}" cy="60" r="7" fill="${C.bg}" stroke="${C.teal}" stroke-width="2"/><circle cx="${x + 12}" cy="60" r="3" fill="${C.teal}"/>\n`
        : `  <circle cx="${x + 12}" cy="60" r="7" fill="${C.bg}" stroke="${C.line}" stroke-width="2"/>\n`;
    b += `  <text x="${x}" y="106" font-size="18" font-weight="700" fill="${done || now ? C.ink : C.mute}">${esc(p.name)}</text>
  <text x="${x}" y="128" font-size="13" fill="${done || now ? C.teal : C.mute}">${esc(t.state[p.state])}</text>\n`;
    p.items.forEach((item, j) => {
      const y = 166 + j * 30,
        active = now && j === 0;
      const glyph = done ? '✓' : active ? '▸' : '○';
      b += `  <text x="${x}" y="${y}" font-size="14" fill="${done || active ? C.teal : '#4a4d53'}">${glyph}</text><text x="${x + 20}" y="${y}" font-size="14" fill="${done || active ? C.ink : C.mute}">${esc(item)}</text>\n`;
    });
  });
  return svg(1200, 252, t.label, b);
}

const EN = {
  how: {
    label:
      'Claude, GPT-5, Gemini, DeepSeek and Ollama send requests to orquel, which queues them per provider, coordinates, checks permissions and logs every action before it reaches your files, browser, terminal, you and the activity log.',
    capModels: 'models you connect',
    capPc: 'your pc',
    models: [
      ['claude', 'anthropic api', C.claude],
      ['gpt-5', 'openai api', C.gpt],
      ['gemini', 'ai studio', C.gemini],
      ['deepseek', 'api key', C.deepseek],
      ['ollama', 'local · offline', C.ollama],
    ],
    jobs: [
      ['▤', 'queue per provider', 'limits never block others'],
      ['⇉', 'coordinator', 'plans first, you approve'],
      ['◇', 'permission check', 'every action, one rule set'],
      ['≡', 'local activity log', 'who, what, which rule'],
    ],
    footer: 'runs on your pc · no server',
    targets: [
      ['your files', 'project folders only'],
      ['browser', 'isolated profiles'],
      ['terminal', 'allow list'],
      ['you', 'approve or deny', C.you],
      ['activity log', 'stays on your disk'],
    ],
  },
  flow: {
    label:
      'Example: you ask orquel to refactor auth and review it. Orquel proposes a plan, you approve it, Claude does the refactor and asks before creating a file, GPT-5 reviews it, and you get a summary, diffs and the spend.',
    caption: 'example: one request, two models',
    you: 'you',
    steps: [
      [0, 1, 'refactor auth, then review it'],
      [1, 0, 'plan · #1 claude refactors · #2 gpt-5 reviews'],
      [0, 1, 'approve plan', 'reply'],
      [1, 2, 'task #1'],
      [2, 1, 'wants to create refresh.test.ts', 'reply'],
      [1, 0, '[!] allow?', 'ask'],
      [0, 1, 'allow', 'reply'],
      [2, 1, 'done · 19/19 tests', 'reply'],
      [1, 3, 'task #2 · after #1'],
      [3, 1, 'review · 1 low-risk issue', 'reply'],
      [1, 0, 'summary, diffs, spend 0,59 €', 'end'],
    ],
  },
  road: {
    label:
      'Roadmap: foundation and models are done, agents are in progress starting with the task engine, then extend and ship.',
    state: { done: 'done', now: 'in progress', next: 'next', later: 'later' },
    phases: [
      { name: 'foundation', state: 'done', items: ['repo & ci', 'app shell', 'storage & secrets'] },
      { name: 'models', state: 'done', items: ['provider layer', 'workspace & compare'] },
      { name: 'agents', state: 'now', items: ['task engine', 'permissions & undo', 'browser'] },
      {
        name: 'extend',
        state: 'next',
        items: ['skills, mcp, memory', 'accounts & spend', 'licence & lock'],
      },
      {
        name: 'ship',
        state: 'later',
        items: ['private beta', 'website & waitlist', 'public launch'],
      },
    ],
  },
};
const ES = {
  how: {
    label:
      'Claude, GPT-5, Gemini, DeepSeek y Ollama envían peticiones a orquel, que las pone en cola por proveedor, coordina, comprueba permisos y registra cada acción antes de llegar a tus archivos, navegador, terminal, a ti y al registro.',
    capModels: 'modelos que conectas',
    capPc: 'tu pc',
    models: [
      ['claude', 'api de anthropic', C.claude],
      ['gpt-5', 'api de openai', C.gpt],
      ['gemini', 'ai studio', C.gemini],
      ['deepseek', 'clave de api', C.deepseek],
      ['ollama', 'local · sin conexión', C.ollama],
    ],
    jobs: [
      ['▤', 'cola por proveedor', 'un límite no frena a otros'],
      ['⇉', 'coordinador', 'plan primero, tú apruebas'],
      ['◇', 'control de permisos', 'cada acción, unas reglas'],
      ['≡', 'registro local', 'quién, qué, qué regla'],
    ],
    footer: 'se ejecuta en tu pc · sin servidor',
    targets: [
      ['tus archivos', 'solo carpetas de proyecto'],
      ['navegador', 'perfiles aislados'],
      ['terminal', 'lista permitida'],
      ['tú', 'aceptas o rechazas', C.you],
      ['registro', 'se queda en tu disco'],
    ],
  },
  flow: {
    label:
      'Ejemplo: pides a orquel refactorizar auth y revisarlo. Orquel propone un plan, lo apruebas, Claude refactoriza y pregunta antes de crear un archivo, GPT-5 lo revisa y recibes un resumen, los cambios y el gasto.',
    caption: 'ejemplo: una petición, dos modelos',
    you: 'tú',
    steps: [
      [0, 1, 'refactoriza auth y luego revísalo'],
      [1, 0, 'plan · #1 claude refactoriza · #2 gpt-5 revisa'],
      [0, 1, 'aprobar plan', 'reply'],
      [1, 2, 'tarea #1'],
      [2, 1, 'quiere crear refresh.test.ts', 'reply'],
      [1, 0, '[!] ¿permitir?', 'ask'],
      [0, 1, 'permitir', 'reply'],
      [2, 1, 'hecho · 19/19 tests', 'reply'],
      [1, 3, 'tarea #2 · tras #1'],
      [3, 1, 'revisión · 1 problema de riesgo bajo', 'reply'],
      [1, 0, 'resumen, cambios, gasto 0,59 €', 'end'],
    ],
  },
  road: {
    label:
      'Hoja de ruta: la base y los modelos están hechos, los agentes están en curso empezando por el motor de tareas, después ampliar y publicar.',
    state: { done: 'hecho', now: 'en curso', next: 'siguiente', later: 'después' },
    phases: [
      {
        name: 'base',
        state: 'done',
        items: ['repo y ci', 'carcasa de la app', 'almacén y secretos'],
      },
      { name: 'modelos', state: 'done', items: ['capa de proveedores', 'espacio y comparar'] },
      {
        name: 'agentes',
        state: 'now',
        items: ['motor de tareas', 'permisos y deshacer', 'navegador'],
      },
      {
        name: 'ampliar',
        state: 'next',
        items: ['skills, mcp, memoria', 'cuentas y gasto', 'licencia y bloqueo'],
      },
      {
        name: 'publicar',
        state: 'later',
        items: ['beta privada', 'web y lista de espera', 'lanzamiento público'],
      },
    ],
  },
};

const out = new URL('../assets/readme/', import.meta.url);
for (const [suffix, t] of [
  ['', EN],
  ['.es', ES],
]) {
  writeFileSync(new URL(`how-it-works${suffix}.svg`, out), howItWorks(t.how));
  writeFileSync(new URL(`task-flow${suffix}.svg`, out), taskFlow(t.flow));
  writeFileSync(new URL(`roadmap${suffix}.svg`, out), roadmap(t.road));
}
