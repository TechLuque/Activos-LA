from flask import Flask, request, jsonify, session, render_template, redirect, url_for
from flask_compress import Compress
import hashlib
import json
import os
import re
import secrets
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, date, timedelta
import base64
from functools import wraps
from werkzeug.security import generate_password_hash, check_password_hash
from urllib.parse import quote
from io import BytesIO

# pypdf / reportlab / docxtpl se importan de forma perezosa: solo los usa la
# generación de documentos (1 endpoint de 116) y cargarlos en el arranque
# penaliza cada cold start del serverless.

from db import (
    supabase_request, supabase_storage_upload, supabase_storage_delete, supabase_storage_download,
    cache_invalidate, get_tipos_map,
    SUPABASE_URL, SUPABASE_KEY, SUPABASE_SECRET_KEY, SUPABASE_STORAGE_BUCKET
)
import db
import repositories as repo

# Cargar variables de entorno (db.py ya llama load_dotenv, pero lo mantenemos por compatibilidad)
from dotenv import load_dotenv
load_dotenv()

# Flask app
app = Flask(__name__, static_folder='static', template_folder='templates')
# Sin SECRET_KEY en el entorno, se deriva una estable a partir de la service
# key de Supabase (que ya es secreta y constante) en vez de un valor fijo
# hardcodeado en el repo. Una aleatoria distinta por proceso rompería las
# sesiones en cada arranque en frío de Vercel (serverless) — aquí la misma
# instalación siempre deriva la misma clave, y una instalación distinta nunca
# puede adivinarla sin conocer su propia SUPABASE_SECRET_KEY/SUPABASE_KEY.
app.secret_key = os.getenv('SECRET_KEY') or hashlib.sha256(
    (SUPABASE_SECRET_KEY or SUPABASE_KEY or 'activosla-fallback').encode()
).hexdigest()
app.config['MAX_CONTENT_LENGTH'] = 20 * 1024 * 1024
app.config['SESSION_COOKIE_HTTPONLY'] = True
app.config['SESSION_COOKIE_SAMESITE'] = 'Lax'
# Secure solo en Vercel (HTTPS real) — en local (http://127.0.0.1) el navegador
# descarta una cookie Secure y nadie podría loguearse para probar la app.
app.config['SESSION_COOKIE_SECURE'] = bool(os.getenv('VERCEL'))
Compress(app)

def _asset_version(path: str) -> str:
    """Versión de cache-busting a partir del contenido del archivo.

    El mtime no sirve en Vercel: el build no garantiza que cambie entre
    despliegues, así que un asset marcado 'immutable' podía quedar servido
    desde el CDN para siempre aunque el archivo cambiara. Se calcula una
    sola vez por cold start, así que hashear ~290 KB no penaliza cada
    request.
    """
    try:
        with open(path, 'rb') as f:
            return hashlib.sha256(f.read()).hexdigest()[:10]
    except OSError:
        return '0'

_CSS_V = _asset_version(os.path.join(os.path.dirname(__file__), 'static', 'css', 'app.css'))
_JS_V  = _asset_version(os.path.join(os.path.dirname(__file__), 'static', 'js', 'app.js'))

_FONTS_DIR = os.path.join(os.path.dirname(__file__), 'static', 'fonts')
_fuentes_registradas = False


def _registrar_fuentes():
    """Registra las TTF de Montserrat una sola vez, al generar el primer documento."""
    global _fuentes_registradas
    if _fuentes_registradas:
        return
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    pdfmetrics.registerFont(TTFont('Montserrat', os.path.join(_FONTS_DIR, 'Montserrat-Regular.ttf')))
    pdfmetrics.registerFont(TTFont('Montserrat-Bold', os.path.join(_FONTS_DIR, 'Montserrat-Bold.ttf')))
    _fuentes_registradas = True

@app.after_request
def set_response_headers(response):
    if 'text/html' in response.content_type:
        response.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate'
    elif any(ext in request.path for ext in ['.js', '.css', '.png', '.jpg', '.gif', '.svg']):
        response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'DENY'
    return response

# ═══════════════════════════════════════════════════════════════
# CONSTANTES DE DOMINIO
# ═══════════════════════════════════════════════════════════════

DEPARTAMENTOS_VALIDOS = ['Finanzas', 'Plataformas', 'Producción', 'Academia', 'Contenido', 'Gerencia']
# Valor de `usuarios.area_acceso` para responsables sin contraseña: nunca inician
# sesión, así que no deben quedar con 'admin' (acceso total) por defecto.
AREA_SIN_ACCESO = 'sin_acceso'
TIPOS_MANTENIMIENTO = ['preventivo', 'correctivo', 'inspección']
ESTADOS_MANTENIMIENTO = ['pendiente', 'en_proceso', 'completado', 'cancelado']
ESTADOS_USUARIO = ['activo', 'inactivo']
WHATSAPP_STATUS = ['activo', 'bloqueado']
ESTADOS_SIM = ['activo', 'reserva', 'bloqueado', 'desactivado']
MESES_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
            'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

# Campos de datos_adicionales que, si vienen en un formulario de documento, se guardan
# también en el perfil del usuario para no tener que volver a pedirlos en otro documento.
CAMPOS_PERSONA_ACTUALIZABLES = {
    'cedula', 'cargo', 'salario', 'fecha_ingreso', 'telefono', 'direccion', 'correo_personal', 'ciudad',
    'valor_honorarios', 'nacionalidad'
}

def _server_error(e):
    """Loguea el error real internamente y devuelve respuesta genérica al cliente."""
    import traceback
    print(f"[ERROR] {type(e).__name__}: {e}\n{traceback.format_exc()}", flush=True)
    return jsonify({'error': 'Error interno del servidor'}), 500


def _generar_firma_token() -> str:
    """Token no adivinable para los links públicos de firma (/firma/<id>?token=...)."""
    return secrets.token_urlsafe(24)


def _token_de_request() -> str:
    """Token recibido en query string (GET) o en el body del form (POST multipart)."""
    return request.values.get('token', '')


def _token_publico_valido(registro: dict | None, token_recibido: str) -> bool:
    """Compara el token guardado contra el recibido sin revelar si el id existe.

    Filas viejas (sin firma_token, columna agregada después) devuelven NULL:
    el acceso público a esas filas queda deshabilitado hasta que se regenere
    el link desde la app ya logueada.
    """
    token_guardado = (registro or {}).get('firma_token')
    if not token_guardado or not token_recibido:
        return False
    return secrets.compare_digest(str(token_guardado), str(token_recibido))


def _rechazo_publico():
    """404 genérico: no revela si el id existe o si solo falló el token."""
    return jsonify({'error': 'No encontrado'}), 404


def _parse_extra_img_urls(raw):
    """Parsea el JSON de URLs de fotos adicionales de evidencia (lista de strings)."""
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return []
    if not isinstance(parsed, list):
        return []
    return [url for url in parsed if isinstance(url, str) and url.strip()]


def _respuesta_borrado(result, entidad: str):
    """Traduce el resultado de un DELETE del repositorio a una respuesta HTTP.

    Sin esto un borrado rechazado por Postgres (clave foránea) se devolvía como
    200 OK y la interfaz mostraba "eliminado" sobre un registro que seguía ahí.
    """
    if isinstance(result, dict) and result.get('error'):
        if str(result.get('code')) == '23503':
            return jsonify({'error': f'No se puede eliminar {entidad}: tiene registros asociados.'}), 409
        return jsonify({'error': f"No se pudo eliminar {entidad}: {result['error']}"}), 409
    return jsonify({'ok': True})


def _overlay_pdf_bytes(plantilla_bytes: bytes, coordenadas: dict, datos: dict) -> bytes:
    """Superpone texto sobre un PDF base según coordenadas {campo: {x1, bottom, page?, size?, font?}}."""
    from pypdf import PdfReader, PdfWriter
    from reportlab.pdfgen import canvas as pdf_canvas
    _registrar_fuentes()

    reader = PdfReader(BytesIO(plantilla_bytes))
    writer = PdfWriter()

    campos_por_pagina: dict = {}
    for campo, pos in (coordenadas or {}).items():
        valor = datos.get(campo)
        if valor in (None, ''):
            continue
        campos_por_pagina.setdefault(pos.get('page', 0), []).append((pos, str(valor)))

    for i, page in enumerate(reader.pages):
        campos = campos_por_pagina.get(i)
        if campos:
            overlay_buffer = BytesIO()
            c = pdf_canvas.Canvas(overlay_buffer, pagesize=(float(page.mediabox.width), float(page.mediabox.height)))
            for pos, valor in campos:
                c.setFont(pos.get('font', 'Helvetica'), pos.get('size', 10))
                c.drawString(float(pos['x1']), float(pos['bottom']), valor)
            c.save()
            overlay_buffer.seek(0)
            page.merge_page(PdfReader(overlay_buffer).pages[0])
        writer.add_page(page)

    output = BytesIO()
    writer.write(output)
    return output.getvalue()


def _plantilla_docx_bytes(plantilla_bytes: bytes, datos: dict) -> bytes:
    """Renderiza una plantilla Word con placeholders {{campo}} (docxtpl) usando `datos` como contexto."""
    from docxtpl import DocxTemplate
    contexto = {k: ('' if v is None else v) for k, v in datos.items()}
    doc = DocxTemplate(BytesIO(plantilla_bytes))
    doc.render(contexto)
    output = BytesIO()
    doc.save(output)
    return output.getvalue()


_LISTADO_COLUMNAS = [
    ('Equipo',        lambda e, u: '\n'.join(filter(None, [e.get('nombre') or '—',
                                                           ' '.join(filter(None, [e.get('marca'), e.get('modelo')]))]))),
    ('Tipo',          lambda e, u: e.get('tipo_nombre') or '—'),
    ('Serial',        lambda e, u: e.get('serial') or '—'),
    ('Factura',       lambda e, u: e.get('num_factura') or '—'),
    ('Proveedor',     lambda e, u: e.get('nombre_proveedor') or '—'),
    ('Empresa',       lambda e, u: e.get('nombre_empresa') or '—'),
    ('F. ingreso',    lambda e, u: e.get('fecha_ingreso') or '—'),
    ('Responsable',   lambda e, u: u.get(e.get('usuario_id'), '—')),
    ('Estado',        lambda e, u: (e.get('estado') or '—').replace('_', ' ').capitalize()),
    ('Disponibilidad', lambda e, u: e.get('disponibilidad') or 'Disponible'),
    ('Valor',         lambda e, u: _fmt_moneda(e.get('valor'))),
]

# Anchos relativos por columna; se escalan al ancho útil de la página.
_LISTADO_PESOS = [2.4, 1.2, 1.3, 1.0, 1.4, 1.2, 1.0, 1.6, 1.0, 1.2, 1.2]


def _fmt_moneda(valor) -> str:
    try:
        return f"${float(valor or 0):,.0f}"
    except (TypeError, ValueError):
        return '—'


def _listado_equipos_pdf_bytes(equipos: list, usuarios: dict, filtros: list) -> bytes:
    """Construye el PDF del listado de equipos en horizontal.

    reportlab se importa aquí y no arriba: solo lo usan la generación de
    documentos y esta exportación, y cargarlo penaliza cada arranque en frío.
    """
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_RIGHT
    from reportlab.lib.pagesizes import letter, landscape
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer

    estilos = getSampleStyleSheet()
    st_celda = ParagraphStyle('celda', parent=estilos['Normal'], fontSize=7, leading=8.5)
    st_cab = ParagraphStyle('cab', parent=st_celda, fontName='Helvetica-Bold',
                            textColor=colors.white)
    st_num = ParagraphStyle('num', parent=st_celda, alignment=TA_RIGHT)

    # Mismos colores semánticos que el badge de estado en la app.
    _colores_estado = {
        'bueno': colors.HexColor('#15803d'),
        'regular': colors.HexColor('#0f766e'),
        'dañado': colors.HexColor('#b91c1c'),
        'en_reparacion': colors.HexColor('#b45309'),
    }
    _estilos_estado = {
        clave: ParagraphStyle(f'estado_{clave}', parent=st_celda, textColor=color,
                              fontName='Helvetica-Bold')
        for clave, color in _colores_estado.items()
    }

    salida = BytesIO()
    doc = SimpleDocTemplate(
        salida, pagesize=landscape(letter),
        leftMargin=10 * mm, rightMargin=10 * mm, topMargin=12 * mm, bottomMargin=12 * mm,
        title='Listado de equipos', author='ActivosLA'
    )

    generado = datetime.now().strftime('%d/%m/%Y %H:%M')
    elementos = [
        Paragraph('Listado de equipos', ParagraphStyle(
            'titulo', parent=estilos['Title'], fontSize=15, spaceAfter=2)),
        Paragraph(f'{len(equipos)} equipo(s) · Generado el {generado}', ParagraphStyle(
            'sub', parent=estilos['Normal'], fontSize=8, textColor=colors.HexColor('#666666'))),
    ]
    if filtros:
        elementos.append(Paragraph(
            'Filtros aplicados: ' + ' · '.join(str(f) for f in filtros),
            ParagraphStyle('filtros', parent=estilos['Normal'], fontSize=8,
                           textColor=colors.HexColor('#444444'), spaceBefore=3)))
    elementos.append(Spacer(1, 6 * mm))

    filas = [[Paragraph(nombre, st_cab) for nombre, _ in _LISTADO_COLUMNAS]]
    total_valor = 0.0
    for eq in equipos:
        fila = []
        for etiqueta, extraer in _LISTADO_COLUMNAS:
            texto = str(extraer(eq, usuarios)).replace('\n', '<br/>')
            if etiqueta == 'Estado':
                estilo = _estilos_estado.get(eq.get('estado'), st_celda)
            elif etiqueta == 'Valor':
                estilo = st_num
            else:
                estilo = st_celda
            fila.append(Paragraph(texto, estilo))
        filas.append(fila)
        try:
            total_valor += float(eq.get('valor') or 0)
        except (TypeError, ValueError):
            pass

    fila_total = [''] * len(_LISTADO_COLUMNAS)
    fila_total[-2] = Paragraph('TOTAL', st_cab)
    fila_total[-1] = Paragraph(_fmt_moneda(total_valor),
                               ParagraphStyle('tot', parent=st_num, fontName='Helvetica-Bold',
                                              textColor=colors.white))
    filas.append(fila_total)

    ancho_util = doc.width
    suma = sum(_LISTADO_PESOS)
    anchos = [ancho_util * p / suma for p in _LISTADO_PESOS]

    tabla = Table(filas, colWidths=anchos, repeatRows=1)
    tabla.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#1f2937')),
        ('BACKGROUND', (0, -1), (-1, -1), colors.HexColor('#1f2937')),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('GRID', (0, 0), (-1, -1), 0.25, colors.HexColor('#d1d5db')),
        ('ROWBACKGROUNDS', (0, 1), (-1, -2), [colors.white, colors.HexColor('#f3f4f6')]),
        ('TOPPADDING', (0, 0), (-1, -1), 3),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 3),
        ('LEFTPADDING', (0, 0), (-1, -1), 4),
        ('RIGHTPADDING', (0, 0), (-1, -1), 4),
    ]))
    elementos.append(tabla)

    def _pie(canvas, documento):
        canvas.saveState()
        canvas.setFont('Helvetica', 7)
        canvas.setFillColor(colors.HexColor('#888888'))
        canvas.drawRightString(documento.pagesize[0] - 10 * mm, 7 * mm, f'Página {canvas.getPageNumber()}')
        canvas.restoreState()

    doc.build(elementos, onFirstPage=_pie, onLaterPages=_pie)
    return salida.getvalue()


_ESTADO_MASIVO_LABELS = {
    'activo': 'Activo (pendiente de firma)',
    'firmado': 'Firmado',
    'devuelto': 'Devuelto',
}


def _prestamo_masivo_pdf_bytes(masivo: dict, usuario: dict, equipos: list) -> bytes:
    """Construye el comprobante en PDF de un préstamo masivo: datos, equipos y firma.

    reportlab se importa aquí y no arriba por el mismo motivo que el listado
    de equipos: solo lo usa esta exportación y penaliza el arranque en frío.
    """
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer, Image

    estilos = getSampleStyleSheet()
    st_normal = ParagraphStyle('normal', parent=estilos['Normal'], fontSize=9, leading=12)
    st_label = ParagraphStyle('label', parent=st_normal, fontName='Helvetica-Bold',
                              textColor=colors.HexColor('#444444'))
    st_celda = ParagraphStyle('celda', parent=estilos['Normal'], fontSize=8, leading=10)
    st_cab = ParagraphStyle('cab', parent=st_celda, fontName='Helvetica-Bold', textColor=colors.white)

    salida = BytesIO()
    doc = SimpleDocTemplate(
        salida, pagesize=letter,
        leftMargin=15 * mm, rightMargin=15 * mm, topMargin=15 * mm, bottomMargin=15 * mm,
        title=f'Préstamo masivo #{masivo.get("id")}', author='ActivosLA'
    )

    generado = datetime.now().strftime('%d/%m/%Y %H:%M')
    elementos = [
        Paragraph('Comprobante de préstamo de equipos', ParagraphStyle(
            'titulo', parent=estilos['Title'], fontSize=16, spaceAfter=2)),
        Paragraph(f'Préstamo masivo #{masivo.get("id")} · Generado el {generado}', ParagraphStyle(
            'sub', parent=estilos['Normal'], fontSize=8, textColor=colors.HexColor('#666666'))),
        Spacer(1, 6 * mm),
    ]

    datos = [
        ('Responsable', usuario.get('nombre') or '—'),
        ('Departamento', usuario.get('departamento') or '—'),
        ('Fecha de préstamo', fmtDate_py(masivo.get('fecha_prestamo'))),
        ('Devolución esperada', fmtDate_py(masivo.get('fecha_devolucion_esperada'))),
        ('Devolución real', fmtDate_py(masivo.get('fecha_devolucion_real'))),
        ('Estado', _ESTADO_MASIVO_LABELS.get(masivo.get('estado'), masivo.get('estado') or '—')),
    ]
    filas_datos = [[Paragraph(f'{etq}:', st_label), Paragraph(str(val), st_normal)] for etq, val in datos]
    tabla_datos = Table(filas_datos, colWidths=[45 * mm, None])
    tabla_datos.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('TOPPADDING', (0, 0), (-1, -1), 2),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 2),
    ]))
    elementos.append(tabla_datos)
    elementos.append(Spacer(1, 8 * mm))

    elementos.append(Paragraph(f'Equipos incluidos ({len(equipos)})', ParagraphStyle(
        'seccion', parent=estilos['Heading3'], fontSize=11, spaceAfter=4)))

    filas = [[Paragraph(t, st_cab) for t in ('#', 'Equipo', 'Tipo', 'Marca', 'Serial')]]
    for i, eq in enumerate(equipos, start=1):
        filas.append([
            Paragraph(str(i), st_celda),
            Paragraph(eq.get('nombre') or '—', st_celda),
            Paragraph(eq.get('tipo_nombre') or '—', st_celda),
            Paragraph(eq.get('marca') or '—', st_celda),
            Paragraph(eq.get('serial') or '—', st_celda),
        ])
    tabla = Table(filas, colWidths=[10 * mm, None, 35 * mm, 30 * mm, 35 * mm], repeatRows=1)
    tabla.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#1f2937')),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('GRID', (0, 0), (-1, -1), 0.25, colors.HexColor('#d1d5db')),
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor('#f3f4f6')]),
        ('TOPPADDING', (0, 0), (-1, -1), 3),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 3),
        ('LEFTPADDING', (0, 0), (-1, -1), 4),
        ('RIGHTPADDING', (0, 0), (-1, -1), 4),
    ]))
    elementos.append(tabla)
    elementos.append(Spacer(1, 10 * mm))

    elementos.append(Paragraph('Firma del responsable', ParagraphStyle(
        'seccion', parent=estilos['Heading3'], fontSize=11, spaceAfter=4)))

    firma_url = masivo.get('firma_url')
    firma_bytes = supabase_storage_download(firma_url) if firma_url else None
    if firma_bytes:
        try:
            img = Image(BytesIO(firma_bytes), width=70 * mm, height=35 * mm, kind='proportional')
            elementos.append(img)
        except Exception:
            firma_bytes = None
    if not firma_bytes:
        elementos.append(Spacer(1, 20 * mm))
        elementos.append(Table([['']], colWidths=[70 * mm], rowHeights=[0.3 * mm],
                                style=TableStyle([('LINEABOVE', (0, 0), (-1, 0), 0.75, colors.black)])))
        elementos.append(Paragraph('Firma pendiente', ParagraphStyle(
            'pend', parent=st_normal, fontSize=8, textColor=colors.HexColor('#888888'), spaceBefore=2)))

    fecha_firma = masivo.get('fecha_firma')
    if fecha_firma:
        elementos.append(Paragraph(f'Firmado el {fmtDate_py(fecha_firma)}', ParagraphStyle(
            'firmado', parent=st_normal, fontSize=8, textColor=colors.HexColor('#666666'), spaceBefore=4)))

    def _pie(canvas, documento):
        canvas.saveState()
        canvas.setFont('Helvetica', 7)
        canvas.setFillColor(colors.HexColor('#888888'))
        canvas.drawRightString(documento.pagesize[0] - 15 * mm, 8 * mm, f'Página {canvas.getPageNumber()}')
        canvas.restoreState()

    doc.build(elementos, onFirstPage=_pie, onLaterPages=_pie)
    return salida.getvalue()


_ESTADO_ASIGNACION_LABELS = {'abierta': 'En uso', 'cerrada': 'Devuelto', 'desasignada': 'Desasignado'}


def _asignacion_pdf_bytes(asig: dict, usuario: dict, equipo: dict) -> bytes:
    """Construye el comprobante en PDF de una asignación de equipo: respaldo de que
    el responsable firmó la entrega (y, si aplica, la devolución/desasignación).
    """
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer, Image

    estilos = getSampleStyleSheet()
    st_normal = ParagraphStyle('normal', parent=estilos['Normal'], fontSize=9, leading=12)
    st_label = ParagraphStyle('label', parent=st_normal, fontName='Helvetica-Bold',
                              textColor=colors.HexColor('#444444'))

    salida = BytesIO()
    doc = SimpleDocTemplate(
        salida, pagesize=letter,
        leftMargin=15 * mm, rightMargin=15 * mm, topMargin=15 * mm, bottomMargin=15 * mm,
        title=f'Asignación #{asig.get("id")}', author='ActivosLA'
    )

    generado = datetime.now().strftime('%d/%m/%Y %H:%M')
    elementos = [
        Paragraph('Comprobante de asignación de equipo', ParagraphStyle(
            'titulo', parent=estilos['Title'], fontSize=16, spaceAfter=2)),
        Paragraph(f'Asignación #{asig.get("id")} · Generado el {generado}', ParagraphStyle(
            'sub', parent=estilos['Normal'], fontSize=8, textColor=colors.HexColor('#666666'))),
        Spacer(1, 6 * mm),
    ]

    datos = [
        ('Responsable', usuario.get('nombre') or '—'),
        ('Departamento', usuario.get('departamento') or '—'),
        ('Equipo', equipo.get('nombre') or '—'),
        ('Tipo', equipo.get('tipo_nombre') or '—'),
        ('Marca', equipo.get('marca') or '—'),
        ('Serial', equipo.get('serial') or '—'),
        ('Fecha de asignación', fmtDate_py(asig.get('fecha_asignacion'))),
        ('Estado', _ESTADO_ASIGNACION_LABELS.get(asig.get('estado'), asig.get('estado') or '—')),
    ]
    filas_datos = [[Paragraph(f'{etq}:', st_label), Paragraph(str(val), st_normal)] for etq, val in datos]
    tabla_datos = Table(filas_datos, colWidths=[45 * mm, None])
    tabla_datos.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('TOPPADDING', (0, 0), (-1, -1), 2),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 2),
    ]))
    elementos.append(tabla_datos)
    elementos.append(Spacer(1, 8 * mm))

    def _bloque_firma(titulo, firma_url, fecha):
        elementos.append(Paragraph(titulo, ParagraphStyle(
            'seccion', parent=estilos['Heading3'], fontSize=11, spaceAfter=4)))
        firma_bytes = supabase_storage_download(firma_url) if firma_url else None
        if firma_bytes:
            try:
                elementos.append(Image(BytesIO(firma_bytes), width=70 * mm, height=35 * mm, kind='proportional'))
            except Exception:
                firma_bytes = None
        if not firma_bytes:
            elementos.append(Spacer(1, 20 * mm))
            elementos.append(Table([['']], colWidths=[70 * mm], rowHeights=[0.3 * mm],
                                    style=TableStyle([('LINEABOVE', (0, 0), (-1, 0), 0.75, colors.black)])))
            elementos.append(Paragraph('Firma pendiente', ParagraphStyle(
                'pend', parent=st_normal, fontSize=8, textColor=colors.HexColor('#888888'), spaceBefore=2)))
        elif fecha:
            elementos.append(Paragraph(f'Firmado el {fmtDate_py(fecha)}', ParagraphStyle(
                'firmado', parent=st_normal, fontSize=8, textColor=colors.HexColor('#666666'), spaceBefore=4)))
        elementos.append(Spacer(1, 8 * mm))

    _bloque_firma('Firma de entrada (recibido por el responsable)',
                  asig.get('firma_entrada_url'), asig.get('fecha_firma_entrada'))

    if asig.get('firma_desasignacion_url'):
        _bloque_firma('Firma de desasignación', asig.get('firma_desasignacion_url'), asig.get('fecha_firma_desasignacion'))
    elif asig.get('firma_salida_url'):
        _bloque_firma('Firma de devolución', asig.get('firma_salida_url'), asig.get('fecha_firma_salida'))

    def _pie(canvas, documento):
        canvas.saveState()
        canvas.setFont('Helvetica', 7)
        canvas.setFillColor(colors.HexColor('#888888'))
        canvas.drawRightString(documento.pagesize[0] - 15 * mm, 8 * mm, f'Página {canvas.getPageNumber()}')
        canvas.restoreState()

    doc.build(elementos, onFirstPage=_pie, onLaterPages=_pie)
    return salida.getvalue()


def fmtDate_py(valor) -> str:
    """Formatea una fecha ISO (con o sin hora) a dd/mm/aaaa para el PDF."""
    if not valor:
        return '—'
    try:
        return datetime.fromisoformat(str(valor).replace('Z', '+00:00')).strftime('%d/%m/%Y')
    except ValueError:
        return str(valor)[:10]


def _cerrar_asignaciones_masivo(prestamo_masivo_id: int):
    """Cierra asignaciones abiertas y limpia usuario_id de los equipos de un masivo devuelto."""
    items = repo.get_prestamo_masivo_items(prestamo_masivo_id)
    if not isinstance(items, list):
        return
    equipo_ids = [item['equipo_id'] for item in items if item.get('equipo_id')]
    if not equipo_ids:
        return
    # 2 queries en total en vez de 3 por equipo
    repo.cerrar_asignaciones_abiertas_de_equipos(equipo_ids, {
        'estado': 'cerrada',
        'fecha_devolucion': date.today().isoformat(),
        'notas_salida': 'Cerrada automáticamente al devolver el préstamo masivo'
    })
    repo.liberar_responsable_de_equipos(equipo_ids)

# ═══════════════════════════════════════════════════════════════
# AUTENTICACIÓN
# ═══════════════════════════════════════════════════════════════

def require_login(f):
    """Decorador para proteger rutas - requiere login"""
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if 'user_id' not in session:
            return redirect(url_for('login_page') + '?next=' + request.path)
        return f(*args, **kwargs)
    return decorated_function

def require_api_login(f):
    """Decorador para proteger API - requiere login"""
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if 'user_id' not in session:
            return jsonify({'error': 'No autenticado'}), 401
        return f(*args, **kwargs)
    return decorated_function

# Catálogo de módulos del sistema: nombre visible + prefijos de ruta /api/ que
# controla. Es la base para armar el allowlist de cada área de acceso
# restringida (tabla `permisos_modulo`, configurable desde Roles → admin).
# Rutas que no quedan bajo ningún módulo (ej. /api/user, /api/init) siempre
# están permitidas para cualquier usuario autenticado — ver BASE_RUTAS_SIEMPRE.
MODULOS = {
    'dashboard':     {'label': 'Inicio',           'rutas': ()},
    'reportes':      {'label': 'Reportes',         'rutas': ('/api/estadisticas',)},
    'calendario':    {'label': 'Calendario',       'rutas': ('/api/calendario',)},
    'documentos':    {'label': 'Documentos',       'rutas': ('/api/tipos_documento',)},
    'equipos':       {'label': 'Equipos',          'rutas': ('/api/equipos', '/api/hoja_vida', '/api/adjuntos')},
    'mantenimientos':{'label': 'Mantenimientos',   'rutas': ('/api/mantenimientos',)},
    'licencias':     {'label': 'Licencias',        'rutas': ('/api/licencias', '/api/equipos-licencias')},
    'aplicativos':   {'label': 'Aplicativos',      'rutas': ('/api/aplicativos',)},
    'celulares':     {'label': 'Celulares',        'rutas': ('/api/celulares',)},
    'simcards':      {'label': 'SIM Cards',        'rutas': ('/api/simcards', '/api/bloqueos')},
    'asignaciones':  {'label': 'Asignaciones',     'rutas': ('/api/asignaciones-equipos',)},
    'prestamos':     {'label': 'Préstamos',        'rutas': ('/api/prestamos',)},
    'usuarios':      {'label': 'Responsables',     'rutas': ('/api/usuarios',)},
    'entregalibro':  {'label': 'Entrega Libro',    'rutas': ('/api/entregas-libro',)},
    'admin-tipos':   {'label': 'Tipos de Equipos', 'rutas': ('/api/tipos-equipos',)},
    'admin-roles':   {'label': 'Roles',            'rutas': ('/api/roles', '/api/permisos')},
    'etiquetas':     {'label': 'Etiquetas',        'rutas': ('/api/etiquetas',)},
}

# Rutas que cualquier usuario autenticado puede usar, sin importar sus permisos
# de módulo (necesarias para que la app cargue y pueda autogestionar su sesión).
BASE_RUTAS_SIEMPRE = ('/api/user', '/api/init', '/api/init/secondary', '/api/health')


def _modulos_permitidos_area(area):
    """None = sin restricción (admin o área sin fila en permisos_modulo).
    Si no es None, devuelve el set de módulos (keys de MODULOS) permitidos."""
    if not area or area == 'admin':
        return None
    filas = [f for f in repo.get_all_permisos_modulo() if f.get('area_acceso') == area]
    if not filas:
        return None
    return {f['modulo'] for f in filas}


def _rutas_permitidas_area(area):
    modulos = _modulos_permitidos_area(area)
    rutas = BASE_RUTAS_SIEMPRE
    for m in modulos:
        rutas += MODULOS.get(m, {}).get('rutas', ())
    return rutas


def _area_puede_acceder(area, path, method):
    if area == 'finanzas' and path == '/api/prestamos/masivos' and method == 'GET':
        return True
    return path.startswith(_rutas_permitidas_area(area))


def require_admin(f):
    """Decorador para proteger rutas que solo el área 'admin' puede usar."""
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if session.get('area_acceso', 'admin') != 'admin':
            return jsonify({'error': 'Solo un administrador puede hacer esto'}), 403
        return f(*args, **kwargs)
    return decorated_function


@app.before_request
def restringir_area_acceso():
    """Áreas restringidas (todo lo que no sea 'admin' y tenga permisos configurados)
    solo pueden usar el allowlist de rutas de sus módulos permitidos."""
    area = session.get('area_acceso')
    if request.path.startswith('/api/') and _modulos_permitidos_area(area) is not None:
        if not _area_puede_acceder(area, request.path, request.method):
            return jsonify({'error': 'No autorizado para esta sección'}), 403

@app.route('/login', methods=['GET'])
def login_page():
    """Página de login"""
    if 'user_id' in session:
        return redirect(url_for('index'))
    return render_template('login.html')

@app.route('/api/login', methods=['POST'])
def api_login():
    """Endpoint para autenticarse"""
    try:
        data = request.get_json()
        username = data.get('username', '').strip()
        password = data.get('password', '').strip()

        if not username or not password:
            return jsonify({'error': 'Usuario y contraseña requeridos'}), 400

        intentos_key = f'{request.remote_addr}:{username.lower()}'
        if db.login_bloqueado(intentos_key):
            return jsonify({'error': 'Demasiados intentos fallidos. Espera unos minutos e intenta de nuevo.'}), 429

        user = repo.get_usuario_by_login(username)
        if not user:
            db.registrar_intento_fallido(intentos_key)
            return jsonify({'error': 'Usuario o contraseña incorrectos'}), 401

        # Verificar contraseña (comparar contra hash). Un responsable sin acceso
        # al sistema no tiene password configurado: no puede iniciar sesión.
        stored_password = user.get('password') or ''
        if not stored_password or not check_password_hash(stored_password, password):
            db.registrar_intento_fallido(intentos_key)
            return jsonify({'error': 'Usuario o contraseña incorrectos'}), 401

        db.limpiar_intentos_fallidos(intentos_key)

        # Verificar que el usuario esté activo
        if user.get('estado') != 'activo':
            return jsonify({'error': 'Usuario inactivo'}), 403

        # Crear sesión
        session['user_id'] = user.get('id')
        session['username'] = user.get('nombre')
        session['email'] = user.get('email')
        session['area_acceso'] = user.get('area_acceso') or 'admin'

        return jsonify({
            'ok': True,
            'message': 'Autenticado correctamente',
            'user': {
                'id': user.get('id'),
                'nombre': user.get('nombre'),
                'email': user.get('email'),
                'area_acceso': session['area_acceso'],
                'modulos_permitidos': _modulos_permitidos_lista(session['area_acceso'])
            }
        }), 200

    except Exception as e:
        return _server_error(e)

@app.route('/logout', methods=['GET'])
def logout():
    """Cerrar sesión"""
    session.clear()
    return redirect(url_for('login_page'))


def _modulos_permitidos_lista(area):
    """None = sin restricción (admin ve todo). Si no, lista ordenada de módulos permitidos."""
    modulos = _modulos_permitidos_area(area)
    return sorted(modulos) if modulos is not None else None


@app.route('/api/user', methods=['GET'])
@require_api_login
def get_current_user():
    """Obtener información del usuario actual desde la sesión"""
    area = session.get('area_acceso', 'admin')
    return jsonify({
        'id': session.get('user_id'),
        'nombre': session.get('username'),
        'email': session.get('email'),
        'area_acceso': area,
        'modulos_permitidos': _modulos_permitidos_lista(area)
    }), 200

@app.route('/api/user/password', methods=['POST'])
@require_api_login
def change_own_password():
    """Permite al usuario autenticado (incluido el administrador) cambiar su propia contraseña."""
    try:
        d = request.json or {}
        current_password = (d.get('current_password') or '').strip()
        new_password = (d.get('new_password') or '').strip()

        if not current_password or not new_password:
            return jsonify({'error': 'Contraseña actual y nueva contraseña son requeridas'}), 400
        if len(new_password) < 6:
            return jsonify({'error': 'La nueva contraseña debe tener al menos 6 caracteres'}), 400

        usuario = repo.get_usuario(session['user_id'])
        if not usuario:
            return jsonify({'error': 'Usuario no encontrado'}), 404
        if not check_password_hash(usuario.get('password', ''), current_password):
            return jsonify({'error': 'La contraseña actual es incorrecta'}), 400

        repo.update_usuario(session['user_id'], {'password': generate_password_hash(new_password)})
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

@app.route('/firma/<int:id>')
def firma_page(id):
    """Página de firma digital - PÚBLICA (sin login requerido)"""
    return render_template('firma.html')

@app.route('/')
@require_login
def index():
    """Página principal - requiere login"""
    return render_template('index.html', css_v=_CSS_V, js_v=_JS_V)

@app.route('/equipo/<int:id>')
@require_login
def equipo_page(id):
    """Deep-link a un equipo específico — JS navega automáticamente al cargarse."""
    return render_template('index.html', css_v=_CSS_V, js_v=_JS_V)

# Qué módulo habilita cada clave de /api/init y /api/init/secondary — se usa
# para filtrar qué se consulta según los permisos del área del usuario.
_INIT_TASK_MODULO = {'equipos': 'equipos', 'usuarios': 'usuarios', 'prestamos': 'prestamos'}
# 'tipos' (tipos de equipo) es referencia usada por los dropdowns de equipos,
# además de administrarse en el módulo 'admin-tipos': se trae si cualquiera de los dos está permitido.
_TIPOS_MODULOS = ('equipos', 'admin-tipos')
_SECONDARY_TASK_MODULO = {
    'mantenimientos': 'mantenimientos', 'licencias': 'licencias', 'aplicativos': 'aplicativos',
    'celulares': 'celulares', 'simcards': 'simcards', 'asignaciones': 'asignaciones', 'masivos': 'prestamos',
}


@app.route('/api/init', methods=['GET'])
@require_api_login
def get_init_data():
    """Datos core: equipos, usuarios, préstamos, tipos, roles (5 queries, 2 olas de 3).

    Para un área restringida solo se consultan los datos de los módulos permitidos;
    el resto vuelve como lista vacía. `roles` (cargos) siempre se trae: es
    referencia liviana usada por varias pantallas (dropdowns, reportes).
    """
    try:
        modulos = _modulos_permitidos_area(session.get('area_acceso'))
        all_tasks = {
            'equipos':   repo.get_all_equipos,
            'usuarios':  repo.get_all_usuarios,
            'prestamos': repo.get_all_prestamos,
            'tipos':     repo.get_all_tipos_equipos,
        }
        def _permitido(k):
            if modulos is None:
                return True
            if k == 'tipos':
                return any(m in modulos for m in _TIPOS_MODULOS)
            return _INIT_TASK_MODULO[k] in modulos
        tasks = {k: fn for k, fn in all_tasks.items() if _permitido(k)}
        with ThreadPoolExecutor(max_workers=len(tasks) + 1) as executor:
            futures = {k: executor.submit(fn) for k, fn in tasks.items()}
            futures['roles'] = executor.submit(repo.get_all_roles)
            data = {k: f.result() for k, f in futures.items()}
        for k in all_tasks:
            data.setdefault(k, [])
        return jsonify(data)
    except Exception as e:
        return _server_error(e)


@app.route('/api/init/secondary', methods=['GET'])
@require_api_login
def get_secondary_data():
    """Datos secundarios: secciones que no bloquean el dashboard inicial (1 ola).

    Incluye `masivos` para que el arranque no necesite una cuarta petición: en
    serverless cada petición concurrente puede caer en una instancia fría distinta.
    Igual que en /api/init, un área restringida solo consulta sus módulos permitidos.
    """
    try:
        modulos = _modulos_permitidos_area(session.get('area_acceso'))
        all_tasks = {
            'mantenimientos': repo.get_all_mantenimientos,
            'licencias':      repo.get_all_licencias,
            'aplicativos':    repo.get_all_aplicativos,
            'celulares':      repo.get_all_celulares,
            'simcards':       repo.get_all_simcards,
            'asignaciones':   repo.get_all_asignaciones,
            'masivos':        repo.get_all_prestamos_masivos,
        }
        tasks = {k: fn for k, fn in all_tasks.items() if modulos is None or _SECONDARY_TASK_MODULO[k] in modulos}
        if not tasks:
            return jsonify({k: [] for k in all_tasks})
        with ThreadPoolExecutor(max_workers=len(tasks)) as executor:
            futures = {k: executor.submit(fn) for k, fn in tasks.items()}
            data = {k: f.result() for k, f in futures.items()}
        for k in all_tasks:
            data.setdefault(k, [])
        return jsonify(data)
    except Exception as e:
        return _server_error(e)


# ========== USUARIOS ==========
@app.route('/api/usuarios', methods=['GET'])
@require_api_login
def get_usuarios():
    try:
        return jsonify(repo.get_all_usuarios())
    except Exception as e:
        return _server_error(e)

@app.route('/api/usuarios/con-acceso', methods=['GET'])
@require_api_login
@require_admin
def get_usuarios_con_acceso():
    """Lista solo los usuarios con acceso real al aplicativo (password configurado),
    con el nombre del rol resuelto — para distinguirlos de los responsables simples
    que solo reciben equipos. Nunca expone el hash de contraseña."""
    try:
        roles_por_id = {r['id']: r['nombre'] for r in repo.get_all_roles()}
        con_acceso = [u for u in repo.get_all_usuarios() if u.get('area_acceso') != AREA_SIN_ACCESO]
        for u in con_acceso:
            u['rol_nombre'] = roles_por_id.get(u.get('rol_id')) or '—'
        return jsonify(con_acceso)
    except Exception as e:
        return _server_error(e)

@app.route('/api/usuarios/<int:id>', methods=['GET'])
@require_api_login
def get_usuario_detalle(id):
    """Detalle completo de un usuario (incluye campos de documentos: cedula, direccion, cargo, etc.)."""
    try:
        usuario = repo.get_usuario_sin_password(id)
        if not usuario:
            return jsonify({'error': 'Usuario no encontrado'}), 404
        return jsonify(usuario)
    except Exception as e:
        return _server_error(e)

@app.route('/api/usuarios', methods=['POST'])
@require_api_login
def create_usuario():
    try:
        d = request.json

        # Departamentos permitidos

        # La contraseña es opcional: un responsable al que solo se le asignan
        # equipos (nunca entra al aplicativo) se crea sin ella y sin acceso real.
        # Si se manda, sí se valida igual que antes y habilita área de acceso.
        password = (d.get('password') or '').strip()
        tiene_acceso = bool(password)
        if tiene_acceso and len(password) < 6:
            return jsonify({'error': 'Contraseña debe tener al menos 6 caracteres'}), 400

        # Resolver rol_id — el cargo es un dato organizacional independiente del
        # acceso al sistema, sigue siendo obligatorio para todos los responsables.
        rol_id = d.get('rol_id', None)
        if not rol_id and d.get('rol_nombre'):
            rol = repo.get_rol_by_nombre(d['rol_nombre'])
            if rol:
                rol_id = rol['id']

        if not rol_id:
            return jsonify({'error': 'Rol es requerido'}), 400

        rol_obj = repo.get_rol(rol_id)
        rol_dept = rol_obj.get('departamento', '') if rol_obj else ''
        departamento = d.get('departamento', '').strip() or rol_dept

        if not departamento or departamento not in DEPARTAMENTOS_VALIDOS:
            return jsonify({'error': f'Departamento inválido. Deben ser: {", ".join(DEPARTAMENTOS_VALIDOS)}'}), 400

        if tiene_acceso:
            if 'area_acceso' in d and session.get('area_acceso', 'admin') != 'admin':
                return jsonify({'error': 'Solo un administrador puede asignar el área de acceso'}), 403
            area_acceso = (d.get('area_acceso') or 'admin').strip().lower()
            if area_acceso != 'admin' and area_acceso not in _areas_acceso_existentes():
                return jsonify({'error': f"Área de acceso '{area_acceso}' no existe. Créala primero en Roles."}), 400
        else:
            # Sin contraseña no hay acceso real: el área de acceso que venga en
            # el request se ignora, nunca queda en 'admin' por defecto.
            area_acceso = AREA_SIN_ACCESO

        usuario_data = {
            'nombre': d['nombre'],
            'email': d['email'],
            'notification_email': d.get('notification_email', '') or None,
            'password': generate_password_hash(password) if tiene_acceso else None,
            'departamento': departamento,
            'telefono': d.get('telefono', ''),
            'estado': d.get('estado', 'activo'),
            'rol_id': rol_id,
            'area_acceso': area_acceso
        }

        result = repo.create_usuario(usuario_data)
        if isinstance(result, list) and len(result) > 0:
            usuario = result[0]
            usuario.pop('password', None)
            return jsonify(usuario), 201
        return jsonify(result), 201
    except Exception as e:
        if 'email' in str(e).lower():
            return jsonify({'error': 'El email ya existe'}), 400
        return _server_error(e)

@app.route('/api/usuarios/<int:id>', methods=['PUT'])
@require_api_login
def update_usuario(id):
    try:
        if not repo.get_usuario(id):
            return jsonify({'error': 'Usuario no encontrado'}), 404

        d = request.json or {}
        if not isinstance(d, dict):
            return jsonify({'error': 'Datos inválidos'}), 400

        if d.get('departamento') and d.get('departamento') not in DEPARTAMENTOS_VALIDOS:
            return jsonify({'error': f'Departamento inválido. Deben ser: {", ".join(DEPARTAMENTOS_VALIDOS)}'}), 400

        rol_id = d.get('rol_id', None)
        if not rol_id and d.get('rol_nombre'):
            rol = repo.get_rol_by_nombre(d['rol_nombre'])
            if rol:
                rol_id = rol['id']

        if rol_id and not repo.get_rol(rol_id):
            return jsonify({'error': f'Rol con ID {rol_id} no existe'}), 400

        # Update parcial: solo se escriben los campos que vienen en la petición.
        # Un campo ausente conserva su valor — nunca se sobrescribe con ''.
        update_data = {campo: d[campo] for campo in
                       ('nombre', 'email', 'departamento', 'telefono', 'estado') if campo in d}
        if 'notification_email' in d:
            update_data['notification_email'] = d.get('notification_email') or None

        # `quitar_acceso: true` revoca el acceso de alguien que lo tenía: vuelve
        # a ser un responsable simple (sin password, sin área de acceso real).
        if d.get('quitar_acceso'):
            if session.get('area_acceso', 'admin') != 'admin':
                return jsonify({'error': 'Solo un administrador puede quitar el acceso al sistema'}), 403
            update_data['password'] = None
            update_data['area_acceso'] = AREA_SIN_ACCESO
        else:
            if 'area_acceso' in d:
                if session.get('area_acceso', 'admin') != 'admin':
                    return jsonify({'error': 'Solo un administrador puede asignar el área de acceso'}), 403
                area_acceso = (d.get('area_acceso') or 'admin').strip().lower()
                if area_acceso != 'admin' and area_acceso not in _areas_acceso_existentes():
                    return jsonify({'error': f"Área de acceso '{area_acceso}' no existe. Créala primero en Roles."}), 400
                update_data['area_acceso'] = area_acceso

            if (d.get('password') or '').strip():
                # Asignar/cambiar la contraseña de un usuario es tan sensible como
                # su área de acceso: solo un administrador puede hacerlo desde aquí.
                # El propio usuario cambia su contraseña por /api/cambiar-password,
                # que sí exige la contraseña actual.
                if session.get('area_acceso', 'admin') != 'admin':
                    return jsonify({'error': 'Solo un administrador puede asignar contraseña a otro usuario'}), 403
                password = d['password'].strip()
                if len(password) < 6:
                    return jsonify({'error': 'Contraseña debe tener al menos 6 caracteres'}), 400
                update_data['password'] = generate_password_hash(password)
                # Si antes era un responsable sin acceso y ahora se le da contraseña
                # sin especificar área, queda como admin (igual que al crear).
                if 'area_acceso' not in update_data:
                    usuario_actual = repo.get_usuario(id)
                    if not usuario_actual or usuario_actual.get('area_acceso') == AREA_SIN_ACCESO:
                        update_data['area_acceso'] = 'admin'

        if rol_id:
            update_data['rol_id'] = rol_id

        if not update_data:
            return jsonify({'error': 'Sin campos para actualizar'}), 400

        result = repo.update_usuario(id, update_data)
        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"No se pudo actualizar: {result['error']}"}), 400

        usuario = result[0] if isinstance(result, list) and result else {}
        usuario.pop('password', None)
        return jsonify(usuario)
    except Exception as e:
        return _server_error(e)

@app.route('/api/usuarios/<int:id>', methods=['DELETE'])
@require_api_login
def delete_usuario(id):
    """Elimina un responsable solo si no tiene historial.

    Las tablas que apuntan a usuarios.id no tienen ON DELETE, así que Postgres
    rechaza el borrado en cuanto el responsable ha tenido un activo, un préstamo
    o un documento. Se comprueba antes para poder explicar el motivo en vez de
    devolver un error genérico.
    """
    try:
        if not repo.get_usuario(id):
            return jsonify({'error': 'Usuario no encontrado'}), 404

        dependencias = repo.count_usuario_dependencias(id)
        if dependencias:
            etiquetas = dict(repo.USUARIO_DEPENDENCIAS)
            detalle = ', '.join(f"{n} {etiquetas.get(tabla, tabla)}"
                                for tabla, n in dependencias.items())
            return jsonify({
                'error': f'No se puede eliminar: el responsable tiene {detalle}. '
                         'Desactívalo para conservar el historial.',
                'dependencias': dependencias,
                'sugerencia': 'desactivar'
            }), 409

        result = repo.delete_usuario(id)
        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"No se pudo eliminar: {result['error']}"}), 409
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

# ── Documentos ─────────────────────────────────────────────────────────────────

@app.route('/api/tipos_documento', methods=['GET'])
@require_api_login
def get_tipos_documento():
    try:
        return jsonify(repo.get_all_tipos_documento())
    except Exception as e:
        return _server_error(e)


@app.route('/api/usuarios/<int:id>/documentos', methods=['GET'])
@require_api_login
def get_documentos_usuario(id):
    try:
        return jsonify(repo.get_documentos_by_usuario(id))
    except Exception as e:
        return _server_error(e)


@app.route('/api/usuarios/<int:id>/documentos/generar', methods=['POST'])
@require_api_login
def generar_documento_usuario(id):
    try:
        usuario = repo.get_usuario(id)
        if not usuario:
            return jsonify({'error': 'Usuario no encontrado'}), 404

        d = request.json or {}
        tipo_documento_id = d.get('tipo_documento_id')
        datos_adicionales = d.get('datos_adicionales') or {}
        if not tipo_documento_id:
            return jsonify({'error': 'tipo_documento_id es requerido'}), 400

        tipo_doc = repo.get_tipo_documento(tipo_documento_id)
        if not tipo_doc:
            return jsonify({'error': 'Tipo de documento no encontrado'}), 404

        actualizacion_usuario = {
            k: v for k, v in datos_adicionales.items()
            if k in CAMPOS_PERSONA_ACTUALIZABLES and v not in (None, '')
        }
        perfil_no_actualizado = False
        if actualizacion_usuario:
            resultado_update = repo.update_usuario(id, actualizacion_usuario)
            if isinstance(resultado_update, dict) and resultado_update.get('error'):
                perfil_no_actualizado = True
                print(f"[WARN] No se pudo guardar en el perfil del usuario {id} los campos {list(actualizacion_usuario)}: {resultado_update['error']}", flush=True)
            else:
                usuario.update(actualizacion_usuario)

        metodo = tipo_doc['metodo_generacion']
        if metodo not in ('overlay_pdf', 'plantilla_docx'):
            return jsonify({'error': f"Método '{metodo}' aún no soportado"}), 400

        plantilla_bytes = supabase_storage_download(tipo_doc['plantilla_path'])
        if not plantilla_bytes:
            return jsonify({'error': 'No se pudo descargar la plantilla del documento'}), 500

        hoy = date.today()
        datos = {**usuario, **datos_adicionales,
                 'dia_firma': hoy.day, 'mes_firma': MESES_ES[hoy.month - 1], 'anio_firma': hoy.year}

        if metodo == 'overlay_pdf':
            documento_bytes = _overlay_pdf_bytes(plantilla_bytes, tipo_doc.get('coordenadas'), datos)
            extension = 'pdf'
        else:
            documento_bytes = _plantilla_docx_bytes(plantilla_bytes, datos)
            extension = 'docx'

        nombre_archivo = f"{tipo_documento_id}_{int(datetime.now().timestamp())}.{extension}"
        archivo_url = supabase_storage_upload(documento_bytes, f"documentos_generados/{id}/{nombre_archivo}")
        if not archivo_url:
            return jsonify({'error': 'No se pudo subir el documento generado'}), 500

        registro = repo.create_documento_generado({
            'usuario_id': id,
            'tipo_documento_id': tipo_documento_id,
            'datos_adicionales': datos_adicionales,
            'archivo_url': archivo_url,
            'generado_por': session.get('username')
        })
        resultado = registro[0] if isinstance(registro, list) and registro else registro
        if isinstance(resultado, dict) and perfil_no_actualizado:
            resultado['advertencia'] = 'El documento se generó, pero no se pudo guardar el valor ingresado en el perfil del usuario (revisa el formato del campo).'
        return jsonify(resultado), 201
    except Exception as e:
        return _server_error(e)

# Tipos de equipos ahora se cargan desde BD (tipos_equipos)
# Ver endpoints /api/tipos-equipos para CRUD

@app.route('/api/equipos', methods=['GET'])
@require_api_login
def get_equipos():
    try:
        return jsonify(repo.get_all_equipos())
    except Exception as e:
        return _server_error(e)


# Tope de filas por exportación: acota memoria y tiempo de la lambda.
MAX_EQUIPOS_EXPORTACION = 2000


@app.route('/api/equipos/exportar-pdf', methods=['POST'])
@require_api_login
def exportar_equipos_pdf():
    """Genera el PDF del listado de equipos filtrado en el cliente.

    Recibe los IDs ya filtrados y relee las filas de la base: el PDF no se
    construye con lo que el navegador tenga cacheado.
    """
    try:
        payload = request.get_json(silent=True) or {}
        ids = payload.get('ids')
        if not isinstance(ids, list) or not ids:
            return jsonify({'error': 'No se recibió ningún equipo para exportar'}), 400
        if len(ids) > MAX_EQUIPOS_EXPORTACION:
            return jsonify({'error': f'Demasiados equipos ({len(ids)}). Filtra hasta '
                                     f'{MAX_EQUIPOS_EXPORTACION} como máximo.'}), 413

        equipos = repo.get_equipos_by_ids(ids)
        if not equipos:
            return jsonify({'error': 'No se encontraron los equipos solicitados'}), 404

        usuarios = {u['id']: u.get('nombre') or '—' for u in repo.get_all_usuarios()}

        filtros = payload.get('filtros') or []
        if not isinstance(filtros, list):
            filtros = []

        pdf = _listado_equipos_pdf_bytes(equipos, usuarios, filtros[:12])
        nombre = f"equipos_{date.today().isoformat()}.pdf"
        return app.response_class(pdf, mimetype='application/pdf', headers={
            'Content-Disposition': f'attachment; filename="{nombre}"',
            'Content-Length': str(len(pdf)),
        })
    except Exception as e:
        return _server_error(e)

@app.route('/api/tipos-equipos', methods=['GET'])
@require_api_login
def get_tipos_equipos():
    try:
        return jsonify(repo.get_all_tipos_equipos()), 200
    except Exception as e:
        return jsonify([]), 200

@app.route('/api/tipos-equipos', methods=['POST'])
@require_api_login
def create_tipo_equipo():
    try:
        data = request.json
        nombre = data.get('nombre', '').strip()
        descripcion = data.get('descripcion', '')
        serial_prefix = data.get('serial_prefix') or None
        if not nombre:
            return jsonify({'error': 'El nombre es requerido'}), 400
        result = repo.create_tipo_equipo(nombre, descripcion, serial_prefix)
        if isinstance(result, list) and len(result) > 0:
            cache_invalidate('tipos_equipos')
            return jsonify(result[0]), 201
        return jsonify(result), 201
    except Exception as e:
        if 'unique' in str(e).lower():
            return jsonify({'error': 'Este tipo de equipo ya existe'}), 400
        return _server_error(e)

# Tope de generación por lote: evita insertar cantidades desproporcionadas por error.
MAX_RESERVAS_POR_LOTE = 2000


@app.route('/api/etiquetas/generar-reserva', methods=['POST'])
@require_api_login
@require_admin
def generar_etiquetas_reserva():
    """Crea equipos 'Reserva' con serial correlativo, listos para imprimir en lote
    y usar después (editando nombre/marca) cuando llegue el activo real."""
    try:
        data = request.json or {}
        try:
            tipo_id = int(data.get('tipo_id'))
            cantidad = int(data.get('cantidad'))
        except (TypeError, ValueError):
            return jsonify({'error': 'tipo_id y cantidad deben ser números'}), 400

        if cantidad < 1 or cantidad > MAX_RESERVAS_POR_LOTE:
            return jsonify({'error': f'La cantidad debe estar entre 1 y {MAX_RESERVAS_POR_LOTE}'}), 400

        tipo = repo.get_tipo_equipo(tipo_id)
        if not tipo:
            return jsonify({'error': 'Tipo de equipo no encontrado'}), 404

        prefix = (tipo.get('serial_prefix') or '').strip().upper()
        if not prefix:
            return jsonify({'error': 'Este tipo no tiene prefijo de serial configurado (asígnalo en Tipos de Equipos)'}), 400

        patron = re.compile(rf'^{re.escape(prefix)}(\d+)$', re.IGNORECASE)
        existentes = repo.get_seriales_by_prefix(prefix)
        numeros = [int(m.group(1)) for s in existentes if (m := patron.match(s))]
        ultimo = max(numeros) if numeros else 0

        today = date.today().isoformat()
        nuevos_equipos = []
        for i in range(1, cantidad + 1):
            num = ultimo + i
            nuevos_equipos.append({
                'nombre': 'Reserva',
                'tipo_id': tipo_id,
                'serial': f'{prefix}{num:04d}',
                'estado': 'bueno',
                'disponibilidad': 'Disponible',
            })

        creados = repo.create_equipos_bulk(nuevos_equipos)
        if not creados:
            return jsonify({'error': 'No se pudieron crear los equipos de reserva'}), 500

        repo.create_hoja_vida_bulk([{
            'equipo_id': eq['id'],
            'tipo': 'adquisicion',
            'titulo': 'Registro inicial',
            'descripcion': 'Serial de reserva',
            'fecha': today,
            'responsable': session.get('username', 'Sistema'),
        } for eq in creados if eq.get('id')])

        return jsonify({
            'ok': True,
            'creados': len(creados),
            'primer_serial': nuevos_equipos[0]['serial'],
            'ultimo_serial': nuevos_equipos[-1]['serial'],
        }), 201
    except Exception as e:
        return _server_error(e)


@app.route('/api/tipos-equipos/<int:id>', methods=['PUT'])
@require_api_login
def update_tipo_equipo(id):
    try:
        if not repo.get_tipo_equipo(id):
            return jsonify({'error': 'Tipo de equipo no encontrado'}), 404
        data = request.json or {}
        if not isinstance(data, dict):
            return jsonify({'error': 'Datos inválidos'}), 400
        nombre = data.get('nombre', '').strip()
        descripcion = data.get('descripcion', '')
        serial_prefix = data.get('serial_prefix') or None
        if not nombre:
            return jsonify({'error': 'El nombre es requerido'}), 400
        result = repo.update_tipo_equipo(id, nombre, descripcion, serial_prefix)
        if isinstance(result, dict) and result.get('error'):
            return jsonify(result), 400
        cache_invalidate('tipos_equipos')
        updated = result[0] if isinstance(result, list) and result else None
        return jsonify(updated or {'id': id, 'nombre': nombre, 'descripcion': descripcion}), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/tipos-equipos/<int:id>', methods=['DELETE'])
@require_api_login
def delete_tipo_equipo(id):
    try:
        if not repo.get_tipo_equipo(id):
            return jsonify({'error': 'Tipo de equipo no encontrado'}), 404
        result = repo.delete_tipo_equipo(id)
        cache_invalidate('tipos_equipos')
        return _respuesta_borrado(result, 'el tipo de equipo')
    except Exception as e:
        return _server_error(e)

# ========== ENTREGA LIBRO ==========
@app.route('/api/entregas-libro', methods=['GET'])
@require_api_login
def get_entregas_libro():
    try:
        return jsonify(repo.get_all_entregas_libro())
    except Exception as e:
        return _server_error(e)

@app.route('/api/entregas-libro', methods=['POST'])
@require_api_login
def create_entrega_libro():
    try:
        nombres = request.form.get('nombres', '').strip()
        apellidos = request.form.get('apellidos', '').strip()
        correo = request.form.get('correo', '').strip()
        telefono = request.form.get('telefono', '').strip()
        identificacion = request.form.get('identificacion', '').strip()
        firma_file = request.files.get('firma')
        foto_file = request.files.get('foto')

        if not all([nombres, apellidos, correo, telefono, identificacion]):
            return jsonify({'error': 'Todos los campos son requeridos'}), 400
        if not firma_file or not foto_file:
            return jsonify({'error': 'La firma y la foto son requeridas'}), 400

        firma_content = firma_file.read()
        foto_content = foto_file.read()
        if not firma_content or not foto_content:
            return jsonify({'error': 'La firma o la foto están vacías'}), 400

        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        carpeta = f"entregas_libro/{identificacion}_{timestamp}"
        firma_url = supabase_storage_upload(firma_content, f"{carpeta}/firma.jpg")
        foto_url = supabase_storage_upload(foto_content, f"{carpeta}/foto.jpg")
        if not firma_url or not foto_url:
            return jsonify({'error': 'Error al subir la firma o la foto'}), 500

        result = repo.create_entrega_libro({
            'nombres': nombres,
            'apellidos': apellidos,
            'correo': correo,
            'telefono': telefono,
            'identificacion': identificacion,
            'firma_url': firma_url,
            'foto_url': foto_url,
            'registrado_por': session.get('user_id')
        })
        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': str(result.get('error'))}), 500
        created = result[0] if isinstance(result, list) and result else result
        return jsonify(created), 201
    except Exception as e:
        return _server_error(e)

@app.route('/api/entregas-libro/<int:id>', methods=['DELETE'])
@require_api_login
def delete_entrega_libro(id):
    try:
        if not repo.get_entrega_libro(id):
            return jsonify({'error': 'Registro no encontrado'}), 404
        result = repo.delete_entrega_libro(id)
        return _respuesta_borrado(result, 'el registro')
    except Exception as e:
        return _server_error(e)

@app.route('/api/equipos/<int:id>', methods=['GET'])
@require_api_login
def get_equipo(id):
    try:
        equipo = repo.get_equipo(id)
        if equipo:
            return jsonify(equipo)
        return jsonify({'error': 'No encontrado'}), 404
    except Exception as e:
        return _server_error(e)

@app.route('/api/equipos', methods=['POST'])
@require_api_login
def create_equipo():
    try:
        d = request.json
        tipo_nombre = d['tipo']

        tipo_obj = repo.get_tipo_by_nombre(tipo_nombre)
        tipo_id = tipo_obj['id'] if tipo_obj else None

        fecha_adquisicion = d.get('fecha_adquisicion', '')
        fecha_ingreso = d.get('fecha_ingreso', '')

        equipo_data = {
            'nombre': d['nombre'],
            'tipo_id': tipo_id,
            'marca': d.get('marca', ''),
            'modelo': d.get('modelo', ''),
            'serial': d.get('serial', ''),
            'estado': d.get('estado', 'bueno'),
            'disponibilidad': d.get('disponibilidad', 'Disponible'),
            'usuario_id': d.get('usuario_id', None),
            'fecha_adquisicion': fecha_adquisicion if fecha_adquisicion else None,
            'valor': d.get('valor', 0),
            'descripcion': d.get('descripcion', ''),
            'num_factura': d.get('num_factura', ''),
            'nombre_proveedor': d.get('nombre_proveedor', ''),
            'nombre_empresa': d.get('nombre_empresa', ''),
            'fecha_ingreso': fecha_ingreso if fecha_ingreso else None
        }

        equipo_result = repo.create_equipo(equipo_data)

        if isinstance(equipo_result, list) and len(equipo_result) > 0:
            equipo_id = equipo_result[0]['id']
            repo.create_hoja_vida({
                'equipo_id': equipo_id,
                'tipo': 'adquisicion',
                'titulo': 'Registro inicial',
                'descripcion': d.get('descripcion', 'Equipo registrado en sistema'),
                'fecha': date.today().isoformat(),
                'responsable': 'Sistema'
            })
            return jsonify(equipo_result[0]), 201

        return jsonify(equipo_result), 201
    except Exception as e:
        if 'serial' in str(e).lower():
            return jsonify({'error': 'El serial ya existe'}), 400
        return _server_error(e)

@app.route('/api/equipos/<int:id>', methods=['PUT'])
@require_api_login
def update_equipo(id):
    try:
        if not repo.get_equipo(id):
            return jsonify({'error': 'Equipo no encontrado'}), 404
        
        d = request.json or {}
        
        if not isinstance(d, dict):
            return jsonify({'error': 'Datos inválidos'}), 400
        
        tipo_nombre = d.get('tipo')
        tipo_id = None
        if tipo_nombre:
            tipo_obj = repo.get_tipo_by_nombre(tipo_nombre)
            if tipo_obj:
                tipo_id = tipo_obj['id']
            else:
                return jsonify({'error': f'Tipo de equipo "{tipo_nombre}" no existe'}), 400

        # Update parcial: un campo que no venga en la petición conserva su valor.
        # Evita que un formulario incompleto borre datos ya guardados.
        update_data = {campo: d[campo] for campo in
                       ('nombre', 'marca', 'modelo', 'serial', 'estado', 'disponibilidad',
                        'valor', 'descripcion', 'num_factura', 'nombre_proveedor',
                        'nombre_empresa', 'usuario_id') if campo in d}
        if tipo_nombre:
            update_data['tipo_id'] = tipo_id
        for campo in ('fecha_adquisicion', 'fecha_ingreso'):
            if campo in d:
                update_data[campo] = d[campo] or None

        if not update_data:
            return jsonify({'error': 'Sin campos para actualizar'}), 400

        result = repo.update_equipo(id, update_data)
        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"No se pudo actualizar: {result['error']}"}), 400
        return jsonify(result[0] if isinstance(result, list) and result else {})
    except Exception as e:
        return _server_error(e)

@app.route('/api/equipos/<int:id>', methods=['DELETE'])
@require_api_login
def delete_equipo(id):
    try:
        if not repo.get_equipo(id):
            return jsonify({'error': 'Equipo no encontrado'}), 404
        return _respuesta_borrado(repo.delete_equipo(id), 'el equipo')
    except Exception as e:
        return _server_error(e)

# ========== ROLES DE EMPRESA ==========
@app.route('/api/roles', methods=['GET'])
@require_api_login
def get_roles():
    try:
        return jsonify(repo.get_all_roles()), 200
    except Exception as e:
        return jsonify([]), 200

@app.route('/api/roles', methods=['POST'])
@require_api_login
def create_rol():
    """Crear nuevo rol"""
    try:
        data = request.json
        nombre = data.get('nombre', '').strip()
        descripcion = data.get('descripcion', '')
        departamento = data.get('departamento', '')
        
        
        if not nombre:
            return jsonify({'error': 'El nombre es requerido'}), 400
        
        if not departamento or departamento not in DEPARTAMENTOS_VALIDOS:
            return jsonify({'error': f'Departamento inválido. Deben ser: {", ".join(DEPARTAMENTOS_VALIDOS)}'}), 400
        
        result = repo.create_rol({
            'nombre': nombre,
            'descripcion': descripcion,
            'departamento': departamento
        })

        if isinstance(result, list) and len(result) > 0:
            return jsonify(result[0]), 201
        return jsonify(result), 201
    except Exception as e:
        if 'unique' in str(e).lower():
            return jsonify({'error': 'Este rol ya existe'}), 400
        return _server_error(e)

@app.route('/api/roles/<int:id>', methods=['PUT'])
@require_api_login
def update_rol(id):
    """Actualizar rol"""
    try:
        if not repo.get_rol(id):
            return jsonify({'error': 'Rol no encontrado'}), 404

        data = request.json or {}
        
        if not isinstance(data, dict):
            return jsonify({'error': 'Datos inválidos'}), 400
        
        nombre = data.get('nombre', '').strip()
        descripcion = data.get('descripcion', '')
        departamento = data.get('departamento', '')
        
        
        if not nombre:
            return jsonify({'error': 'El nombre es requerido'}), 400
        
        if departamento and departamento not in DEPARTAMENTOS_VALIDOS:
            return jsonify({'error': f'Departamento inválido. Deben ser: {", ".join(DEPARTAMENTOS_VALIDOS)}'}), 400
        
        update_data = {
            'nombre': nombre,
            'descripcion': descripcion
        }
        
        if departamento:
            update_data['departamento'] = departamento
        
        result = repo.update_rol(id, update_data)

        if isinstance(result, dict) and result.get('error'):
            return jsonify(result), 400

        updated = result[0] if isinstance(result, list) and result else None
        return jsonify(updated or {'id': id, 'nombre': nombre, 'descripcion': descripcion, 'departamento': departamento}), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/roles/<int:id>', methods=['DELETE'])
@require_api_login
def delete_rol(id):
    try:
        if not repo.get_rol(id):
            return jsonify({'error': 'Rol no encontrado'}), 404
        return _respuesta_borrado(repo.delete_rol(id), 'el cargo')
    except Exception as e:
        return _server_error(e)

# ========== ÁREAS DE ACCESO Y PERMISOS ==========
# "Área de acceso" = qué puede ver/usar un usuario que no sea administrador.
# El admin ('area_acceso'='admin') nunca pasa por esto: siempre ve y modifica todo.

def _areas_acceso_existentes() -> list:
    return sorted({f['area_acceso'] for f in repo.get_all_permisos_modulo()})

@app.route('/api/permisos', methods=['GET'])
@require_api_login
def get_permisos():
    """Catálogo de módulos + matriz de permisos por área, para la pantalla de administración."""
    try:
        filas = repo.get_all_permisos_modulo()
        areas = {}
        for f in filas:
            areas.setdefault(f['area_acceso'], []).append(f['modulo'])
        return jsonify({
            'modulos': [{'key': k, 'label': v['label']} for k, v in MODULOS.items()],
            'areas': areas
        })
    except Exception as e:
        return _server_error(e)

@app.route('/api/permisos/<area>', methods=['PUT'])
@require_api_login
@require_admin
def set_permisos_area(area):
    """Reemplaza los módulos permitidos de un área (la crea si no existía)."""
    try:
        area = area.strip().lower()
        if not area or area == 'admin':
            return jsonify({'error': "El área 'admin' no se puede restringir"}), 400
        d = request.json or {}
        modulos = [m for m in d.get('modulos', []) if m in MODULOS]
        repo.set_permisos_area(area, modulos)
        return jsonify({'ok': True, 'area_acceso': area, 'modulos': modulos})
    except Exception as e:
        return _server_error(e)

@app.route('/api/permisos/<area>', methods=['DELETE'])
@require_api_login
@require_admin
def delete_permisos_area(area):
    """Elimina un área de acceso por completo (deja de existir como opción asignable)."""
    try:
        area = area.strip().lower()
        if any(u.get('area_acceso') == area for u in repo.get_all_usuarios()):
            return jsonify({'error': 'Hay usuarios asignados a esta área: reasígnalos antes de eliminarla'}), 409
        repo.delete_area_permisos(area)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

# ========== MANTENIMIENTOS ==========
@app.route('/api/mantenimientos', methods=['GET'])
@require_api_login
def get_all_mantenimientos():
    try:
        return jsonify(repo.get_all_mantenimientos())
    except Exception as e:
        return _server_error(e)

@app.route('/api/equipos/<int:id>/mantenimientos', methods=['GET'])
@require_api_login
def get_mants_equipo(id):
    try:
        return jsonify(repo.get_mantenimientos_by_equipo(id))
    except Exception as e:
        return _server_error(e)

@app.route('/api/mantenimientos', methods=['POST'])
@require_api_login
def create_mantenimiento():
    try:
        d = request.json
        
        # Validar enums
        
        if d.get('tipo') not in TIPOS_MANTENIMIENTO:
            return jsonify({'error': f'Tipo inválido. Debe ser uno de: {", ".join(TIPOS_MANTENIMIENTO)}'}), 400
        if d.get('estado', 'completado') not in ESTADOS_MANTENIMIENTO:
            return jsonify({'error': f'Estado inválido. Debe ser uno de: {", ".join(ESTADOS_MANTENIMIENTO)}'}), 400
        
        mant_result = repo.create_mantenimiento({
            'equipo_id': d['equipo_id'],
            'tipo': d['tipo'],
            'descripcion': d['descripcion'],
            'fecha': d['fecha'],
            'tecnico': d.get('tecnico', ''),
            'costo': d.get('costo', 0),
            'estado': d.get('estado', 'completado'),
            'proxima_revision': d.get('proxima_revision') or None
        })

        repo.create_hoja_vida({
            'equipo_id': d['equipo_id'],
            'tipo': 'mantenimiento',
            'titulo': f"Mant. {d['tipo']}: {d['descripcion'][:60]}",
            'descripcion': d.get('descripcion', ''),
            'fecha': d['fecha'],
            'responsable': d.get('tecnico', '')
        })
        
        # Retornar ID del mantenimiento creado
        if isinstance(mant_result, list) and len(mant_result) > 0:
            return jsonify({'id': mant_result[0].get('id'), 'ok': True}), 201
        elif isinstance(mant_result, dict) and 'id' in mant_result:
            return jsonify({'id': mant_result.get('id'), 'ok': True}), 201
        else:
            return jsonify({'ok': True}), 201
    except Exception as e:
        return _server_error(e)

@app.route('/api/mantenimientos/<int:id>', methods=['PUT'])
@require_api_login
def update_mantenimiento(id):
    try:
        if not repo.get_mantenimiento(id):
            return jsonify({'error': 'Mantenimiento no encontrado'}), 404
        
        d = request.json or {}
        
        if not isinstance(d, dict):
            return jsonify({'error': 'Datos inválidos'}), 400
        
        # Validar estados de mantenimiento
        if d.get('estado') and d.get('estado') not in ESTADOS_MANTENIMIENTO:
            return jsonify({'error': f'Estado inválido. Debe ser uno de: {", ".join(ESTADOS_MANTENIMIENTO)}'}), 400
        
        # Validar tipo de mantenimiento
        if d.get('tipo') and d.get('tipo') not in TIPOS_MANTENIMIENTO:
            return jsonify({'error': f'Tipo inválido. Debe ser uno de: {", ".join(TIPOS_MANTENIMIENTO)}'}), 400
        
        result = repo.update_mantenimiento(id, {
            'tipo': d['tipo'],
            'descripcion': d['descripcion'],
            'fecha': d['fecha'],
            'tecnico': d.get('tecnico', ''),
            'costo': d.get('costo', 0),
            'estado': d.get('estado', 'completado'),
            'proxima_revision': d.get('proxima_revision') or None
        })

        if isinstance(result, list) and len(result) > 0:
            return jsonify(result[0]), 200

        if isinstance(result, list):
            updated = repo.get_mantenimiento(id)
            if updated:
                return jsonify(updated), 200

        return jsonify({'ok': True}), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/mantenimientos/<int:id>', methods=['DELETE'])
@require_api_login
def delete_mantenimiento(id):
    try:
        if not repo.get_mantenimiento(id):
            return jsonify({'error': 'Mantenimiento no encontrado'}), 404
        repo.delete_mantenimiento(id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

# ========== HOJA DE VIDA ==========
@app.route('/api/equipos/<int:id>/hoja_vida', methods=['GET'])
@require_api_login
def get_hoja_vida(id):
    try:
        return jsonify(repo.get_hoja_vida_by_equipo(id))
    except Exception as e:
        return _server_error(e)

@app.route('/api/equipos/<int:id>/hoja_vida', methods=['POST'])
@require_api_login
def add_hoja_vida(id):
    try:
        d = request.json
        result = repo.create_hoja_vida({
            'equipo_id': id,
            'tipo': d['tipo'],
            'titulo': d['titulo'],
            'descripcion': d.get('descripcion', ''),
            'fecha': d['fecha'],
            'responsable': d.get('responsable', '')
        })
        if isinstance(result, list) and len(result) > 0:
            return jsonify(result[0]), 201
        return jsonify(result), 201
    except Exception as e:
        return _server_error(e)

@app.route('/api/hoja_vida/<int:id>', methods=['PATCH'])
@require_api_login
def update_hoja_vida(id):
    try:
        d = request.json
        allowed = ('tipo', 'titulo', 'descripcion', 'fecha', 'responsable')
        data = {k: d[k] for k in allowed if k in d}
        if not data:
            return jsonify({'error': 'Sin campos para actualizar'}), 400
        repo.update_hoja_vida(id, data)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)


@app.route('/api/hoja_vida/<int:id>', methods=['DELETE'])
@require_api_login
def delete_hoja_vida(id):
    try:
        repo.delete_hoja_vida(id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

TIPOS_ADJUNTO = ['factura', 'garantia', 'foto', 'informe', 'otro']


@app.route('/api/equipos/<int:id>/adjuntos', methods=['GET'])
@require_api_login
def get_adjuntos_equipo(id):
    try:
        return jsonify(repo.get_adjuntos_by_equipo(id))
    except Exception as e:
        return _server_error(e)


@app.route('/api/equipos/<int:id>/adjuntos', methods=['POST'])
@require_api_login
def upload_adjunto_equipo(id):
    try:
        d = request.json or {}
        img_b64 = d.get('img', '')
        ext = d.get('ext', 'jpg').lower()
        tipo = d.get('tipo', 'otro')
        nombre_archivo = d.get('nombre_archivo') or None
        if ext not in ['jpg', 'jpeg', 'png', 'webp', 'heic', 'pdf']:
            ext = 'jpg'
        if tipo not in TIPOS_ADJUNTO:
            tipo = 'otro'
        if not img_b64:
            return jsonify({'error': 'Sin archivo'}), 400
        img_content = base64.b64decode(img_b64)
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        img_path = f"adjuntos/{tipo}/equipo_{id}_{timestamp}.{ext}"
        img_url = supabase_storage_upload(img_content, img_path)
        if not img_url:
            return jsonify({'error': 'Error al subir archivo'}), 500
        adjunto = repo.create_adjunto(id, tipo, img_url, nombre_archivo)
        return jsonify({'ok': True, 'adjunto': adjunto})
    except Exception as e:
        return _server_error(e)


@app.route('/api/adjuntos/<int:id>', methods=['DELETE'])
@require_api_login
def delete_adjunto_equipo(id):
    try:
        adjunto = repo.get_adjunto(id)
        if not adjunto:
            return jsonify({'error': 'Adjunto no encontrado'}), 404
        url = adjunto.get('url') or ''
        prefix = f"{SUPABASE_URL}/storage/v1/object/public/{SUPABASE_STORAGE_BUCKET}/"
        if url.startswith(prefix):
            supabase_storage_delete(url[len(prefix):])
        repo.delete_adjunto(id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)


@app.route('/api/equipos/<int:id>/foto', methods=['POST'])
@require_api_login
def upload_foto_equipo(id):
    try:
        d = request.json or {}
        img_b64 = d.get('img', '')
        ext = d.get('ext', 'jpg').lower()
        if ext not in ['jpg', 'jpeg', 'png', 'webp']:
            ext = 'jpg'
        if not img_b64:
            return jsonify({'error': 'Sin imagen'}), 400
        img_content = base64.b64decode(img_b64)
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        img_path = f"fotos_equipo/equipo_{id}_{timestamp}.{ext}"
        img_url = supabase_storage_upload(img_content, img_path)
        if not img_url:
            return jsonify({'error': 'Error al subir foto'}), 500
        repo.update_equipo_foto(id, img_url)
        return jsonify({'ok': True, 'url': img_url})
    except Exception as e:
        return _server_error(e)

@app.route('/api/equipos/<int:id>/foto', methods=['DELETE'])
@require_api_login
def delete_foto_equipo(id):
    try:
        eq = repo.get_equipo(id)
        if not eq:
            return jsonify({'error': 'Equipo no encontrado'}), 404
        foto_url = eq.get('foto_url') or ''
        if foto_url:
            prefix = f"{SUPABASE_URL}/storage/v1/object/public/{SUPABASE_STORAGE_BUCKET}/"
            if foto_url.startswith(prefix):
                file_path = foto_url[len(prefix):]
                supabase_storage_delete(file_path)
        repo.update_equipo_foto(id, None)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

# ========== PRÉSTAMOS ==========
@app.route('/api/prestamos', methods=['GET'])
@require_api_login
def get_prestamos():
    try:
        return jsonify(repo.get_all_prestamos())
    except Exception as e:
        return _server_error(e)

@app.route('/api/prestamos/<int:id>', methods=['GET'])
def get_prestamo(id):
    """Público — usado por la página de firma. Requiere firma_token válido."""
    try:
        loan = repo.get_prestamo(id)
        if loan is None:
            return _rechazo_publico()
        if not _token_publico_valido(loan, _token_de_request()):
            return _rechazo_publico()
        return jsonify(loan)
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/<int:id>/fotos', methods=['GET'])
@require_api_login
def get_prestamo_fotos(id):
    """Devuelve solo las URLs de fotos/firma de un préstamo. Query mínima."""
    try:
        return jsonify(repo.get_prestamo_fotos(id))
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/<int:id>/detalle', methods=['GET'])
@require_api_login
def get_prestamo_detalle(id):
    """Get detailed loan information including timeline"""
    try:
        loan = repo.get_prestamo(id)
        if loan is None:
            return jsonify({'error': 'Préstamo no encontrado'}), 404

        # get_prestamo ya enriqueció equipo y usuario en paralelo; reutilizamos esos datos
        # sin hacer 2 queries extra a Supabase.
        loan['equipo'] = {
            'id': loan.get('equipo_id'),
            'nombre': loan.get('equipo_nombre', 'Equipo desconocido'),
            'tipo': loan.get('equipo_tipo', ''),
            'serialno': loan.get('equipo_serialno', ''),
        }
        loan['usuario'] = {
            'id': loan.get('usuario_id'),
            'nombre': loan.get('usuario_nombre', 'Usuario desconocido'),
            'email': loan.get('usuario_email', ''),
            'telefono': loan.get('usuario_telefono', ''),
            'departamento': '',
        }
        
        # Construir timeline de estados
        timeline = []
        
        # Estado: Solicitado
        if loan.get('fecha_prestamo'):
            timeline.append({
                'estado': 'solicitado',
                'fecha': loan.get('fecha_prestamo'),
                'icono': '📋',
                'titulo': 'Préstamo Solicitado',
                'completado': True
            })
        
        # Estado: Firmado
        if loan.get('fecha_firma'):
            timeline.append({
                'estado': 'firmado',
                'fecha': loan.get('fecha_firma'),
                'icono': '✍️',
                'titulo': 'Documento Firmado',
                'completado': True
            })
        elif loan.get('firma_url'):
            timeline.append({
                'estado': 'firmado',
                'fecha': 'Pendiente de firmar',
                'icono': '⏳',
                'titulo': 'Pendiente de Firma',
                'completado': False
            })
        else:
            timeline.append({
                'estado': 'firmado',
                'fecha': 'No iniciado',
                'icono': '⏳',
                'titulo': 'Pendiente de Firma',
                'completado': False
            })
        
        # Estado: Devolución esperada
        if loan.get('fecha_devolucion_esperada'):
            timeline.append({
                'estado': 'vencimiento',
                'fecha': loan.get('fecha_devolucion_esperada'),
                'icono': '📅',
                'titulo': 'Fecha Esperada de Devolución',
                'completado': loan.get('estado') == 'devuelto'
            })
        
        # Estado: Devuelto
        if loan.get('fecha_devolucion_real'):
            timeline.append({
                'estado': 'devuelto',
                'fecha': loan.get('fecha_devolucion_real'),
                'icono': '✅',
                'titulo': 'Equipo Devuelto',
                'completado': True
            })
        elif loan.get('estado') == 'devuelto':
            timeline.append({
                'estado': 'devuelto',
                'fecha': 'Completado',
                'icono': '✅',
                'titulo': 'Equipo Devuelto',
                'completado': True
            })
        else:
            timeline.append({
                'estado': 'devuelto',
                'fecha': 'Pendiente',
                'icono': '⏳',
                'titulo': 'Pendiente de Devolución',
                'completado': False
            })
        
        loan['timeline'] = timeline
        return jsonify(loan)
        
    except Exception as e:
        return _server_error(e)

@app.route('/api/prestamos', methods=['POST'])
@require_api_login
def create_prestamo():
    try:
        d = request.json

        equipo = repo.get_equipo(d['equipo_id'])
        if not equipo:
            return jsonify({'error': f'Equipo con ID {d["equipo_id"]} no encontrado'}), 400

        if not repo.get_usuario(d['usuario_id']):
            return jsonify({'error': f'Usuario con ID {d["usuario_id"]} no encontrado'}), 400

        if equipo.get('disponibilidad') == 'Retirado':
            return jsonify({'error': 'No se pueden crear préstamos de equipos retirados'}), 400

        if repo.get_prestamos_activos_by_equipo(d['equipo_id']):
            return jsonify({'error': 'El equipo ya tiene un prestamo no devuelto'}), 400

        if d['equipo_id'] in repo.get_active_masivo_equipo_ids():
            return jsonify({'error': 'El equipo ya está en un préstamo masivo activo'}), 400

        firma_token = _generar_firma_token()
        result = repo.create_prestamo({
            'equipo_id': d['equipo_id'],
            'usuario_id': d['usuario_id'],
            'fecha_prestamo': d['fecha_prestamo'],
            'fecha_devolucion_esperada': d.get('fecha_devolucion_esperada') or None,
            'estado': 'solicitado',
            'notas': d.get('notas', ''),
            'firma_token': firma_token
        })

        # Retornar el ID del nuevo préstamo
        # Con prefer=return=representation, Supabase retorna un array con el registro creado
        if isinstance(result, list) and len(result) > 0:
            new_loan = result[0]
            return jsonify({
                'id': new_loan.get('id'),
                'firma_token': firma_token,
                'ok': True
            }), 201
        elif isinstance(result, dict) and 'id' in result:
            return jsonify({
                'id': result.get('id'),
                'firma_token': firma_token,
                'ok': True
            }), 201
        else:
            return jsonify({'error': 'Error al crear préstamo', 'result': result}), 500

    except Exception as e:
        return _server_error(e)

@app.route('/api/prestamos/<int:id>/upload-image', methods=['POST'])
def upload_single_image(id):
    """Upload a single image (minimal processing). Público — requiere firma_token válido."""
    try:
        token_estado = repo.get_prestamo_token_estado(id)
        if not _token_publico_valido(token_estado, _token_de_request()):
            return _rechazo_publico()

        imagen = request.files.get('imagen')
        numero = request.form.get('numero', '1')
        tipo_firma = request.form.get('tipo', 'inicial')

        if not imagen:
            return jsonify({'error': 'No image provided'}), 400
        
        img_content = imagen.read()
        if not img_content or len(img_content) == 0:
            return jsonify({'error': 'Image is empty'}), 400
        
        # Generar path único
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        prefix = 'imagen' + numero if tipo_firma == 'inicial' else f'imagen{numero}_dev'
        loan_folder = f"loan_{id}"
        img_filename = f"{prefix}_{timestamp}.jpg"
        img_path = f"{loan_folder}/{img_filename}"
        
        # Subir directamente a Storage
        try:
            img_url = supabase_storage_upload(img_content, img_path)
            if not img_url:
                return jsonify({'error': 'Storage upload failed'}), 500
        except Exception as e:
            return _server_error(e)
        
        # Guardar URL en sesión
        session_key = f'loan_{id}_img{numero}'
        session[session_key] = img_url
        
        return jsonify({'ok': True, 'url': img_url}), 201
        
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/<int:id>/save-signature', methods=['POST'])
def save_signature_complete(id):
    """Save signature and update loan record. Público — requiere firma_token válido."""
    try:
        token_estado = repo.get_prestamo_token_estado(id)
        if not _token_publico_valido(token_estado, _token_de_request()):
            return _rechazo_publico()

        tipo_firma = request.form.get('tipo', 'inicial')
        estado_actual = token_estado.get('estado')
        if tipo_firma == 'inicial' and estado_actual != 'solicitado':
            return jsonify({'error': 'Este préstamo ya fue firmado. No se permite firmar de nuevo.'}), 403
        if tipo_firma != 'inicial' and estado_actual != 'firmado':
            return jsonify({'error': 'Este préstamo no está en condiciones de firmar la devolución.'}), 403

        firma_file = request.files.get('firma')
        img1_url = request.form.get('img1_url')
        img2_url = request.form.get('img2_url')
        extra_img_urls = _parse_extra_img_urls(request.form.get('extra_img_urls'))
        terminos_aceptados = request.form.get('terminos_aceptados', 'false').lower() == 'true'

        if not firma_file or not img1_url or not img2_url:
            return jsonify({'error': 'Missing required data'}), 400

        firma_content = firma_file.read()
        if not firma_content or len(firma_content) == 0:
            return jsonify({'error': 'Signature is empty'}), 400
        
        # Guardar firma
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        prefix = 'firma' if tipo_firma == 'inicial' else 'firma_devolucion'
        loan_folder = f"loan_{id}"
        firma_filename = f"{prefix}_{timestamp}.jpg"
        firma_path = f"{loan_folder}/{firma_filename}"
        
        try:
            firma_url = supabase_storage_upload(firma_content, firma_path)
            if not firma_url:
                return jsonify({'error': 'Storage upload failed'}), 500
        except Exception as e:
            return _server_error(e)
        
        # Actualizar BD
        if tipo_firma == 'inicial':
            update_data = {
                'firma_url': firma_url,
                'imagen1_url': img1_url,
                'imagen2_url': img2_url,
                'estado': 'firmado',
                'fecha_firma': datetime.now().isoformat(),
                'terminos_aceptados': terminos_aceptados,
                'fecha_aceptacion_terminos': datetime.now().isoformat()
            }
            if extra_img_urls:
                update_data['imagenes_extra_urls'] = extra_img_urls
        else:
            update_data = {
                'firma_devolucion_url': firma_url,
                'imagen1_devolucion_url': img1_url,
                'imagen2_devolucion_url': img2_url,
                'estado': 'devuelto',
                'fecha_devolucion_real': datetime.now().isoformat()
            }
            if extra_img_urls:
                update_data['imagenes_extra_devolucion_urls'] = extra_img_urls
        
        result = repo.update_prestamo(id, update_data)

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': str(result.get('error'))}), 500

        return jsonify({
            'ok': True,
            'firma_url': firma_url,
            'img1_url': img1_url,
            'img2_url': img2_url,
            'message': f'Firma de {tipo_firma} completada'
        }), 201
        
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/<int:id>/devolver', methods=['PUT'])
@require_api_login
def devolver_prestamo(id):
    """Marcar prestamo como devuelto (después de que firma la devolución)"""
    try:
        repo.update_prestamo(id, {
            'estado': 'devuelto',
            'fecha_devolucion_real': date.today().isoformat()
        })
        return jsonify({'ok': True, 'message': 'Prestamo marcado como devuelto'})
    except Exception as e:
        return _server_error(e)

@app.route('/api/prestamos/<int:id>', methods=['PUT'])
@require_api_login
def update_prestamo(id):
    """Editar un préstamo existente"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        prestamo_actual = repo.get_prestamo(id)
        if not prestamo_actual:
            return jsonify({'error': 'Préstamo no encontrado'}), 404

        nuevo_equipo_id = d.get('equipo_id', prestamo_actual.get('equipo_id'))
        equipo = repo.get_equipo(nuevo_equipo_id)
        if not equipo:
            return jsonify({'error': f'Equipo con ID {nuevo_equipo_id} no encontrado'}), 400

        nuevo_usuario_id = d.get('usuario_id', prestamo_actual.get('usuario_id'))
        if not repo.get_usuario(nuevo_usuario_id):
            return jsonify({'error': f'Usuario con ID {nuevo_usuario_id} no encontrado'}), 400

        if equipo.get('disponibilidad') == 'Retirado':
            return jsonify({'error': 'No se pueden editar préstamos a equipos retirados'}), 400

        if nuevo_equipo_id != prestamo_actual.get('equipo_id'):
            if repo.get_prestamos_activos_by_equipo(nuevo_equipo_id, exclude_id=id):
                return jsonify({'error': 'El nuevo equipo ya tiene un prestamo no devuelto'}), 400

        update_data = {
            'equipo_id': nuevo_equipo_id,
            'usuario_id': nuevo_usuario_id,
            'fecha_prestamo': d.get('fecha_prestamo', prestamo_actual.get('fecha_prestamo')),
            'fecha_devolucion_esperada': d.get('fecha_devolucion_esperada') or None,
            'notas': d.get('notas', '')
        }

        result = repo.update_prestamo(id, update_data)

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': 'No se pudo actualizar el préstamo: ' + str(result.get('error'))}), 500

        return jsonify({'ok': True, 'id': id}), 200
    except Exception as e:
        return _server_error(e)

# ========== PRÉSTAMOS - DELETE ==========
@app.route('/api/prestamos/<int:id>', methods=['DELETE'])
@require_api_login
def delete_prestamo(id):
    try:
        repo.delete_prestamo(id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

@app.route('/api/prestamos/<int:id>/link-firma', methods=['GET'])
@require_api_login
def get_link_firma_prestamo(id):
    """Token del link público de firma, generándolo si el registro es anterior
    a la migración (firma_token NULL) o nunca tuvo uno."""
    try:
        registro = repo.get_prestamo_token_estado(id)
        if not registro:
            return jsonify({'error': 'Préstamo no encontrado'}), 404
        token = registro.get('firma_token')
        if not token:
            token = _generar_firma_token()
            repo.update_prestamo(id, {'firma_token': token})
        return jsonify({'token': token})
    except Exception as e:
        return _server_error(e)

# ========== PRÉSTAMOS MASIVOS ==========
@app.route('/api/prestamos/masivos', methods=['GET'])
@require_api_login
def get_prestamos_masivos():
    try:
        if session.get('area_acceso') == 'finanzas':
            return jsonify([])
        return jsonify(repo.get_all_prestamos_masivos())
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos', methods=['POST'])
@require_api_login
def create_prestamo_masivo():
    try:
        d = request.json
        equipo_ids = d.get('equipo_ids', [])

        if not equipo_ids or len(equipo_ids) < 1:
            return jsonify({'error': 'Se requiere al menos 1 equipo'}), 400

        if not repo.get_usuario(d.get('usuario_id')):
            return jsonify({'error': f'Usuario no encontrado'}), 400

        prestamos_activos_ids = {
            p['equipo_id'] for p in repo.get_all_prestamos()
            if p.get('estado') != 'devuelto'
        }
        masivos_activos_ids = repo.get_active_masivo_equipo_ids()

        equipos_map = {e['id']: e for e in repo.get_all_equipos()}

        errors = []
        for eq_id in equipo_ids:
            eq = equipos_map.get(eq_id)
            if not eq:
                errors.append(f'Equipo ID {eq_id} no encontrado')
            elif eq.get('disponibilidad') == 'Retirado':
                errors.append(f'Equipo "{eq["nombre"]}" está retirado')
            elif eq_id in prestamos_activos_ids:
                errors.append(f'Equipo "{eq["nombre"]}" ya tiene un préstamo activo')
            elif eq_id in masivos_activos_ids:
                errors.append(f'Equipo "{eq["nombre"]}" ya está en otro préstamo masivo activo')
        if errors:
            return jsonify({'error': ' | '.join(errors)}), 400

        firma_token = _generar_firma_token()
        result = repo.create_prestamo_masivo({
            'usuario_id': d['usuario_id'],
            'fecha_prestamo': d['fecha_prestamo'],
            'fecha_devolucion_esperada': d.get('fecha_devolucion_esperada') or None,
            'estado': 'activo',
            'notas': d.get('notas', ''),
            'firma_token': firma_token
        })

        if isinstance(result, list) and len(result) > 0:
            new_id = result[0]['id']
        elif isinstance(result, dict) and 'id' in result:
            new_id = result['id']
        else:
            err_detail = result.get('error', str(result)) if isinstance(result, dict) else str(result)
            return jsonify({'error': f'No se pudo crear el préstamo masivo: {err_detail}'}), 500

        repo.create_prestamo_masivo_items(
            [{'prestamo_masivo_id': new_id, 'equipo_id': eq_id} for eq_id in equipo_ids])

        return jsonify({'id': new_id, 'firma_token': firma_token, 'ok': True}), 201
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>/items', methods=['GET'])
@require_api_login
def get_prestamo_masivo_items(id):
    try:
        items = repo.get_prestamo_masivo_items(id)
        equipos_map = {e['id']: e for e in repo.get_all_equipos()}
        for item in items:
            eq = equipos_map.get(item.get('equipo_id'), {})
            item['equipo_nombre'] = eq.get('nombre', 'Equipo desconocido')
            item['equipo_serial'] = eq.get('serial', 'N/A')
            item['equipo_tipo'] = eq.get('tipo_nombre') or eq.get('tipo', 'N/A')
            item['equipo_marca'] = eq.get('marca', 'N/A')
        return jsonify(items)
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>/items', methods=['POST'])
@require_api_login
def add_prestamo_masivo_items(id):
    """Agrega equipos a un préstamo masivo existente (no permitido si ya fue devuelto)."""
    try:
        masivo = repo.get_prestamo_masivo_by_id(id)
        if masivo is None:
            return jsonify({'error': 'Préstamo masivo no encontrado'}), 404
        if masivo.get('estado') == 'devuelto':
            return jsonify({'error': 'No se pueden agregar equipos a un préstamo ya devuelto'}), 400

        d = request.json
        equipo_ids = d.get('equipo_ids', [])
        if not equipo_ids:
            return jsonify({'error': 'Se requiere al menos 1 equipo'}), 400

        ya_en_masivo = {item['equipo_id'] for item in repo.get_prestamo_masivo_items(id)}
        equipo_ids = [eq_id for eq_id in equipo_ids if eq_id not in ya_en_masivo]
        if not equipo_ids:
            return jsonify({'error': 'Los equipos seleccionados ya están en este préstamo'}), 400

        prestamos_activos_ids = {
            p['equipo_id'] for p in repo.get_all_prestamos()
            if p.get('estado') != 'devuelto'
        }
        masivos_activos_ids = repo.get_active_masivo_equipo_ids()
        equipos_map = {e['id']: e for e in repo.get_all_equipos()}

        errors = []
        for eq_id in equipo_ids:
            eq = equipos_map.get(eq_id)
            if not eq:
                errors.append(f'Equipo ID {eq_id} no encontrado')
            elif eq.get('disponibilidad') == 'Retirado':
                errors.append(f'Equipo "{eq["nombre"]}" está retirado')
            elif eq_id in prestamos_activos_ids:
                errors.append(f'Equipo "{eq["nombre"]}" ya tiene un préstamo activo')
            elif eq_id in masivos_activos_ids:
                errors.append(f'Equipo "{eq["nombre"]}" ya está en otro préstamo masivo activo')
        if errors:
            return jsonify({'error': ' | '.join(errors)}), 400

        repo.create_prestamo_masivo_items(
            [{'prestamo_masivo_id': id, 'equipo_id': eq_id} for eq_id in equipo_ids])
        return jsonify({'ok': True}), 201
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>/items/<int:equipo_id>', methods=['DELETE'])
@require_api_login
def remove_prestamo_masivo_item(id, equipo_id):
    """Quita un equipo de un préstamo masivo existente (no permitido si ya fue devuelto)."""
    try:
        masivo = repo.get_prestamo_masivo_by_id(id)
        if masivo is None:
            return jsonify({'error': 'Préstamo masivo no encontrado'}), 404
        if masivo.get('estado') == 'devuelto':
            return jsonify({'error': 'No se pueden quitar equipos de un préstamo ya devuelto'}), 400

        items = repo.get_prestamo_masivo_items(id)
        if len(items) <= 1:
            return jsonify({'error': 'El préstamo debe conservar al menos 1 equipo. Elimina el préstamo completo si ya no aplica.'}), 400

        repo.delete_prestamo_masivo_item(id, equipo_id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>/devolver', methods=['PUT'])
@require_api_login
def devolver_prestamo_masivo(id):
    try:
        from datetime import date
        repo.update_prestamo_masivo(id, {
            'estado': 'devuelto',
            'fecha_devolucion_real': date.today().isoformat()
        })
        _cerrar_asignaciones_masivo(id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>', methods=['DELETE'])
@require_api_login
def delete_prestamo_masivo(id):
    try:
        repo.delete_prestamo_masivo(id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>/link-firma', methods=['GET'])
@require_api_login
def get_link_firma_prestamo_masivo(id):
    """Token del link público de firma, generándolo si el registro es anterior
    a la migración (firma_token NULL) o nunca tuvo uno."""
    try:
        registro = repo.get_prestamo_masivo_token_estado(id)
        if not registro:
            return jsonify({'error': 'Préstamo masivo no encontrado'}), 404
        token = registro.get('firma_token')
        if not token:
            token = _generar_firma_token()
            repo.update_prestamo_masivo(id, {'firma_token': token})
        return jsonify({'token': token})
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>/exportar-pdf', methods=['GET'])
@require_api_login
def exportar_prestamo_masivo_pdf(id):
    """Genera el comprobante en PDF de un préstamo masivo: datos, equipos y firma.

    Relee todo de la base (no de lo que el navegador tenga cacheado) para que
    el documento entregado siempre refleje el estado real del préstamo.
    """
    try:
        masivo = repo.get_prestamo_masivo_by_id(id)
        if masivo is None:
            return jsonify({'error': 'Préstamo masivo no encontrado'}), 404

        usuario = repo.get_usuario_sin_password(masivo.get('usuario_id')) or {}
        items = repo.get_prestamo_masivo_items(id)
        equipo_ids = [item['equipo_id'] for item in items if item.get('equipo_id')]
        equipos = repo.get_equipos_by_ids(equipo_ids) if equipo_ids else []

        pdf = _prestamo_masivo_pdf_bytes(masivo, usuario, equipos)
        nombre = f"prestamo_masivo_{id}_{date.today().isoformat()}.pdf"
        return app.response_class(pdf, mimetype='application/pdf', headers={
            'Content-Disposition': f'attachment; filename="{nombre}"',
            'Content-Length': str(len(pdf)),
        })
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>/publico', methods=['GET'])
def get_prestamo_masivo_publico(id):
    """Público — usado por la página de firma para masivos. Requiere firma_token válido."""
    try:
        masivo = repo.get_prestamo_masivo_by_id(id)
        if masivo is None:
            return _rechazo_publico()
        if not _token_publico_valido(masivo, _token_de_request()):
            return _rechazo_publico()
        usuario = repo.get_usuario(masivo.get('usuario_id'))
        masivo['usuario_nombre'] = usuario.get('nombre', 'Usuario desconocido') if usuario else 'Usuario desconocido'
        items = repo.get_prestamo_masivo_items(id)
        masivo['num_equipos'] = len(items)
        masivo['equipo_nombre'] = f"{len(items)} equipo(s)"
        equipos_map = {e['id']: e for e in repo.get_equipos_by_ids([it['equipo_id'] for it in items])}
        masivo['items'] = [{
            'equipo_id': it['equipo_id'],
            'equipo_nombre': equipos_map.get(it['equipo_id'], {}).get('nombre', 'Equipo desconocido'),
            'equipo_serial': equipos_map.get(it['equipo_id'], {}).get('serial', 'N/A'),
            'equipo_tipo': equipos_map.get(it['equipo_id'], {}).get('tipo_nombre', 'N/A'),
        } for it in items]
        return jsonify(masivo)
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>/upload-image', methods=['POST'])
def upload_masivo_image(id):
    """Upload de imagen para firma de masivo — público. Requiere firma_token válido."""
    try:
        token_estado = repo.get_prestamo_masivo_token_estado(id)
        if not _token_publico_valido(token_estado, _token_de_request()):
            return _rechazo_publico()

        imagen = request.files.get('imagen')
        numero = request.form.get('numero', '1')
        tipo_firma = request.form.get('tipo', 'inicial')
        if not imagen:
            return jsonify({'error': 'No image provided'}), 400
        img_content = imagen.read()
        if not img_content:
            return jsonify({'error': 'Image is empty'}), 400
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        prefix = 'imagen' + str(numero) if tipo_firma == 'inicial' else f'imagen{numero}_dev'
        img_path = f"masivo_{id}/{prefix}_{timestamp}.jpg"
        img_url = supabase_storage_upload(img_content, img_path)
        if not img_url:
            return jsonify({'error': 'Storage upload failed'}), 500
        return jsonify({'ok': True, 'url': img_url}), 201
    except Exception as e:
        return _server_error(e)


@app.route('/api/prestamos/masivos/<int:id>/save-signature', methods=['POST'])
def save_masivo_signature(id):
    """Guarda firma del responsable en un préstamo masivo — público. Requiere firma_token válido."""
    try:
        token_estado = repo.get_prestamo_masivo_token_estado(id)
        if not _token_publico_valido(token_estado, _token_de_request()):
            return _rechazo_publico()

        tipo_firma = request.form.get('tipo', 'inicial')
        estado_actual = token_estado.get('estado')
        if tipo_firma == 'inicial' and estado_actual != 'activo':
            return jsonify({'error': 'Este préstamo ya fue firmado. No se permite firmar de nuevo.'}), 403
        if tipo_firma == 'devolucion' and estado_actual != 'firmado':
            return jsonify({'error': 'Este préstamo no está en condiciones de firmar la devolución.'}), 403

        firma_file = request.files.get('firma')
        img1_url = request.form.get('img1_url')
        img2_url = request.form.get('img2_url')
        extra_img_urls = _parse_extra_img_urls(request.form.get('extra_img_urls'))
        terminos_aceptados = request.form.get('terminos_aceptados', 'false').lower() == 'true'
        if not firma_file or not img1_url or not img2_url:
            return jsonify({'error': 'Missing required data'}), 400
        firma_content = firma_file.read()
        if not firma_content:
            return jsonify({'error': 'Signature is empty'}), 400
        if tipo_firma == 'devolucion':
            # No confiar solo en la validación del navegador: cada equipo prestado
            # debe venir marcado como escaneado/confirmado antes de aceptar la devolución.
            try:
                confirmados = set(json.loads(request.form.get('equipos_confirmados') or '[]'))
            except (ValueError, TypeError):
                confirmados = set()
            prestados = {it['equipo_id'] for it in repo.get_prestamo_masivo_items(id) if it.get('equipo_id')}
            if prestados and prestados - confirmados:
                return jsonify({'error': f'Faltan {len(prestados - confirmados)} equipo(s) por escanear para confirmar la devolución'}), 400
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        if tipo_firma == 'devolucion':
            firma_path = f"masivo_{id}/firma_dev_{timestamp}.jpg"
        else:
            firma_path = f"masivo_{id}/firma_{timestamp}.jpg"
        firma_url = supabase_storage_upload(firma_content, firma_path)
        if not firma_url:
            return jsonify({'error': 'Storage upload failed'}), 500
        if tipo_firma == 'devolucion':
            update_data = {
                'firma_devolucion_url': firma_url,
                'estado': 'devuelto',
                'fecha_devolucion_real': datetime.now().isoformat(),
            }
            if img1_url:
                update_data['imagen1_devolucion_url'] = img1_url
            if img2_url:
                update_data['imagen2_devolucion_url'] = img2_url
            if extra_img_urls:
                update_data['imagenes_extra_devolucion_urls'] = extra_img_urls
            result = repo.update_prestamo_masivo(id, update_data)
            if isinstance(result, dict) and result.get('error'):
                return jsonify({'error': str(result.get('error'))}), 500
            _cerrar_asignaciones_masivo(id)
        else:
            update_data = {
                'firma_url': firma_url,
                'fecha_firma': datetime.now().isoformat(),
                'terminos_aceptados': terminos_aceptados,
                'estado': 'firmado',
            }
            if img1_url:
                update_data['imagen1_url'] = img1_url
            if img2_url:
                update_data['imagen2_url'] = img2_url
            if extra_img_urls:
                update_data['imagenes_extra_urls'] = extra_img_urls
            result = repo.update_prestamo_masivo(id, update_data)
            if isinstance(result, dict) and result.get('error'):
                return jsonify({'error': str(result.get('error'))}), 500
        return jsonify({'ok': True, 'firma_url': firma_url, 'message': 'Firma completada'}), 201
    except Exception as e:
        return _server_error(e)


# ========== LICENCIAS ==========
@app.route('/api/licencias', methods=['GET'])
@require_api_login
def get_licencias():
    try:
        return jsonify(repo.get_all_licencias()), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/licencias/<int:id>', methods=['GET'])
@require_api_login
def get_licencia(id):
    try:
        lic = repo.get_licencia(id)
        if lic:
            return jsonify(lic), 200
        return jsonify({'error': 'Licencia no encontrada'}), 404
    except Exception as e:
        return _server_error(e)

@app.route('/api/licencias', methods=['POST'])
@require_api_login
def create_licencia():
    """Crear una nueva licencia"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        if not d.get('nombre') or not d.get('tipo') or not d.get('fecha_inicio') or not d.get('fecha_caducidad'):
            return jsonify({'error': 'nombre, tipo, fecha_inicio y fecha_caducidad son requeridos'}), 400
        
        # Convertir costo de forma segura
        costo = 0
        try:
            costo_str = str(d.get('costo', '0')).strip()
            if costo_str and costo_str not in ['NaN', 'nan', '']:
                costo = float(costo_str)
        except (ValueError, TypeError):
            costo = 0
        
        result = repo.create_licencia({
            'nombre': d['nombre'].strip(),
            'tipo': d['tipo'],
            'fecha_inicio': d['fecha_inicio'],
            'fecha_caducidad': d['fecha_caducidad'],
            'proveedor': d.get('proveedor', '').strip(),
            'costo': costo,
            'descripcion': d.get('descripcion', '').strip(),
            'notas': d.get('notas', '').strip(),
            'estado': 'activa'
        })

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error en Supabase: {result.get('error')}"}), 500

        if isinstance(result, list) and len(result) > 0:
            return jsonify({'id': result[0].get('id'), 'ok': True}), 201
        elif isinstance(result, dict) and 'id' in result:
            return jsonify({'id': result.get('id'), 'ok': True}), 201
        else:
            return jsonify({'error': 'Respuesta inesperada de Supabase', 'details': str(result)}), 500
    except Exception as e:
        return _server_error(e)

@app.route('/api/licencias/<int:id>', methods=['PUT'])
@require_api_login
def update_licencia(id):
    """Editar una licencia existente"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        licencia = repo.get_licencia(id)
        if not licencia:
            return jsonify({'error': 'Licencia no encontrada'}), 404

        costo = licencia.get('costo', 0) or 0
        try:
            costo_str = str(d.get('costo', costo)).strip()
            if costo_str and costo_str not in ['NaN', 'nan', '']:
                costo = float(costo_str)
        except (ValueError, TypeError):
            costo = licencia.get('costo', 0) or 0

        update_data = {
            'nombre': d.get('nombre', licencia.get('nombre')).strip(),
            'tipo': d.get('tipo', licencia.get('tipo')),
            'fecha_inicio': d.get('fecha_inicio', licencia.get('fecha_inicio')),
            'fecha_caducidad': d.get('fecha_caducidad', licencia.get('fecha_caducidad')),
            'proveedor': d.get('proveedor', licencia.get('proveedor', '')).strip(),
            'costo': costo,
            'descripcion': d.get('descripcion', licencia.get('descripcion', '')).strip(),
            'notas': d.get('notas', licencia.get('notas', '')).strip(),
            'estado': d.get('estado', licencia.get('estado', 'activa'))
        }

        result = repo.update_licencia(id, update_data)

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error en Supabase: {result.get('error')}"}), 500

        return jsonify({'ok': True, 'id': id}), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/licencias/<int:id>', methods=['DELETE'])
@require_api_login
def delete_licencia(id):
    try:
        repo.delete_licencia(id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

# ════════════════════════════════════════════════════════════════
# ASIGNACIÓN DE LICENCIAS A EQUIPOS (Relación muchos-a-muchos)
# ════════════════════════════════════════════════════════════════

@app.route('/api/equipos/<int:equipo_id>/licencias', methods=['GET'])
@require_api_login
def get_equipo_licencias(equipo_id):
    """Obtener todas las licencias asignadas a un equipo"""
    try:
        return jsonify(repo.get_licencias_by_equipo(equipo_id))
    except Exception as e:
        return _server_error(e)

@app.route('/api/equipos/<int:equipo_id>/licencias', methods=['POST'])
@require_api_login
def assign_licencia_to_equipo(equipo_id):
    """Asignar una licencia a un equipo"""
    try:
        d = request.json
        if not d or 'licencia_id' not in d:
            return jsonify({'error': 'licencia_id es requerido'}), 400
        
        if not repo.get_equipo(equipo_id):
            return jsonify({'error': 'Equipo no encontrado'}), 404

        if not repo.get_licencia(d['licencia_id']):
            return jsonify({'error': 'Licencia no encontrada'}), 404

        result = repo.assign_licencia_to_equipo({
            'equipo_id': equipo_id,
            'licencia_id': d['licencia_id'],
            'fecha_asignacion': d.get('fecha_asignacion', date.today().isoformat()),
            'notas': d.get('notas', '')
        })
        if isinstance(result, list) and len(result) > 0:
            return jsonify(result[0]), 201
        return jsonify(result), 201
    except Exception as e:
        if 'unique' in str(e).lower() or 'duplicate' in str(e).lower():
            return jsonify({'error': 'Esta licencia ya está asignada a este equipo'}), 400
        return _server_error(e)

@app.route('/api/equipos/<int:equipo_id>/licencias/<int:licencia_id>', methods=['DELETE'])
@require_api_login
def remove_licencia_from_equipo(equipo_id, licencia_id):
    """Desasignar una licencia de un equipo (método antiguo - por compatibilidad)"""
    try:
        repo.remove_licencia_from_equipo(equipo_id, licencia_id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

@app.route('/api/equipos-licencias/<int:asignacion_id>', methods=['DELETE'])
@require_api_login
def delete_equipos_licencias(asignacion_id):
    """Desasignar una licencia de un equipo por ID de asignación"""
    try:
        repo.delete_equipo_licencia(asignacion_id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

# ========== CALENDARIO ==========
@app.route('/api/calendario')
@require_api_login
def get_calendario():
    try:
        events = []
        
        equipos = repo.get_all_equipos()
        usuarios = repo.get_all_usuarios()
        tipos = repo.get_all_tipos_equipos()
        
        eq_map = {}
        if isinstance(equipos, list):
            for eq in equipos:
                eq_map[eq['id']] = {
                    'nombre': eq.get('nombre', 'Equipo desconocido'),
                    'tipo_id': eq.get('tipo_id')
                }
        
        usr_map = {}
        if isinstance(usuarios, list):
            for u in usuarios:
                usr_map[u['id']] = u.get('nombre', 'Usuario desconocido')
        
        tipos_map = {}
        if isinstance(tipos, list):
            for t in tipos:
                tipos_map[t['id']] = t.get('nombre', 'Tipo desconocido')
        
        # Mantenimientos
        mants = repo.get_mantenimientos_proxima_revision()
        if isinstance(mants, list):
            for m in mants:
                if m.get('proxima_revision'):
                    eq_id = m.get('equipo_id')
                    eq_nombre = eq_map.get(eq_id, {}).get('nombre', 'Equipo desconocido')
                    tipo_id = eq_map.get(eq_id, {}).get('tipo_id')
                    tipo_nombre = tipos_map.get(tipo_id, 'Tipo desconocido')
                    
                    events.append({
                        'date': m['proxima_revision'],
                        'type': 'mantenimiento',
                        'title': eq_nombre,
                        'sub': f"{m['tipo'].capitalize()} · {tipo_nombre}",
                        'id': m['id'],
                        'estado': m['estado'],
                        'descripcion': m.get('descripcion', '')
                    })
        
        # Préstamos - Mostrar TODOS con fechas relevantes
        prestamos = repo.get_prestamos_por_devolucion()
        if isinstance(prestamos, list):
            for p in prestamos:
                eq_id = p.get('equipo_id')
                usr_id = p.get('usuario_id')
                eq_nombre = eq_map.get(eq_id, {}).get('nombre', 'Equipo desconocido')
                tipo_id = eq_map.get(eq_id, {}).get('tipo_id')
                tipo_nombre = tipos_map.get(tipo_id, 'Tipo desconocido')
                usr_nombre = usr_map.get(usr_id, 'Usuario desconocido')
                
                # Mostrar fecha de devolución esperada (principal)
                if p.get('fecha_devolucion_esperada'):
                    estado_label = 'Para devolver'
                    if p.get('estado') == 'devuelto':
                        estado_label = 'Devuelto'
                    elif p.get('estado') == 'firmado':
                        estado_label = 'Pendiente firma'
                    
                    events.append({
                        'date': p['fecha_devolucion_esperada'],
                        'type': 'prestamo',
                        'title': eq_nombre,
                        'sub': f"{estado_label} · {tipo_nombre}",
                        'detail': f"Responsable: {usr_nombre}",
                        'id': p['id'],
                        'estado': p['estado'],
                        'notas': p.get('notas', '')
                    })
                
                # Si no hay fecha esperada pero hay fecha de préstamo, mostrarla
                elif p.get('fecha_prestamo'):
                    events.append({
                        'date': p['fecha_prestamo'],
                        'type': 'prestamo',
                        'title': eq_nombre,
                        'sub': f"Préstamo iniciado · {tipo_nombre}",
                        'detail': f"Responsable: {usr_nombre}",
                        'id': p['id'],
                        'estado': p['estado'],
                        'notas': p.get('notas', '')
                    })
        
        events.sort(key=lambda x: x['date'])
        return jsonify(events)
    except Exception as e:
        return _server_error(e)

@app.route('/api/health')
def health():
    """Health check endpoint to verify backend and Supabase connectivity"""
    try:
        # Test Supabase connection
        test = supabase_request('GET', 'usuarios', '?limit=1')
        if isinstance(test, list) or test.get('error') is None:
            return jsonify({
                'status': 'ok',
                'message': 'Backend and Supabase connected',
                'supabase_url': SUPABASE_URL.split('://')[0] if SUPABASE_URL else 'not-set'
            })
        else:
            return jsonify({
                'status': 'error',
                'message': 'Supabase connection failed',
                'error': test.get('error')
            }), 500
    except Exception as e:
        return jsonify({
            'status': 'error',
            'message': 'Health check failed',
            'error': str(e)
        }), 500

# ========== HISTORIAL DE RESPONSABLES ==========
@app.route('/api/equipos/<int:id>/historial-responsables', methods=['GET'])
@require_api_login
def get_historial_responsables(id):
    """Historial de responsables de un equipo.

    Fuente de verdad: asignaciones_equipos (todas las filas del equipo, cualquier
    estado). hoja_vida con tipo 'cambio_responsable' se complementa aparte porque
    viene de un camino alterno (endpoint /cambiar-responsable) que no crea filas
    en asignaciones_equipos.
    """
    try:
        equipo = repo.get_equipo(id)
        if not equipo:
            return jsonify({'error': 'Equipo no encontrado'}), 404

        asignaciones = repo.get_asignaciones_by_equipo(id)
        usuarios_map = repo.get_usuarios_by_ids([a.get('usuario_id') for a in asignaciones if isinstance(a, dict)])

        historial = []
        for a in asignaciones:
            if not isinstance(a, dict):
                continue
            usr = usuarios_map.get(a.get('usuario_id'))
            nombre = usr.get('nombre', 'Desconocido') if usr else 'Desconocido'
            es_actual = a.get('estado') == 'abierta' and a.get('usuario_id') == equipo.get('usuario_id')
            notas = a.get('notas_entrada') or a.get('notas_salida') or ''
            historial.append({
                'fecha': a.get('fecha_asignacion'),
                'responsable': nombre,
                'usuario_id': a.get('usuario_id'),
                'estado': 'actual' if es_actual else 'historico',
                'notas': notas or ('Responsable actual' if es_actual else '')
            })

        # Complemento: eventos del camino alterno /cambiar-responsable, que no
        # pasan por asignaciones_equipos y por tanto no quedarían arriba. Ahí
        # 'titulo' ya trae el texto "X → Y" (responsable real); 'responsable' en
        # hoja_vida es el usuario STAFF que hizo el cambio, no el responsable del
        # equipo, así que no se usa para ese campo.
        hvs = repo.get_hoja_vida_by_equipo(id)
        if isinstance(hvs, list):
            for hv in hvs:
                if isinstance(hv, dict) and hv.get('tipo') == 'cambio_responsable':
                    historial.append({
                        'fecha': hv.get('fecha'),
                        'responsable': hv.get('titulo', 'Desconocido'),
                        'estado': 'historico',
                        'notas': hv.get('descripcion', '')
                    })

        historial.sort(key=lambda h: h.get('fecha') or '', reverse=True)

        return jsonify(historial), 200
    except Exception as e:
        return _server_error(e)

# ========== MATRIZ DE RESPONSABILIDAD ==========
@app.route('/api/estadisticas/matriz-responsabilidad')
@require_api_login
def matriz_responsabilidad():
    """Estadísticas: quién tiene cuántos equipos"""
    try:
        equipos = repo.get_all_equipos()
        usuarios = repo.get_all_usuarios()
        
        # Crear mapa de usuarios - validar que sea lista
        usr_map = {}
        if isinstance(usuarios, list) and usuarios:
            for u in usuarios:
                if isinstance(u, dict) and u.get('id'):
                    usr_map[u['id']] = {
                        'nombre': u.get('nombre'),
                        'departamento': u.get('departamento'),
                        'equipos': [],
                        'total': 0
                    }
        
        # Contar equipos por usuario - validar que sea lista
        if isinstance(equipos, list) and equipos:
            for eq in equipos:
                if isinstance(eq, dict) and eq.get('usuario_id') and eq.get('usuario_id') in usr_map:
                    usr_map[eq['usuario_id']]['equipos'].append({
                        'id': eq.get('id'),
                        'nombre': eq.get('nombre'),
                        'estado': eq.get('estado')
                    })
                    usr_map[eq['usuario_id']]['total'] += 1
        
        # Convertir a lista ordenada
        matriz = []
        for usr_id, datos in usr_map.items():
            if datos['total'] > 0:
                matriz.append({
                    'usuario_id': usr_id,
                    'nombre': datos['nombre'],
                    'departamento': datos['departamento'],
                    'total_equipos': datos['total'],
                    'equipos': datos['equipos']
                })
        
        # Ordenar por total descendente
        matriz.sort(key=lambda x: x['total_equipos'], reverse=True)
        
        return jsonify(matriz), 200
    except Exception as e:
        return _server_error(e)

# ========== REGISTRAR CAMBIO DE RESPONSABLE ==========
@app.route('/api/equipos/<int:id>/cambiar-responsable', methods=['POST'])
@require_api_login
def cambiar_responsable(id):
    """Cambiar responsable de un equipo y registrar en hoja_vida"""
    try:
        # Validar que request.json existe
        if not request.json:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        equipo = repo.get_equipo(id)
        if not equipo:
            return jsonify({'error': 'Equipo no encontrado'}), 404

        d = request.json
        nuevo_usuario_id = d.get('nuevo_usuario_id')
        motivo = d.get('motivo', 'Cambio de asignación')

        if not nuevo_usuario_id:
            return jsonify({'error': 'Nuevo usuario requerido'}), 400

        usuario_anterior_id = equipo.get('usuario_id')
        usuario_anterior_nombre = 'Desconocido'
        if usuario_anterior_id:
            usr_ant = repo.get_usuario(usuario_anterior_id)
            if usr_ant:
                usuario_anterior_nombre = usr_ant.get('nombre', 'Desconocido')

        usr_nuevo = repo.get_usuario(nuevo_usuario_id)
        if not usr_nuevo:
            return jsonify({'error': 'Usuario nuevo no encontrado'}), 400

        usuario_nuevo_nombre = usr_nuevo.get('nombre', 'Desconocido')

        today = date.today().isoformat()
        update_result = repo.update_equipo(id, {
            'usuario_id': nuevo_usuario_id,
            'fecha_asignacion': today
        })

        if isinstance(update_result, dict) and update_result.get('error'):
            return jsonify({'error': 'No se pudo actualizar el equipo: ' + str(update_result.get('error'))}), 500

        titulo = f"Cambio de responsable: {usuario_anterior_nombre} → {usuario_nuevo_nombre}"
        repo.create_hoja_vida({
            'equipo_id': id,
            'tipo': 'cambio_responsable',
            'titulo': titulo,
            'descripcion': motivo,
            'fecha': today,
            'responsable': session.get('username', 'Sistema')
        })
        
        return jsonify({
            'ok': True,
            'mensaje': f'Responsable cambiado de {usuario_anterior_nombre} a {usuario_nuevo_nombre}'
        }), 200
    except Exception as e:
        return _server_error(e)

# ========== APLICATIVOS ==========
@app.route('/api/aplicativos', methods=['GET'])
@require_api_login
def get_aplicativos():
    """Obtener todos los aplicativos"""
    try:
        return jsonify(repo.get_all_aplicativos()), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/aplicativos/<int:id>', methods=['GET'])
@require_api_login
def get_aplicativo(id):
    try:
        ap = repo.get_aplicativo(id)
        if ap:
            return jsonify(ap), 200
        return jsonify({'error': 'Aplicativo no encontrado'}), 404
    except Exception as e:
        return _server_error(e)

@app.route('/api/aplicativos', methods=['POST'])
@require_api_login
def create_aplicativo():
    """Crear nuevo aplicativo"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        if not d.get('nombre') or not d.get('fecha_pago') or not d.get('periodicidad') or not d.get('tarjeta'):
            return jsonify({'error': 'nombre, fecha_pago, periodicidad y tarjeta son requeridos'}), 400
        
        # Validar periodicidad
        PERIODICIDADES = ['Mensual', 'Trimestral', 'Semestral', 'Anual']
        if d.get('periodicidad') not in PERIODICIDADES:
            return jsonify({'error': f'Periodicidad inválida. Debe ser: {", ".join(PERIODICIDADES)}'}), 400
        
        # Validar tarjeta
        TARJETAS = ['4184', '1111']
        if d.get('tarjeta') not in TARJETAS:
            return jsonify({'error': f'Tarjeta inválida. Debe ser: {", ".join(TARJETAS)}'}), 400
        
        result = repo.create_aplicativo({
            'nombre': d['nombre'].strip(),
            'fecha_pago': d['fecha_pago'],
            'fecha_caducidad': d.get('fecha_caducidad'),
            'periodicidad': d['periodicidad'],
            'tarjeta': d['tarjeta'],
            'monto': d.get('monto'),
            'estado': 'activo'
        })
        
        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error: {result.get('error')}"}), 500
        
        if isinstance(result, list) and len(result) > 0:
            return jsonify({'id': result[0].get('id'), 'ok': True}), 201
        elif isinstance(result, dict) and 'id' in result:
            return jsonify({'id': result.get('id'), 'ok': True}), 201
        else:
            return jsonify({'error': 'Error al crear aplicativo'}), 500
    except Exception as e:
        return _server_error(e)

@app.route('/api/aplicativos/<int:id>', methods=['PUT'])
@require_api_login
def update_aplicativo(id):
    """Actualizar un aplicativo"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        app_exist = repo.get_aplicativo(id)
        if not app_exist:
            return jsonify({'error': 'Aplicativo no encontrado'}), 404

        if d.get('periodicidad'):
            PERIODICIDADES = ['Mensual', 'Trimestral', 'Semestral', 'Anual']
            if d.get('periodicidad') not in PERIODICIDADES:
                return jsonify({'error': f'Periodicidad inválida. Debe ser: {", ".join(PERIODICIDADES)}'}), 400

        if d.get('tarjeta'):
            TARJETAS = ['4184', '1111']
            if d.get('tarjeta') not in TARJETAS:
                return jsonify({'error': f'Tarjeta inválida. Debe ser: {", ".join(TARJETAS)}'}), 400

        update_data = {
            'nombre': d.get('nombre', app_exist.get('nombre')).strip(),
            'fecha_pago': d.get('fecha_pago', app_exist.get('fecha_pago')),
            'fecha_caducidad': d.get('fecha_caducidad', app_exist.get('fecha_caducidad')),
            'periodicidad': d.get('periodicidad', app_exist.get('periodicidad')),
            'tarjeta': d.get('tarjeta', app_exist.get('tarjeta')),
            'monto': d.get('monto', app_exist.get('monto')),
            'estado': d.get('estado', app_exist.get('estado', 'activo'))
        }

        result = repo.update_aplicativo(id, update_data)

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error: {result.get('error')}"}), 500

        return jsonify({'ok': True, 'id': id}), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/aplicativos/<int:id>', methods=['DELETE'])
@require_api_login
def delete_aplicativo(id):
    try:
        repo.delete_aplicativo(id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

# ========== CELULARES Y SIM CARDS ==========
@app.route('/api/celulares', methods=['GET'])
@require_api_login
def get_celulares():
    """Obtener todos los celulares"""
    try:
        celulares = repo.get_all_celulares()
        simcards = repo.get_all_simcards()
        simcards_map: dict = {}
        for sim in simcards:
            cid = sim.get('celular_id')
            if cid:
                simcards_map.setdefault(cid, []).append(sim)
        for cel in celulares:
            cel['simcard'] = simcards_map.get(cel['id'], [])
        return jsonify(celulares), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/celulares/<int:id>', methods=['GET'])
@require_api_login
def get_celular(id):
    try:
        cel = repo.get_celular(id)
        if not cel:
            return jsonify({'error': 'Celular no encontrado'}), 404
        cel['simcard'] = repo.get_simcards_by_celular(id)
        return jsonify(cel), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/celulares', methods=['POST'])
@require_api_login
def create_celular():
    """Crear nuevo celular"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        if not d.get('nombre') or not d.get('marca') or not d.get('imei'):
            return jsonify({'error': 'nombre, marca e imei son requeridos'}), 400
        
        # Validar WhatsApp
        if d.get('whatsapp') and d.get('whatsapp') not in WHATSAPP_STATUS:
            return jsonify({'error': f'WhatsApp debe ser: {", ".join(WHATSAPP_STATUS)}'}), 400
        
        # Validar Estado
        ESTADO_CELULAR = ['bueno', 'regular', 'dañado', 'en_reparacion', 'bloqueado', 'reserva']
        if d.get('estado') and d.get('estado') not in ESTADO_CELULAR:
            return jsonify({'error': f'Estado debe ser: {", ".join(ESTADO_CELULAR)}'}), 400
        
        result = repo.create_celular({
            'nombre': d['nombre'].strip(),
            'marca': d['marca'].strip(),
            'imei': d['imei'].strip(),
            'imei2': d.get('imei2', '').strip(),
            'whatsapp': d.get('whatsapp', 'activo'),
            'estado': d.get('estado', 'bueno')
        })
        
        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error: {result.get('error')}"}), 500
        
        if isinstance(result, list) and len(result) > 0:
            return jsonify({'id': result[0].get('id'), 'ok': True}), 201
        else:
            return jsonify({'ok': True}), 201
    except Exception as e:
        return _server_error(e)

@app.route('/api/celulares/<int:id>', methods=['PUT'])
@require_api_login
def update_celular(id):
    """Actualizar un celular"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        cel_exist = repo.get_celular(id)
        if not cel_exist:
            return jsonify({'error': 'Celular no encontrado'}), 404

        if d.get('whatsapp') and d.get('whatsapp') not in WHATSAPP_STATUS:
            return jsonify({'error': f'WhatsApp debe ser: {", ".join(WHATSAPP_STATUS)}'}), 400

        if d.get('estado'):
            ESTADO_CELULAR = ['bueno', 'regular', 'dañado', 'en_reparacion', 'bloqueado', 'reserva']
            if d.get('estado') not in ESTADO_CELULAR:
                return jsonify({'error': f'Estado debe ser: {", ".join(ESTADO_CELULAR)}'}), 400

        update_data = {
            'nombre': d.get('nombre', cel_exist.get('nombre')).strip(),
            'marca': d.get('marca', cel_exist.get('marca')).strip(),
            'imei': d.get('imei', cel_exist.get('imei')).strip(),
            'imei2': d.get('imei2', cel_exist.get('imei2', '')).strip(),
            'whatsapp': d.get('whatsapp', cel_exist.get('whatsapp', 'activo')),
            'estado': d.get('estado', cel_exist.get('estado', 'bueno'))
        }

        result = repo.update_celular(id, update_data)

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error: {result.get('error')}"}), 500

        return jsonify({'ok': True, 'id': id}), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/celulares/<int:id>', methods=['DELETE'])
@require_api_login
def delete_celular_route(id):
    try:
        repo.delete_celular(id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

# ════════════════════════════════════════════════════════════════
# SIM CARDS - HELPER FUNCTIONS
# ════════════════════════════════════════════════════════════════

def cleanup_simcard_duplicates():
    """Elimina SIM cards duplicadas (mantiene la más antigua)"""
    try:
        all_sims = repo.get_all_simcards_raw()
        numero_map: dict = {}
        for sim in all_sims:
            numero = sim.get('numero')
            if numero:
                numero_map.setdefault(numero, []).append(sim)
        for sims_list in numero_map.values():
            if len(sims_list) > 1:
                sims_list.sort(key=lambda x: x.get('created_at', ''))
                for sim_to_delete in sims_list[1:]:
                    repo.delete_simcard(sim_to_delete['id'])
    except Exception as e:
        print(f"Error limpiando duplicados: {str(e)}")

# ════════════════════════════════════════════════════════════════
# SIM CARDS
# ════════════════════════════════════════════════════════════════

@app.route('/api/simcards', methods=['GET'])
@require_api_login
def get_simcards():
    """Obtener todas las SIM cards"""
    try:
        simcards = repo.get_all_simcards()
        celulares_map = {c['id']: c for c in repo.get_all_celulares()}
        for sim in simcards:
            sim['celular'] = celulares_map.get(sim.get('celular_id'))
        return jsonify(simcards), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/simcards/<int:id>', methods=['GET'])
@require_api_login
def get_simcard_route(id):
    """Obtener una SIM card específica"""
    try:
        sim = repo.get_simcard(id)
        if not sim:
            return jsonify({'error': 'SIM card no encontrada'}), 404
        if sim.get('celular_id'):
            sim['celular'] = repo.get_celular(sim['celular_id'])
        sim['historial_bloqueos'] = repo.get_bloqueos_by_simcard(id)
        return jsonify(sim), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/simcards', methods=['POST'])
@require_api_login
def create_simcard():
    """Crear nueva SIM card"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        if not d.get('numero') or not d.get('operador'):
            return jsonify({'error': 'número y operador son requeridos'}), 400
        
        numero_limpio = d.get('numero').strip()
        numero_encoded = quote(numero_limpio, safe='')
        if repo.get_simcard_by_numero(numero_encoded):
            return jsonify({'error': f'Ya existe una SIM card con el número {numero_limpio}'}), 400

        OPERADORES = ['Movistar', 'Claro', 'Tigo', 'WOM', 'Exito']
        if d.get('operador') not in OPERADORES:
            return jsonify({'error': f'Operador debe ser: {", ".join(OPERADORES)}'}), 400

        if d.get('estado') and d.get('estado') not in ESTADOS_SIM:
            return jsonify({'error': f'Estado debe ser: {", ".join(ESTADOS_SIM)}'}), 400

        APPS = ['whatsapp', 'whatsapp_business']
        if d.get('app') and d.get('app') not in APPS:
            return jsonify({'error': f'App debe ser: {", ".join(APPS)}'}), 400

        if d.get('celular_id'):
            if not repo.get_celular(d['celular_id']):
                return jsonify({'error': 'Celular no encontrado'}), 404
            if repo.get_simcard_count_by_celular(d['celular_id']) >= 3:
                return jsonify({'error': 'Este celular ya tiene 3 números. Máximo permitido es 3 por celular'}), 400

        result = repo.create_simcard({
            'numero': numero_limpio,
            'serial': d.get('serial', '').strip(),
            'operador': d['operador'],
            'estado': d.get('estado', 'activo'),
            'app': d.get('app', 'whatsapp'),
            'sendflow': d.get('sendflow', 'no'),
            'celular_id': d.get('celular_id', None)
        })

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error: {result.get('error')}"}), 500

        if isinstance(result, list) and len(result) > 0:
            new_id = result[0].get('id')
            if d.get('celular_id'):
                repo.create_historial_sim_celular({'celular_id': d['celular_id'], 'simcard_id': new_id})
            return jsonify({'id': new_id, 'ok': True}), 201
        else:
            return jsonify({'ok': True}), 201
    except Exception as e:
        return _server_error(e)

@app.route('/api/simcards/<int:id>', methods=['PUT'])
@require_api_login
def update_simcard(id):
    """Actualizar una SIM card"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        sim_exist = repo.get_simcard(id)
        if not sim_exist:
            return jsonify({'error': 'SIM card no encontrada'}), 404

        old_celular_id = sim_exist.get('celular_id')
        new_celular_id = d.get('celular_id') if 'celular_id' in d else old_celular_id

        if d.get('numero') and d.get('numero').strip() != sim_exist.get('numero'):
            numero_nuevo = d.get('numero').strip()
            numero_encoded = quote(numero_nuevo, safe='')
            if repo.get_simcard_by_numero(numero_encoded):
                return jsonify({'error': f'Ya existe una SIM card con el número {numero_nuevo}'}), 400

        if d.get('operador'):
            OPERADORES = ['Movistar', 'Claro', 'Tigo', 'WOM', 'Exito']
            if d.get('operador') not in OPERADORES:
                return jsonify({'error': f'Operador debe ser: {", ".join(OPERADORES)}'}), 400

        if d.get('estado') and d.get('estado') not in ESTADOS_SIM:
            return jsonify({'error': f'Estado debe ser: {", ".join(ESTADOS_SIM)}'}), 400

        if d.get('app'):
            APPS = ['whatsapp', 'whatsapp_business']
            if d.get('app') not in APPS:
                return jsonify({'error': f'App debe ser: {", ".join(APPS)}'}), 400

        if new_celular_id:
            if not repo.get_celular(new_celular_id):
                return jsonify({'error': 'Celular no encontrado'}), 404
            if new_celular_id != old_celular_id and repo.get_simcard_count_by_celular(new_celular_id) >= 3:
                return jsonify({'error': 'El nuevo celular ya tiene 3 números. Máximo permitido es 3 por celular'}), 400

        update_data = {
            'numero': d.get('numero', sim_exist.get('numero')).strip(),
            'serial': d.get('serial', sim_exist.get('serial', '')).strip(),
            'operador': d.get('operador', sim_exist.get('operador')),
            'estado': d.get('estado', sim_exist.get('estado', 'activo')),
            'app': d.get('app', sim_exist.get('app', 'whatsapp')),
            'sendflow': d.get('sendflow', sim_exist.get('sendflow', 'no')),
            'celular_id': new_celular_id
        }

        old_estado = sim_exist.get('estado')
        new_estado = update_data.get('estado')
        if old_estado != new_estado:
            repo.create_historial_accion_simcard({
                'simcard_id': id,
                'accion': 'cambio_estado',
                'valor_anterior': old_estado,
                'valor_nuevo': new_estado,
                'fecha_hora': datetime.now().isoformat()
            })

        if old_celular_id != new_celular_id:
            if old_celular_id:
                repo.update_historial_sim_celular_by_sim(id, {'fecha_removida': datetime.now().isoformat()})
            if new_celular_id:
                repo.create_historial_sim_celular({'celular_id': new_celular_id, 'simcard_id': id})

        result = repo.update_simcard(id, update_data)

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error: {result.get('error')}"}), 500

        # El PATCH ya devuelve la fila actualizada: no hace falta releerla.
        if isinstance(result, list) and result:
            return jsonify({'ok': True, 'id': id}), 200
        return jsonify({'error': 'Error al actualizar SIM card'}), 500
    except Exception as e:
        return _server_error(e)

@app.route('/api/simcards/<int:id>', methods=['DELETE'])
@require_api_login
def delete_simcard(id):
    """Desasignar una SIM card del celular actual (no la elimina)
    
    Parámetro query: ?permanently=true para eliminar completamente
    """
    try:
        permanently = request.args.get('permanently', 'false').lower() == 'true'
        
        sim_data = repo.get_simcard(id)
        if not sim_data:
            return jsonify({'error': 'SIM card no encontrada'}), 404

        celular_id = sim_data.get('celular_id')

        if permanently:
            if celular_id:
                repo.update_historial_sim_celular_by_sim(id, {'fecha_removida': datetime.now().isoformat()})
            repo.delete_simcard(id)
            return jsonify({'ok': True, 'message': 'SIM card eliminada permanentemente'})
        else:
            if celular_id:
                repo.update_historial_sim_celular_by_sim(id, {'fecha_removida': datetime.now().isoformat()})
            repo.update_simcard(id, {'celular_id': None})
            return jsonify({'ok': True, 'message': 'SIM card desasignada del celular'})
    except Exception as e:
        return _server_error(e)

@app.route('/api/simcards/<int:id>/reasignar', methods=['POST'])
@require_api_login
def reasignar_simcard(id):
    """Reasignar una SIM card a otro celular"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        nuevo_celular_id = d.get('nuevo_celular_id')
        if not nuevo_celular_id:
            return jsonify({'error': 'nuevo_celular_id es requerido'}), 400
        
        sim_data = repo.get_simcard(id)
        if not sim_data:
            return jsonify({'error': 'SIM card no encontrada'}), 404

        old_celular_id = sim_data.get('celular_id')

        if not repo.get_celular(nuevo_celular_id):
            return jsonify({'error': 'Celular destino no encontrado'}), 404

        if nuevo_celular_id != old_celular_id and repo.get_simcard_count_by_celular(nuevo_celular_id) >= 3:
            return jsonify({'error': 'El celular destino ya tiene 3 números. Máximo permitido es 3 por celular'}), 400

        result = repo.update_simcard(id, {'celular_id': nuevo_celular_id})

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error: {result.get('error')}"}), 500

        if old_celular_id:
            repo.update_historial_sim_celular_by_sim(id, {'fecha_removida': datetime.now().isoformat()})
        repo.create_historial_sim_celular({'celular_id': nuevo_celular_id, 'simcard_id': id})
        
        return jsonify({'ok': True, 'id': id, 'message': f'SIM card reasignada de celular {old_celular_id} a {nuevo_celular_id}'}), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/simcards/cleanup/duplicates', methods=['POST'])
@require_api_login
def cleanup_duplicates_route():
    """Limpia manualmente duplicados en SIM cards"""
    try:
        cleanup_simcard_duplicates()
        return jsonify({'ok': True, 'message': 'Duplicados eliminados'}), 200
    except Exception as e:
        return _server_error(e)

# ════════════════════════════════════════════════════════════════
# HISTORIAL DE BLOQUEOS DE SIM CARDS
# ════════════════════════════════════════════════════════════════

@app.route('/api/simcards/<int:simcard_id>/bloqueos', methods=['GET'])
@require_api_login
def get_bloqueos_simcard(simcard_id):
    """Obtener historial de bloqueos de una SIM card"""
    try:
        return jsonify(repo.get_bloqueos_by_simcard(simcard_id)), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/simcards/<int:simcard_id>/historial-acciones', methods=['GET'])
@require_api_login
def get_historial_acciones_simcard(simcard_id):
    """Obtener historial automático de cambios en una SIM card"""
    try:
        result = repo.get_historial_acciones_simcard(simcard_id)
        if isinstance(result, list):
            return jsonify(result), 200
        return jsonify([]), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/simcards/<int:simcard_id>/bloqueos', methods=['POST'])
@require_api_login
def add_bloqueo_simcard(simcard_id):
    """Registrar un bloqueo de SIM card"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        if not repo.get_simcard(simcard_id):
            return jsonify({'error': 'SIM card no encontrada'}), 404

        result = repo.create_bloqueo_simcard({
            'simcard_id': simcard_id,
            'fecha_bloqueo': d.get('fecha_bloqueo', date.today().isoformat()),
            'fecha_desbloqueo': d.get('fecha_desbloqueo', None),
            'razon': d.get('razon', ''),
            'notas': d.get('notas', '')
        })

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error: {result.get('error')}"}), 500

        repo.update_simcard(simcard_id, {'estado': 'bloqueado'})
        
        if isinstance(result, list) and len(result) > 0:
            return jsonify({'id': result[0].get('id'), 'ok': True}), 201
        else:
            return jsonify({'ok': True}), 201
    except Exception as e:
        return _server_error(e)

@app.route('/api/bloqueos/<int:bloqueo_id>', methods=['PUT'])
@require_api_login
def update_bloqueo_simcard(bloqueo_id):
    """Actualizar un registro de bloqueo (especialmente fecha_desbloqueo)"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        bloqueo_exist = repo.get_bloqueo(bloqueo_id)
        if not bloqueo_exist:
            return jsonify({'error': 'Bloqueo no encontrado'}), 404

        update_data = {
            'fecha_bloqueo': d.get('fecha_bloqueo', bloqueo_exist.get('fecha_bloqueo')),
            'fecha_desbloqueo': d.get('fecha_desbloqueo', bloqueo_exist.get('fecha_desbloqueo')),
            'razon': d.get('razon', bloqueo_exist.get('razon', '')),
            'notas': d.get('notas', bloqueo_exist.get('notas', ''))
        }

        result = repo.update_bloqueo_simcard(bloqueo_id, update_data)

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f"Error: {result.get('error')}"}), 500

        return jsonify({'ok': True, 'id': bloqueo_id}), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/bloqueos/<int:bloqueo_id>', methods=['DELETE'])
@require_api_login
def delete_bloqueo_simcard_route(bloqueo_id):
    try:
        repo.delete_bloqueo_simcard(bloqueo_id)
        return jsonify({'ok': True})
    except Exception as e:
        return _server_error(e)

# ════════════════════════════════════════════════════════════════
# HISTORIAL DE SIM CARDS POR CELULAR
# ════════════════════════════════════════════════════════════════

@app.route('/api/celulares/<int:celular_id>/historial-sims', methods=['GET'])
@require_api_login
def get_historial_sims_celular(celular_id):
    """Obtener historial completo de SIM cards para un celular"""
    try:
        # Historial + las SIM cards referenciadas en 2 queries (antes: 1 por fila)
        historial = repo.get_historial_sims_celular(celular_id)
        sims_map = repo.get_simcards_by_ids([h.get('simcard_id') for h in historial])
        historial_enriquecido = []
        for h in historial:
            sim = sims_map.get(h.get('simcard_id'))
            historial_enriquecido.append({
                'id': h.get('id'),
                'celular_id': h.get('celular_id'),
                'simcard_id': h.get('simcard_id'),
                'fecha_agregada': h.get('fecha_agregada'),
                'fecha_removida': h.get('fecha_removida'),
                'notas': h.get('notas'),
                'simcard': sim
            })
        
        return jsonify(historial_enriquecido), 200
    except Exception as e:
        return _server_error(e)

# ════════════════════════════════════════════════════════════════
# ASIGNACIONES DE EQUIPOS - Entrada/Salida con Firma Digital
# ════════════════════════════════════════════════════════════════

@app.route('/api/asignaciones-equipos', methods=['GET'])
@require_api_login
def get_asignaciones_equipos():
    try:
        return jsonify(repo.get_all_asignaciones()), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/asignaciones-equipos/<int:id>', methods=['GET'])
@require_api_login
def get_asignacion_equipo(id):
    try:
        asig = repo.get_asignacion(id)
        if asig is None:
            return jsonify({'error': 'Asignación no encontrada'}), 404
        return jsonify(asig), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/asignaciones-equipos/<int:id>/exportar-pdf', methods=['GET'])
@require_api_login
def exportar_asignacion_pdf(id):
    """Comprobante en PDF de una asignación: respaldo de que el responsable firmó
    la entrega (y la devolución/desasignación, si ya ocurrió). Relee todo de la
    base para que el documento siempre refleje el estado real."""
    try:
        asig = repo.get_asignacion_raw(id)
        if asig is None:
            return jsonify({'error': 'Asignación no encontrada'}), 404
        usuario = repo.get_usuario_sin_password(asig.get('usuario_id')) or {}
        equipo = repo.get_equipo(asig.get('equipo_id')) or {}
        equipo['tipo_nombre'] = get_tipos_map().get(equipo.get('tipo_id'), equipo.get('tipo', 'Sin tipo'))

        pdf = _asignacion_pdf_bytes(asig, usuario, equipo)
        nombre = f"asignacion_{id}_{date.today().isoformat()}.pdf"
        return app.response_class(pdf, mimetype='application/pdf', headers={
            'Content-Disposition': f'attachment; filename="{nombre}"',
            'Content-Length': str(len(pdf)),
        })
    except Exception as e:
        return _server_error(e)

@app.route('/api/asignaciones-equipos', methods=['POST'])
@require_api_login
def create_asignacion_equipo():
    """Crear nueva asignación de equipo (entrada)"""
    try:
        d = request.json
        if not d:
            return jsonify({'error': 'Datos JSON requeridos'}), 400
        
        # Obtener y convertir IDs a integers
        try:
            equipo_id = int(d.get('equipo_id'))
            usuario_id = int(d.get('usuario_id'))
        except (ValueError, TypeError) as e:
            return jsonify({'error': f'IDs deben ser números enteros: {str(e)}'}), 400
        
        if not equipo_id or not usuario_id:
            return jsonify({'error': 'equipo_id y usuario_id son requeridos'}), 400
        
        equipo = repo.get_equipo(equipo_id)
        if not equipo:
            return jsonify({'error': f'Equipo con ID {equipo_id} no encontrado'}), 404

        usuario = repo.get_usuario(usuario_id)
        if not usuario:
            return jsonify({'error': f'Usuario con ID {usuario_id} no encontrado'}), 404

        if usuario.get('estado') != 'activo':
            return jsonify({'error': 'El usuario debe estar activo para recibir equipos'}), 400

        disponibilidad = equipo.get('disponibilidad', '')
        if 'retirado' in disponibilidad.lower() or 'baja' in disponibilidad.lower():
            return jsonify({'error': f'No se puede asignar equipo con estado: {disponibilidad}'}), 400

        existing_list = repo.get_asignaciones_activas_by_equipo(equipo_id)
        if existing_list:
            if equipo.get('usuario_id'):
                # El equipo tiene responsable activo → verificar duplicado o bloquear
                asig_exist = existing_list[0]
                cinco_segundos_atras = (datetime.now() - timedelta(seconds=5)).isoformat()
                if (asig_exist.get('usuario_id') == usuario_id
                        and asig_exist.get('fecha_asignacion', '') > cinco_segundos_atras):
                    return jsonify({
                        'id': asig_exist.get('id'),
                        'ok': True,
                        'message': 'Asignación ya existe (posible click duplicado)'
                    }), 201
                return jsonify({'error': 'Este equipo ya tiene una asignación abierta'}), 400
            else:
                # El equipo no tiene responsable → las asignaciones abiertas son huérfanas, cerrarlas
                for asig_huerfana in existing_list:
                    repo.update_asignacion(asig_huerfana['id'], {'estado': 'desasignada'})

        estado_equipo = d.get('estado_equipo', 'bueno')
        notas = d.get('notas', '').strip()

        firma_token = _generar_firma_token()
        asig_data = {
            'equipo_id': equipo_id,
            'usuario_id': usuario_id,
            'fecha_asignacion': datetime.now().isoformat(),
            'estado_equipo_entrada': estado_equipo,
            'notas_entrada': notas,
            'estado': 'abierta',
            'firma_token': firma_token
        }

        result = repo.create_asignacion(asig_data)

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f'Database error: {result.get("error")}'}), 500

        asignacion_id = None
        if isinstance(result, list) and len(result) > 0:
            asignacion_id = result[0].get('id')
        elif isinstance(result, dict) and 'id' in result:
            asignacion_id = result.get('id')
        elif isinstance(result, list) and len(result) == 0:
            recuperado = repo.get_ultima_asignacion_abierta_by_equipo_usuario(equipo_id, usuario_id)
            if recuperado:
                asignacion_id = recuperado.get('id')

        if not asignacion_id:
            return jsonify({'error': 'Failed to create assignment: ID not found after creation', 'debug': str(result)}), 500

        repo.update_equipo(equipo_id, {'usuario_id': usuario_id})

        repo.create_hoja_vida({
            'equipo_id': equipo_id,
            'tipo': 'asignacion',
            'titulo': f'Asignado a {usuario.get("nombre")}',
            'descripcion': f'Equipo asignado en entrada con estado: {estado_equipo}',
            'fecha': date.today().isoformat(),
            'responsable': session.get('username', 'Sistema')
        })
        
        return jsonify({
            'id': asignacion_id,
            'firma_token': firma_token,
            'ok': True,
            'message': 'Asignación creada. Proceda con firma de entrada.'
        }), 201
    
    except Exception as e:
        return _server_error(e)

@app.route('/api/asignaciones-equipos/<int:id>/upload-image', methods=['POST'])
@require_api_login
def upload_asignacion_image(id):
    """Subir imagen de entrada o salida"""
    try:
        imagen = request.files.get('imagen')
        numero = request.form.get('numero', '1')
        tipo = request.form.get('tipo', 'entrada')  # 'entrada' o 'salida'
        
        if not imagen:
            return jsonify({'error': 'No image provided'}), 400
        
        img_content = imagen.read()
        if not img_content or len(img_content) == 0:
            return jsonify({'error': 'Image is empty'}), 400
        
        # Generar path único
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        prefix = f'imagen{numero}_{tipo}' if tipo == 'salida' else f'imagen{numero}'
        folder = f"asignacion_{id}"
        img_filename = f"{prefix}_{timestamp}.jpg"
        img_path = f"{folder}/{img_filename}"
        
        # Subir a Storage
        try:
            img_url = supabase_storage_upload(img_content, img_path)
            if not img_url:
                return jsonify({'error': 'Storage upload failed'}), 500
        except Exception as e:
            return _server_error(e)
        
        # Guardar URL en sesión
        session_key = f'asig_{id}_img{numero}_{tipo}'
        session[session_key] = img_url
        
        return jsonify({'ok': True, 'url': img_url}), 201
    except Exception as e:
        return _server_error(e)

@app.route('/api/asignaciones-equipos/<int:id>/firma-entrada', methods=['POST'])
@require_api_login
def save_firma_entrada(id):
    """Guardar firma de entrada (asignación)"""
    try:
        firma_file = request.files.get('firma')
        img1_url = request.form.get('img1_url')
        img2_url = request.form.get('img2_url')
        
        if not firma_file or not img1_url or not img2_url:
            return jsonify({'error': 'Missing required data (firma)'}), 400
        
        if not repo.get_asignacion_raw(id):
            return jsonify({'error': 'Asignación no encontrada'}), 404

        firma_content = firma_file.read()
        if not firma_content or len(firma_content) == 0:
            return jsonify({'error': 'Signature is empty'}), 400

        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        folder = f"asignacion_{id}"
        firma_path = f"{folder}/firma_entrada_{timestamp}.jpg"

        try:
            firma_url = supabase_storage_upload(firma_content, firma_path)
            if not firma_url:
                return jsonify({'error': 'Storage upload failed'}), 500
        except Exception as e:
            return _server_error(e)

        result = repo.update_asignacion(id, {
            'firma_entrada_url': firma_url,
            'fecha_firma_entrada': datetime.now().isoformat()
        })

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': str(result.get('error'))}), 500
        
        return jsonify({
            'ok': True,
            'message': 'Firma de entrada registrada exitosamente'
        }), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/asignaciones-equipos/<int:id>/firma-salida', methods=['POST'])
@require_api_login
def save_firma_salida(id):
    """Guardar firma de salida (devolución)"""
    try:
        firma_file = request.files.get('firma')
        img1_url = request.form.get('img1_url')
        img2_url = request.form.get('img2_url')
        estado_equipo = request.form.get('estado_equipo', 'bueno')
        notas = request.form.get('notas', '').strip()
        
        if not firma_file or not img1_url or not img2_url:
            return jsonify({'error': 'Missing required data (firma)'}), 400
        
        asig = repo.get_asignacion_raw(id)
        if not asig:
            return jsonify({'error': 'Asignación no encontrada'}), 404

        if asig.get('estado') != 'abierta':
            return jsonify({'error': 'Solo se pueden cerrar asignaciones abiertas'}), 400

        firma_content = firma_file.read()
        if not firma_content or len(firma_content) == 0:
            return jsonify({'error': 'Signature is empty'}), 400

        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        folder = f"asignacion_{id}"
        firma_path = f"{folder}/firma_salida_{timestamp}.jpg"

        try:
            firma_url = supabase_storage_upload(firma_content, firma_path)
            if not firma_url:
                return jsonify({'error': 'Storage upload failed'}), 500
        except Exception as e:
            return _server_error(e)

        result = repo.update_asignacion(id, {
            'firma_salida_url': firma_url,
            'estado_equipo_salida': estado_equipo,
            'notas_salida': notas,
            'fecha_firma_salida': datetime.now().isoformat(),
            'fecha_devolucion': datetime.now().isoformat(),
            'estado': 'cerrada'
        })

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': str(result.get('error'))}), 500

        equipo_id = asig.get('equipo_id')
        if equipo_id:
            repo.update_equipo(equipo_id, {'usuario_id': None, 'disponibilidad': 'Disponible'})

        usr = repo.get_usuario(asig.get('usuario_id'))
        usuario_nombre = usr.get('nombre', 'Desconocido') if usr else 'Desconocido'

        repo.create_hoja_vida({
            'equipo_id': equipo_id,
            'tipo': 'devolucion',
            'titulo': f'Devuelto por {usuario_nombre}',
            'descripcion': f'Equipo devuelto con estado: {estado_equipo}. Notas: {notas}',
            'fecha': date.today().isoformat(),
            'responsable': session.get('username', 'Sistema')
        })
        
        return jsonify({
            'ok': True,
            'message': 'Asignación cerrada. Firma de salida registrada.'
        }), 200
    except Exception as e:
        return _server_error(e)


@app.route('/api/asignaciones-equipos/<int:id>/link-firma', methods=['GET'])
@require_api_login
def get_link_firma_asignacion(id):
    """Token del link público de firma, generándolo si el registro es anterior
    a la migración (firma_token NULL) o nunca tuvo uno."""
    try:
        registro = repo.get_asignacion_raw(id)
        if not registro:
            return jsonify({'error': 'Asignación no encontrada'}), 404
        token = registro.get('firma_token')
        if not token:
            token = _generar_firma_token()
            repo.update_asignacion(id, {'firma_token': token})
        return jsonify({'token': token})
    except Exception as e:
        return _server_error(e)


@app.route('/api/asignaciones-equipos/<int:id>', methods=['DELETE'])
@require_api_login
def delete_asignacion_route(id):
    """Eliminar una asignacion de equipo"""
    try:
        asig = repo.get_asignacion_raw(id)
        if not asig:
            return jsonify({'error': 'Asignacion no encontrada'}), 404

        equipo_id = asig.get('equipo_id')
        if equipo_id:
            repo.update_equipo(equipo_id, {'usuario_id': None, 'disponibilidad': 'Disponible'})

        repo.delete_asignacion(id)
        return jsonify({'ok': True, 'message': 'Asignacion eliminada'}), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/asignaciones-equipos/<int:id>/reasignar', methods=['PATCH'])
@require_api_login
def reassign_asignacion(id):
    """Reasignar equipo de un usuario a otro (requiere desasignación previa o equipo sin responsable)"""
    try:
        # Obtener ID del nuevo usuario
        data = request.json or {}
        nuevo_usuario_id = data.get('nuevo_usuario_id')
        
        if not nuevo_usuario_id:
            return jsonify({'error': 'nuevo_usuario_id es requerido'}), 400
        
        # Convertir a int
        try:
            nuevo_usuario_id = int(nuevo_usuario_id)
        except (ValueError, TypeError):
            return jsonify({'error': 'nuevo_usuario_id debe ser un número'}), 400
        
        asig = repo.get_asignacion_raw(id)
        if not asig:
            return jsonify({'error': 'Asignacion no encontrada'}), 404

        if asig.get('estado') != 'desasignada':
            return jsonify({'error': 'Solo se pueden reasignar asignaciones que han sido desasignadas. Estado actual: ' + asig.get('estado', 'desconocido')}), 400

        nuevo_usuario = repo.get_usuario(nuevo_usuario_id)
        if not nuevo_usuario:
            return jsonify({'error': f'Usuario con ID {nuevo_usuario_id} no encontrado'}), 404

        if nuevo_usuario.get('estado') != 'activo':
            return jsonify({'error': 'El nuevo usuario debe estar activo'}), 400

        equipo_id_check = asig.get('equipo_id')
        activas = repo.get_asignaciones_activas_by_equipo(equipo_id_check) if equipo_id_check else []
        if activas:
            # Click duplicado: ya existe una asignación abierta reciente para este
            # equipo y usuario (p.ej. doble clic en "Reasignar"). Responder idempotente
            # en vez de crear una segunda fila.
            cinco_segundos_atras = (datetime.now() - timedelta(seconds=5)).isoformat()
            dup = activas[0]
            if (dup.get('usuario_id') == nuevo_usuario_id
                    and dup.get('fecha_asignacion', '') > cinco_segundos_atras):
                return jsonify({
                    'ok': True,
                    'message': 'Reasignación ya existe (posible click duplicado)'
                }), 200
            return jsonify({'error': 'Este equipo ya tiene una asignación abierta'}), 400

        # Resolver el responsable anterior ANTES de crear la fila nueva: la fila vieja
        # ya quedó 'desasignada' apuntando a él y no se debe mutar (es historial real).
        anterior_usuario_id = asig.get('usuario_id')
        anterior_usuario = repo.get_usuario(anterior_usuario_id) if anterior_usuario_id else None
        anterior_usuario_nombre = anterior_usuario.get('nombre', 'Desconocido') if anterior_usuario else 'Desconocido'

        equipo_id = asig.get('equipo_id')

        nueva_asig_data = {
            'equipo_id': equipo_id,
            'usuario_id': nuevo_usuario_id,
            'fecha_asignacion': datetime.now().isoformat(),
            'estado_equipo_entrada': asig.get('estado_equipo_salida') or asig.get('estado_equipo_entrada') or 'bueno',
            'notas_entrada': '',
            'estado': 'abierta'
        }
        create_result = repo.create_asignacion(nueva_asig_data)

        if isinstance(create_result, dict) and create_result.get('error'):
            return jsonify({'error': f'Error al crear nueva asignación: {create_result.get("error")}'}), 500

        if equipo_id:
            equipo_update = repo.update_equipo(equipo_id, {'usuario_id': nuevo_usuario_id})

            if isinstance(equipo_update, dict) and equipo_update.get('error'):
                return jsonify({'error': f'Error al actualizar responsable del equipo: {equipo_update.get("error")}'}), 500

            nuevo_usuario_nombre = nuevo_usuario.get('nombre', 'Desconocido')
            repo.create_hoja_vida({
                'equipo_id': equipo_id,
                'tipo': 'reasignacion',
                'titulo': f'Reasignado a {nuevo_usuario_nombre}',
                'descripcion': f'Reasignado de {anterior_usuario_nombre} a {nuevo_usuario_nombre}.',
                'fecha': date.today().isoformat(),
                'responsable': session.get('username', 'Sistema')
            })
        
        return jsonify({
            'ok': True,
            'message': f'Equipo reasignado a {nuevo_usuario.get("nombre")} exitosamente'
        }), 200
    except Exception as e:
        return _server_error(e)

@app.route('/api/asignaciones-equipos/<int:id>/desasignar', methods=['PATCH'])
@require_api_login
def unassign_asignacion(id):
    """Desasignar equipo: cambiar estado a desasignada, limpiar usuario_id y guardar en historial"""
    try:
        asig = repo.get_asignacion_raw(id)
        if not asig:
            return jsonify({'error': 'Asignacion no encontrada'}), 404

        if asig.get('estado') != 'cerrada':
            return jsonify({'error': 'Solo se pueden desasignar asignaciones cerradas'}), 400

        equipo_id = asig.get('equipo_id')
        usuario_id = asig.get('usuario_id')

        usr = repo.get_usuario(usuario_id)
        usuario_nombre = usr.get('nombre', 'Desconocido') if usr else 'Desconocido'

        if equipo_id:
            equipo_update = repo.update_equipo(equipo_id, {'usuario_id': None, 'disponibilidad': 'Disponible'})
            if isinstance(equipo_update, dict) and equipo_update.get('error'):
                return jsonify({'error': f'Error al limpiar responsable del equipo: {equipo_update.get("error")}'}), 500

        result = repo.update_asignacion(id, {'estado': 'desasignada'})

        if isinstance(result, dict) and result.get('error'):
            return jsonify({'error': f'Error al actualizar estado: {result.get("error")}'}), 500

        repo.create_hoja_vida({
            'equipo_id': equipo_id,
            'tipo': 'desasignacion',
            'titulo': f'Desasignado de {usuario_nombre}',
            'descripcion': f'Equipo desasignado del responsable {usuario_nombre}.',
            'fecha': date.today().isoformat(),
            'responsable': session.get('username', 'Sistema')
        })
        
        return jsonify({'ok': True, 'message': 'Equipo desasignado y liberado del responsable'}), 200
    except Exception as e:
        return _server_error(e)



# ════════════════════════════════════════════════════════════════════════════
# PUBLIC SIGNATURE ENDPOINTS (para asignaciones - sin login requerido)
# ════════════════════════════════════════════════════════════════════════════

@app.route('/api/asignaciones-equipos/<int:id>/publico', methods=['GET'])
def get_asignacion_publico(id):
    """Obtener datos de asignacion para pagina de firma publica. Requiere firma_token válido."""
    try:
        asig = repo.get_asignacion_raw(id)
        if not asig:
            return _rechazo_publico()
        if not _token_publico_valido(asig, _token_de_request()):
            return _rechazo_publico()

        equipo_id = asig.get('equipo_id')
        equipo_data = {}
        if equipo_id:
            equipo_data = repo.get_equipo(equipo_id) or {}
            asig['equipo_nombre'] = equipo_data.get('nombre', 'Equipo desconocido')
            asig['equipo_codigo'] = equipo_data.get('serial', 'N/A')
            asig['equipo_serial'] = equipo_data.get('serial', '')

        usuario_id = asig.get('usuario_id')
        if usuario_id:
            usr = repo.get_usuario(usuario_id)
            if usr:
                asig['usuario_nombre'] = usr.get('nombre', 'Usuario desconocido')
        
        # ═══════════════════════════════════════════════════════════════
        # Construir campo de notas combinadas (asignación + equipo)
        # ═══════════════════════════════════════════════════════════════
        notas_list = []
        
        # Notas de la asignación (según el tipo de firma)
        tipo_firma = 'entrada'  # Default
        notas_asig = asig.get('notas_entrada') or asig.get('notas_salida') or asig.get('notas')
        if notas_asig:
            notas_list.append(f"📝 Observaciones de la asignación:\n{notas_asig}")
        
        # Descripción/notas del equipo
        desc_equipo = equipo_data.get('descripcion') or equipo_data.get('notas')
        if desc_equipo:
            notas_list.append(f"💻 Notas del equipo:\n{desc_equipo}")
        
        # Estado del equipo si existe
        estado_equipo = asig.get('estado_equipo_entrada')
        if estado_equipo:
            notas_list.append(f"⚙️ Estado del equipo: {estado_equipo}")
        
        # Combinar todas las notas
        if notas_list:
            asig['notas'] = '\n\n'.join(notas_list)
        else:
            asig['notas'] = 'Sin observaciones'
        
        return jsonify(asig)
    except Exception as e:
        return _server_error(e)


@app.route('/api/asignaciones-equipos/<int:id>/save-signature-public', methods=['POST'])
def save_asignacion_signature_public(id):
    """Guardar firma de asignacion desde link publico (máximo 1 intento). Requiere firma_token válido."""
    try:
        firma_file = request.files.get('firma')
        tipo_firma = request.form.get('tipo', 'entrada')
        politica_aceptada = request.form.get('politica_aceptada', 'false').lower() == 'true'

        if not firma_file:
            return jsonify({'error': 'Missing signature'}), 400

        asig = repo.get_asignacion_raw(id)
        if not asig:
            return _rechazo_publico()
        if not _token_publico_valido(asig, _token_de_request()):
            return _rechazo_publico()

        # Validar que solo se puede firmar 1 vez por tipo
        if tipo_firma == 'entrada' and asig.get('firma_entrada_url'):
            return jsonify({'error': 'Esta asignación ya ha sido firmada en entrada. No se permite firmar de nuevo.'}), 403
        elif tipo_firma == 'salida' and asig.get('firma_salida_url'):
            return jsonify({'error': 'Esta asignación ya ha sido firmada en salida. No se permite firmar de nuevo.'}), 403
        elif tipo_firma == 'desasignacion' and asig.get('firma_desasignacion_url'):
            return jsonify({'error': 'Esta desasignación ya ha sido firmada. No se permite firmar de nuevo.'}), 403
        firma_content = firma_file.read()
        if not firma_content:
            return jsonify({'error': 'Signature is empty'}), 400
        
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        folder = f"asignacion_{id}"
        
        # Determinar prefijo según tipo de firma
        if tipo_firma == 'entrada':
            prefix = 'firma_entrada'
        elif tipo_firma == 'desasignacion':
            prefix = 'firma_desasignacion'
        else:  # 'salida'
            prefix = 'firma_salida'
            
        firma_filename = f"{prefix}_{timestamp}.jpg"
        firma_path = f"{folder}/{firma_filename}"
        
        try:
            firma_url = supabase_storage_upload(firma_content, firma_path)
            if not firma_url:
                return jsonify({'error': 'Storage upload failed'}), 500
        except Exception as e:
            return _server_error(e)
        
        # Preparar datos minimalistas solo con campos que definitivamente existen
        update_data = {}
        
        if tipo_firma == 'entrada':
            update_data['firma_entrada_url'] = firma_url
            update_data['fecha_firma_entrada'] = datetime.now().isoformat()
            update_data['politica_aceptada'] = politica_aceptada
            update_data['fecha_aceptacion_politica'] = datetime.now().isoformat()
        elif tipo_firma == 'desasignacion':
            update_data['firma_desasignacion_url'] = firma_url
            update_data['fecha_firma_desasignacion'] = datetime.now().isoformat()
            update_data['estado'] = 'desasignada'  # ✅ Cambiar estado
            
            # Limpiar usuario_id del equipo (dejar sin dueño) - CRITICAL
            equipo_id = asig.get('equipo_id')
            usuario_id = asig.get('usuario_id')
            if equipo_id:
                repo.update_equipo(equipo_id, {'usuario_id': None, 'disponibilidad': 'Disponible'})

                usuario_nombre = 'Desconocido'
                if usuario_id:
                    usr = repo.get_usuario(usuario_id)
                    if usr:
                        usuario_nombre = usr.get('nombre', 'Desconocido')

                repo.create_hoja_vida({
                    'equipo_id': equipo_id,
                    'tipo': 'desasignacion',
                    'titulo': f'Desasignado de {usuario_nombre}',
                    'descripcion': f'Equipo desasignado del responsable {usuario_nombre} mediante firma de desasignación.',
                    'fecha': date.today().isoformat(),
                    'responsable': 'Sistema (Firma Pública)'
                })
        else:  # 'salida'
            update_data['firma_salida_url'] = firma_url
            update_data['fecha_firma_salida'] = datetime.now().isoformat()
            update_data['estado'] = 'cerrada'

            equipo_id = asig.get('equipo_id')
            usuario_id = asig.get('usuario_id')
            if equipo_id:
                repo.update_equipo(equipo_id, {'usuario_id': None, 'disponibilidad': 'Disponible'})
                usuario_nombre = 'Desconocido'
                if usuario_id:
                    usr = repo.get_usuario(usuario_id)
                    if usr:
                        usuario_nombre = usr.get('nombre', 'Desconocido')
                repo.create_hoja_vida({
                    'equipo_id': equipo_id,
                    'tipo': 'devolucion',
                    'titulo': f'Devuelto por {usuario_nombre}',
                    'descripcion': 'Equipo devuelto mediante firma pública de devolución.',
                    'fecha': date.today().isoformat(),
                    'responsable': 'Sistema (Firma Pública)'
                })
        
        try:
            result = repo.update_asignacion(id, update_data)
            if isinstance(result, dict) and result.get('error'):
                return jsonify({'error': f'Error al actualizar asignación: {result.get("error")}'}), 500
        except Exception as e:
            return _server_error(e)
        
        return jsonify({'ok': True, 'message': f'Firma de {tipo_firma} guardada exitosamente'}), 201
    except Exception as e:
        import traceback
        error_msg = f"{str(e)} | {traceback.format_exc()}"
        return jsonify({'error': error_msg}), 500


if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5000))
    app.run(host='0.0.0.0', port=port, debug=False)
