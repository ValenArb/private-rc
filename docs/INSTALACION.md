# Instalación

Orden: servidor, tu acceso, computadoras y celular.

## 1. Servidor

Necesitás un servidor Linux con Docker y el plugin Compose. `manage.sh` también acepta `podman compose` si no encuentra Docker.

Los comandos `./manage.sh` y `docker compose` de estas guías se ejecutan dentro de `deploy/`.

### Copiar el proyecto

Desde la carpeta que contiene `private-rc` en tu computadora:

```bash
rsync -a --exclude .git --exclude .venv --exclude node_modules --exclude dist \
  --exclude deploy/.env --exclude deploy/backups \
  private-rc/ usuario@servidor:private-rc/
```

### Generar la configuración

```bash
cd private-rc/deploy
./manage.sh init
```

`init` construye las imágenes, crea `deploy/.env` con claves nuevas y crea `deploy/backups/`. Si `.env` ya existe, no lo toca.

> **Guardá ahora una copia de `.env` fuera del servidor**, por ejemplo en tu gestor de contraseñas. Sin `PRC_DATA_KEYS`, las conversaciones de los backups no se pueden leer.

| Variable | Uso |
|---|---|
| `PRC_DOMAIN` | Dominio de la app, `rc.example.com`. Decidilo antes de crear tu acceso: las passkeys valen para un solo dominio |
| `COMPOSE_PROFILES` | `cloudflare` (opción A) o `letsencrypt` (opción B) |
| `CLOUDFLARE_TUNNEL_TOKEN` | Token del túnel, solo para la opción A |
| `PRC_VAPID_SUBJECT` | Contacto para los servicios de notificaciones, por ejemplo `mailto:vos@ejemplo.com`. Vacío, se usa la dirección de la app |
| `PRC_EVENT_RETENTION_DAYS` | Días que se guardan las sesiones terminadas, desde su última actividad (90) |
| `BACKUP_KEEP_DAYS` | Días que se guardan los backups (14) |
| `POSTGRES_PASSWORD`, `PRC_DATA_KEYS`, `PRC_VAPID_*_KEY` | Las genera `init`. No las cambies a mano; para `PRC_DATA_KEYS` hay un [procedimiento](MANTENIMIENTO.md#cambiar-la-clave-de-cifrado) |

Reemplazá `rc.example.com` por tu dominio en toda esta guía. El registro DNS se crea en el paso siguiente, distinto según la opción. Elegí una.

### Opción A: Cloudflare Tunnel (recomendada)

No abre ningún puerto. A cambio, Cloudflare descifra el tráfico: mirá [Seguridad](SEGURIDAD.md#límites).

1. En el panel de Cloudflare, abrí la sección de túneles (Zero Trust) y creá uno de tipo `cloudflared`.
2. Copiá solo el token, no el comando completo. No instales `cloudflared` en el servidor: ya viene en Compose.
3. Agregá un nombre de host público (*public hostname*):
   - Subdominio `rc`, dominio `example.com`, sin ruta.
   - Servicio: `http://web:8080`.
   - No cambies el encabezado *Host*: Nginx rechaza cualquier otro nombre.
4. Al guardarlo, Cloudflare crea el registro DNS `rc`. Comprobá que aparezca en la zona.
5. En `.env`, dejá `COMPOSE_PROFILES=cloudflare` y completá `CLOUDFLARE_TUNNEL_TOKEN`.

No le pongas Cloudflare Access adelante: el agente no sabe pasar ese inicio de sesión y no podría conectarse.

### Opción B: Let's Encrypt con Caddy

1. En Cloudflare, creá un registro `A` con nombre `rc` y la IP pública del servidor. Usá **Solo DNS** (nube gris): con el proxy activado, el servidor vería las IP de Cloudflare en lugar de la tuya. Agregá un `AAAA` solo si el servidor tiene IPv6.
2. Abrí los puertos 80/tcp y 443/tcp hacia el servidor. El 443/udp es opcional (HTTP/3).
3. En `.env`, poné `COMPOSE_PROFILES=letsencrypt`.

Caddy obtiene y renueva el certificado solo.

### Levantar

```bash
./manage.sh up
./manage.sh ps
curl https://rc.example.com/api/health
```

`up` crea la base y aplica las migraciones. `migrate` termina enseguida: es normal. El último comando tiene que responder `{"status":"ok"}`.

## 2. Tu acceso

```bash
./manage.sh owner admin
```

El usuario puede tener de 2 a 64 letras sin acento, números, puntos, guiones o guiones bajos. Solo puede existir uno.

Abrí el enlace que muestra. Dura 30 minutos y sirve una vez. Si vence, generá otro con `./manage.sh recover admin`.

Podés elegir una forma de entrar, o las dos:

- **Passkey** (recomendada): huella, cara o PIN del dispositivo.
- **Contraseña y código**: 12 caracteres como mínimo, más una app de autenticación.

Lo más seguro contra quedarte afuera es configurar las dos. Los 10 códigos de recuperación **se generan solo si configurás contraseña**, reemplazan al código de la app y sirven una vez cada uno. Guardalos.

El ingreso vence a los 14 días sin uso y, como máximo, a los 30 días.

## 3. Computadoras

Repetí estos pasos en cada una. Necesitás:

- Claude Code instalado, con la sesión iniciada y disponible como `claude` en la terminal.
- Python 3.10 o posterior y [pipx](https://pipx.pypa.io).
- El servidor funcionando: de ahí se descarga el agente.

> El agente se probó en Linux. El código contempla macOS y Windows, pero **no se probó ahí**. Tampoco se probó la instalación del servicio en segundo plano en ningún sistema. Leé las [limitaciones conocidas](MANTENIMIENTO.md#limitaciones-conocidas).

### Instalar el agente

**Linux:** instalá pipx con el gestor de tu distribución, por ejemplo `sudo dnf install pipx` o `sudo apt install pipx`.

**macOS:** `brew install pipx`.

**Windows (PowerShell):** `py -m pip install --user pipx`.

Después, en Linux y macOS:

```bash
pipx ensurepath
```

En Windows:

```powershell
py -m pipx ensurepath
```

Abrí una terminal nueva:

```bash
pipx install https://rc.example.com/agent/prc_agent-0.1.1-py3-none-any.whl
prc-agent --version
```

El número de versión cambia con las actualizaciones. La pantalla **Ajustes → Vincular otro equipo** muestra el comando vigente.

No uses una instalación editable (`pip install -e` o `pipx install --editable`) en una computadora que manejes a distancia: el agente correría desde la carpeta del proyecto, y una sesión que trabaje ahí podría modificar su código en uso.

### Vincular

```bash
prc-agent pair --root ~/proyectos
```

1. Muestra un código como `ABCD-2345`, un QR, una dirección y una huella. Duran 10 minutos.
2. Escaneá el QR con el celular, o entrá en **Ajustes → Vincular otro equipo** y escribí el código.
3. **Compará la huella completa** con la de la terminal. Aprobá solo si es igual.

| Opción | Uso |
|---|---|
| `--root <ruta>` | Autoriza un directorio. Se puede repetir |
| `--name <nombre>` | Nombre en la app. Si falta, usa el de la computadora |
| `--server <url>` | Dirección de tu servidor. Obligatorio la primera vez; después usa la guardada |
| `--force` | Vuelve a vincular con una clave nueva |

### Autorizar directorios

```bash
prc-agent roots                      # listar
prc-agent roots add ~/trabajo
prc-agent roots remove ~/trabajo
```

La app ofrece cada directorio autorizado y sus subcarpetas directas, sin las ocultas. Los cambios se aplican en unos segundos, sin reiniciar.

Autorizá carpetas de proyectos, no todo tu perfil. El agente rechaza la carpeta personal, las que la contienen y la raíz del disco.

### Marcar proyectos confiables

Autorizar un directorio permite abrir sesiones ahí. **No alcanza para cargar la configuración del proyecto**: su `CLAUDE.md`, su carpeta `.claude` (permisos, hooks) y su `.mcp.json` se ignoran, y la sesión muestra un aviso. Solo se usa tu configuración personal de Claude Code.

Es así porque las sesiones remotas no muestran la pregunta de confianza de la terminal: un repositorio clonado podría ejecutar sus hooks y servidores MCP sin que te enteres.

Si el proyecto es tuyo o revisaste su contenido:

```bash
prc-agent trust                            # listar
prc-agent trust ~/proyectos/mi-app         # confiar, incluidas sus subcarpetas
prc-agent trust ~/proyectos/mi-app --remove
```

Tiene que estar dentro de un directorio autorizado. Se aplica en unos segundos a las sesiones nuevas; en una que ya está abierta, tocá **Terminar sesión** y después **Reanudar**. No marques la carpeta que contiene todos tus proyectos si ahí clonás repositorios ajenos.

### Dejarlo en segundo plano

```bash
prc-agent install-service
prc-agent status
```

Corre con tu usuario, porque necesita tu inicio de sesión de Claude Code.

| Sistema | Qué instala | Cuándo funciona |
|---|---|---|
| Linux | Servicio de usuario de systemd `private-rc-agent` | Con tu sesión abierta. Para que arranque con el equipo y siga al salir: `loginctl enable-linger` |
| macOS | LaunchAgent `private-rc-agent` | Desde que iniciás sesión |
| Windows | Tarea programada `private-rc-agent` | Desde que iniciás sesión |

- La computadora tiene que estar encendida y sin suspender.
- En Linux y macOS, el servicio guarda el `PATH` de la terminal donde lo instalaste. Si después cambiás de versión de Node o de Python, ejecutá `install-service` de nuevo.
- En Linux, `sudo` no funciona dentro de las sesiones: el servicio usa `NoNewPrivileges`.

Para quitarlo: `prc-agent uninstall-service`. Para probar en primer plano: `prc-agent run`.

### Instalar `/private-rc`

```bash
prc-agent install-command
```

Crea `~/.claude/skills/private-rc/SKILL.md`, o lo mismo dentro de `CLAUDE_CONFIG_DIR` si lo usás. Si el comando no aparece, abrí una sesión nueva de Claude Code.

Para usarlo, escribí `/private-rc` en una sesión de terminal que esté en un directorio autorizado. Te da el enlace y la conversación aparece en la app:

- **Mientras la terminal está abierta**, es de solo lectura. Los permisos se responden en la terminal, aunque la app te avisa cuando está esperando.
- **Cuando la cerrás**, tocá **Tomar el control** y seguís desde la app.
- **En cualquier momento**, **Continuar en una copia** crea una conversación aparte y no toca la original.

## 4. Celular

1. Entrá en `https://rc.example.com` con tu passkey o contraseña.
2. Agregá la app a la pantalla de inicio:
   - **iPhone y iPad:** en Safari, **Compartir → Agregar a inicio**. Es obligatorio para tener notificaciones, y hace falta iOS 16.4 o posterior.
   - **Android:** en el menú de Chrome, instalá la app o agregala a la pantalla principal. Es opcional.
3. Abrila **desde el ícono**. En iPhone puede pedirte que entres otra vez.
4. En **Ajustes → Notificaciones**, tocá **Activar en este dispositivo** y después **Enviar prueba**.

Te avisa cuando:

- Claude necesita permiso, hace una pregunta o tiene un plan para revisar.
- Una tarea termina o falla.
- Una computadora con una tarea en curso lleva 90 segundos desconectada.
- Hay un cambio de seguridad: passkey nueva, computadora nueva o código de recuperación usado.

Los avisos incluyen los nombres del proyecto y de la computadora, pero no código, comandos ni mensajes.

## Comprobación final

1. `prc-agent status` dice `funcionando, conectado`.
2. La computadora figura en línea en la app.
3. Una sesión nueva con un pedido simple responde.
4. En un proyecto tuyo marcado como confiable, no aparece el aviso de confianza.
5. `./manage.sh backup` termina con `backup_ok`.
6. Tenés `.env` guardado fuera del servidor.
