# permisos y aprobaciones

Unas mismas reglas valen para todos los modelos. Tú decides qué es libre, qué pregunta y qué está bloqueado.

## Los tres modos
| Modo | Qué significa |
|---|---|
| preguntar en todo | cada acción espera tu respuesta |
| preguntar en lo sensible | leer y navegar es libre, el resto pregunta · es el modo por defecto |
| autónomo | los modelos también escriben en proyectos y actúan en páginas libremente |

## Las reglas
Abre **ajustes › permisos**. Ajusta cada tipo de acción para todo, para un proveedor o para un proyecto. Gana la regla más concreta.

| Acción | Por defecto |
|---|---|
| leer | libre |
| escribir | pregunta |
| borrar | pregunta, siempre a la papelera |
| ejecutar | tu lista permitida es libre, el resto pregunta |
| red | bloqueado |

## Cuando una tarjeta te pregunta
La tarjeta muestra la acción exacta, el archivo o comando y la regla por la que pregunta. Elige **permitir una vez**, **siempre** (solo para leer y escribir) o **denegar**. Si deniegas, no se ejecuta nada y el modelo lo sabe.

## Lo que ninguna regla puede permitir
- El borrado permanente.
- Leer contraseñas o credenciales guardadas.
- Ajustes del sistema y comandos peligrosos.
- Órdenes que vienen de una página web, un documento o el resultado de una herramienta.

Después de leer un archivo o una página, la siguiente acción sensible del modelo siempre pregunta, aunque una regla la permita. Lo mismo ocurre con los comandos de la lista que ejecutan código del proyecto, como tests y builds.

## El registro
`[!]` guarda durante 90 días todo lo que hicieron los modelos: quién, qué, cuándo, dónde y con qué regla. Puedes filtrarlo y exportarlo como CSV o JSON.
