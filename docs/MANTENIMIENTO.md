# Mantenimiento

Los comandos `./manage.sh` y `docker compose` se ejecutan en el servidor, dentro de `deploy/`. Si usás Podman, reemplazá `docker` por `podman`.

| Comando | Qué hace |
|---|---|
| `./manage.sh up` | Levanta todo y aplica cambios de `.env` |
| `./manage.sh ps` | Muestra el estado |
| `./manage.sh logs [servicio]` | Sigue los registros |
| `./manage.sh backup` | Hace un backup ahora |
| `./manage.sh restore <archivo>` | Restaura un backup |
| `./manage.sh reencrypt` | Vuelve a cifrar todo con la primera clave |
| `./manage.sh update` | Hace un backup, reconstruye, actualiza las imágenes externas y levanta |
| `./manage.sh recover <usuario> [--reset]` | Genera un enlace para volver a entrar |

## Actualizar

### Servidor

1. Copiá la versión nueva con el mismo `rsync` de la [instalación](INSTALACION.md#copiar-el-proyecto). Excluye `.env` y los backups. Guardá aparte la versión anterior del código.
2. Ejecutá:

   ```bash
   ./manage.sh update
   ```

`update` hace un backup, etiqueta las imágenes actuales como `previous`, construye las nuevas, descarga las últimas de PostgreSQL 17 y de `cloudflared` o Caddy, y levanta todo con sus migraciones. No interrumpe las tareas: los agentes se reconectan solos.

Ejecutalo cada tanto aunque no haya cambios en el proyecto, para recibir correcciones de seguridad de esas imágenes.

No cambies la versión mayor de PostgreSQL (17) en `docker-compose.yml` sin migrar los datos: la base no arrancaría.

### Agente

Actualizá primero el servidor, que entrega el paquete. Hacelo cuando no haya tareas en curso, porque se interrumpen. La pantalla **Vincular otro equipo** muestra la dirección vigente; agregale `--force`:

```bash
pipx install --force https://rc.example.com/agent/prc_agent-0.1.1-py3-none-any.whl
prc-agent install-service     # también lo reinicia
prc-agent status
```

En Windows, ejecutá antes `prc-agent uninstall-service`: con el agente en marcha, sus archivos están en uso. Si usás `/private-rc`, repetí también `prc-agent install-command`, por si cambió.

Si publicás una versión nueva del agente, el número tiene que ser el mismo en `agent/pyproject.toml`, `agent/prc_agent/__init__.py` y `web/src/constants.ts`. Si no coinciden, el comando de la app apunta a un archivo que no existe.

Claude Code se actualiza por su cuenta. Lo validado está en [Viabilidad](VIABILIDAD.md): después de un cambio grande de versión, probá una sesión simple con un permiso.

## Volver a la versión anterior

Solo se conserva una versión anterior: cada `update` pisa la etiqueta `previous`.

**Si la actualización no cambió la base** (no hay archivos nuevos en `server/migrations/versions/`):

```bash
docker tag private-rc-server:previous private-rc-server
docker tag private-rc-web:previous private-rc-web
docker compose up -d
```

Esto no vuelve atrás las imágenes de PostgreSQL, `cloudflared` ni Caddy.

**Si agregó migraciones**, la versión anterior no reconoce la base nueva. Después de los dos `docker tag`, restaurá el backup que hizo `update` y volvé a levantar:

```bash
ls backups
./manage.sh restore prc-AAAAMMDDTHHMMSSZ.dump
./manage.sh up
```

Se pierde lo guardado en el servidor después de ese backup. Restaurá también el código anterior, para que el próximo `update` no vuelva a construir la versión con problemas.

## Backups

El servicio `backup` guarda una copia al arrancar y después una por día en `deploy/backups/`, con nombres como `prc-20260101T030000Z.dump` (hora UTC). Borra las que superan `BACKUP_KEEP_DAYS`. Si falla, reintenta a los 10 minutos.

Los backups quedan **en el mismo servidor**. Copiá periódicamente a otro lugar:

1. La carpeta `deploy/backups/`. Con Docker, los archivos son de `root` y necesitás `sudo` para leerlos.
2. `deploy/.env`, cada vez que cambie y **separado de los backups**. Contiene `PRC_DATA_KEYS`, que no está en el backup. Sin esa clave no se recuperan las conversaciones; con las dos cosas juntas, cualquiera puede leerlas.

### Restaurar

```bash
./manage.sh restore prc-20260101T030000Z.dump
```

1. Pide escribir `RESTAURAR` y guarda antes la base actual.
2. Detiene el servidor y restaura en una sola transacción: si falla ahí, no cambia nada.
3. Aplica las migraciones, **cierra todos los ingresos y anula los códigos de recuperación**.
4. Muestra las computadoras y passkeys que volvieron con el backup. **Escribí los números de las que ya habías quitado**, o Enter si no hay ninguna.
5. Inicia el servidor, también si algo falló.

Después de restaurar:

- Entrá de nuevo y, si usás contraseña, generá códigos en **Seguridad y accesos**.
- **Vuelven la contraseña y la app de autenticación que tenías en ese momento.** Si las habías cambiado porque alguien las conocía, ejecutá enseguida `./manage.sh recover <usuario> --reset`.
- Si el proceso se cortó antes de mostrar la lista, también pueden haber vuelto ingresos viejos: ejecutá `restore` de nuevo o `recover --reset`.
- Las computadoras vinculadas después del backup tienen que [vincularse otra vez](#volver-a-vincular).
- Lo ocurrido desde el backup puede faltar en la app. Las conversaciones siguen en cada computadora y se abren desde su historial.

### Mover a un servidor nuevo

1. Copiá el proyecto, tu `.env` a `deploy/.env` y el backup a `deploy/backups/`. No ejecutes `init`.
2. Ejecutá:

   ```bash
   docker compose build migrate web
   ./manage.sh up
   ./manage.sh restore prc-20260101T030000Z.dump
   ```

3. Con la opción B, apuntá el registro DNS a la IP nueva. Con la opción A no hace falta; apagá el servidor viejo para que no queden los dos en el mismo túnel.

Probá una restauración de vez en cuando. Un backup sin probar no es una garantía.

## Cambiar la clave de cifrado

`PRC_DATA_KEYS` admite varias claves separadas por comas. **La primera cifra; todas descifran.**

1. Generá una clave: `openssl rand -base64 32`.
2. Ponela **adelante** en `.env`, sin espacios y sin borrar la anterior:

   ```
   PRC_DATA_KEYS=clave_nueva,clave_anterior
   ```

3. Aplicá el cambio. **No saltees este paso**: el servidor tiene que conocer las dos claves antes de seguir.

   ```bash
   ./manage.sh up
   ```

4. Volvé a cifrar los datos existentes. Hace un backup, detiene el servidor mientras trabaja y lo inicia al terminar.

   ```bash
   ./manage.sh reencrypt
   ```

5. Cuando termine con `Re-encrypted … rows.`, quitá la clave anterior de `.env` y ejecutá `./manage.sh up`.
6. Comprobá que se vean las conversaciones y guardá la copia nueva de `.env`.

Si `reencrypt` se interrumpe, ejecutalo otra vez, con las dos claves todavía en `.env`.

**Guardá la clave anterior mientras conserves backups hechos con ella**, incluido el que hace `reencrypt` al empezar. Para restaurar uno, agregala otra vez al final de `PRC_DATA_KEYS` y ejecutá `./manage.sh up` antes.

## Perdiste el celular

Desde otro navegador donde puedas entrar, en **Ajustes → Seguridad y accesos**:

1. En **Ingresos abiertos**, cerrá el del celular. Se desconecta en el momento y deja de recibir avisos.
2. En **Passkeys**, quitá la que estaba en ese celular. Quitar la passkey no cierra los ingresos, por eso van los dos pasos.
3. Si la app de autenticación o los códigos estaban ahí, usá `recover --reset`.

Si la passkey estaba sincronizada con iCloud o Google, protegé también esa cuenta.

## Perdiste el acceso

Con acceso al servidor siempre podés volver a entrar:

```bash
./manage.sh recover admin           # agrega un acceso y conserva los actuales
./manage.sh recover admin --reset   # además borra los anteriores
```

`--reset` borra passkeys, contraseña, app de autenticación, códigos de recuperación e ingresos abiertos, que se desconectan en unos 20 segundos. Usalo si sospechás que alguien más puede entrar. No desvincula computadoras ni borra conversaciones.

El enlace dura 30 minutos y sirve una vez.

## Quitar una computadora

En la app, abrí la computadora y tocá **Desvincular equipo**. Al hacerlo:

- Se corta la conexión y el agente detiene sus sesiones. Si estaba sin conexión, las detiene cuando vuelva a conectarse.
- **Se borran del servidor sus sesiones.** Las conversaciones siguen en la computadora y en los backups anteriores.

Si todavía tenés la computadora, completá ahí:

```bash
prc-agent uninstall-service
pipx uninstall prc-agent
```

Opcionalmente borrá la carpeta de configuración (ver abajo) y `~/.claude/skills/private-rc`.

### Volver a vincular

```bash
prc-agent pair --force
prc-agent install-service     # reinicia el agente con la clave nueva
```

Conserva los directorios autorizados. Si la entrada anterior sigue en la app, desvinculala.

## Registros

| Qué | Dónde |
|---|---|
| Servidor | `./manage.sh logs server` |
| Accesos HTTP | `./manage.sh logs web` |
| Backups | `./manage.sh logs backup` |
| Túnel o certificado | `./manage.sh logs cloudflared` o `./manage.sh logs caddy` |
| Migraciones | `./manage.sh logs migrate` |
| Agente en Linux | `journalctl --user -u private-rc-agent -f` |
| Agente en macOS | `~/Library/Application Support/private-rc/agent.log` |
| Agente en Windows | `%LOCALAPPDATA%\private-rc\agent.log` |
| Ingresos y acciones | En la app: **Seguridad y accesos → Registro de actividad** (365 días) |

Docker guarda hasta 5 archivos de 10 MB por servicio. Si un error de la app muestra una referencia, buscala en el registro de `server`.

### Configuración del agente

| Sistema | Carpeta |
|---|---|
| Linux | `~/.config/private-rc/` |
| macOS | `~/Library/Application Support/private-rc/` |
| Windows | `%LOCALAPPDATA%\private-rc\` |

`device.key` es la clave de la computadora: no la copies ni la compartas. En `config.json` podés cambiar:

- `idle_minutes` (30): minutos sin uso antes de cerrar el proceso de Claude Code. La conversación se conserva y se retoma con el próximo mensaje.
- `claude_ai_connectors` (`false`): si las sesiones remotas pueden usar los conectores de tu cuenta de claude.ai. Dejalo así si compartís la cuenta: quien la comparte podría agregar uno.
- `disabled_plugins`: plugins que el agente apaga en sus sesiones. Trae el de Telegram, [por este motivo](VIABILIDAD.md#el-plugin-de-telegram).

Los directorios autorizados y los proyectos confiables están en el mismo archivo, pero cambialos con `prc-agent roots` y `prc-agent trust`: se aplican sin reiniciar.

Reiniciá el agente para aplicar los demás. En Linux: `systemctl --user restart private-rc-agent`.

## Comprobar que todo funciona

```bash
./manage.sh ps                                  # db, server, web y backup en "healthy"
curl https://rc.example.com/api/health        # {"status":"ok"}: servidor y base
prc-agent status                                # en cada computadora
```

`backup` figura como no saludable si no hay una copia de las últimas 25 horas. Nadie te avisa si se cae el servidor: si te importa, apuntá un monitor externo a `/api/health`.

## Cambiar el dominio

1. Creá el registro DNS o el nombre de host del túnel para el dominio nuevo.
2. Cambiá `PRC_DOMAIN` en `.env` y ejecutá `./manage.sh up`.
3. Las passkeys del dominio anterior dejan de servir. Generá un acceso con `./manage.sh recover <usuario>`.
4. En cada computadora: `prc-agent pair --force --server https://dominio-nuevo` y `prc-agent install-service`. Después desvinculá las entradas viejas.
5. Activá otra vez las notificaciones en cada dispositivo.

## Problemas comunes

| Síntoma | Causa probable | Qué hacer |
|---|---|---|
| La app no abre (opción A) | Token, túnel o nombre de host mal configurados | `./manage.sh logs cloudflared`. El servicio tiene que ser `http://web:8080` |
| La app no abre (opción B) | DNS, puertos 80/443 o certificado | `./manage.sh logs caddy`. El registro `rc` tiene que apuntar al servidor |
| La conexión se cierra sin respuesta | El nombre no es `rc.example.com` | Usá ese dominio, o [cambialo](#cambiar-el-dominio) |
| `migrate` falla y `server` no arranca | Base más nueva que el código | [Volver a la versión anterior](#volver-a-la-versión-anterior) |
| «Origen no permitido» | Entraste por otra dirección | Entrá por `https://rc.example.com` |
| «El enlace no es válido o venció» | Pasaron 30 minutos o ya se usó | `./manage.sh recover <usuario>` |
| «Demasiados intentos» | Límite de intentos | Esperá el tiempo que indica |
| El código de la app no sirve | Hora desfasada o código ya usado | Activá la hora automática y esperá el código siguiente |
| La computadora figura sin conexión | Suspendida, sin red o agente detenido | `prc-agent status` y el registro. En Linux, `loginctl enable-linger` |
| «No se encontró Claude Code» | `claude` no está en el `PATH` del servicio | Ejecutá `install-service` desde una terminal donde `claude` funcione |
| «Ya está vinculada» o «Esta clave ya está vinculada» | Quedó una vinculación anterior o incompleta | `prc-agent pair --force` |
| «El agente ya está funcionando» | Hay otro proceso, normalmente el servicio | Usá ese, o detenelo antes de `prc-agent run` |
| El registro dice `another agent connected with this device key` | La misma clave está en dos lugares | Dejá una sola copia y vinculá la otra con `--force` |
| «Ese directorio no está autorizado» | Falta autorizarlo | `prc-agent roots add <ruta>` |
| «Sigue abierta en una terminal» | Otro proceso tiene esa conversación | Cerrala ahí o continuá en una copia |
| `/private-rc` dice que el agente no respondió | Agente detenido | `prc-agent status` |
| No llegan notificaciones | Permiso o suscripción | En Ajustes, desactivá, activá y enviá una prueba. En iPhone, abrí la app desde el ícono |
| «Este proyecto no está marcado como confiable» | No se cargan su `CLAUDE.md`, permisos, hooks ni MCP | Si confiás en él, `prc-agent trust <ruta>` |
| Claude ignora el `CLAUDE.md` de un proyecto confiable | La sesión ya estaba abierta, o el proyecto está dentro de `/tmp` | Terminá y reanudá la sesión, o mové el proyecto |
| Faltan los conectores de claude.ai | Están apagados en las sesiones remotas | Ver `claude_ai_connectors` en [Configuración del agente](#configuración-del-agente) |
| `pipx install` responde 404 | Cambió la versión del agente | Copiá el comando de **Vincular otro equipo** |
| Un contenedor se reinicia solo | Puede haber llegado a su límite de memoria | `docker compose ps -a` y sus registros. Los límites (`mem_limit`) están en `docker-compose.yml` |
| Tarea «interrumpida» tras un reinicio | El agente se reinició en el medio | Mandá un mensaje: la conversación continúa |
| «Demasiado grande para revisarlo» | El pedido supera unos 900 KB y se rechaza | Pedile a Claude que lo divida |

## Limitaciones conocidas

- **macOS:** `agent.log` no rota. Vacialo si crece.
- **Windows:** si la ruta de Python tiene espacios o acentos, `/private-rc` puede necesitar Git para Windows. `install-command` te avisa.
- **Windows y macOS:** no se probaron. Tampoco otros puntos que están en [Viabilidad](VIABILIDAD.md#qué-se-probó).
