# Instalar orquel

<sub>[english](INSTALL.md)</sub>

> Todavía no hay ninguna versión publicada. Esta guía es para la beta privada, prevista para principios de 2027.

## Qué necesitas
- Windows 10 u 11 de 64 bits (x64).
- Unos 500 MB libres en el disco. No hace falta ser administrador.
- Una de estas tres cosas: una clave de API de un proveedor, el CLI oficial de un proveedor con tu sesión
  iniciada, u [Ollama](https://ollama.com) para usar modelos gratis en tu propio PC.

## Instalar
1. Descarga `orquel-setup-<versión>.exe` de la
   [página de versiones](https://github.com/swogvex/orquel/releases). Ningún otro sitio es oficial.
2. Ábrelo. Se instala solo para tu usuario de Windows y arranca orquel.

**Es probable que Windows te avise.** La beta aún no tiene certificado de firma de código, así que Windows
no sabe quién la ha hecho y muestra «Windows protegió su PC». El aviso hace bien en pedirte que lo
compruebes. Para saber que tu archivo es el publicado, compáralo con `SHA256SUMS.txt`, en la misma versión:

```powershell
Get-FileHash .\orquel-setup-<versión>.exe -Algorithm SHA256
```

Si los dos códigos coinciden, elige **Más información → Ejecutar de todas formas**. Si no coinciden, borra
el archivo. En un PC gestionado por una empresa, este paso puede estar bloqueado.

También hay un `.zip` con la misma app. No se actualiza sola: usa el instalador salvo que no puedas.

## Primeros pasos
1. Conecta un proveedor: pega una clave de API, elige un plan en el que ya iniciaste sesión, o arranca
   Ollama y orquel lo encuentra.
2. Abre una pestaña con <kbd>Ctrl</kbd> <kbd>T</kbd> y elige modelo con <kbd>Ctrl</kbd> <kbd>K</kbd>.
3. Añade una carpeta de proyecto si quieres que los modelos trabajen con archivos. Solo pueden tocar lo que
   hay dentro, y te preguntan antes.

## Actualizaciones
Orquel busca versiones nuevas en GitHub al arrancar y cada 6 horas, y solo instala cuando tú lo dices. Solo
acepta versiones firmadas por Orquel y hace una copia de tus datos antes de instalar. Para buscar a mano o
apagarlo: ajustes › actualizaciones.

## Tus datos
Todo está en `%APPDATA%\orquel`, cifrado para tu usuario de Windows. Los archivos no se pueden abrir desde
otro usuario ni desde otro PC, así que para guardar una copia fuera exporta tus conversaciones desde la app.

## Desinstalar
Configuración de Windows › aplicaciones › aplicaciones instaladas › orquel › desinstalar. Tus datos se
quedan, por si vuelves. Para borrarlos también, elimina la carpeta `%APPDATA%\orquel`. No se puede deshacer.

## Si algo falla
- **No arranca después de cambiar sus archivos:** la app se comprueba a sí misma. Instálala otra vez; tus
  datos se quedan.
- **«se rechazó una actualización»:** la descarga no estaba firmada por Orquel y no se instaló nada.
  [Avísanos](SECURITY.md), por favor.
- **Cualquier otra cosa:** [SUPPORT.md](SUPPORT.md).
