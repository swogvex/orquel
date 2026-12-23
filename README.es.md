<p align="center">
  <img src="assets/readme/banner.es.svg" alt="orquel_ — todos los modelos, una mesa" width="100%">
</p>

<p align="center">
  <b>Claude, GPT, Gemini, DeepSeek y tus modelos locales trabajando a la vez en tu PC.</b><br>
  Tú repartes el trabajo. Ellos lo hacen en paralelo. Nada toca tus archivos sin tu sí.
</p>

<p align="center">
  <img alt="estado" src="https://img.shields.io/badge/estado-en%20desarrollo-5eead4?style=flat-square&labelColor=131416">
  <img alt="plataforma" src="https://img.shields.io/badge/windows-10%20%7C%2011-e8e6e1?style=flat-square&labelColor=131416">
  <img alt="licencia" src="https://img.shields.io/badge/licencia-PolyForm%20Strict%201.0.0-8d8f94?style=flat-square&labelColor=131416">
  <img alt="ci" src="https://img.shields.io/github/actions/workflow/status/swogvex/orquel/ci.yml?event=pull_request&style=flat-square&labelColor=131416&label=ci">
  <img alt="telemetría" src="https://img.shields.io/badge/telemetr%C3%ADa-ninguna-5eead4?style=flat-square&labelColor=131416">
  <img alt="idiomas" src="https://img.shields.io/badge/interfaz-english%20%7C%20espa%C3%B1ol-e8e6e1?style=flat-square&labelColor=131416">
</p>

<p align="center">
  <a href="#-instalar">instalar</a> ·
  <a href="CHANGELOG.md">novedades</a> ·
  <a href="SECURITY.md">seguridad</a> ·
  <a href="PRIVACY.md">privacidad</a> ·
  <a href="README.md">english</a>
</p>

---

## ── contenido

| empezar | usar | confianza |
|---|---|---|
| [qué es](#-qué-es) | [atajos](#-atajos) | [seguridad y privacidad](#-seguridad-y-privacidad) |
| [demo](#-demo) | [cómo funciona](#-cómo-funciona) | [preguntas](#-preguntas) |
| [funciones](#-funciones) | [hoja de ruta](#-hoja-de-ruta) | [apoyo](#-apoyo) |
| [instalar](#-instalar) | [tecnología](#-tecnología) | [licencia](#-licencia) |

## ── qué es

Orquel es un espacio de trabajo de escritorio para quien ya usa más de un modelo de IA.

- **Cada modelo en su panel.** Hasta cuatro a la vez, cada uno con su propia cola, así que el límite de
  un proveedor nunca frena a los demás.
- **Una petición, varios modelos.** Un coordinador convierte tu petición en un plan de tareas pequeñas;
  lo apruebas, las tareas corren en paralelo y se esperan entre sí cuando hace falta.
- **Un único gestor de permisos para todos.** Lo que cualquier modelo puede leer, escribir o ejecutar en
  tu PC se decide en un solo sitio, y lo delicado siempre te pregunta antes.
- **Tuyo y en tu disco.** Conversaciones, registros y ajustes viven en una base de datos cifrada en tu PC.
  No hay cuenta de Orquel ni servidor de Orquel.

Tú pones el acceso: una clave de API de cada proveedor, o el CLI oficial de un plan que ya pagas.
Orquel no añade recargo.

> **No** es una web de chat, ni un revendedor de modelos, ni un servicio en la nube. Nunca inicia sesión
> por ti y nunca lee sesiones, tokens ni cookies de otras apps.

## ── demo

<p align="center">
  <img src="assets/readme/demo.es.svg" alt="Ilustración: en orquel, Claude lee y edita archivos de una tarea, pregunta antes de crear un archivo de tests, lo permites una vez, los tests pasan y GPT, que esperaba a Claude, revisa el cambio." width="100%">
</p>

<p align="center"><sub>ilustración del flujo real · una grabación de una versión publicada la sustituirá en el lanzamiento</sub></p>

## ── funciones

Todo lo de esta tabla funciona en la versión de desarrollo.

| | función | qué te da |
|:-:|---|---|
| `✓` | **paneles en paralelo** | hasta 4 paneles, pestañas, ventanas separables, modo foco, restaurar sesión |
| `✓` | **comparar** | la misma petición a varios modelos a la vez, con modo ciego para elegir la mejor respuesta |
| `✓` | **coordinador y tareas** | un plan de subtareas que apruebas, dependencias, reintentos, recetas para repetir, pausar todo |
| `✓` | **colas por proveedor** | cada proveedor tiene su cola y su espera; un límite nunca bloquea al resto |
| `✓` | **capacidades honestas** | cada modelo muestra lo que de verdad admite; lo desconocido se queda en desconocido |
| `✓` | **buscar e importar** | búsqueda de texto en todas las conversaciones; importa tus exportaciones de ChatGPT y Claude |
| `✓` | **local y cifrado** | base de datos cifrada, copias automáticas, restaurar y papelera de conversaciones |
| `✓` | **gestor de permisos** | unas mismas reglas para todos los modelos: libre, preguntar o bloqueado, por proyecto y proveedor |
| `✓` | **bandeja de aprobaciones** | cada acción delicada espera tu respuesta, con el diff o el comando delante |
| `✓` | **deshacer cambios del agente** | una copia antes de que un agente cambie un archivo; un clic lo devuelve todo |
| `✓` | **registro de actividad** | quién hizo qué, cuándo, en qué archivo y con qué regla · exporta a CSV o JSON |
| `✓` | **navegador integrado** | perfiles aislados; ves al agente actuar; formularios y descargas preguntan antes |
| `✓` | **skills y mcp** | skills SKILL.md y herramientas MCP compartidas por todos los modelos que usan herramientas |
| `✓` | **gasto y topes** | gasto local por clave, topes mensuales y los límites que informa cada proveedor |

<details>
<summary><b>proveedores</b></summary>

| cómo te conectas | proveedores |
|---|---|
| **clave de API** | Anthropic · OpenAI · Google Gemini · xAI · DeepSeek · Mistral · Perplexity · Qwen · Moonshot (Kimi) · OpenRouter |
| **tu propio plan**, con el CLI oficial del proveedor | Claude Code · Codex (ChatGPT) · GitHub Copilot · Antigravity (Google AI) · Kimi Code |
| **local**, funciona sin conexión | Ollama · LM Studio · cualquier servidor compatible con OpenAI por URL |

Con un plan, Orquel ejecuta el CLI que instalaste y en el que iniciaste sesión, así trabaja tu plan en vez
de crédito de API. Las herramientas propias del CLI siguen apagadas: trabaja con tus archivos, comandos y
páginas web a través de las de Orquel, con los mismos permisos, aprobaciones y registro que cualquier otro
modelo (Kimi Code, de momento, solo conversa).
</details>

## ── cómo funciona

<p align="center"><img src="assets/readme/how-it-works.es.svg" alt="Claude, GPT-5, Gemini, DeepSeek y Ollama envían peticiones a orquel, que las pone en cola por proveedor, coordina, comprueba permisos y registra cada acción antes de llegar a tus archivos, navegador, terminal, a ti y al registro" width="100%"></p>

<p align="center"><img src="assets/readme/task-flow.es.svg" alt="Ejemplo: pides a orquel refactorizar auth y revisarlo. Orquel propone un plan, lo apruebas, Claude refactoriza y pregunta antes de crear un archivo, GPT-5 lo revisa y recibes un resumen, los cambios y el gasto" width="100%"></p>

## ── instalar

La primera beta para Windows 10 y 11 está en la [página de versiones](https://github.com/swogvex/orquel/releases).
El instalador no pide administrador y la app se actualiza sola: [cómo instalarla](INSTALL.es.md).

También puedes compilarlo tú para evaluarlo:

```powershell
# necesita Node.js 22.12 o superior y pnpm (corepack enable)
git clone https://github.com/swogvex/orquel.git
cd orquel
pnpm install
pnpm dev
```

Después, dentro de la app:

1. Conecta un proveedor: pega una clave de API, inicia sesión en el CLI de un proveedor o apunta a Ollama.
2. Abre una conversación con <kbd>Ctrl</kbd> <kbd>T</kbd> y elige modelo con <kbd>Ctrl</kbd> <kbd>K</kbd>.
3. Añade una carpeta de proyecto cuando quieras que los agentes trabajen con archivos. Solo pueden tocar
   lo que hay dentro.

## ── atajos

| teclas | acción | | teclas | acción |
|---|---|---|---|---|
| <kbd>Ctrl</kbd> <kbd>T</kbd> | pestaña nueva | | <kbd>Ctrl</kbd> <kbd>K</kbd> | elegir modelo |
| <kbd>Ctrl</kbd> <kbd>W</kbd> | cerrar pestaña | | <kbd>Ctrl</kbd> <kbd>Mayús</kbd> <kbd>F</kbd> | buscar conversaciones |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> | pestaña siguiente | | <kbd>Ctrl</kbd> <kbd>Mayús</kbd> <kbd>P</kbd> | pausar todas las tareas |
| <kbd>Ctrl</kbd> <kbd>\\</kbd> | añadir panel | | <kbd>Ctrl</kbd> <kbd>.</kbd> | modo foco |
| <kbd>Ctrl</kbd> <kbd>1</kbd>–<kbd>4</kbd> | ir al panel | | <kbd>Ctrl</kbd> <kbd>,</kbd> | ajustes |

## ── hoja de ruta

<p align="center"><img src="assets/readme/roadmap.es.svg" alt="Hoja de ruta: la base, los modelos, los agentes y ampliar están hechos; publicar está en curso y empieza por la beta" width="100%"></p>

- [x] especificación y diseño
- [x] base · modelos · espacio de trabajo · motor de tareas
- [x] permisos y deshacer · navegador · skills y mcp · cuentas y gasto
- [x] beta (Windows)
- [ ] lanzamiento público
- [ ] 1.x — control del escritorio, tareas programadas, lanzador global
- [ ] más adelante — sincronizar entre PCs, macOS

## ── tecnología

<p>
  <img alt="Electron" src="https://img.shields.io/badge/electron-131416?style=flat-square&logo=electron&logoColor=e8e6e1">
  <img alt="TypeScript" src="https://img.shields.io/badge/typescript-131416?style=flat-square&logo=typescript&logoColor=e8e6e1">
  <img alt="React" src="https://img.shields.io/badge/react-131416?style=flat-square&logo=react&logoColor=e8e6e1">
  <img alt="SQLite" src="https://img.shields.io/badge/sqlite-131416?style=flat-square&logo=sqlite&logoColor=e8e6e1">
  <img alt="pnpm" src="https://img.shields.io/badge/pnpm-131416?style=flat-square&logo=pnpm&logoColor=e8e6e1">
  <img alt="Vitest" src="https://img.shields.io/badge/vitest-131416?style=flat-square&logo=vitest&logoColor=e8e6e1">
  <img alt="Playwright" src="https://img.shields.io/badge/playwright-131416?style=flat-square&logo=playwright&logoColor=e8e6e1">
</p>

```text
orquel/
├─ apps/desktop            app electron: main · preload · interfaz · proceso core
├─ apps/web                web: inicio · docs · novedades (en · es)
├─ packages/core           proveedores · colas · tareas · permisos · almacenamiento
├─ packages/ipc-contract   puente validado entre la interfaz y el core
├─ packages/ui             lo que comparten la app y la web: Obi · markdown
├─ packages/tokens         tokens de diseño
└─ packages/i18n           en (origen) · es
```

La interfaz nunca toca el disco, la red ni tus claves: se lo pide al proceso core con un conjunto pequeño
de comandos validados, y el core hace el trabajo.

<details>
<summary><b>scripts</b></summary>

El código es visible por transparencia y para revisarlo en seguridad. Compilarlo para evaluarlo tú es
correcto; usar, redistribuir o vender compilaciones necesita licencia (ver [licencia](#-licencia)).

```powershell
pnpm dev        # arrancar la app
pnpm check      # lint · tipos · tests · auditoría · análisis legacy (igual que la CI)
pnpm build      # compilar la app
pnpm package    # crear el instalador de Windows (sin firmar)
```
</details>

## ── seguridad y privacidad

| | |
|---|---|
| **claves** | selladas con DPAPI de Windows para tu usuario · nunca en texto plano, registros ni copias |
| **datos** | base de datos cifrada en tu disco · sin cuenta de Orquel · sin telemetría |
| **red** | los proveedores, servidores MCP y páginas que usas · GitHub para actualizar (se puede apagar) · [lista completa](PRIVACY.md) |
| **agentes** | un único gestor de permisos · aprobaciones · papelera · deshacer |
| **contenido web** | el texto de páginas, archivos y herramientas se trata como no fiable y nunca amplía permisos |
| **actualizaciones** | firmadas por Orquel y verificadas antes de instalarse |

¿Has encontrado una vulnerabilidad? Lee [SECURITY.md](SECURITY.md) y no abras una issue pública.
Accesibilidad: [ACCESSIBILITY.md](ACCESSIBILITY.md) · privacidad: [PRIVACY.md](PRIVACY.md).

## ── preguntas

<details><summary><b>¿necesito suscripción a claude, chatgpt o gemini?</b></summary>

No. Puedes usar una clave de API de cada proveedor y pagar por uso, usar un modelo local gratis con Ollama
o LM Studio o, si ya pagas un plan, usarlo con el CLI oficial de ese proveedor.
</details>

<details><summary><b>¿orquel ve mis conversaciones o mis claves?</b></summary>

No. No hay servidor de Orquel. Tus conversaciones y claves se quedan en tu PC, y las peticiones van
directas de tu PC al proveedor que elegiste.
</details>

<details><summary><b>¿los agentes pueden borrar mis archivos?</b></summary>

Solo dentro de una carpeta de proyecto que tú añadiste, solo después de que lo apruebes y solo a la
papelera de Windows. El borrado definitivo solo puedes hacerlo tú.
</details>

<details><summary><b>¿funciona sin conexión?</b></summary>

Sí, con modelos locales (Ollama, LM Studio o cualquier servidor compatible con OpenAI en tu PC). Los
modelos en la nube necesitan internet, como siempre.
</details>

<details><summary><b>¿cuánto costará?</b></summary>

Nada durante la beta. En el lanzamiento, una licencia de pago único y sin suscripción: 49 $, que suben a
99 $ cuando termine el periodo de lanzamiento. Un chat con cualquier modelo sigue siendo gratis. Los
modelos se pagan a cada proveedor, como ya haces hoy.
</details>

<details><summary><b>¿versión para mac?</b></summary>

El código está pensado para portarlo. Llegará después de la versión de Windows.
</details>

## ── apoyo

Si Orquel te resulta útil, puedes apoyar su desarrollo:
[GitHub Sponsors](https://github.com/sponsors/swogvex) · [Ko-fi](https://ko-fi.com/swogvex).
Dudas y errores: [SUPPORT.md](SUPPORT.md).

## ── licencia

Orquel tiene el **código visible** bajo la [PolyForm Strict License 1.0.0](LICENSE.md): puedes leer el
código y usarlo para los fines no comerciales que esa licencia permite; no puedes distribuirlo,
modificarlo para distribuirlo ni venderlo. Las versiones oficiales se venderán con una licencia de pago
único. Componentes de terceros: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<p align="center"><sub>hecho en españa · <code>orquel_</code> · © 2026 swogvex</sub></p>
