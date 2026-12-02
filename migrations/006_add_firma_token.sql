-- Token no adivinable para los links públicos de firma digital (/firma/<id>?token=...).
-- Hoy el único "secreto" de esos links es el ID numérico autoincremental, lo que permite
-- enumerar IDs consecutivos y acceder a firmas/datos/endpoints de préstamos o asignaciones
-- ajenos. Este token se genera en el momento de crear el registro (secrets.token_urlsafe)
-- y los endpoints públicos correspondientes ahora lo exigen como query/form param.
--
-- Ejecutar en el SQL Editor de Supabase.
--
-- IMPORTANTE — filas existentes:
-- Las filas ya creadas quedan con firma_token = NULL. Los endpoints públicos tratan
-- un firma_token NULL como "acceso deshabilitado": los links ya compartidos/impresos
-- de préstamos y asignaciones creados antes de esta migración dejan de funcionar hasta
-- que alguien, ya logueado en la app, regenere el link (lo que crea o debería crear un
-- nuevo token). NO se backfillean tokens aquí a propósito: eso lo decide el equipo
-- después de revisar el cambio, no este script.

ALTER TABLE prestamos ADD COLUMN IF NOT EXISTS firma_token text;
ALTER TABLE prestamos_masivos ADD COLUMN IF NOT EXISTS firma_token text;
ALTER TABLE asignaciones_equipos ADD COLUMN IF NOT EXISTS firma_token text;

CREATE INDEX IF NOT EXISTS idx_prestamos_firma_token ON prestamos (firma_token);
CREATE INDEX IF NOT EXISTS idx_prestamos_masivos_firma_token ON prestamos_masivos (firma_token);
CREATE INDEX IF NOT EXISTS idx_asignaciones_equipos_firma_token ON asignaciones_equipos (firma_token);
