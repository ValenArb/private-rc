# Viabilidad

Qué se comprobó antes de elegir el diseño, con **Claude Code 2.1.358** y **claude-agent-sdk 0.2.205**. La documentación citada se consultó el 26/12/2026 y puede cambiar.

## Resultado

Se puede controlar Claude Code a distancia con mecanismos documentados, siempre que **el agente inicie o retome la sesión**. No hay una forma estable y documentada de manejar desde afuera una terminal interactiva ya abierta.

| Mecanismo | Resultado | Decisión |
|---|---|---|
| Agent SDK con el Claude Code instalado (`cli_path`) | Usa el programa local con su propio inicio de sesión. Comprobado al ejecutarlo | **Base del agente** |
| Texto en vivo, retomar, copiar, imágenes | Funcionaron en ejecuciones reales | Se usan |
| Permisos, `AskUserQuestion`, aprobar planes | Llegan al agente y se responden desde la app | Se usan |
| Interrumpir y cambiar de modelo | Funcionaron en ejecuciones reales | Se usan |
| Hook `PreToolUse` | Se ejecuta antes de cada herramienta | Se usa para el control de directorios |
| `claude agents --json` | Lista las sesiones activas y su estado | Se usa solo para detectarlas |
| `claude attach`, `claude logs`, `--bg` | `attach` es interactivo y `logs` es de solo lectura. No hay una forma documentada de responder permisos desde un programa | No se usan |
| Channels | [Vista previa de investigación](https://code.claude.com/docs/en/channels.md). Los canales propios exigen `--dangerously-load-development-channels` | No se usa |
| Dos procesos en la misma conversación | [Los dos escriben en la misma transcripción](https://code.claude.com/docs/en/sessions.md) y después pueden faltar mensajes | Se impide: primero hay que cerrar la terminal |
| Terminal simulada (PTY) | Obliga a interpretar la pantalla, se rompe con cualquier cambio y equivale a exponer una terminal | Descartada. Solo la usa una prueba |

Sobre las sesiones en segundo plano: la [documentación actual](https://code.claude.com/docs/en/sessions.md#resume-a-running-background-session) sí describe cómo mandarles un mensaje con `claude --resume <sesión> "mensaje"` desde una terminal, pero lo rechaza con la entrada o salida redirigida, que es como lo usaría un programa. Tampoco cubre la respuesta de permisos.

## Por qué `/private-rc` es un espejo

Como una terminal abierta no se puede manejar desde afuera de forma confiable, `/private-rc` hace lo que sí es seguro:

1. **Espejo en vivo, de solo lectura.** El agente lee la conversación con el SDK cada 2 segundos.
2. **Tomar el control** cuando la terminal se cierra. Antes comprueba con `claude agents --json` que nadie más la tenga abierta.
3. **Continuar en una copia** en cualquier momento, sin tocar la original.

## El plugin de Telegram

Apareció un efecto secundario: cada sesión nueva carga los plugins del usuario. El de Telegram admite una sola conexión, así que la sesión nueva **se la quita a la que la tenía**.

Por eso el agente lo desactiva en sus propias sesiones, sin tocar tu configuración. Está en `disabled_plugins`, dentro de `config.json`. Si usás otro plugin con una conexión única, agregalo ahí.

## Otros hallazgos

- **Las sesiones del SDK no muestran la pregunta de confianza.** Comprobado en vivo: los hooks y servidores MCP de un repositorio clonado se ejecutaron sin preguntar. Por eso existe `prc-agent trust`: sin esa marca, solo se carga la configuración del usuario.
- **Los conectores de claude.ai pertenecen a la cuenta.** Quien la comparte podría agregar uno, así que están apagados en las sesiones remotas (`claude_ai_connectors`).
- **El SDK usa por defecto un *system prompt* vacío.** El agente pide el de Claude Code (`claude_code`), para que las sesiones se comporten como en la terminal.
- **Claude Code no carga el `CLAUDE.md` de carpetas dentro de `/tmp`.** Es lo que se observó; tenelo en cuenta al hacer pruebas.

## Qué se probó

**Pruebas automáticas:** agente, servidor y app, sin usar Claude.

**De punta a punta** (`tests/e2e.py`), con un servidor, un agente y un Claude Code reales. Pasaron los siete escenarios:

| Escenario | Comprueba |
|---|---|
| `perm` | Texto en vivo, aprobar, rechazar y «Permitir siempre» sin escribir en disco |
| `quest` | Imagen, pregunta, cambio de modelo y aprobación de un plan |
| `stop` | Interrumpir, mensajes en cola, copia e historial |
| `guard` | Archivos fuera de lo autorizado y carpeta del agente |
| `hostile` | Un proyecto no confiable no ejecuta sus hooks ni MCP, ni carga su `CLAUDE.md`; al confiar, sí |
| `term` | `/private-rc` en una terminal real, espejo y toma de control |
| `restart` | Caída del agente, continuación y desvinculación |

**Navegador** (`tests/ui/run.sh`): un navegador real contra las imágenes de despliegue. Pasó.

**Despliegue:** la configuración de Compose con Podman y Caddy, usando su certificado interno, incluidos backup, restauración y nuevo cifrado. También funciona en un servidor real con Docker y Cloudflare Tunnel.

**No se probó:**

- Un certificado real de Let's Encrypt.
- Windows y macOS.
- Un celular físico ni la entrega real de notificaciones.
- La instalación del agente como servicio en segundo plano en Windows y macOS. En Linux (systemd) funciona.

Como el SDK y Claude Code cambian seguido, conviene repetir las pruebas después de actualizar. Las dos con Claude real consumen uso de tu plan.

## Condiciones de uso de Claude

**Esto es una lectura de la documentación pública, no asesoramiento legal.**

Lo que dicen [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance.md) y la [descripción del Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview.md):

- Un tercero no puede ofrecer el ingreso con Claude.ai ni los límites de un plan en sus productos, ni usar credenciales de planes en nombre de sus usuarios.
- Los límites publicados de los planes suponen un uso normal e individual de Claude Code y del Agent SDK.
- Quienes desarrollan productos o servicios, también con el Agent SDK, deben usar claves de API.

Cómo queda este proyecto:

- Lo usás vos, con tu servidor y tu Claude Code sin modificar. El ingreso a Claude se hace con el flujo de Anthropic, y Private RC no pide, guarda ni transmite esas credenciales.
- **La documentación no se pronuncia de forma explícita sobre una herramienta personal y autoalojada como esta.** Es una zona sin definir.

Por eso:

1. **Cada instalación tiene que ser personal.** Instalalo para vos, en tu servidor y con tus credenciales. No la abras a otras personas ni la ofrezcas como servicio.
2. **La alternativa claramente contemplada es una clave de API de Claude Console**, que se cobra por uso. Se configura en Claude Code, no acá.
3. Ante la duda, consultá con Anthropic.

Si compartís la cuenta de Claude, también se comparten los límites: lo que hagas desde acá consume del mismo cupo. Compartir esa cuenta **no da acceso a Private RC**, que tiene su propio ingreso, ni a tus computadoras.
