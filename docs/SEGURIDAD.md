# Seguridad

Private RC ejecuta Claude Code en tus computadoras a pedido de una app web. **Quien entre a la app puede hacer que se ejecuten comandos con tu usuario.** Tratá ese acceso como el de una terminal remota.

## El riesgo principal: el servidor

**Si alguien toma control del servidor, en la práctica puede ejecutar comandos en tus computadoras conectadas, con tu usuario.**

- El servidor no puede agregar directorios ni marcar proyectos como confiables: el protocolo no lo permite.
- Pero sí puede iniciar una sesión en un directorio autorizado, pedir un comando y **aprobar él mismo el permiso**. El agente no tiene cómo distinguir una aprobación tuya de una inventada por el servidor.
- Bash no está limitado a los directorios autorizados. Un comando aprobado así llega a todo lo que alcance tu usuario.

Lo mismo vale para quien entre a tu cuenta. Por eso el servidor merece el mismo cuidado que tus computadoras: SSH solo por clave, actualizaciones y ningún servicio innecesario al lado. Si sospechás de él, detené el agente en cada computadora con `prc-agent uninstall-service`.

**Mitigación futura, no implementada: aprobaciones firmadas.** El navegador firmaría cada mensaje y aprobación con una clave propia, y el agente verificaría la firma. Así, un servidor que solo falsifica mensajes no podría aprobar nada. Su límite: **el código de la app lo entrega el mismo servidor**, que podría servir una versión modificada para firmar lo que quiera. Para cerrar eso, la app tendría que distribuirse por otro medio.

## Modelo de amenazas

| Amenaza | Qué la frena | Qué queda |
|---|---|---|
| Alguien en internet intenta entrar | Passkey, o contraseña más código; límites de intentos; sin registro público | Fallas en el software |
| Roban un backup | Contenido cifrado y clave fuera del backup | Los metadatos se leen |
| Vinculan una computadora ajena | Código de un uso, huella y nueva confirmación de identidad | Que apruebes sin comparar la huella |
| Roban el celular desbloqueado | Las acciones sensibles piden confirmar identidad | Puede usar las sesiones y aprobar permisos hasta que cierres ese ingreso |
| Un repositorio clonado trae hooks, permisos o servidores MCP | No se cargan hasta que lo marques como confiable | Lo que diga su contenido cuando Claude lo lea |
| Alguien que comparte la cuenta de Claude agrega un conector | Los conectores de claude.ai están apagados en las sesiones remotas | Que los actives |
| Un archivo o una web engañan a Claude | Pedidos de permiso, control de archivos | Lo que apruebes, y lo que tus reglas ya permiten |
| Toman control del servidor | Las credenciales de Claude y la clave de cada computadora no están ahí; los directorios se fijan localmente | **[El riesgo principal](#el-riesgo-principal-el-servidor): leer conversaciones y ejecutar comandos** |
| Toman control de tu computadora | Nada de este proyecto | Todo lo que tu usuario puede hacer |

## Controles

**Acceso**

- Un solo usuario, creado desde la línea de comandos. El enlace de alta dura 30 minutos y sirve una vez.
- Contraseñas con Argon2. Tokens de ingreso y códigos de recuperación guardados solo como hash. Cada código de la app de autenticación sirve una vez.
- Vincular o quitar computadoras, agregar o quitar passkeys y regenerar códigos exige haber confirmado la identidad en los últimos 10 minutos. Enviar mensajes y aprobar permisos no lo exige.
- Cookie `HttpOnly`, `Secure` y `SameSite=Strict`, control de origen y token CSRF.
- Al confirmar la identidad, la cookie cambia y se cortan las conexiones en vivo abiertas con la anterior. Además, cada conexión en vivo se vuelve a comprobar cada 20 segundos.
- Los límites de intentos agrupan las direcciones IPv6 por red (/64). Sin haber entrado, no se aceptan pedidos de más de 64 KB.
- El ingreso vence a los 14 días sin uso, o a los 30 en total. Se puede cerrar a distancia.

**Computadoras**

- Cada una tiene su clave Ed25519. La privada no sale de ahí; se guarda sin contraseña, y en Linux y macOS solo tu usuario puede leerla.
- La firma de conexión incluye el nombre del servidor, así que no sirve en otro.
- El agente solo hace conexiones salientes. Desvincular corta la conexión en el momento.
- El protocolo no permite que el servidor agregue directorios ni proyectos confiables.

**Sesiones**

- Los modos remotos son Preguntar, Aceptar ediciones y Planificar. **`bypassPermissions` se rechaza** en el servidor y en el agente, que además lo deshabilita en Claude Code. Si una sesión pasa a un modo no admitido, el agente la vuelve a Preguntar.
- «Permitir siempre» vale solo para esa sesión y no se escribe en tus archivos de configuración.
- Un pedido demasiado grande para mostrarse se rechaza: nadie debería aprobar lo que no puede leer.
- Un proyecto no confiable solo usa tu configuración personal: no se cargan su `CLAUDE.md`, su carpeta `.claude`, sus hooks ni su `.mcp.json`.
- Los conectores de claude.ai están apagados, salvo que cambies `claude_ai_connectors`.
- El agente desactiva el Remote Control propio de Claude Code en sus sesiones.

**Servidor**

- No publica puertos en la opción A; en la B, solo 80 y 443. La base está en una red interna.
- `server` y `web` corren sin privilegios y con el sistema de archivos de solo lectura. Todos los contenedores tienen límite de memoria.
- Los códigos de vinculación se ocultan en los registros.
- El paquete del agente se descarga de `/agent/` sin iniciar sesión. Contiene solo el programa, sin claves.
- Política de contenido (CSP) estricta: la app no carga código de terceros.
- Las notificaciones pasan por Google, Apple, Mozilla o Microsoft. Incluyen los nombres del proyecto y de la computadora, nunca código, comandos ni mensajes.
- Registro de actividad de 365 días, sin el contenido de los mensajes.

## Límites

### El servidor puede leer las conversaciones

El cifrado es **en reposo**, con AES-256-GCM y la clave de `PRC_DATA_KEYS`. **No es de extremo a extremo**: el servidor maneja el contenido en claro mientras lo recibe, lo guarda y lo envía. Quien controle el servidor, o tenga la base y `.env`, puede leer todo.

| Cifrado en la base | Sin cifrar |
|---|---|
| Mensajes, respuestas, herramientas y resultados | Usuario, passkeys (clave pública), IP y navegador de cada ingreso |
| Título, vista previa y ruta de cada sesión | Fechas, estado, modelo, modo y costo de cada sesión; tipo de cada evento |
| Lista de proyectos | Nombre, sistema y versiones de cada computadora |
| Avisos y suscripciones a notificaciones | Registro de actividad, que incluye el nombre de la carpeta y la herramienta |
| Secreto de la app de autenticación | |

En la computadora, las conversaciones están en los archivos de Claude Code, como siempre. El agente guarda además en `state.db`, sin cifrar, los títulos y los eventos que el servidor todavía no confirmó.

### Los directorios autorizados no son un aislamiento

Limitan dónde se abre una sesión y qué historial se ve. Dentro de una sesión:

- **Herramientas de archivos** (leer, editar, escribir y buscar): si la ruta indicada está fuera de lo autorizado, Claude tiene que pedirte permiso, sin la opción «Permitir siempre». **Es una pregunta, no una prohibición**: si aceptás, accede. Una excepción es `~/.claude/plans`.
- **Búsqueda por nombre (Glob):** también se controlan las rutas absolutas y los `..` escritos en el patrón.
- **El programa del agente:** editarlo con las herramientas de archivos pide permiso cada vez, aunque esté dentro de un directorio autorizado. Por eso conviene [instalar el paquete del servidor](INSTALACION.md#instalar-el-agente) y no una copia editable.
- **Bash y PowerShell:** no hay control de directorios. Un comando aprobado puede leer y escribir donde pueda tu usuario. El control real son los pedidos de permiso de Claude Code.
- **Herramientas MCP:** tampoco tienen control de directorios.
- **La carpeta del agente** está bloqueada para las herramientas de archivos. En Bash se rechazan los comandos que escriben esa ruta o que llaman a `prc-agent pair`, `roots`, `trust` y otros que cambian el agente. Es una barrera adicional: un comando puede ocultarlo, así que leé lo que aprobás.

Para un aislamiento real necesitás otro usuario, un contenedor o una máquina virtual.

### Tus reglas de Claude Code siguen valiendo

El agente siempre carga tu configuración personal, y la del proyecto solo si es confiable. **Lo que ya está permitido en `permissions.allow` se ejecuta sin preguntarte**, también desde el celular. Tus hooks también corren. Revisá `~/.claude/settings.json`, sobre todo reglas amplias como `Bash(*)`.

Con `prc-agent trust` aceptás además las reglas, hooks y servidores MCP de ese proyecto, **incluidos los que se agreguen después**, por ejemplo con un `git pull`. Revisá su `.claude/` y su `.mcp.json` antes.

### Cloudflare ve el tráfico en la opción A

El TLS termina en Cloudflare, que técnicamente puede ver el contenido y tu cookie de ingreso. En la opción B, el TLS termina en Caddy, en tu servidor.

### Otros

- Quien tenga acceso al servidor puede generar un enlace con `recover`. Protegé el SSH.
- Las imágenes `cloudflared:latest` y las de Nginx, Caddy y PostgreSQL no están fijadas por hash.
- Los backups quedan en el mismo servidor hasta que los copies.

## Recomendaciones

1. Usá passkey, y contraseña con códigos de recuperación como respaldo.
2. Compará siempre la huella al vincular.
3. Autorizá pocas carpetas y específicas, y marcá como confiables solo proyectos que hayas revisado.
4. Leé el comando completo antes de aprobarlo desde el celular.
5. Mantené el servidor actualizado, con SSH solo por clave.
6. Guardá `.env` separado de los backups.

## Evaluación: cifrado de extremo a extremo

**No está implementado.** Es viable, y así podría hacerse:

- Cada computadora y cada navegador tiene un par de claves X25519. Las sesiones se cifran con claves que solo ellos pueden obtener.
- La clave privada del navegador se guarda envuelta con un secreto que da la passkey, mediante la extensión PRF de WebAuthn.
- El servidor retransmite y guarda texto cifrado. Conserva los metadatos que necesita para ordenar, avisar y mostrar estados.
- Las claves públicas se verifican con la huella al vincular; si no, el servidor podría cambiarlas por las suyas.

**Qué costaría**

| Costo | Consecuencia |
|---|---|
| El servidor no ve el contenido | No puede armar vistas previas ni títulos: los tiene que producir el agente, cifrados. Tampoco puede validar mensajes o imágenes |
| La app web la sirve el mismo servidor | **Sigue siendo una raíz de confianza**: un servidor comprometido puede entregar código que robe las claves. Resolverlo exige distribuir la app por otro medio, por ejemplo una app nativa firmada |
| Sumar un navegador | Lo tiene que aprobar uno que ya tenga acceso, o una clave de recuperación |
| Perder todos los navegadores | `recover` devuelve el ingreso, no el historial cifrado |
| Compatibilidad | PRF no está en todos los navegadores y autenticadores: hace falta una alternativa |
| Órdenes al agente | Cifrar no alcanza: también hacen falta las [aprobaciones firmadas](#el-riesgo-principal-el-servidor), para que el servidor no pueda inventarlas |

**Recomendación: dejarlo para una etapa posterior.** Protegería sobre todo contra Cloudflare como observador, el robo de la base junto con `.env` y un servidor comprometido que solo mira. Para una sola persona con su propio servidor, eso hoy no compensa la complejidad ni el riesgo de perder el acceso. Si se avanza, conviene empezar por las aprobaciones firmadas, que atacan el riesgo más grave. Mientras tanto, si te preocupa Cloudflare, usá la opción B.

Conviene reconsiderarlo si el servidor pasa a manos de otra persona, si se suman usuarios o si hay una app nativa.
