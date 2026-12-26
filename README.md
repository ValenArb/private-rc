# Private RC

Control remoto propio para Claude Code. Desde el celular o cualquier navegador podés abrir sesiones en tus computadoras, seguirlas en vivo, mandar mensajes e imágenes, aprobar o rechazar permisos, responder preguntas y revisar planes.

Es para una sola persona: el servidor admite un único usuario.

> Proyecto independiente, sin relación con Anthropic ni su respaldo. Claude y Claude Code son marcas de Anthropic. Cada persona instala su propio servidor y usa su propio Claude Code; leé las [condiciones de uso de Claude](docs/VIABILIDAD.md#condiciones-de-uso-de-claude) antes de empezar.

## Cómo funciona

```
 Celular / navegador
        │  HTTPS y WebSocket
        ▼
 Cloudflare Tunnel (opción A)  o  Caddy con Let's Encrypt (opción B)
        │
        ▼
 ┌─ Servidor (Docker Compose) ───────────────┐
 │  web (Nginx + app) ─► server (FastAPI)    │
 │                          │                │
 │              backup ─► db (PostgreSQL)    │
 └──────────────────────────▲────────────────┘
                            │  WebSocket saliente, firmado
                            │  con la clave de la computadora
 ┌─ Tu computadora ─────────┴────────────────┐
 │  prc-agent ─► Agent SDK ─► Claude Code    │
 └───────────────────────────────────────────┘
```

- **Claude Code corre en tu computadora**, con el inicio de sesión que ya tenés ahí. El servidor no recibe esas credenciales.
- **El agente solo hace conexiones salientes.** No hay que abrir puertos en la computadora.
- **Los directorios se autorizan en la propia computadora**, nunca desde la app.
- **Un proyecto no carga sus propios hooks, permisos, servidores MCP ni `CLAUDE.md`** hasta que lo marques como confiable en la computadora.
- **`/private-rc`** muestra en la app una sesión que abriste en la terminal. Es de solo lectura hasta que cierres la terminal y tomes el control, o sigas en una copia.

## Inicio rápido

En el servidor, dentro de la carpeta del proyecto:

```bash
cd deploy
./manage.sh init          # construye las imágenes y genera las claves en deploy/.env
nano .env                 # completá CLOUDFLARE_TUNNEL_TOKEN
./manage.sh up
./manage.sh owner admin   # muestra tu enlace de alta: dura 30 minutos y sirve una vez
```

En cada computadora, con Claude Code instalado y la sesión iniciada:

```bash
pipx install https://rc.example.com/agent/prc_agent-0.1.1-py3-none-any.whl
prc-agent pair --root ~/proyectos
prc-agent install-service
prc-agent install-command
prc-agent trust ~/proyectos/mi-app   # solo proyectos en los que confíes
```

El paquete del agente lo entrega tu propio servidor. Antes de usarlo, seguí la [guía de instalación](docs/INSTALACION.md): ahí están el túnel, el DNS y el celular.

## Documentación

| Documento | Para qué |
|---|---|
| [Instalación](docs/INSTALACION.md) | Servidor, primer acceso, computadoras y celular |
| [Mantenimiento](docs/MANTENIMIENTO.md) | Actualizar, volver atrás, backups, claves, accesos y problemas comunes |
| [Seguridad](docs/SEGURIDAD.md) | Qué protege, qué no, y evaluación del cifrado de extremo a extremo |
| [Viabilidad](docs/VIABILIDAD.md) | Qué se validó de Claude Code y por qué se eligió este diseño |
| [Protocolo](docs/PROTOCOL.md) | Contrato entre servidor, agente y app (en inglés) |

## Carpetas

| Carpeta | Contenido |
|---|---|
| `server/` | API y WebSockets, en Python |
| `agent/` | `prc-agent`, el programa de cada computadora |
| `web/` | La app, en React |
| `deploy/` | Docker Compose, Nginx, Caddy, backups y `manage.sh` |
| `tests/` | Pruebas de punta a punta y de navegador |

## Pruebas

Preparación, una sola vez. Este entorno del agente es solo para desarrollo: para usarlo de verdad, instalá el paquete del servidor. El servidor necesita Python 3.12 o posterior; el agente, 3.10 o posterior.

```bash
python3 -m venv server/.venv && server/.venv/bin/pip install -r server/requirements.lock pytest pytest-asyncio httpx
python3 -m venv agent/.venv && agent/.venv/bin/pip install -e './agent[dev]'
(cd web && npm ci)
```

Las pruebas del servidor y la de punta a punta usan un PostgreSQL descartable en el puerto 55432:

```bash
docker run -d --rm --name prc-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:17-alpine
```

Cada grupo se corre desde la raíz del proyecto:

```bash
(cd server && .venv/bin/python -m pytest)
(cd agent && .venv/bin/python -m pytest)
(cd web && npm test && npm run typecheck)
```

La prueba de punta a punta levanta un servidor y un agente reales, y usa tu Claude Code. **Consume uso de tu plan**, con unos pocos turnos cortos.

```bash
server/.venv/bin/python tests/e2e.py              # todos los escenarios
server/.venv/bin/python tests/e2e.py perm guard   # solo algunos
```

Escenarios: `perm`, `quest`, `stop`, `guard`, `hostile`, `term` y `restart`. Para usar otra base o puerto están `PRC_TEST_PG` y `PRC_TEST_PORT`.

La prueba de navegador recorre la app con las imágenes de despliegue. Necesita Podman o Docker, Node, un navegador de la familia Chromium y las imágenes `private-rc-server` y `private-rc-web` ya construidas. **También consume uso de tu plan**, con dos turnos cortos.

```bash
BROWSER=/usr/bin/chromium tests/ui/run.sh
```

Qué se probó y qué no está en [Viabilidad](docs/VIABILIDAD.md#qué-se-probó).

## Licencia

Código disponible bajo la [PolyForm Noncommercial License 1.0.0](LICENSE.md): gratis para uso no comercial. Para uso comercial hace falta autorización, publicar el código y una licencia paga: ver [COMERCIAL.md](COMERCIAL.md). Por esa restricción no es «open source» según la definición de la OSI.
