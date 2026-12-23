# tus datos y copias

Todo está en una carpeta de tu PC: `%APPDATA%\orquel`. Pega eso en el Explorador de archivos para abrirla.

## Qué hay en la carpeta
| Archivo o carpeta | Qué contiene |
|---|---|
| `orquel.db` | base de datos cifrada: conversaciones, tareas, gasto, registro, skills y memoria |
| `secrets.json` | tus claves de API y la de la base de datos, selladas para tu usuario de Windows |
| `settings.json` | tus ajustes |
| `backups` | una carpeta por copia |
| `skills` | los archivos de tus skills |
| `snapshots` | copias de archivos que usa deshacer |
| `browser-profiles` | cookies de cada perfil del navegador |
| `quarantine` | descargas que aún no has guardado |

No borres `secrets.json`. Sin él no se pueden abrir ni tus datos ni tus copias.

## Copias
Orquel hace una copia al día y guarda las siete últimas. Haz una tú en **ajustes › almacenamiento**. Antes de restaurar, enseña qué contiene y guarda lo que tienes ahora.

Las claves de API nunca van en una copia.

## Cambiar de PC
Los archivos están sellados para tu usuario de Windows, así que copiar la carpeta a otro PC no sirve. Exporta las conversaciones que quieras conservar y vuelve a conectar tus proveedores en el PC nuevo.

## Borrarlo todo
Al desinstalar, tus datos se quedan por si vuelves. Para quitarlos también, borra `%APPDATA%\orquel`. No se puede deshacer.
