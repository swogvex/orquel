# Privacidad

<sub>[english](PRIVACY.md)</sub>

**En resumen: Orquel no tiene servidor, ni cuenta, ni telemetría. Tus datos se quedan en tu PC.**

## La app de escritorio
- Conversaciones, archivos, skills, registros y ajustes se guardan en tu PC, en `%APPDATA%\orquel`.
- Las claves de API se cifran con la protección de datos de Windows (DPAPI) para tu usuario. Nunca se
  guardan en texto claro, en registros ni en copias.
- La app solo se conecta a: los proveedores de IA que configuras (con el contenido que les envías y bajo
  sus condiciones); modelos locales (Ollama y LM Studio); GitHub Releases para buscar actualizaciones
  (se puede apagar; no se envía cuenta, uso ni identificador del equipo); los servidores MCP que añades; y
  las webs que se abren en el navegador integrado (lo que escribes en su barra y no es una dirección se
  busca en DuckDuckGo; los rastreadores conocidos se bloquean con una lista que viene con la app).
- Desde la versión de lanzamiento, el inicio de la prueba gratis (dos fechas y nada más) se guarda en la
  base de datos de la app y en el registro de Windows (`HKCU\Software\orquel`). Nunca se envía. Se queda
  al desinstalar para que la prueba no vuelva a empezar; puedes borrar esa clave tú mismo.
- Una clave de licencia se comprueba en tu PC, sin contactar con nadie.
- Sin analítica y sin envío de fallos. Un informe de error es un texto que tú decides copiar y enviar.

## La web
- Sin cuenta, formularios, cookies ni analítica, y sin nada cargado desde otras empresas.
- Si cambias el tema, tu elección se guarda en tu propio navegador. No se envía a ningún sitio.
- La empresa que aloja la web (Vercel) recibe tu dirección IP para enviarte la página y frenar abusos,
  como hace cualquier alojamiento. Las descargas vienen de GitHub, con sus propias condiciones.
- Si nos escribes, usamos tu dirección solo para responderte.
- Responsable: Moraca Mbebita Mope, Calle Guadalajarra 10, Bajo B, 28982 Madrid, España,
  git.swogvex@gmail.com. Tus derechos según el RGPD: acceso, rectificación, supresión, oposición y
  portabilidad. Escribe a esa dirección. Puedes reclamar ante la AEPD (aepd.es).
