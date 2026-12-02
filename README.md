# Reservas del consultorio (Mariano Amengual)

Cualquier paciente reserva desde su celular, sin crear cuenta. La cita llega a la agenda del dentista en unos segundos, con nombre, teléfono, motivo, día y hora.

- `/` → página pública para reservar (pacientes)
- `/agenda` → agenda del dentista (protegida con contraseña)

## Cómo funciona
- Muestra siempre **7 días de trabajo desde hoy, sin domingos**. Cada día que pasa se suma uno nuevo.
- Una hora reservada **desaparece** para los demás. La base de datos impide por sí sola que dos personas tomen la misma hora.
- El paciente puede cancelar su cita desde el mismo celular. El dentista puede confirmar, cancelar, bloquear y liberar horas, y abrir el WhatsApp del paciente con un toque.
- Cada persona puede tener como máximo 2 citas futuras (por teléfono) y hay un límite de intentos por IP.
- No hay ninguna cita de ejemplo: la agenda empieza vacía.

## Probarlo en tu computadora
Necesitas Node.js 22.13 o superior (no hay que instalar nada más).

    ADMIN_PASSWORD="una-clave-larga" node server.js

Abre http://localhost:3000 (pacientes) y http://localhost:3000/agenda (dentista).

## Ponerlo en internet
Hace falta un hosting que guarde el archivo de la base de datos (disco o volumen persistente). Sirven Render, Railway o Fly.io. Incluye `Dockerfile`.

1. Sube esta carpeta a un repositorio de GitHub.
2. Crea un servicio web nuevo en el hosting, apuntando al repositorio.
3. Variables de entorno:
   - `ADMIN_PASSWORD`: la clave del dentista (mínimo 8 caracteres). **Obligatoria.**
   - `DB_PATH`: ruta del archivo en el disco persistente, por ejemplo `/data/citas.db`.
   - `TIMEZONE`: por defecto `America/Argentina/Buenos_Aires`. Cámbiala si el consultorio está en otra zona.
   - `HORAS`: horas de atención, por defecto `09:00,10:00,11:00,12:00,15:00,16:00,17:00,18:00`.
4. Monta un disco persistente en la carpeta de `DB_PATH`. Sin disco, las citas se pierden cada vez que el servicio se reinicia.
5. Comparte con los pacientes la dirección pública. Usa HTTPS (los hostings lo dan por defecto) para que la contraseña viaje cifrada.

Los hostings con disco persistente suelen costar unos pocos dólares al mes; revisa los precios actuales.

## Copias de seguridad
Todo está en un solo archivo (`citas.db`). Haz una copia periódica, o activa las copias del disco en tu hosting.

## Lo siguiente que se puede añadir
- Recordatorio automático por WhatsApp un día antes (requiere la API de WhatsApp Business o un proveedor como Twilio).
- Mensaje automático después de la visita pidiendo la reseña en Google.
- Cambiar horarios por día (por ejemplo, sábados solo por la mañana).
