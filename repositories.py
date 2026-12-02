"""
Capa de acceso a datos.
Cada función encapsula una o más queries a Supabase.
Las rutas Flask deben llamar estas funciones en lugar de supabase_request directamente.
"""

from urllib.parse import quote
from db import supabase_request, get_tipos_map, cache_invalidate


# ── Tipos de equipos ──────────────────────────────────────────────────────────

def get_all_tipos_equipos() -> list:
    result = supabase_request('GET', 'tipos_equipos', '?order=nombre.asc')
    return result if isinstance(result, list) else []


def create_tipo_equipo(nombre: str, descripcion: str = '', serial_prefix: str | None = None) -> dict:
    data: dict = {'nombre': nombre, 'descripcion': descripcion}
    if serial_prefix:
        data['serial_prefix'] = serial_prefix.upper()
    return supabase_request('POST', 'tipos_equipos', '', data)


def update_tipo_equipo(tipo_id: int, nombre: str, descripcion: str = '', serial_prefix: str | None = None) -> dict:
    data: dict = {'nombre': nombre, 'descripcion': descripcion, 'serial_prefix': serial_prefix.upper() if serial_prefix else None}
    return supabase_request('PATCH', 'tipos_equipos', f'?id=eq.{tipo_id}', data)


def delete_tipo_equipo(tipo_id: int):
    return supabase_request('DELETE', 'tipos_equipos', f'?id=eq.{tipo_id}')


def get_tipo_equipo(tipo_id: int) -> dict | None:
    result = supabase_request('GET', 'tipos_equipos', f'?id=eq.{tipo_id}')
    return result[0] if isinstance(result, list) and result else None


# ── Equipos ───────────────────────────────────────────────────────────────────

def get_all_equipos() -> list:
    result = supabase_request('GET', 'equipos', '?select=*,tipos_equipos!tipo_id(nombre)&order=nombre.asc')
    if isinstance(result, list):
        for eq in result:
            t = eq.pop('tipos_equipos', None) or {}
            eq['tipo_nombre'] = t.get('nombre') or eq.get('tipo', 'Sin tipo')
        return result
    # Fallback si la FK no está definida en Supabase
    result = supabase_request('GET', 'equipos', '?order=nombre.asc')
    if not isinstance(result, list):
        return []
    tipos_map = get_tipos_map()
    for eq in result:
        eq['tipo_nombre'] = tipos_map.get(eq.get('tipo_id'), eq.get('tipo', 'Sin tipo'))
    return result


def get_equipo(equipo_id: int) -> dict | None:
    result = supabase_request('GET', 'equipos', f'?id=eq.{equipo_id}')
    return result[0] if isinstance(result, list) and result else None


# Columnas que necesita el listado exportable — evita traer la fila completa.
EQUIPO_CAMPOS_LISTADO = ('id,nombre,marca,modelo,serial,estado,disponibilidad,valor,'
                         'usuario_id,num_factura,nombre_proveedor,nombre_empresa,fecha_ingreso')


def get_equipos_by_ids(equipo_ids: list) -> list:
    """Equipos por lote para exportación, con el nombre del tipo resuelto.

    Los IDs se piden en una sola query; se descartan los no numéricos para que
    no acaben interpolados en la URL de PostgREST.
    """
    ids = [int(i) for i in equipo_ids if str(i).lstrip('-').isdigit()]
    if not ids:
        return []
    query = (f'?id=in.({",".join(str(i) for i in ids)})'
             f'&select={EQUIPO_CAMPOS_LISTADO},tipos_equipos!tipo_id(nombre)')
    result = supabase_request('GET', 'equipos', query)
    if not isinstance(result, list):
        return []
    for eq in result:
        t = eq.pop('tipos_equipos', None) or {}
        eq['tipo_nombre'] = t.get('nombre') or 'Sin tipo'
    # Respetar el orden en que el cliente los envió (refleja el orden en pantalla)
    posicion = {eid: n for n, eid in enumerate(ids)}
    result.sort(key=lambda e: posicion.get(e.get('id'), len(ids)))
    return result


def create_equipo(data: dict) -> dict:
    return supabase_request('POST', 'equipos', '', data)


def create_equipos_bulk(rows: list) -> list:
    """Inserta varios equipos en una sola query (usado para lotes de reserva)."""
    result = supabase_request('POST', 'equipos', '', rows)
    return result if isinstance(result, list) else []


def get_seriales_by_prefix(prefix: str) -> list:
    """Seriales existentes que empiezan con un prefijo, para calcular el próximo disponible."""
    result = supabase_request('GET', 'equipos', f'?serial=ilike.{prefix}*&select=serial')
    return [r.get('serial', '') for r in result if r.get('serial')] if isinstance(result, list) else []


def update_equipo(equipo_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'equipos', f'?id=eq.{equipo_id}', data)


def delete_equipo(equipo_id: int):
    return supabase_request('DELETE', 'equipos', f'?id=eq.{equipo_id}')


# ── Usuarios ──────────────────────────────────────────────────────────────────

# Columnas de `usuarios` que pueden salir al cliente (nunca `password`).
USUARIO_CAMPOS_PUBLICOS = 'id,nombre,email,notification_email,departamento,telefono,estado,rol_id,area_acceso'


def get_all_usuarios() -> list:
    result = supabase_request('GET', 'usuarios', f'?select={USUARIO_CAMPOS_PUBLICOS}&order=nombre.asc')
    if isinstance(result, list):
        return result
    # Fallback: notification_email o rol_id pueden no existir en la tabla
    result = supabase_request('GET', 'usuarios', '?select=id,nombre,email,departamento,telefono,estado,rol_id&order=nombre.asc')
    if isinstance(result, list):
        for u in result:
            u.setdefault('notification_email', None)
        return result
    # Fallback final: sin rol_id
    result = supabase_request('GET', 'usuarios', '?select=id,nombre,email,departamento,telefono,estado&order=nombre.asc')
    if isinstance(result, list):
        for u in result:
            u.setdefault('rol_id', None)
            u.setdefault('notification_email', None)
        return result
    return []


def get_usuario(usuario_id: int) -> dict | None:
    """Fila completa, incluye `password`. Solo para uso interno (login, validaciones).
    Para devolver al cliente usar get_usuario_sin_password()."""
    result = supabase_request('GET', 'usuarios', f'?id=eq.{usuario_id}')
    return result[0] if isinstance(result, list) and result else None


def get_usuario_sin_password(usuario_id: int) -> dict | None:
    """Igual que get_usuario() pero sin el hash de contraseña — apto para respuestas HTTP."""
    usuario = get_usuario(usuario_id)
    if usuario:
        usuario.pop('password', None)
    return usuario


def get_usuarios_by_ids(usuario_ids: list) -> dict:
    """Mapa {id: usuario} para un conjunto de ids en una sola query (evita N+1)."""
    ids = {i for i in usuario_ids if i}
    if not ids:
        return {}
    ids_str = ','.join(str(i) for i in ids)
    result = supabase_request('GET', 'usuarios', f'?id=in.({ids_str})&select={USUARIO_CAMPOS_PUBLICOS}')
    if not isinstance(result, list):
        return {}
    return {u['id']: u for u in result if isinstance(u, dict) and u.get('id')}


# Tablas que referencian usuarios.id sin ON DELETE: bloquean el borrado en Postgres.
USUARIO_DEPENDENCIAS = (
    ('equipos', 'activo(s) asignado(s)'),
    ('prestamos', 'préstamo(s)'),
    ('prestamos_masivos', 'préstamo(s) masivo(s)'),
    ('asignaciones_equipos', 'asignación/asignaciones'),
    ('documentos_generados', 'documento(s) generado(s)'),
)


def count_usuario_dependencias(usuario_id: int) -> dict:
    """Cuenta las filas que referencian a un usuario, por tabla. Solo devuelve las que tienen >0.

    Las consultas van en paralelo. Una tabla inexistente cuenta como 0.
    """
    from concurrent.futures import ThreadPoolExecutor

    def _count(tabla: str) -> int:
        result = supabase_request('GET', tabla, f'?usuario_id=eq.{usuario_id}&select=id')
        return len(result) if isinstance(result, list) else 0

    tablas = [t for t, _ in USUARIO_DEPENDENCIAS]
    with ThreadPoolExecutor(max_workers=len(tablas)) as ex:
        counts = list(ex.map(_count, tablas))
    return {tabla: n for tabla, n in zip(tablas, counts) if n > 0}


def get_usuario_by_email(email: str) -> dict | None:
    result = supabase_request('GET', 'usuarios', f'?email=eq.{quote(email)}')
    return result[0] if isinstance(result, list) and result else None


def get_usuario_by_login(value: str) -> dict | None:
    """Busca usuario por email o nombre en una sola query."""
    from urllib.parse import quote
    q = quote(value)
    result = supabase_request('GET', 'usuarios', f'?or=(email.eq.{q},nombre.ilike.{q})')
    return result[0] if isinstance(result, list) and result else None


def create_usuario(data: dict) -> dict:
    return supabase_request('POST', 'usuarios', '', data)


def update_usuario(usuario_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'usuarios', f'?id=eq.{usuario_id}', data)


def delete_usuario(usuario_id: int):
    return supabase_request('DELETE', 'usuarios', f'?id=eq.{usuario_id}')


# ── Préstamos ─────────────────────────────────────────────────────────────────

def get_all_prestamos() -> list:
    campos = 'id,equipo_id,usuario_id,estado,fecha_prestamo,fecha_devolucion_esperada,notas,creado_en,firma_token'
    result = supabase_request('GET', 'prestamos', f'?select={campos}&order=creado_en.desc')
    if isinstance(result, list):
        return result
    # Fallback: firma_token puede no existir aun (migracion pendiente) — se omite
    # en vez de repetir la misma consulta rota.
    campos_sin_token = 'id,equipo_id,usuario_id,estado,fecha_prestamo,fecha_devolucion_esperada,notas,creado_en'
    result = supabase_request('GET', 'prestamos', f'?select={campos_sin_token}&order=creado_en.desc')
    if isinstance(result, list):
        return result
    # Fallback final: creado_en tampoco existe (esquema muy antiguo)
    campos_minimos = 'id,equipo_id,usuario_id,estado,fecha_prestamo,fecha_devolucion_esperada,notas'
    result = supabase_request('GET', 'prestamos', f'?select={campos_minimos}&order=fecha_prestamo.desc')
    return result if isinstance(result, list) else []


def get_prestamo_token_estado(prestamo_id: int) -> dict | None:
    """Solo token y estado — valida acceso público sin traer todo el registro."""
    result = supabase_request('GET', 'prestamos', f'?id=eq.{prestamo_id}&select=id,firma_token,estado')
    return result[0] if isinstance(result, list) and result else None


def get_prestamo_fotos(prestamo_id: int) -> dict:
    """Devuelve solo las URLs de fotos y fechas de un préstamo. Query mínima sin joins."""
    fields = 'firma_url,imagen1_url,imagen2_url,imagenes_extra_urls,firma_devolucion_url,imagen1_devolucion_url,imagen2_devolucion_url,imagenes_extra_devolucion_urls,fecha_firma,fecha_devolucion_real'
    result = supabase_request('GET', 'prestamos', f'?id=eq.{prestamo_id}&select={fields}')
    if isinstance(result, list) and result:
        return result[0]
    return {}


def get_prestamo(prestamo_id: int) -> dict | None:
    """Préstamo individual con datos de equipo y usuario enriquecidos."""
    from concurrent.futures import ThreadPoolExecutor
    prestamos = supabase_request('GET', 'prestamos', f'?id=eq.{prestamo_id}')
    if not isinstance(prestamos, list) or not prestamos:
        return None
    loan = prestamos[0]

    equipo_id = loan.get('equipo_id')
    usuario_id = loan.get('usuario_id')
    equipos_raw = None

    # Fetch equipo y usuario en paralelo en vez de serial
    if equipo_id and usuario_id:
        with ThreadPoolExecutor(max_workers=2) as ex:
            f_eq = ex.submit(supabase_request, 'GET', 'equipos', f'?id=eq.{equipo_id}')
            f_usr = ex.submit(supabase_request, 'GET', 'usuarios', f'?id=eq.{usuario_id}')
            equipos_raw = f_eq.result()
            usuarios_result = f_usr.result()
    else:
        equipos_raw = supabase_request('GET', 'equipos', f'?id=eq.{equipo_id}') if equipo_id else None
        usuarios_result = supabase_request('GET', 'usuarios', f'?id=eq.{usuario_id}') if usuario_id else None

    if equipo_id:
        if isinstance(equipos_raw, list) and equipos_raw:
            eq = equipos_raw[0]
            loan['equipo_nombre'] = eq.get('nombre', 'Equipo desconocido')
            loan['equipo_codigo'] = eq.get('serial', 'N/A')
            loan['equipo_tipo'] = eq.get('tipo', 'N/A')
            loan['equipo_serialno'] = eq.get('serialno', 'N/A')
        else:
            loan['equipo_nombre'] = 'Equipo desconocido'
            loan['equipo_codigo'] = 'N/A'
    else:
        loan['equipo_nombre'] = 'Sin equipo'
        loan['equipo_codigo'] = 'N/A'

    if usuario_id:
        if isinstance(usuarios_result, list) and usuarios_result:
            usr = usuarios_result[0]
            loan['usuario_nombre'] = usr.get('nombre', 'Usuario desconocido')
            loan['usuario_email'] = usr.get('email', '')
            loan['usuario_telefono'] = usr.get('telefono', '')
        else:
            loan['usuario_nombre'] = 'Usuario desconocido'
    else:
        loan['usuario_nombre'] = 'Sin responsable'

    # Combinar notas del préstamo con notas del equipo
    notas_parts = []
    if loan.get('notas'):
        notas_parts.append(f"📝 Observaciones del préstamo:\n{loan['notas']}")
    if equipo_id and isinstance(equipos_raw, list) and equipos_raw:
        desc_equipo = equipos_raw[0].get('descripcion') or equipos_raw[0].get('notas')
        if desc_equipo:
            notas_parts.append(f"💻 Notas del equipo:\n{desc_equipo}")
    loan['notas'] = '\n\n'.join(notas_parts) if notas_parts else 'Sin observaciones'

    return loan


def create_prestamo(data: dict) -> dict:
    return supabase_request('POST', 'prestamos', '', data)


def update_prestamo(prestamo_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'prestamos', f'?id=eq.{prestamo_id}', data)


def delete_prestamo(prestamo_id: int):
    return supabase_request('DELETE', 'prestamos', f'?id=eq.{prestamo_id}')


# ── Préstamos Masivos ──────────────────────────────────────────────────────────

def get_all_prestamos_masivos() -> list:
    campos = ('id,usuario_id,fecha_prestamo,fecha_devolucion_esperada,fecha_devolucion_real,estado,notas,'
              'creado_en,firma_url,fecha_firma,terminos_aceptados,imagen1_url,imagen2_url,imagenes_extra_urls,'
              'firma_devolucion_url,imagen1_devolucion_url,imagen2_devolucion_url,imagenes_extra_devolucion_urls,firma_token')
    masivos = supabase_request('GET', 'prestamos_masivos', f'?select={campos}&order=creado_en.desc')
    if not isinstance(masivos, list):
        # Fallback: firma_token puede no existir aun (migracion pendiente)
        campos_sin_token = campos.replace(',firma_token', '')
        masivos = supabase_request('GET', 'prestamos_masivos', f'?select={campos_sin_token}&order=creado_en.desc')
    if not isinstance(masivos, list):
        return []
    items = supabase_request('GET', 'prestamos_masivos_items', '?select=prestamo_masivo_id,equipo_id')
    if isinstance(items, list):
        from collections import defaultdict
        eq_by_masivo: dict = defaultdict(list)
        for item in items:
            eq_by_masivo[item.get('prestamo_masivo_id')].append(item.get('equipo_id'))
        for m in masivos:
            m['equipo_ids'] = eq_by_masivo.get(m['id'], [])
            m['num_equipos'] = len(m['equipo_ids'])
    else:
        for m in masivos:
            m['equipo_ids'] = []
            m['num_equipos'] = 0
    return masivos


def get_prestamo_masivo_by_id(prestamo_masivo_id: int) -> dict | None:
    result = supabase_request('GET', 'prestamos_masivos', f'?id=eq.{prestamo_masivo_id}&select=id,usuario_id,fecha_prestamo,fecha_devolucion_esperada,fecha_devolucion_real,estado,notas,creado_en,firma_url,fecha_firma,terminos_aceptados,imagen1_url,imagen2_url,imagenes_extra_urls,firma_devolucion_url,imagen1_devolucion_url,imagen2_devolucion_url,imagenes_extra_devolucion_urls,firma_token')
    return result[0] if isinstance(result, list) and result else None


def get_prestamo_masivo_token_estado(prestamo_masivo_id: int) -> dict | None:
    """Solo token y estado — valida acceso público sin traer todo el registro."""
    result = supabase_request('GET', 'prestamos_masivos', f'?id=eq.{prestamo_masivo_id}&select=id,firma_token,estado')
    return result[0] if isinstance(result, list) and result else None


def get_prestamo_masivo_items(prestamo_masivo_id: int) -> list:
    result = supabase_request('GET', 'prestamos_masivos_items', f'?prestamo_masivo_id=eq.{prestamo_masivo_id}&select=id,equipo_id')
    return result if isinstance(result, list) else []


def create_prestamo_masivo(data: dict) -> dict:
    result = supabase_request('POST', 'prestamos_masivos', '', data)
    if isinstance(result, list) and result:
        return result
    # Supabase devolvió 201 sin cuerpo — buscar el registro recién insertado
    fallback = supabase_request(
        'GET', 'prestamos_masivos',
        f'?usuario_id=eq.{data["usuario_id"]}&estado=eq.activo&order=id.desc&limit=1'
    )
    return fallback if isinstance(fallback, list) and fallback else result


def create_prestamo_masivo_item(data: dict) -> dict:
    return supabase_request('POST', 'prestamos_masivos_items', '', data)


def create_prestamo_masivo_items(items: list) -> dict:
    """Inserta todos los items en una sola query (PostgREST acepta un array)."""
    if not items:
        return {'ok': True}
    return supabase_request('POST', 'prestamos_masivos_items', '', items)


def delete_prestamo_masivo_item(prestamo_masivo_id: int, equipo_id: int):
    return supabase_request(
        'DELETE', 'prestamos_masivos_items',
        f'?prestamo_masivo_id=eq.{prestamo_masivo_id}&equipo_id=eq.{equipo_id}'
    )


def update_prestamo_masivo(prestamo_masivo_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'prestamos_masivos', f'?id=eq.{prestamo_masivo_id}', data)


def delete_prestamo_masivo(prestamo_masivo_id: int):
    supabase_request('DELETE', 'prestamos_masivos_items', f'?prestamo_masivo_id=eq.{prestamo_masivo_id}')
    return supabase_request('DELETE', 'prestamos_masivos', f'?id=eq.{prestamo_masivo_id}')


def get_active_masivo_equipo_ids() -> set:
    """Equipo IDs que están en préstamos masivos no devueltos."""
    active = supabase_request('GET', 'prestamos_masivos', '?estado=neq.devuelto&select=id')
    if not isinstance(active, list) or not active:
        return set()
    ids_str = ','.join(str(m['id']) for m in active)
    items = supabase_request('GET', 'prestamos_masivos_items', f'?prestamo_masivo_id=in.({ids_str})&select=equipo_id')
    return {i['equipo_id'] for i in items} if isinstance(items, list) else set()


# ── Mantenimientos ────────────────────────────────────────────────────────────

def get_all_mantenimientos() -> list:
    result = supabase_request('GET', 'mantenimientos',
        '?select=id,equipo_id,tipo,estado,fecha,proxima_revision,descripcion,costo,tecnico&order=fecha.desc')
    return result if isinstance(result, list) else []


def get_mantenimientos_by_equipo(equipo_id: int) -> list:
    result = supabase_request('GET', 'mantenimientos', f'?equipo_id=eq.{equipo_id}&order=fecha.desc')
    if not isinstance(result, list):
        return []

    eq = get_equipo(equipo_id)
    tipos_map = get_tipos_map()
    eq_nombre = eq.get('nombre', 'Equipo desconocido') if eq else 'Equipo desconocido'
    eq_tipo = tipos_map.get(eq.get('tipo_id'), 'Desconocido') if eq else 'Desconocido'

    for m in result:
        m['equipo_nombre'] = eq_nombre
        m['equipo_tipo'] = eq_tipo

    return result


def create_mantenimiento(data: dict) -> dict:
    return supabase_request('POST', 'mantenimientos', '', data)


def update_mantenimiento(mant_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'mantenimientos', f'?id=eq.{mant_id}', data)


def delete_mantenimiento(mant_id: int):
    return supabase_request('DELETE', 'mantenimientos', f'?id=eq.{mant_id}')


def get_mantenimiento(mant_id: int) -> dict | None:
    result = supabase_request('GET', 'mantenimientos', f'?id=eq.{mant_id}')
    return result[0] if isinstance(result, list) and result else None


# ── Roles ─────────────────────────────────────────────────────────────────────

def get_all_roles() -> list:
    from db import cache_get, cache_set
    cached = cache_get('roles_empresa')
    if cached is not None:
        return cached
    result = supabase_request('GET', 'roles_empresa', '?order=nombre.asc')
    data = result if isinstance(result, list) else []
    cache_set('roles_empresa', data)
    return data


def get_rol(rol_id: int) -> dict | None:
    result = supabase_request('GET', 'roles_empresa', f'?id=eq.{rol_id}')
    return result[0] if isinstance(result, list) and result else None


# ── Permisos por área de acceso ───────────────────────────────────────────────

def get_all_permisos_modulo() -> list:
    """Filas (area_acceso, modulo) que reemplazan el allowlist hardcodeado por área."""
    from db import cache_get, cache_set
    cached = cache_get('permisos_modulo')
    if cached is not None:
        return cached
    result = supabase_request('GET', 'permisos_modulo', '?order=area_acceso.asc')
    data = result if isinstance(result, list) else []
    cache_set('permisos_modulo', data)
    return data


def set_permisos_area(area_acceso: str, modulos: list) -> None:
    """Reemplaza por completo los módulos permitidos de un área."""
    from db import cache_invalidate
    supabase_request('DELETE', 'permisos_modulo', f'?area_acceso=eq.{area_acceso}')
    if modulos:
        supabase_request('POST', 'permisos_modulo', '',
                          [{'area_acceso': area_acceso, 'modulo': m} for m in modulos])
    cache_invalidate('permisos_modulo')


def delete_area_permisos(area_acceso: str) -> None:
    from db import cache_invalidate
    supabase_request('DELETE', 'permisos_modulo', f'?area_acceso=eq.{area_acceso}')
    cache_invalidate('permisos_modulo')


# ── Asignaciones de equipos ───────────────────────────────────────────────────

def get_all_asignaciones() -> list:
    result = supabase_request('GET', 'asignaciones_equipos', '?order=fecha_asignacion.desc')
    return result if isinstance(result, list) else []


def get_asignaciones_by_equipo(equipo_id: int) -> list:
    """Todas las asignaciones (cualquier estado) de un equipo, más reciente primero."""
    result = supabase_request('GET', 'asignaciones_equipos',
        f'?equipo_id=eq.{equipo_id}&order=fecha_asignacion.desc')
    return result if isinstance(result, list) else []


def get_asignacion(asig_id: int) -> dict | None:
    from concurrent.futures import ThreadPoolExecutor
    result = supabase_request('GET', 'asignaciones_equipos', f'?id=eq.{asig_id}')
    if not isinstance(result, list) or not result:
        return None
    asig = result[0]
    eq_id, usr_id = asig.get('equipo_id'), asig.get('usuario_id')
    with ThreadPoolExecutor(max_workers=2) as ex:
        f_eq = ex.submit(supabase_request, 'GET', 'equipos', f'?id=eq.{eq_id}')
        f_usr = ex.submit(supabase_request, 'GET', 'usuarios',
                          f'?id=eq.{usr_id}&select={USUARIO_CAMPOS_PUBLICOS}')
        eq, usr = f_eq.result(), f_usr.result()
    asig['equipo'] = eq[0] if isinstance(eq, list) and eq else {}
    asig['usuario'] = usr[0] if isinstance(usr, list) and usr else {}
    return asig


# ── Usuarios (extras) ─────────────────────────────────────────────────────────

def get_usuario_by_nombre_ilike(nombre: str) -> dict | None:
    result = supabase_request('GET', 'usuarios', f'?nombre=ilike.{quote(nombre)}')
    return result[0] if isinstance(result, list) and result else None


# ── Roles (writes) ────────────────────────────────────────────────────────────

def get_rol_by_nombre(nombre: str) -> dict | None:
    result = supabase_request('GET', 'roles_empresa', f'?nombre=eq.{quote(nombre)}')
    return result[0] if isinstance(result, list) and result else None


def create_rol(data: dict) -> dict:
    result = supabase_request('POST', 'roles_empresa', '', data)
    cache_invalidate('roles_empresa')
    return result


def update_rol(rol_id: int, data: dict) -> dict:
    result = supabase_request('PATCH', 'roles_empresa', f'?id=eq.{rol_id}', data)
    cache_invalidate('roles_empresa')
    return result


def delete_rol(rol_id: int):
    result = supabase_request('DELETE', 'roles_empresa', f'?id=eq.{rol_id}')
    cache_invalidate('roles_empresa')
    return result


# ── Tipos de equipos (extras) ─────────────────────────────────────────────────

def get_tipo_by_nombre(nombre: str) -> dict | None:
    result = supabase_request('GET', 'tipos_equipos', f'?nombre=eq.{quote(nombre)}')
    return result[0] if isinstance(result, list) and result else None


# ── Hoja de vida ──────────────────────────────────────────────────────────────

def get_hoja_vida_by_equipo(equipo_id: int) -> list:
    result = supabase_request('GET', 'hoja_vida', f'?equipo_id=eq.{equipo_id}&order=fecha.desc,id.desc')
    return result if isinstance(result, list) else []


def create_hoja_vida(data: dict) -> dict:
    return supabase_request('POST', 'hoja_vida', '', data)


def create_hoja_vida_bulk(rows: list) -> list:
    result = supabase_request('POST', 'hoja_vida', '', rows)
    return result if isinstance(result, list) else []


def update_hoja_vida(hv_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'hoja_vida', f'?id=eq.{hv_id}', data)


def delete_hoja_vida(hv_id: int):
    supabase_request('DELETE', 'hoja_vida', f'?id=eq.{hv_id}')


def update_equipo_foto(equipo_id: int, url: str | None):
    supabase_request('PATCH', 'equipos', f'?id=eq.{equipo_id}', {'foto_url': url})


# ── Adjuntos de equipo (galería) ───────────────────────────────────────────────

def get_adjuntos_by_equipo(equipo_id: int) -> list:
    result = supabase_request('GET', 'equipo_adjuntos', f'?equipo_id=eq.{equipo_id}&order=creado_en.desc')
    return result if isinstance(result, list) else []


def create_adjunto(equipo_id: int, tipo: str, url: str, nombre_archivo: str | None = None) -> dict:
    data = {'equipo_id': equipo_id, 'tipo': tipo, 'url': url, 'nombre_archivo': nombre_archivo}
    result = supabase_request('POST', 'equipo_adjuntos', '', data)
    return result[0] if isinstance(result, list) and result else result


def get_adjunto(adjunto_id: int) -> dict | None:
    result = supabase_request('GET', 'equipo_adjuntos', f'?id=eq.{adjunto_id}')
    return result[0] if isinstance(result, list) and result else None


def delete_adjunto(adjunto_id: int):
    supabase_request('DELETE', 'equipo_adjuntos', f'?id=eq.{adjunto_id}')


# ── Préstamos (extras) ────────────────────────────────────────────────────────

def get_prestamos_raw() -> list:
    result = supabase_request('GET', 'prestamos', '?select=id,equipo_id,usuario_id,estado,fecha_prestamo,fecha_devolucion_esperada')
    return result if isinstance(result, list) else []


def get_prestamos_activos_by_equipo(equipo_id: int, exclude_id: int = None) -> list:
    query = f'?equipo_id=eq.{equipo_id}&estado=neq.devuelto'
    if exclude_id is not None:
        query += f'&id=neq.{exclude_id}'
    result = supabase_request('GET', 'prestamos', query)
    return result if isinstance(result, list) else []


# ── Mantenimientos (extras) ───────────────────────────────────────────────────

def get_mantenimientos_raw() -> list:
    result = supabase_request('GET', 'mantenimientos', '?select=id,equipo_id,tipo,estado,proxima_revision')
    return result if isinstance(result, list) else []


def get_mantenimientos_proxima_revision() -> list:
    result = supabase_request('GET', 'mantenimientos',
        '?select=id,equipo_id,tipo,estado,fecha,proxima_revision,descripcion,costo,tecnico&order=proxima_revision.asc')
    return result if isinstance(result, list) else []


# ── Licencias ─────────────────────────────────────────────────────────────────

def get_all_licencias() -> list:
    result = supabase_request('GET', 'licencias', '?order=fecha_caducidad.asc')
    return result if isinstance(result, list) else []


def get_licencia(licencia_id: int) -> dict | None:
    result = supabase_request('GET', 'licencias', f'?id=eq.{licencia_id}')
    return result[0] if isinstance(result, list) and result else None


def create_licencia(data: dict) -> dict:
    return supabase_request('POST', 'licencias', '', data)


def update_licencia(licencia_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'licencias', f'?id=eq.{licencia_id}', data)


def delete_licencia(licencia_id: int):
    supabase_request('DELETE', 'licencias', f'?id=eq.{licencia_id}')


# ── Equipos-Licencias ─────────────────────────────────────────────────────────

def get_licencias_by_equipo(equipo_id: int) -> list:
    """Licencias asignadas a un equipo con datos completos de la licencia."""
    items = supabase_request('GET', 'equipos_licencias', f'?equipo_id=eq.{equipo_id}&order=fecha_asignacion.desc')
    if not isinstance(items, list) or not items:
        return []
    ids = ','.join(str(i['licencia_id']) for i in items if i.get('licencia_id'))
    if not ids:
        return []
    lics_raw = supabase_request('GET', 'licencias', f'?id=in.({ids})')
    lics_map = {l['id']: l for l in lics_raw} if isinstance(lics_raw, list) else {}
    result = []
    for item in items:
        lic = lics_map.get(item.get('licencia_id'))
        if lic:
            lic = dict(lic)
            lic['asignacion_id'] = item['id']
            lic['fecha_asignacion'] = item.get('fecha_asignacion')
            lic['notas_asignacion'] = item.get('notas', '')
            result.append(lic)
    return result


def assign_licencia_to_equipo(data: dict) -> dict:
    return supabase_request('POST', 'equipos_licencias', '', data)


def remove_licencia_from_equipo(equipo_id: int, licencia_id: int):
    supabase_request('DELETE', 'equipos_licencias', f'?equipo_id=eq.{equipo_id}&licencia_id=eq.{licencia_id}')


def delete_equipo_licencia(asignacion_id: int):
    supabase_request('DELETE', 'equipos_licencias', f'?id=eq.{asignacion_id}')


# ── Préstamos ordenados por devolución (calendario) ───────────────────────────

def get_prestamos_por_devolucion() -> list:
    result = supabase_request('GET', 'prestamos',
        '?select=id,equipo_id,usuario_id,estado,fecha_devolucion_esperada&estado=neq.devuelto&order=fecha_devolucion_esperada.asc')
    return result if isinstance(result, list) else []


# ── Aplicativos ───────────────────────────────────────────────────────────────

def get_all_aplicativos() -> list:
    result = supabase_request('GET', 'aplicativos', '?order=nombre.asc')
    return result if isinstance(result, list) else []


def get_aplicativo(aplicativo_id: int) -> dict | None:
    result = supabase_request('GET', 'aplicativos', f'?id=eq.{aplicativo_id}')
    return result[0] if isinstance(result, list) and result else None


def create_aplicativo(data: dict) -> dict:
    return supabase_request('POST', 'aplicativos', '', data)


def update_aplicativo(aplicativo_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'aplicativos', f'?id=eq.{aplicativo_id}', data)


def delete_aplicativo(aplicativo_id: int):
    supabase_request('DELETE', 'aplicativos', f'?id=eq.{aplicativo_id}')


# ── Celulares ─────────────────────────────────────────────────────────────────

def get_all_celulares() -> list:
    result = supabase_request('GET', 'celulares', '?order=nombre.asc')
    return result if isinstance(result, list) else []


def get_celular(celular_id: int) -> dict | None:
    result = supabase_request('GET', 'celulares', f'?id=eq.{celular_id}')
    return result[0] if isinstance(result, list) and result else None


def create_celular(data: dict) -> dict:
    return supabase_request('POST', 'celulares', '', data)


def update_celular(celular_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'celulares', f'?id=eq.{celular_id}', data)


def delete_celular(celular_id: int):
    supabase_request('DELETE', 'celulares', f'?id=eq.{celular_id}')


# ── SIM cards ─────────────────────────────────────────────────────────────────

def get_all_simcards() -> list:
    result = supabase_request('GET', 'simcards', '?order=numero.asc')
    return result if isinstance(result, list) else []


def get_all_simcards_raw() -> list:
    result = supabase_request('GET', 'simcards', '')
    return result if isinstance(result, list) else []


def get_simcard(simcard_id: int) -> dict | None:
    result = supabase_request('GET', 'simcards', f'?id=eq.{simcard_id}')
    return result[0] if isinstance(result, list) and result else None


def get_simcards_by_ids(simcard_ids) -> dict:
    """Devuelve {id: simcard} para un conjunto de IDs, en una sola query."""
    ids = {i for i in simcard_ids if i}
    if not ids:
        return {}
    result = supabase_request('GET', 'simcards', f'?id=in.({",".join(str(i) for i in ids)})')
    return {s['id']: s for s in result} if isinstance(result, list) else {}


def get_simcard_by_numero(numero: str) -> dict | None:
    result = supabase_request('GET', 'simcards', f'?numero=eq.{numero}')
    return result[0] if isinstance(result, list) and result else None


def get_simcards_by_celular(celular_id: int) -> list:
    result = supabase_request('GET', 'simcards', f'?celular_id=eq.{celular_id}&order=numero.asc')
    return result if isinstance(result, list) else []


def get_simcard_count_by_celular(celular_id: int) -> int:
    result = supabase_request('GET', 'simcards', f'?celular_id=eq.{celular_id}')
    return len(result) if isinstance(result, list) else 0


def create_simcard(data: dict) -> dict:
    return supabase_request('POST', 'simcards', '', data)


def update_simcard(simcard_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'simcards', f'?id=eq.{simcard_id}', data)


def delete_simcard(simcard_id: int):
    supabase_request('DELETE', 'simcards', f'?id=eq.{simcard_id}')


def get_bloqueos_by_simcard(simcard_id: int) -> list:
    result = supabase_request('GET', 'historial_bloqueos_sim', f'?simcard_id=eq.{simcard_id}&order=fecha_bloqueo.desc')
    return result if isinstance(result, list) else []


def get_bloqueo(bloqueo_id: int) -> dict | None:
    result = supabase_request('GET', 'historial_bloqueos_sim', f'?id=eq.{bloqueo_id}')
    return result[0] if isinstance(result, list) and result else None


def create_bloqueo_simcard(data: dict) -> dict:
    return supabase_request('POST', 'historial_bloqueos_sim', '', data)


def update_bloqueo_simcard(bloqueo_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'historial_bloqueos_sim', f'?id=eq.{bloqueo_id}', data)


def delete_bloqueo_simcard(bloqueo_id: int):
    supabase_request('DELETE', 'historial_bloqueos_sim', f'?id=eq.{bloqueo_id}')


def get_historial_acciones_simcard(simcard_id: int) -> list:
    result = supabase_request('GET', 'historial_acciones_simcard', f'?simcard_id=eq.{simcard_id}&order=fecha_hora.desc')
    return result if isinstance(result, list) else []


def create_historial_accion_simcard(data: dict) -> dict:
    return supabase_request('POST', 'historial_acciones_simcard', '', data)


def get_historial_sims_celular(celular_id: int) -> list:
    result = supabase_request('GET', 'historial_simcards_celular', f'?celular_id=eq.{celular_id}&order=fecha_asignacion.desc')
    return result if isinstance(result, list) else []


def create_historial_sim_celular(data: dict) -> dict:
    return supabase_request('POST', 'historial_simcards_celular', '', data)


def update_historial_sim_celular_by_sim(simcard_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'historial_simcards_celular', f'?simcard_id=eq.{simcard_id}&fecha_removida=is.null', data)


# ── Asignaciones de equipos (writes) ─────────────────────────────────────────

def create_asignacion(data: dict) -> dict:
    return supabase_request('POST', 'asignaciones_equipos', '', data)


def update_asignacion(asig_id: int, data: dict) -> dict:
    return supabase_request('PATCH', 'asignaciones_equipos', f'?id=eq.{asig_id}', data)


def delete_asignacion(asig_id: int):
    supabase_request('DELETE', 'asignaciones_equipos', f'?id=eq.{asig_id}')


def get_asignaciones_activas_by_equipo(equipo_id: int) -> list:
    result = supabase_request('GET', 'asignaciones_equipos', f'?equipo_id=eq.{equipo_id}&estado=eq.abierta')
    return result if isinstance(result, list) else []


def cerrar_asignaciones_abiertas_de_equipos(equipo_ids: list, data: dict) -> dict:
    """Cierra en una sola query todas las asignaciones abiertas de un conjunto de equipos."""
    if not equipo_ids:
        return {'ok': True}
    ids = ','.join(str(i) for i in equipo_ids)
    return supabase_request('PATCH', 'asignaciones_equipos',
                            f'?equipo_id=in.({ids})&estado=eq.abierta', data)


def liberar_responsable_de_equipos(equipo_ids: list) -> dict:
    """Limpia usuario_id de varios equipos en una sola query."""
    if not equipo_ids:
        return {'ok': True}
    ids = ','.join(str(i) for i in equipo_ids)
    return supabase_request('PATCH', 'equipos', f'?id=in.({ids})', {'usuario_id': None})


def get_asignacion_raw(asig_id: int) -> dict | None:
    """Asignación sin enriquecer — útil para operaciones internas."""
    result = supabase_request('GET', 'asignaciones_equipos', f'?id=eq.{asig_id}')
    return result[0] if isinstance(result, list) and result else None


def get_ultima_asignacion_abierta_by_equipo_usuario(equipo_id: int, usuario_id: int) -> dict | None:
    result = supabase_request('GET', 'asignaciones_equipos',
        f'?equipo_id=eq.{equipo_id}&usuario_id=eq.{usuario_id}&estado=eq.abierta&order=id.desc&limit=1')
    return result[0] if isinstance(result, list) and result else None

# ── Tipos de documento ────────────────────────────────────────────────────────

def get_all_tipos_documento() -> list:
    result = supabase_request('GET', 'tipos_documento', '?activo=eq.true&order=nombre.asc')
    return result if isinstance(result, list) else []

def get_tipo_documento(tipo_id: int) -> dict | None:
    result = supabase_request('GET', 'tipos_documento', f'?id=eq.{tipo_id}')
    return result[0] if isinstance(result, list) and result else None

# ── Documentos generados ──────────────────────────────────────────────────────

def create_documento_generado(data: dict) -> dict:
    return supabase_request('POST', 'documentos_generados', '', data)

def get_documentos_by_usuario(usuario_id: int) -> list:
    result = supabase_request('GET', 'documentos_generados', f'?usuario_id=eq.{usuario_id}&order=generado_en.desc')
    return result if isinstance(result, list) else []

# ── Entregas de libro ─────────────────────────────────────────────────────────

def get_all_entregas_libro() -> list:
    result = supabase_request('GET', 'entregas_libro', '?order=created_at.desc')
    return result if isinstance(result, list) else []


def create_entrega_libro(data: dict) -> dict:
    return supabase_request('POST', 'entregas_libro', '', data)


def get_entrega_libro(entrega_id: int) -> dict | None:
    result = supabase_request('GET', 'entregas_libro', f'?id=eq.{entrega_id}')
    return result[0] if isinstance(result, list) and result else None


def delete_entrega_libro(entrega_id: int):
    return supabase_request('DELETE', 'entregas_libro', f'?id=eq.{entrega_id}')