-- migrations/allow_null_password_usuarios.sql
-- Un responsable (persona a la que solo se le asignan equipos, nunca entra al
-- aplicativo) ahora se puede crear sin contraseña. `area_acceso` ya era
-- NOT NULL con default 'admin' y sigue siéndolo: para estos responsables se
-- guarda explícitamente 'sin_acceso' (ver AREA_SIN_ACCESO en app.py), así que
-- no requiere cambio de esquema. `password` sí necesita permitir NULL.

ALTER TABLE usuarios
    ALTER COLUMN password DROP NOT NULL;
