# seguridad

Cómo protege Orquel tu PC mientras varios modelos trabajan en él, y hasta dónde llega esa protección.

## Qué protege
| Qué | De qué | Cómo |
|---|---|---|
| tus claves de API | que alguien las lea en el disco o en registros | selladas por Windows para tu usuario, nunca en registros ni copias |
| tus conversaciones | otro usuario o un disco copiado | base de datos cifrada |
| tus archivos | que un modelo vaya demasiado lejos | solo las carpetas que añades, tu aprobación, una copia para deshacer, la papelera |
| tu PC | comandos y descargas peligrosas | lista permitida, aprobaciones y cuarentena |
| tus decisiones | órdenes escondidas en una página o archivo | ese texto nunca es de fiar y no puede ampliar un permiso |
| actualizaciones | una versión falsa | firma comprobada antes de instalar |

## Órdenes escondidas en una página
Una página web o un archivo puede contener texto escrito para engañar a un modelo. Orquel trata ese texto como datos. Después de que un modelo lo lea, su siguiente acción sensible te pregunta, aunque una regla la permita. Lee la tarjeta antes de decir que sí: muestra la acción exacta.

## A qué se conecta Orquel
- A los proveedores que conectas, con el contenido que les envías.
- A los modelos locales de este PC.
- A GitHub, para buscar actualizaciones. Puedes apagarlo.
- A GitHub otra vez, solo cuando instalas una skill desde allí.
- A los servidores MCP que añades y a las páginas que abrís tú o un modelo.
- A DuckDuckGo, solo con lo que escribes en la barra del navegador y no es una dirección.

A nada más. Sin telemetría y sin informes de fallos.

## De qué no protege
- **De programas que ya se ejecutan con tu usuario de Windows.** Pueden hacer lo mismo que tú, incluido abrir lo que Windows selló para ti.
- **De lo que un proveedor hace con tus mensajes.** Lo que les envías sigue sus condiciones.
- **De un sí dado con prisa.** Un comando aprobado puede cambiar cualquier archivo de su carpeta, y deshacer no puede devolverlo.
- **El instalador de la beta no tiene certificado de firma de código.** [Comprueba tu archivo](/docs/install) antes de abrirlo.

## Avísanos de un problema
No abras una incidencia pública, por favor. Escribe a git.swogvex+security@gmail.com o usa [un aviso privado en GitHub](https://github.com/swogvex/orquel/security/advisories/new). Confirmamos en 3 días laborables y damos una primera valoración en 10.
