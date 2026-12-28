/* ════════════════════════════════════════════════════
   STATE & HELPERS
════════════════════════════════════════════════════ */
let EQ=[],USR=[],LOANS=[],LOANS_MASIVOS=[],MANTS=[],LICENCIAS=[],APLICATIVOS=[],CELULARES=[],SIMCARDS=[],ASIGNACIONES=[],DASH={},TIPOS=[],ROLES=[];
let PERMISOS={modulos:[],areas:{}};
let CURRENT_USER=null;
let editEqId=null, editUsrId=null, editMantId=null, editLoanId=null, editLicenseId=null, curHVId=null;
let TIPOS_DOCUMENTO=[], curDocUsrId=null, curDocUsrFull=null, docHistorialRaw=[];
let _loanScanTimer=null;
const TODAY=new Date().toISOString().split('T')[0];

// Texto libre (notas, descripciones, nombres…) que viene de la API SIEMPRE pasa
// por aquí antes de insertarse en el DOM vía innerHTML/template strings — evita
// que un campo con "<img onerror=...>" se ejecute como script en la sesión de
// quien lo vea después.
const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// Icono SVG del sprite como string, para insertarlo en innerHTML/template strings
const icon=name=>`<svg class="icon"><use href="#icon-${name}"/></svg>`;

const THEME_KEY='activosla_theme';
function applyThemeIcon(){
  const btn=document.getElementById('themeToggleBtn');
  if(btn)btn.innerHTML=document.documentElement.getAttribute('data-theme')==='light'?'<svg class="icon"><use href="#icon-sol"/></svg>':'<svg class="icon"><use href="#icon-luna"/></svg>';
}
function toggleTheme(){
  const next=document.documentElement.getAttribute('data-theme')==='light'?'dark':'light';
  document.documentElement.setAttribute('data-theme',next);
  try{localStorage.setItem(THEME_KEY,next);}catch(e){}
  applyThemeIcon();
}

const CACHE_KEY='activosla_v2';
const CACHE_TTL=60000;
function _saveCache(d,sec,mr){try{localStorage.setItem(CACHE_KEY,JSON.stringify({ts:Date.now(),d,sec,mr}));}catch(e){}}
function _loadCache(){try{const r=JSON.parse(localStorage.getItem(CACHE_KEY)||'null');return r&&Date.now()-r.ts<CACHE_TTL?r:null;}catch(e){return null;}}
function _invalidateCache(){try{localStorage.removeItem(CACHE_KEY);}catch(e){}}

const _dbt={};
function db(key,fn){clearTimeout(_dbt[key]);_dbt[key]=setTimeout(fn,200);}

/* Carga perezosa de librerías externas. Antes se descargaban html5-qrcode (~250 KB)
   y JsBarcode en cada visita aunque el usuario nunca abriera el escáner ni las
   etiquetas. Cada URL se inyecta una sola vez; las llamadas siguientes reutilizan
   la misma promesa. */
const LIBS={
  qrcode:{url:'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js',global:'Html5Qrcode'},
  barcode:{url:'https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js',global:'JsBarcode'},
  jspdf:{url:'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js',global:'jspdf'},
  signpad:{url:'https://cdn.jsdelivr.net/npm/signature_pad@4.1.7/dist/signature_pad.umd.min.js',global:'SignaturePad'}
};
const _libs={};
function loadLib(name){
  const lib=LIBS[name];
  if(window[lib.global])return Promise.resolve(true);
  if(!_libs[name]){
    _libs[name]=new Promise(resolve=>{
      const s=document.createElement('script');
      s.src=lib.url;
      s.onload=()=>resolve(true);
      s.onerror=()=>{_libs[name]=null;resolve(false);};
      document.head.appendChild(s);
    });
  }
  return _libs[name];
}

const api=async(url,m='GET',b=null)=>{
  try{
    const r=await fetch(url,{method:m,credentials:'include',headers:{'Content-Type':'application/json'},body:b?JSON.stringify(b):null});
    const data=await r.json();
    // Se conserva el resto del cuerpo del error (dependencias, sugerencia…)
    if(!r.ok){
      const extra=(data&&typeof data==='object'&&!Array.isArray(data))?data:{};
      return {...extra,error:(extra.error)||'API Error'};
    }
    if(m!=='GET') _invalidateCache();
    return data;
  }catch(e){
    return {error:e.message};
  }
};

/* DELETE que solo refresca y avisa de éxito si el servidor confirmó el borrado.
   Antes se mostraba "eliminado" aunque la base rechazara la operación. */
async function apiDelete(url,{confirmar,exito,onOk}={}){
  if(confirmar&&!confirm(confirmar))return false;
  const res=await api(url,'DELETE');
  if(res.error){toast(res.error,'err');return false;}
  if(onOk)await onOk();
  if(exito)toast(exito,'ok');
  return true;
}

const open=id=>document.getElementById(id).classList.add('open');
const close=id=>{
  document.getElementById(id).classList.remove('open');
  // Resetear flag de envío si el modal se cierra
  isSubmitting=false;
};
function openImageLightbox(url,title=''){
  document.getElementById('lightboxImg').src=url;
  document.getElementById('lightboxTitle').textContent=title;
  document.getElementById('ovImageLightbox').style.display='flex';
}
function closeImageLightbox(){
  document.getElementById('ovImageLightbox').style.display='none';
  document.getElementById('lightboxImg').src='';
}
const $=id=>document.getElementById(id);

function toast(msg,type='info'){
  const icons={ok:'check',err:'error',info:'info',warn:'advertencia'};
  const t=document.createElement('div');
  t.className=`toast ${type}`;
  // msg se inserta como texto (no innerHTML) para no abrir una vía de XSS con datos sin escapar
  t.innerHTML=`${icon(icons[type]||'info')}<span></span>`;
  t.querySelector('span').textContent=msg;
  const wrap=document.getElementById('toastWrap')||document.body;
  wrap.appendChild(t);
  setTimeout(()=>t.remove(),3500);
}

const fmt=n=>n?'$'+Number(n).toLocaleString('es-CO'):'—';
const fmtDate=d=>{
  if(!d)return'—';
  // Manejar ISO timestamps (2026-03-26T15:09:57.237541)
  if(d.includes('T')){
    const[datePart,timePart]=d.split('T');
    const[y,mo,dd]=datePart.split('-');
    const[hh,mm]=timePart.split(':');
    return`${dd}/${mo}/${y} ${hh}:${mm}`;
  }
  // Si solo es YYYY-MM-DD
  const[y,mo,dd]=d.split('-');
  return`${dd}/${mo}/${y}`;
};
const daysLeft=d=>{if(!d)return null;const diff=Math.ceil((new Date(d)-new Date(TODAY))/(1000*60*60*24));return diff};

const TIPO_ICON={Computador:icon('laptop'),Teclado:icon('teclado'),Mouse:icon('mouse'),Monitor:icon('monitor'),UPS:icon('bateria'),Impresora:icon('imprimir'),Tablet:icon('tablet'),'Teléfono':icon('celular'),Tripode:icon('camara'),Silla:icon('silla'),'Pantalla led':icon('pantalla'),Servidor:icon('servidor'),Router:icon('antena'),Switch:icon('red'),Otro:icon('caja')};
const AV_COLORS=['#4f8ef7','#2dd4bf','#a78bfa','#fbbf24','#f87171','#34d399','#fb923c'];

// Nota: 'activo' se reutiliza para dos cosas: estado de equipos/usuarios (Activo)
// y estado de préstamos masivos sin firmar (Pendiente firma) — mismo código, significado distinto según el contexto.
function bsClass(s,ctx){
  if(ctx==='loan'&&s==='activo') return 'bs-solicitado';
  const m={bueno:'bs-bueno',regular:'bs-regular','dañado':'bs-dañado',en_reparacion:'bs-en_reparacion',
    activo:'bs-activo',inactivo:'bs-inactivo',bloqueado:'bs-bloqueado',reserva:'bs-reserva',desactivado:'bs-desactivado',devuelto:'bs-devuelto',
    completado:'bs-completado',en_proceso:'bs-en_proceso',pendiente:'bs-pendiente',cancelado:'bs-cancelado',
    preventivo:'bs-preventivo',correctivo:'bs-correctivo','inspección':'bs-inspección',
    solicitado:'bs-solicitado',firmado:'bs-firmado',vencido:'bs-vencido','por_vencer':'bs-amber'};
  return m[s]||'';
}
function bsLabel(s,ctx){
  if(ctx==='loan'&&s==='activo') return 'Pendiente firma';
  const m={bueno:'Bueno',regular:'Regular','dañado':'Dañado',en_reparacion:'En reparación',
    activo:'Activo',inactivo:'Inactivo',bloqueado:'Bloqueado',reserva:'Reserva',desactivado:'Desactivado',devuelto:'Devuelto',
    completado:'Completado',en_proceso:'En proceso',pendiente:'Pendiente',cancelado:'Cancelado',
    preventivo:'Preventivo',correctivo:'Correctivo','inspección':'Inspección',
    solicitado:'Solicitado',firmado:'Firmado',vencido:'Vencido','por_vencer':'Por vencer'};
  return m[s]||s;
}

/* ════════════════════════════════════════════════════
   ADVANCED FILTER SYSTEM - Búsqueda Multi-campo
════════════════════════════════════════════════════ */

// Definición de campos de búsqueda por vista
const SEARCH_FIELDS={
  eq:['nombre','serial','marca','modelo','tipo_nombre','disponibilidad'],
  usu:['nombre','email','notification_email','departamento','telefono'],
  mant:['equipo_nombre','descripcion','tecnico'],
  loan:['equipo_nombre','usuario_nombre','departamento'],
  license:['nombre','proveedor','tipo'],
  aplicativo:['nombre'],
  celular:['nombre','marca','imei','imei2'],
  simcard:['numero','operador','celular.imei'],
  asignaciones:['equipo.nombre','equipo.serial','usuario.nombre','usuario.departamento'],
  tipos:['nombre','descripcion'],
  roles:['nombre','descripcion'],
  entrega:['nombres','apellidos','correo','telefono','identificacion']
};

// Función para obtener valor anidado (ej: 'equipo.nombre')
function getNestedValue(obj,path){
  if(!obj||!path)return '';
  return path.split('.').reduce((acc,part)=>acc?.[part]||'',obj);
}

// Búsqueda multi-campo mejorada
function searchMultiField(data,query,fieldsArray){
  if(!query||query.length<1)return data;
  const q=query.toLowerCase();
  return data.filter(item=>
    fieldsArray.some(field=>{
      const value=getNestedValue(item,field);
      return String(value).toLowerCase().includes(q);
    })
  );
}

// Sistema de filtros por vista
const activeFilters={};

// Selección de equipos para exportar: persiste entre páginas y cambios de filtro,
// igual que la búsqueda incremental del préstamo masivo.
const eqSelectedIds=new Set();

function applyAdvancedFilters(viewType,data){
  const filters=activeFilters[viewType]||[];
  if(!filters.length)return data;
  
  return data.filter(item=>{
    return filters.every(filter=>{
      const value=getNestedValue(item,filter.field);
      switch(filter.operator){
        case'equals':return String(value)===String(filter.value);
        case'contains':return String(value).toLowerCase().includes(String(filter.value).toLowerCase());
        case'gt':return Number(value)>Number(filter.value);
        case'lt':return Number(value)<Number(filter.value);
        case'gte':return Number(value)>=Number(filter.value);
        case'lte':return Number(value)<=Number(filter.value);
        case'in':return filter.value.includes(value);
        case'date_after':return new Date(value)>=new Date(filter.value);
        case'date_before':return new Date(value)<=new Date(filter.value);
        default:return true;
      }
    });
  });
}

function addFilter(viewType,field,operator,value,label=''){
  if(!activeFilters[viewType])activeFilters[viewType]=[];
  const filterId='f_'+Math.random().toString(36).substr(2,9);
  activeFilters[viewType].push({id:filterId,field,operator,value,label});
  return filterId;
}

function removeFilter(viewType,filterId){
  if(!activeFilters[viewType])return;
  activeFilters[viewType]=activeFilters[viewType].filter(f=>f.id!==filterId);
}

function clearAllFilters(viewType){
  activeFilters[viewType]=[];
}

function getActiveFilters(viewType){
  return activeFilters[viewType]||[];
}

/* ════════════════════════════════════════════════════
   NAVIGATION
════════════════════════════════════════════════════ */
const PAGE_TITLES={dashboard:'Panel de control',equipos:'Equipos',mantenimientos:'Mantenimientos',
  usuarios:'Responsables',prestamos:'Préstamos',licencias:'Licencias',aplicativos:'Aplicativos',celulares:'Celulares',simcards:'SIM Cards',calendario:'Calendario',documentos:'Documentos',reportes:'Reportes','admin-tipos':'Tipos de Equipos','admin-roles':'Roles',etiquetas:'Etiquetas de Activos',entregalibro:'Entrega de Libro'};

function toggleFiltersPanel(headEl){
  const panel=headEl.closest('.tbl-toolbar');
  const collapsed=panel.classList.toggle('collapsed');
  headEl.setAttribute('aria-expanded',String(!collapsed));
}

function toggleSidebar(){
  const sb=document.querySelector('.sidebar');
  const ov=$('sidebarOverlay');
  sb.classList.toggle('open');
  ov.classList.toggle('open');
}
function closeSidebar(){
  document.querySelector('.sidebar')?.classList.remove('open');
  $('sidebarOverlay')?.classList.remove('open');
}

function nav(page){
  const target=$('page-'+page);
  if(!target)return; // página desconocida (ej. valor corrupto en localStorage) — no hacer nada
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(b=>b.classList.remove('active'));
  target.classList.add('active');
  $('pgTitle').textContent=PAGE_TITLES[page]||page;
  document.querySelectorAll('.nav-btn').forEach(b=>{if(b.getAttribute('onclick')?.includes(`'${page}'`))b.classList.add('active')});
  closeSidebar();
  try{localStorage.setItem('activePage',page);}catch{}
  const _safe=(fn,name)=>{try{fn();}catch(e){console.error('[nav:'+name+']',e);}};
  if(page==='equipos')_safe(renderEq,'equipos');
  if(page==='mantenimientos'){_safe(updateMantEquiposSelect,'updateMantSel');_safe(renderMant,'mant');}
  if(page==='usuarios'){_safe(updateDptosSelect,'updateDptos');_safe(renderUsr,'usr');}
  if(page==='prestamos'){_safe(updateLoanDptosSelect,'updateLoanDptos');_safe(renderLoan,'loan');}
  if(page==='licencias'){_safe(updateLicenseProveedoresSelect,'updateLicProv');_safe(renderLicenses,'licencias');}
  if(page==='aplicativos')_safe(renderAplicativos,'aplicativos');
  if(page==='celulares'){_safe(updateCelularMarcasSelect,'updateCelMarcas');_safe(renderCelulares,'celulares');}
  if(page==='simcards')_safe(renderSimcards,'simcards');
  if(page==='asignaciones'){_safe(actualizarFiltrosAsignaciones,'filtrosAsig');_safe(renderAsignaciones,'asignaciones');}
  if(page==='calendario')_safe(renderCal,'calendario');
  if(page==='documentos')_safe(renderDocumentos,'documentos');
  if(page==='reportes')_safe(renderReportes,'reportes');
  if(page==='admin-tipos')_safe(renderTipos,'tipos');
  if(page==='admin-roles'){_safe(loadRoles,'loadRoles');_safe(renderRoles,'roles');loadPermisos().then(()=>_safe(renderPermisos,'permisos'));_safe(loadUsuariosConAcceso,'usuariosConAcceso');}
  if(page==='etiquetas')_safe(renderEtiquetas,'etiquetas');
  if(page==='entregalibro')_safe(loadEntregas,'entregalibro');
}

/* ════════════════════════════════════════════════════
   INIT
════════════════════════════════════════════════════ */
function _aplicarRestriccionArea(permitidas){
  document.querySelectorAll('.nav-btn').forEach(b=>{
    const p=b.getAttribute('onclick')?.match(/nav\('([\w-]+)'\)/)?.[1];
    if(p&&!permitidas.includes(p))b.style.display='none';
  });
  document.querySelectorAll('.nav-section').forEach(sec=>{
    const visible=[...sec.querySelectorAll('.nav-btn')].some(b=>b.style.display!=='none');
    sec.style.display=visible?'':'none';
  });
}

// Cuenta exclusiva del módulo 'entregalibro': se renombra a "Objetos perdidos"
function _renombrarEntregaLibro(){
  const navBtn=document.querySelector(`.nav-btn[onclick="nav('entregalibro')"]`);
  if(navBtn) navBtn.innerHTML=`<div class="nav-icon">${icon('maleta')}</div> Objetos perdidos`;
  const heading=document.querySelector('#page-entregalibro .pg-heading h2');
  if(heading) heading.textContent='Objetos perdidos';
  const subtitulo=document.querySelector('#page-entregalibro .pg-heading p');
  if(subtitulo) subtitulo.textContent='Registro de objetos perdidos con firma y foto de evidencia';
  PAGE_TITLES.entregalibro='Objetos perdidos';
}

async function init(){
  applyThemeIcon();
  const [user]=await Promise.all([api('/api/user').catch(()=>null),loadAll(),loadPermisos()]);
  CURRENT_USER=user&&!user.error?user:null;
  const modulos=user&&user.modulos_permitidos; // null = sin restricción (admin ve todo)
  if(user&&!user.error){
    $('uName').textContent=user.nombre||'Administrador';
    $('userEmail').textContent=user.email||'email@example.com';
  }
  if(modulos){
    _aplicarRestriccionArea(modulos);
    // Cuenta exclusiva del módulo 'entregalibro': se renombra a "Objetos perdidos"
    if(modulos.length===1&&modulos[0]==='entregalibro')_renombrarEntregaLibro();
  }
  renderDashboard();
  // Recordar la última pestaña visitada para que F5 / recargar no regrese siempre a Inicio.
  let storedPage=null;
  try{storedPage=localStorage.getItem('activePage');}catch{}
  if(modulos&&modulos.length){
    nav(storedPage&&modulos.includes(storedPage)?storedPage:modulos[0]);
  }else if(storedPage&&storedPage!=='dashboard'){
    nav(storedPage);
  }
  const eqMatch=window.location.pathname.match(/\/equipo\/(\d+)/);
  if(eqMatch){
    const targetId=parseInt(eqMatch[1]);
    nav('equipos');
    const eq=EQ.find(e=>e.id===targetId);
    if(eq){toast(`Equipo: ${eq.nombre}`,'ok');editEq(targetId);}
    else toast('Equipo no encontrado en inventario','err');
  }
}

function _enrich(){
  const em=Object.fromEntries(EQ.map(e=>[e.id,e]));
  const um=Object.fromEntries(USR.map(u=>[u.id,u]));
  LOANS=LOANS.map(l=>{const e=em[l.equipo_id]||{},u=um[l.usuario_id]||{};return{...l,equipo_nombre:e.nombre||'Equipo desconocido',equipo_tipo:e.tipo_nombre||'Desconocido',usuario_nombre:u.nombre||'Usuario desconocido',departamento:u.departamento||''};});
  MANTS=MANTS.map(m=>{const e=em[m.equipo_id]||{};return{...m,equipo_nombre:e.nombre||'Equipo desconocido',equipo_tipo:e.tipo_nombre||'Desconocido'};});
  ASIGNACIONES=ASIGNACIONES.map(a=>({...a,equipo:em[a.equipo_id]||{},usuario:um[a.usuario_id]||{}}));
}

function computeDash(){
  const today=new Date().toISOString().split('T')[0];
  const in7=new Date(Date.now()+7*864e5).toISOString().split('T')[0];
  const estados={},tipos_count={};let valor_total=0;
  for(const eq of EQ){
    const est=eq.estado||'desconocido';estados[est]=(estados[est]||0)+1;
    const t=eq.tipo_nombre||eq.tipo||'Sin tipo';tipos_count[t]=(tipos_count[t]||0)+1;
    valor_total+=parseInt(eq.valor||0)||0;
  }
  const tipos_equipos=Object.entries(tipos_count).sort((a,b)=>b[1]-a[1]).slice(0,7).map(([k,v])=>({tipo_nombre:k,tipo:k,count:v}));
  let prestamos_activos=0,mant_en_proceso=0,preventivos_vencidos=0;
  const prestamos_vencidos=[],proximos_vencer=[];
  for(const l of LOANS){
    if(l.estado!=='devuelto'){
      prestamos_activos++;
      const fd=l.fecha_devolucion_esperada;
      if(fd){if(fd<today)prestamos_vencidos.push(l);else if(fd<=in7)proximos_vencer.push(l);}
    }
  }
  for(const l of (LOANS_MASIVOS||[])){
    if(l.estado!=='devuelto'){
      prestamos_activos++;
      const fd=l.fecha_devolucion_esperada;
      if(fd){if(fd<today)prestamos_vencidos.push(l);else if(fd<=in7)proximos_vencer.push(l);}
    }
  }
  for(const m of MANTS){
    if(m.estado!=='completado')mant_en_proceso++;
    if(m.tipo==='preventivo'&&m.proxima_revision&&m.proxima_revision<today)preventivos_vencidos++;
  }
  return{total_equipos:EQ.length,total_usuarios:USR.filter(u=>u.estado==='activo').length,prestamos_activos,mant_en_proceso,estados,tipos_equipos,preventivos_vencidos,valor_total,proximos_vencer,prestamos_vencidos};
}

async function _refreshEq(){const r=await api('/api/equipos');if(!r.error&&Array.isArray(r)){EQ=r;_enrich();}}
async function _refreshUsr(){const r=await api('/api/usuarios');if(!r.error&&Array.isArray(r)){USR=r;_enrich();}}
async function _refreshLoans(){const r=await api('/api/prestamos');if(!r.error&&Array.isArray(r)){const em=Object.fromEntries(EQ.map(e=>[e.id,e])),um=Object.fromEntries(USR.map(u=>[u.id,u]));LOANS=r.map(l=>{const e=em[l.equipo_id]||{},u=um[l.usuario_id]||{};return{...l,equipo_nombre:e.nombre||'Equipo desconocido',equipo_tipo:e.tipo_nombre||'Desconocido',usuario_nombre:u.nombre||'Usuario desconocido',departamento:u.departamento||''};});}}
async function _refreshLoansMasivos(){const r=await api('/api/prestamos/masivos');if(!r.error&&Array.isArray(r)){const um=Object.fromEntries(USR.map(u=>[u.id,u]));LOANS_MASIVOS=r.map(l=>{const u=um[l.usuario_id]||{};return{...l,_tipo:'masivo',usuario_nombre:u.nombre||'Usuario desconocido',departamento:u.departamento||''};});}}
async function _refreshMants(){const r=await api('/api/mantenimientos');if(!r.error&&Array.isArray(r)){const em=Object.fromEntries(EQ.map(e=>[e.id,e]));MANTS=r.map(m=>{const e=em[m.equipo_id]||{};return{...m,equipo_nombre:e.nombre||'Equipo desconocido',equipo_tipo:e.tipo_nombre||'Desconocido'};});}}
async function _refreshLics(){const r=await api('/api/licencias');if(!r.error&&Array.isArray(r))LICENCIAS=r;}
async function _refreshApps(){const r=await api('/api/aplicativos');if(!r.error&&Array.isArray(r))APLICATIVOS=r;}
async function _refreshCels(){const r=await api('/api/celulares');if(!r.error&&Array.isArray(r))CELULARES=r;}
async function _refreshSims(){const r=await api('/api/simcards');if(!r.error&&Array.isArray(r))SIMCARDS=r;}
async function _refreshAsigs(){const r=await api('/api/asignaciones-equipos');if(!r.error&&Array.isArray(r)){const em=Object.fromEntries(EQ.map(e=>[e.id,e])),um=Object.fromEntries(USR.map(u=>[u.id,u]));ASIGNACIONES=r.map(a=>({...a,equipo:em[a.equipo_id]||{},usuario:um[a.usuario_id]||{}}));}}

function _applyData(d,sec,mr){
  EQ=d.equipos||[];USR=d.usuarios||[];TIPOS=d.tipos||[];ROLES=d.roles||[];
  LICENCIAS=sec.licencias||[];APLICATIVOS=sec.aplicativos||[];
  CELULARES=sec.celulares||[];
  const cm=Object.fromEntries(CELULARES.map(c=>[c.id,c]));
  SIMCARDS=(sec.simcards||[]).map(s=>({...s,celular:cm[s.celular_id]||null}));
  const simsByCel={};
  SIMCARDS.forEach(s=>{if(s.celular_id)(simsByCel[s.celular_id]=simsByCel[s.celular_id]||[]).push(s);});
  CELULARES=CELULARES.map(c=>({...c,simcard:simsByCel[c.id]||[]}));
  const em=Object.fromEntries(EQ.map(e=>[e.id,e]));
  const um=Object.fromEntries(USR.map(u=>[u.id,u]));
  LOANS=(d.prestamos||[]).map(l=>{const e=em[l.equipo_id]||{},u=um[l.usuario_id]||{};return{...l,equipo_nombre:e.nombre||'Equipo desconocido',equipo_tipo:e.tipo_nombre||'Desconocido',usuario_nombre:u.nombre||'Usuario desconocido',departamento:u.departamento||''};});
  MANTS=(sec.mantenimientos||[]).map(m=>{const e=em[m.equipo_id]||{};return{...m,equipo_nombre:e.nombre||'Equipo desconocido',equipo_tipo:e.tipo_nombre||'Desconocido'};});
  ASIGNACIONES=(sec.asignaciones||[]).map(a=>({...a,equipo:em[a.equipo_id]||{},usuario:um[a.usuario_id]||{}}));
  if(!mr.error&&Array.isArray(mr))
    LOANS_MASIVOS=mr.map(l=>{const u=um[l.usuario_id]||{};return{...l,_tipo:'masivo',usuario_nombre:u.nombre||'Usuario desconocido',departamento:u.departamento||''};});
}

async function loadAll(){
  try{
    const cached=_loadCache();
    if(cached){
      _applyData(cached.d,cached.sec,cached.mr||[]);
      DASH=computeDash();updateTiposFilter();updateNavBadges();
      // Refrescar datos en background sin bloquear la UI
      Promise.all([api('/api/init'),api('/api/init/secondary')])
        .then(([d,sec])=>{if(!d.error){_saveCache(d,sec,sec.masivos||[]);_applyData(d,sec,sec.masivos||[]);DASH=computeDash();updateNavBadges();}})
        .catch(()=>{});
      return;
    }
    const [d,sec]=await Promise.all([api('/api/init'),api('/api/init/secondary')]);
    if(d.error){toast('Error loading data: '+d.error,'err');return;}
    const mr=sec.masivos||[];
    _saveCache(d,sec,mr);
    _applyData(d,sec,mr);
    DASH=computeDash();
    updateTiposFilter();
    updateNavBadges();
  }catch(e){
    console.error('[loadAll] excepción:',e);
    toast('Error fatal al cargar datos','err');
  }
}

// Cargar tipos de equipos disponibles
async function loadTiposEquipos(){
  try{
    const res=await api('/api/tipos-equipos');
    if(Array.isArray(res)){
      TIPOS=res;
      // Actualizar el select de filtro
      const ftTipo=$('ftTipo');
      const oldValue=ftTipo.value;
      ftTipo.innerHTML='<option value="">Todos los tipos</option>';
      TIPOS.forEach(t=>{
        const opt=document.createElement('option');
        opt.value=t.nombre;
        opt.textContent=t.nombre;
        ftTipo.appendChild(opt);
      });
      ftTipo.value=oldValue;
    }
  }catch(e){
  }
}

// Cargar roles de empresa
async function loadRoles(){
  try{
    const res=await api('/api/roles');
    if(Array.isArray(res)){
      ROLES=res;
    }
  }catch(e){
  }
}

// Cargar catálogo de módulos + matriz de permisos por área de acceso
async function loadPermisos(){
  try{
    const res=await api('/api/permisos');
    if(res&&!res.error) PERMISOS=res;
  }catch(e){
  }
}

// Lista de usuarios que sí pueden iniciar sesión (tienen password configurado),
// para distinguirlos de los responsables que solo reciben equipos.
async function loadUsuariosConAcceso(){
  const tb=$('usuariosAccesoTbody');
  if(!tb) return;
  try{
    const rows=await api('/api/usuarios/con-acceso');
    if(!Array.isArray(rows)){ tb.innerHTML=''; return; }
    if(!rows.length){
      tb.innerHTML='<tr><td colspan="5"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-candado"/></svg></div><h3>Sin usuarios con acceso</h3></div></td></tr>';
      return;
    }
    tb.innerHTML=rows.map(u=>`<tr>
      <td data-label="Nombre">${u.nombre}</td>
      <td data-label="Email" style="color:var(--text3)">${u.email}</td>
      <td data-label="Rol">${u.rol_nombre||'—'}</td>
      <td data-label="Área de acceso">${u.area_acceso==='admin'?'Administrador (acceso total)':(u.area_acceso||'—')}</td>
      <td data-label="Departamento">${u.departamento||'—'}</td>
    </tr>`).join('');
  }catch(e){
    tb.innerHTML='';
  }
}

function _fillAreaAccesoSelect(selected){
  const sel=$('uAreaAcceso');
  if(!sel)return;
  sel.innerHTML='<option value="admin">Administrador (acceso total)</option>';
  Object.keys(PERMISOS.areas||{}).sort().forEach(area=>{
    const opt=document.createElement('option');
    opt.value=area;
    opt.textContent=area;
    sel.appendChild(opt);
  });
  sel.value=selected||'admin';
  // Solo un administrador puede asignar el área de acceso (el backend también lo exige)
  const esAdmin=!CURRENT_USER||CURRENT_USER.area_acceso==='admin';
  sel.disabled=!esAdmin;
  sel.title=esAdmin?'':'Solo un administrador puede cambiar esto';
}

// Actualizar select de tipos en modal de equipos
function updateTiposInModal(){
  const sel=$('eTipo');
  const oldValue=sel.value;
  sel.innerHTML='<option value="">Seleccionar…</option>';
  TIPOS.forEach(t=>{
    const opt=document.createElement('option');
    opt.value=t.nombre;
    opt.textContent=t.nombre;
    sel.appendChild(opt);
  });
  sel.value=oldValue;
}

function updateTiposFilter(){
  const tipos=[...new Set(EQ.map(e=>e.tipo_nombre||e.tipo).filter(t=>t))].sort();
  const sel=$('ftTipo');
  const current=sel.value;
  sel.innerHTML='<option value="">Todos los tipos</option>';
  tipos.forEach(t=>{
    const opt=document.createElement('option');
    opt.value=t;
    opt.textContent=t;
    sel.appendChild(opt);
  });
  sel.value=current;
}

function updateNavBadges(){
  const nbMant=$('nb-mant'), nbLoan=$('nb-loan');
  const enProceso=MANTS.filter(m=>m.estado==='en_proceso').length;
  const alertLoans=(DASH.prestamos_vencidos||[]).length+(DASH.proximos_vencer||[]).length;
  nbMant.style.display=enProceso>0?'flex':'none'; nbMant.textContent=enProceso;
  nbLoan.style.display=alertLoans>0?'flex':'none'; nbLoan.textContent=alertLoans;
  updateDptosSelect();
  updateTiposFilter();
}

/* ════════════════════════════════════════════════════
   DASHBOARD
════════════════════════════════════════════════════ */
function renderDashboard(){
  try{_renderDashboard();}catch(e){console.error('[renderDashboard] error:',e);}
}
function _renderDashboard(){
  const d=DASH;
  const venc=d.prestamos_vencidos||[];
  const prox=d.proximos_vencer||[];

  // ── Stat cards principales ──────────────────────────────────────────
  const valorM=d.valor_total?(d.valor_total>=1000000?(d.valor_total/1000000).toFixed(1)+'M':(d.valor_total/1000).toFixed(0)+'K'):'0';
  const dispCount=(d.estados||{})['Disponible']||(EQ.filter(e=>e.disponibilidad==='Disponible').length)||0;
  const prestVenc=venc.length;

  $('statsRow').innerHTML=`
    <div class="stat-card" style="--accent-color:var(--blue);cursor:pointer" onclick="nav('equipos')">
      <div class="stat-card-row">
        <div class="stat-card-icon" style="background:var(--blue-soft)">${icon('laptop')}</div>
        <span class="stat-trend stat-trend-neu">${dispCount} disp.</span>
      </div>
      <div class="stat-value" style="color:var(--blue)">${d.total_equipos||0}</div>
      <div class="stat-label" style="margin-top:4px">Total equipos</div>
      <div class="stat-sub">Valor: <strong style="color:var(--text)">$${valorM}</strong></div>
    </div>
    <div class="stat-card" style="--accent-color:var(--teal);cursor:pointer" onclick="nav('usuarios')">
      <div class="stat-card-row">
        <div class="stat-card-icon" style="background:var(--teal-soft)">${icon('usuarios')}</div>
        <span class="stat-trend stat-trend-up">Activos</span>
      </div>
      <div class="stat-value" style="color:var(--teal)">${d.total_usuarios||0}</div>
      <div class="stat-label" style="margin-top:4px">Responsables</div>
      <div class="stat-sub">Usuarios en el sistema</div>
    </div>
    <div class="stat-card" style="--accent-color:var(--amber);cursor:pointer" onclick="nav('prestamos')">
      <div class="stat-card-row">
        <div class="stat-card-icon" style="background:var(--amber-soft)">${icon('repetir')}</div>
        <span class="stat-trend ${prestVenc>0?'stat-trend-err':'stat-trend-up'}">${prestVenc>0?prestVenc+' venc.':'Al día'}</span>
      </div>
      <div class="stat-value" style="color:var(--amber)">${d.prestamos_activos||0}</div>
      <div class="stat-label" style="margin-top:4px">Préstamos activos</div>
      <div class="stat-sub">${prox.length} por vencer pronto</div>
    </div>
    <div class="stat-card" style="--accent-color:var(--${d.mant_en_proceso>0?'red':'green'});cursor:pointer" onclick="nav('mantenimientos')">
      <div class="stat-card-row">
        <div class="stat-card-icon" style="background:var(--${d.mant_en_proceso>0?'red-soft':'green-soft'})">${icon('llave')}</div>
        <span class="stat-trend ${d.mant_en_proceso>0?'stat-trend-err':'stat-trend-up'}">${d.mant_en_proceso>0?'Activos':'OK'}</span>
      </div>
      <div class="stat-value" style="color:var(--${d.mant_en_proceso>0?'red':'green'})">${d.mant_en_proceso||0}</div>
      <div class="stat-label" style="margin-top:4px">Mantenimientos</div>
      <div class="stat-sub">${d.preventivos_vencidos||0} revisión(es) vencida(s)</div>
    </div>
  `;

  // ── KPI secundario: categorías adicionales ──────────────────────────
  const asigAbiertas=ASIGNACIONES.filter(a=>a.estado==='abierta').length;
  const licsActivas=LICENCIAS.filter(l=>l.estado==='activa').length;
  const licsVencen=LICENCIAS.filter(l=>{
    if(!l.fecha_caducidad||l.estado==='inactiva') return false;
    return l.fecha_caducidad>=TODAY&&l.fecha_caducidad<=new Date(Date.now()+30*864e5).toISOString().split('T')[0];
  }).length;

  $('dashKpiRow').innerHTML=`
    <div class="kpi-mini" onclick="nav('asignaciones')">
      <div class="kpi-mini-icon" style="background:var(--violet-soft)">${icon('portapapeles')}</div>
      <div>
        <div class="kpi-mini-val" style="color:var(--violet)">${asigAbiertas}</div>
        <div class="kpi-mini-lbl">Asignaciones abiertas</div>
      </div>
    </div>
    <div class="kpi-mini" onclick="nav('licencias')">
      <div class="kpi-mini-icon" style="background:var(--blue-soft)">${icon('licencia')}</div>
      <div>
        <div class="kpi-mini-val" style="color:var(--blue)">${licsActivas}</div>
        <div class="kpi-mini-lbl">Licencias activas${licsVencen>0?` <span style="color:var(--amber);font-size:10px">(${licsVencen} por vencer)</span>`:''}</div>
      </div>
    </div>
    <div class="kpi-mini" onclick="nav('celulares')">
      <div class="kpi-mini-icon" style="background:var(--green-soft)">${icon('apps')}</div>
      <div>
        <div class="kpi-mini-val" style="color:var(--green)">${CELULARES.length}</div>
        <div class="kpi-mini-lbl">Celulares registrados <span style="color:var(--text3);font-size:10px">(${SIMCARDS.length} SIM)</span></div>
      </div>
    </div>
  `;

  // ── Alertas de préstamos (dentro del grid) ─────────────────────────
  const alertCard=$('alertsCard');
  if(venc.length||prox.length){
    alertCard.style.display='';
    $('alertsCardSub').textContent=`${venc.length} vencido(s) · ${prox.length} por vencer`;
    let alertHTML='';
    venc.forEach(p=>{
      const dl=daysLeft(p.fecha_devolucion_esperada);
      alertHTML+=`<div class="alert-item alert-vencido" onclick="nav('prestamos')">
        <div class="alert-dot"></div>
        <div class="alert-item-info">
          <div class="alert-item-title">${icon('advertencia')} ${escapeHtml(p.equipo_nombre)||'Equipo desconocido'}</div>
          <div class="alert-item-sub">${escapeHtml(p.usuario_nombre)||'—'} · Venció hace ${Math.abs(dl)} día(s)</div>
        </div>
        <div class="alert-item-date">−${Math.abs(dl)}d</div>
      </div>`;
    });
    prox.forEach(p=>{
      const dl=daysLeft(p.fecha_devolucion_esperada);
      alertHTML+=`<div class="alert-item alert-proximo" onclick="nav('prestamos')">
        <div class="alert-dot"></div>
        <div class="alert-item-info">
          <div class="alert-item-title">${icon('reloj')} ${escapeHtml(p.equipo_nombre)||'Equipo desconocido'}</div>
          <div class="alert-item-sub">${escapeHtml(p.usuario_nombre)||'—'} · ${fmtDate(p.fecha_devolucion_esperada)}</div>
        </div>
        <div class="alert-item-date">+${dl}d</div>
      </div>`;
    });
    $('alertsStrip').innerHTML=alertHTML;
  }else{
    alertCard.style.display='none';
  }

  // ── Gráfico de barras (equipos por tipo) ───────────────────────────
  const tipos=d.tipos_equipos||[];
  const maxC=Math.max(...tipos.map(t=>t.count||0),1);
  const barColors=['#4f8ef7','#2dd4bf','#a78bfa','#fbbf24','#f87171','#34d399','#fb923c'];
  $('barChart').innerHTML=tipos.length?tipos.map((t,i)=>`
    <div class="bar-col">
      <div class="bar" style="height:${Math.max((t.count||0)/maxC*100,6)}%;background:${barColors[i%barColors.length]}" title="${escapeHtml(t.tipo_nombre)}: ${t.count}"></div>
      <div class="bar-lbl">${escapeHtml(t.tipo_nombre)}</div>
    </div>`).join(''):'<div style="text-align:center;color:var(--text3);padding:20px">Sin datos</div>';

  // ── Donut estado de equipos ────────────────────────────────────────
  const estadosDef=[
    {k:'bueno',label:'Bueno',c:'#34d399'},{k:'regular',label:'Regular',c:'#2dd4bf'},
    {k:'dañado',label:'Dañado',c:'#f87171'},{k:'en_reparacion',label:'En reparación',c:'#fbbf24'}
  ];
  const totalEq=d.total_equipos||1, ests=d.estados||{};
  const cx=55,cy=55,r=38,stroke=14,circ=2*Math.PI*r;
  let offset=0,circles='';
  estadosDef.forEach(e=>{
    const val=ests[e.k]||0;
    const len=(val/totalEq)*circ;
    if(len>0){
      circles+=`<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${e.c}" stroke-width="${stroke}" stroke-dasharray="${len} ${circ-len}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})" stroke-linecap="round"/>`;
      offset+=len;
    }
  });
  $('donutSvg').innerHTML=circles+`
    <text x="${cx}" y="${cy-4}" text-anchor="middle" dominant-baseline="middle" style="font-family:var(--font-d);font-size:18px;font-weight:800;fill:var(--text)">${d.total_equipos||0}</text>
    <text x="${cx}" y="${cy+12}" text-anchor="middle" dominant-baseline="middle" style="font-size:8px;fill:var(--text3)">equipos</text>`;
  $('donutLegend').innerHTML=estadosDef.map(e=>{
    const val=ests[e.k]||0;
    return`<div class="legend-item">
      <div class="legend-left"><span class="ldot" style="background:${e.c}"></span>${e.label}</div>
      <div class="legend-right">${val}<span class="legend-pct">(${totalEq?Math.round(val/totalEq*100):0}%)</span></div>
    </div>`;}).join('');

  // ── Indicadores operativos ─────────────────────────────────────────
  $('kpiList').innerHTML=`
    <div class="mini-list-item">
      <div class="mli-icon" style="background:var(--red-soft)">${icon('advertencia')}</div>
      <div class="mli-body"><div class="mli-title">Préstamos vencidos</div><div class="mli-sub">Sin devolver</div></div>
      <div class="mli-right" style="color:var(--${venc.length>0?'red':'green'})">${venc.length}</div>
    </div>
    <div class="mini-list-item">
      <div class="mli-icon" style="background:var(--amber-soft)">${icon('llave')}</div>
      <div class="mli-body"><div class="mli-title">Reparaciones activas</div><div class="mli-sub">En proceso</div></div>
      <div class="mli-right" style="color:var(--amber)">${d.mant_en_proceso||0}</div>
    </div>
    <div class="mini-list-item">
      <div class="mli-icon" style="background:var(--violet-soft)">${icon('repetir')}</div>
      <div class="mli-body"><div class="mli-title">Revisiones vencidas</div><div class="mli-sub">Requieren atención</div></div>
      <div class="mli-right" style="color:var(--${d.preventivos_vencidos>0?'red':'green'})">${d.preventivos_vencidos||0}</div>
    </div>
    <div class="mini-list-item">
      <div class="mli-icon" style="background:var(--blue-soft)">${icon('repetir')}</div>
      <div class="mli-body"><div class="mli-title">Equipos prestados</div><div class="mli-sub">Actualmente en uso</div></div>
      <div class="mli-right" style="color:var(--blue)">${d.prestamos_activos||0}</div>
    </div>`;

  // ── Actividad reciente ─────────────────────────────────────────────
  const allEvents=[
    ...MANTS.map(m=>{const desc=m.descripcion||'';return{date:m.fecha||'2000-01-01',type:'mant',title:escapeHtml(m.equipo_nombre),sub:escapeHtml(desc.slice(0,55)+(desc.length>55?'…':'')),estado:m.estado,tipoMant:m.tipo};}),
    ...LOANS.map(p=>({date:p.fecha_prestamo||'2000-01-01',type:'loan',title:escapeHtml(p.equipo_nombre),sub:`${escapeHtml(p.usuario_nombre)} — ${escapeHtml(p.departamento)||''}`,estado:p.estado}))
  ];
  allEvents.sort((a,b)=>new Date(b.date)-new Date(a.date));
  $('recentActivity').innerHTML=allEvents.slice(0,6).map(ev=>{
    if(ev.type==='mant'){
      return`<div class="mini-list-item">
        <div class="mli-icon" style="background:${ev.tipoMant==='preventivo'?'var(--blue-soft)':'var(--orange-soft)'}">${ev.tipoMant==='preventivo'?icon('escudo'):icon('llave')}</div>
        <div class="mli-body"><div class="mli-title">${ev.title}</div><div class="mli-sub">${ev.sub}</div></div>
        <span class="bs ${bsClass(ev.estado)}">${bsLabel(ev.estado)}</span>
      </div>`;
    }
    return`<div class="mini-list-item">
      <div class="mli-icon" style="background:var(--teal-soft)">${icon('repetir')}</div>
      <div class="mli-body"><div class="mli-title">${ev.title}</div><div class="mli-sub">${ev.sub}</div></div>
      <span class="bs ${bsClass(ev.estado)}">${bsLabel(ev.estado)}</span>
    </div>`;
  }).join('')||'<div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-portapapeles"/></svg></div><h3>Sin actividad reciente</h3></div>';
}

/* ════════════════════════════════════════════════════
   HISTORIAL DE RESPONSABLES
════════════════════════════════════════════════════ */
async function showHistorialResponsables(eqId){
  try{
    const res=await api(`/api/equipos/${eqId}/historial-responsables`);
    if(res.error){
      toast('Error al cargar historial: '+res.error,'err');
      return;
    }
    
    const eq=EQ.find(e=>e.id===eqId);
    if(!eq) return;
    
    $('histResponsablesEquipo').textContent=`${eq.nombre} (${eq.serial})`;
    
    let html='';
    res.forEach((item,idx)=>{
      const isActual=item.estado==='actual';
      html+=`<div style="padding:14px;background:${isActual?'var(--surface2)':'var(--surface)'};border:1px solid ${isActual?'var(--blue)':'var(--border)'};border-radius:8px;border-left:3px solid ${isActual?'var(--blue)':'var(--text3)'};display:flex;gap:12px;position:relative">
        <div style="width:6px;height:6px;border-radius:50%;background:${isActual?'var(--green)':'var(--text3)'};margin-top:4px;flex-shrink:0"></div>
        <div style="flex:1">
          <div style="font-weight:600;color:var(--text)">${escapeHtml(item.responsable)}</div>
          <div style="font-size:12px;color:var(--text3);margin-top:3px;margin-bottom:6px">Desde: ${fmtDate(item.fecha)}</div>
          ${item.notas?`<div style="font-size:12px;background:var(--surface3);padding:6px 8px;border-radius:4px;color:var(--text2)">${escapeHtml(item.notas)}</div>`:''}
        </div>
        ${isActual?`<div style="background:var(--green-soft);color:var(--green);padding:2px 8px;border-radius:4px;font-size:10px;font-weight:600;white-space:nowrap;height:fit-content">ACTUAL</div>`:''}
      </div>`;
    });
    
    $('histResponsablesContent').innerHTML=html||'<div style="text-align:center;padding:20px;color:var(--text3)">Sin historial</div>';
    open('ovHistorialResponsables');
  }catch(e){
    toast('Error al cargar historial: '+e.message,'err');
  }
}

/* ════════════════════════════════════════════════════
   CAMBIAR RESPONSABLE
════════════════════════════════════════════════════ */
async function cambiarResponsable(eqId){
  const eq=EQ.find(e=>e.id===eqId);
  if(!eq) return;
  
  const nuevoUsrId=prompt(`Cambiar responsable de "${eq.nombre}" - Ingresa ID del nuevo usuario:`);
  if(!nuevoUsrId) return;
  
  const res=await api(`/api/equipos/${eqId}/cambiar-responsable`, 'POST', {
    nuevo_usuario_id: parseInt(nuevoUsrId),
    motivo: 'Cambio de asignación manual - Sistema'
  });
  
  if(res.error){
    toast('Error: '+res.error,'err');
  }else{
    toast(res.mensaje,'ok');
    await _refreshEq();DASH=computeDash();
    renderEq();renderDashboard();
  }
}

/* ════════════════════════════════════════════════════
   EQUIPOS
════════════════════════════════════════════════════ */
/* Pipeline de filtrado de equipos: búsqueda multi-campo, selects, filtros
   avanzados anidables y orden por serial. Sin paginar.
   Lo comparten la tabla y la exportación a PDF para que ambas vean
   exactamente el mismo conjunto: si divergieran, el PDF no coincidiría con
   lo que el usuario tiene en pantalla. */
/* Persiste los filtros de equipos entre recargas de página (sessionStorage,
   no localStorage: se limpia solo al cerrar la pestaña). Evita que el
   usuario tenga que re-filtrar desde cero tras un refresh accidental. */
const EQ_FILTER_IDS=['srchEq','ftTipo','ftEst','ftEqDisp','ftSerial','ftDueno'];
let eqFiltersRestored=false;
function saveEqFilters(){
  const estado={};
  EQ_FILTER_IDS.forEach(id=>{const el=$(id);if(el)estado[id]=el.value;});
  sessionStorage.setItem('eqFilters',JSON.stringify(estado));
}
function restoreEqFilters(){
  try{
    const estado=JSON.parse(sessionStorage.getItem('eqFilters')||'{}');
    EQ_FILTER_IDS.forEach(id=>{
      const el=$(id);
      if(el&&estado[id]!==undefined)el.value=estado[id];
    });
  }catch(e){/* datos corruptos en sessionStorage, se ignora */}
}

function getFilteredEq(){
  const q=($('srchEq')?.value||'');
  const tipo=$('ftTipo')?.value||'';
  const est=$('ftEst')?.value||'';
  const disp=$('ftEqDisp')?.value||'';
  const ordenSerial=$('ftSerial')?.value||'';
  const dueno=$('ftDueno')?.value||'';
  saveEqFilters();

  let rows=searchMultiField(EQ,q,SEARCH_FIELDS.eq);

  rows=rows.filter(e=>
    (!tipo||(e.tipo_nombre||e.tipo)===tipo)&&
    (!est||e.estado===est)&&
    (!disp||e.disponibilidad===disp)&&
    (!dueno||(dueno==='__sin__'?!e.usuario_id:e.usuario_id==dueno)));

  rows=applyAdvancedFilters('eq',rows);

  if(ordenSerial==='asc'){
    rows.sort((a,b)=>(a.serial||'').localeCompare(b.serial||''));
  }else if(ordenSerial==='desc'){
    rows.sort((a,b)=>(b.serial||'').localeCompare(a.serial||''));
  }
  return rows;
}

/* Describe los filtros activos en texto legible, para imprimirlos en la
   cabecera del PDF y que el listado sea autoexplicativo. */
function describeEqFilters(){
  const partes=[];
  const q=($('srchEq')?.value||'').trim();
  if(q)partes.push(`Búsqueda: "${q}"`);
  const sel=(id,etiqueta)=>{
    const el=$(id);
    if(!el||!el.value)return;
    partes.push(`${etiqueta}: ${el.options[el.selectedIndex].textContent.trim()}`);
  };
  sel('ftTipo','Tipo');
  sel('ftEst','Estado');
  sel('ftEqDisp','Disponibilidad');
  sel('ftDueno','Responsable');
  sel('ftSerial','Orden');
  (activeFilters['eq']||[]).forEach(f=>partes.push(f.label||`${f.field} ${f.operator} ${f.value}`));
  return partes;
}

/* Exporta a PDF el listado de equipos tal y como está filtrado en pantalla.
   Se envían los IDs (no las filas): el servidor relee los datos de la base,
   así el documento nunca sale de una caché local desactualizada. */
/* Si hay equipos tildados exporta esa selección (sin importar el filtro
   activo en pantalla); si no hay ninguno, exporta todo lo que cumple los
   filtros actuales, igual que antes de tener checkboxes. */
async function exportarEquiposPDF(){
  const rows=eqSelectedIds.size
    ? EQ.filter(e=>eqSelectedIds.has(e.id))
    : getFilteredEq();
  if(!rows.length){toast('No hay equipos que exportar con los filtros actuales','err');return;}

  const btn=$('btnExportEq');
  if(btn){btn.disabled=true;btn.textContent='Generando…';}
  try{
    const r=await fetch('/api/equipos/exportar-pdf',{
      method:'POST',
      credentials:'include',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        ids:rows.map(e=>e.id),
        filtros:eqSelectedIds.size?['Selección manual']:describeEqFilters()
      })
    });
    if(!r.ok){
      const msg=await r.json().catch(()=>({}));
      toast(msg.error||'No se pudo generar el PDF','err');
      return;
    }
    const blob=await r.blob();
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;
    a.download=`equipos_${TODAY}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast(`PDF generado con ${rows.length} equipo(s)`,'ok');
  }catch(e){
    toast('Error al generar el PDF: '+e.message,'err');
  }finally{
    if(btn){btn.disabled=false;btn.innerHTML='<svg class="icon icon-exportar"><use href="#icon-exportar"/></svg> Exportar PDF';}
  }
}

/* Tilda/destilda una fila individual y refresca el checkbox "todos" y el contador. */
function toggleEqRow(id,checkbox){
  if(checkbox.checked) eqSelectedIds.add(id);
  else eqSelectedIds.delete(id);
  updateEqSelectionUI();
}

/* Tilda o destilda de una sola vez TODOS los equipos que cumplen los filtros
   actuales (no solo los de la página visible), para no tener que ir página
   por página cuando se quiere exportar un filtro completo. */
function toggleEqSelectAll(checkbox){
  const rows=getFilteredEq();
  if(checkbox.checked) rows.forEach(r=>eqSelectedIds.add(r.id));
  else rows.forEach(r=>eqSelectedIds.delete(r.id));
  renderEq();
}

function clearEqSelection(){
  eqSelectedIds.clear();
  renderEq();
}

/* Sincroniza el checkbox "todos" (incluido su estado indeterminado) y el
   contador de seleccionados con el conjunto de filas filtradas actual. */
function updateEqSelectionUI(){
  const rows=getFilteredEq();
  const selectAll=$('eqSelectAll');
  if(selectAll){
    const selCount=rows.filter(r=>eqSelectedIds.has(r.id)).length;
    selectAll.checked=rows.length>0&&selCount===rows.length;
    selectAll.indeterminate=selCount>0&&selCount<rows.length;
  }
  const badge=$('eqSelCount');
  const clearBtn=$('btnClearEqSel');
  if(badge) badge.style.display=eqSelectedIds.size?'':'none';
  if(badge) badge.textContent=`${eqSelectedIds.size} seleccionado(s)`;
  if(clearBtn) clearBtn.style.display=eqSelectedIds.size?'':'none';
}

function renderEq(){
  updateTiposFilter();
  
  // Actualizar filtro de dueño
  const ftDueno = $('ftDueno');
  if(ftDueno && ftDueno.children.length <= 2){
    USR.forEach(u => {
      const opt = document.createElement('option');
      opt.value = u.id;
      opt.textContent = u.nombre;
      ftDueno.appendChild(opt);
    });
  }

  if(!eqFiltersRestored){restoreEqFilters();eqFiltersRestored=true;}

  const rows=getFilteredEq();

  $('eqCount').textContent=`${rows.length} de ${EQ.length} equipo(s)`;
  
  // Paginación
  const {data:pageData,totalPages,currentPage}=paginateArray(rows,'eq');
  
  const tb=$('eqTbody');
  if(!rows.length){
    tb.innerHTML=`<tr><td colspan="9"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-laptop"/></svg></div><h3>Sin resultados</h3></div></td></tr>`;
    // Limpiar pagination
    const wrapper=tb.parentElement.parentElement;
    const oldPagination=wrapper.querySelector('[data-pagination="eq"]');
    if(oldPagination) oldPagination.remove();
    updateEqSelectionUI();
    return;
  }
  
  tb.innerHTML=pageData.map(e=>{
    const responsable=e.usuario_id?USR.find(u=>u.id===e.usuario_id):null;
    const tipoNombre = e.tipo_nombre || e.tipo || 'Sin tipo';
    const isRetirado = e.disponibilidad === 'Retirado';
    const dispLabel = e.disponibilidad || 'Disponible';
    const dispClass = {Disponible:'bs-activo',Asignado:'bs-solicitado','En mantenimiento':'bs-en_proceso',Retirado:'bs-inactivo'}[dispLabel]||'bs-activo';
    return `
    <tr ${isRetirado ? 'style="opacity:0.55;background:rgba(0,0,0,0.3)"' : ''}>
      <td data-label=""><input type="checkbox" ${eqSelectedIds.has(e.id)?'checked':''} onchange="toggleEqRow(${e.id},this)"></td>
      <td data-label="Equipo"><div class="av-cell">
        <div class="tipo-av">${TIPO_ICON[tipoNombre]||icon('caja')}</div>
        <div><div class="name">${escapeHtml(e.nombre)}</div><div class="sub">${escapeHtml([e.marca,e.modelo].filter(Boolean).join(' '))}</div></div>
      </div></td>
      <td data-label="Tipo"><span style="font-size:12px;color:var(--text3)">${escapeHtml(tipoNombre)}</span></td>
      <td data-label="Serial"><span class="mono">${escapeHtml(e.serial)||'—'}</span></td>
      <td data-label="Factura"><span style="font-size:12px">${escapeHtml(e.num_factura)||'—'}</span></td>
      <td data-label="Proveedor"><span style="font-size:12px">${escapeHtml(e.nombre_proveedor)||'—'}</span></td>
      <td data-label="Empresa"><span style="font-size:12px">${escapeHtml(e.nombre_empresa)||'—'}</span></td>
      <td data-label="Fecha Ingreso"><span style="font-size:12px">${e.fecha_ingreso||'—'}</span></td>
      <td data-label="Responsable"><span style="font-size:13px;color:var(--text)">${responsable?escapeHtml(responsable.nombre):'—'}</span></td>
      <td data-label="Estado"><span class="bs ${bsClass(e.estado)}">${bsLabel(e.estado)}</span></td>
      <td data-label="Disponibilidad"><span class="bs ${dispClass}" style="font-size:11px;padding:4px 8px">${dispLabel}</span></td>
      <td data-label="Valor"><span class="mono" style="color:var(--text)">${fmt(e.valor)}</span></td>
      <td data-label="Acciones"><div class="act-cell">
        <button class="btn btn-ghost btn-icon btn-sm" title="Hoja de vida" onclick="openHV(${e.id})"><svg class="icon icon-ver"><use href="#icon-ver"/></svg></button>
        <button class="btn btn-ghost btn-icon btn-sm" title="Historial de responsables" onclick="showHistorialResponsables(${e.id})"><svg class="icon icon-reloj"><use href="#icon-reloj"/></svg></button>
        <button class="btn btn-ghost btn-icon btn-sm" title="Editar" onclick="editEq(${e.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg></button>
        <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delEq(${e.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
      </div></td>
    </tr>
    `}).join('');
  
  // Agregar/actualizar controles de paginación si hay múltiples páginas
  if(totalPages>1){
    const wrapper=tb.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="eq"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','eq');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(currentPage,totalPages,'eq');
  }else{
    // Remover pagination si no es necesaria
    const wrapper=tb.parentElement.parentElement;
    const paginationContainer=wrapper.querySelector('[data-pagination="eq"]');
    if(paginationContainer) paginationContainer.remove();
  }
  updateEqSelectionUI();
}

function getNextSerialNumber(prefix){
  const re=new RegExp(`^${prefix}(\\d{4})$`,'i');
  const nums=EQ.reduce((acc,e)=>{const m=(e.serial||'').match(re);if(m)acc.push(parseInt(m[1]));return acc;},[]);
  return `${prefix}${String((nums.length?Math.max(...nums):0)+1).padStart(4,'0')}`;
}
function onTipoChange(){
  const nombre=$('eTipo').value;
  const tipo=TIPOS.find(t=>t.nombre===nombre);
  const prefix=tipo?.serial_prefix||'';
  const inp=$('eSerial');
  const cur=inp.value.trim();
  // Auto-rellena si el campo está vacío o si ya tiene un serial auto-generado (prefijo + dígitos)
  const isAutoGenerated=cur&&TIPOS.some(t=>t.serial_prefix&&new RegExp(`^${t.serial_prefix}\\d{4}$`,'i').test(cur));
  if(!prefix||(cur&&!isAutoGenerated)) return;
  inp.value=getNextSerialNumber(prefix);
}

function openEqModal(reset=true){
  if(reset){editEqId=null;$('eqModalTitle').textContent='Nuevo equipo';['eNom','eMarca','eModelo','eSerial','eFecha','eValor','eDesc','eNumFactura','eNombreProveedor','eFechaIngreso'].forEach(id=>$(id).value='');$('eTipo').value='';$('eEst').value='bueno';$('eDisp').value='Disponible';$('eResponsable').value='';$('eEmpresaPago').value=''}
  
  // Actualizar tipos
  updateTiposInModal();
  
  // Al reabrir sin reset se conserva el responsable ya seleccionado
  llenarSelectResponsable(reset?null:(parseInt($('eResponsable').value)||null));
  open('ovEq');
}

/* Reconstruye el select de responsable en cada apertura.
   Incluye siempre al responsable actual aunque esté inactivo: si no existiera
   su <option>, el select quedaría vacío y al guardar se enviaría usuario_id=null,
   borrando el responsable asignado. */
function llenarSelectResponsable(usuarioActualId=null){
  const sel=$('eResponsable');
  if(!sel) return;
  const primera=sel.querySelector('option[value=""]');
  sel.innerHTML='';
  sel.appendChild(primera||new Option('Sin responsable',''));

  const actual=usuarioActualId?USR.find(u=>u.id===usuarioActualId):null;
  const visibles=USR.filter(u=>u.estado==='activo');
  if(actual&&actual.estado!=='activo')visibles.push(actual);

  visibles.forEach(u=>{
    const opt=document.createElement('option');
    opt.value=u.id;
    opt.textContent=u.estado==='activo'?u.nombre:`${u.nombre} (inactivo)`;
    sel.appendChild(opt);
  });

  // El responsable ya no existe en la base: se conserva para no perderlo al guardar
  if(usuarioActualId&&!actual){
    const opt=document.createElement('option');
    opt.value=usuarioActualId;
    opt.textContent=`Responsable #${usuarioActualId} (no encontrado)`;
    sel.appendChild(opt);
  }
  sel.value=usuarioActualId||'';
}
function editEq(id){
  const e=EQ.find(x=>x.id===id);if(!e)return;
  editEqId=id;$('eqModalTitle').textContent='Editar equipo';
  $('eNom').value=e.nombre;$('eEst').value=e.estado;$('eDisp').value=e.disponibilidad||'Disponible';
  $('eMarca').value=e.marca||'';$('eModelo').value=e.modelo||'';$('eSerial').value=e.serial||'';
  $('eFecha').value=e.fecha_adquisicion||'';
  $('eValor').value=e.valor||'';$('eDesc').value=e.descripcion||'';
  $('eNumFactura').value=e.num_factura||'';$('eNombreProveedor').value=e.nombre_proveedor||'';
  $('eEmpresaPago').value=e.nombre_empresa||'';$('eFechaIngreso').value=e.fecha_ingreso||'';
  
  // Reconstruir opciones de tipo y asignar el valor correcto
  updateTiposInModal();
  setTimeout(()=>{$('eTipo').value=e.tipo_nombre||e.tipo;},50);
  
  llenarSelectResponsable(e.usuario_id||null);

  // Cargar licencias asignadas al equipo
  loadEqLicenses(id);
  
  open('ovEq');
}

// ═══════════════════════════════════════════════════════════
// FUNCIONES DE GESTIÓN DE LICENCIAS EN EQUIPOS
// ═══════════════════════════════════════════════════════════

async function loadEqLicenses(eqId){
  try{
    const result=await api(`/api/equipos/${eqId}/licencias`);
    const licenses=result instanceof Array?result:[];
    
    const container=$('eqLicensesContainer');
    const emptyMsg=$('eqLicensesEmpty');
    const list=$('eqLicensesList');
    
    if(licenses.length===0){
      container.style.display='none';
      emptyMsg.style.display='block';
    }else{
      container.style.display='block';
      emptyMsg.style.display='none';
      list.innerHTML=licenses.map(lic=>{
        const hoy=TODAY;
        const vencida=lic.fecha_caducidad<hoy;
        const color=vencida?'color:var(--red)':lic.fecha_caducidad<=new Date(new Date().setDate(new Date().getDate()+30)).toISOString().split('T')[0]?'color:var(--amber)':'';
        return`<tr style="border-bottom:1px solid var(--border)">
          <td style="padding:8px">${escapeHtml(lic.nombre)}</td>
          <td style="padding:8px;font-size:12px;color:var(--text3)">${escapeHtml(lic.tipo)}</td>
          <td style="padding:8px;${color}" class="mono">${fmtDate(lic.fecha_caducidad)}</td>
          <td style="text-align:center;padding:8px">
            <button class="btn btn-danger btn-icon btn-xs" onclick="removeEquipoLicense(${lic.asignacion_id},${eqId})" title="Remover"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
          </td>
        </tr>`;}).join('');
    }
  }catch(e){
    $('eqLicensesList').innerHTML='<tr><td colspan="4" style="padding:20px;text-align:center;color:var(--red)">Error cargando licencias</td></tr>';
  }
}

function openAssignLicenseModal(){
  if(!editEqId){
    toast('Por favor guarda el equipo primero','err');
    return;
  }
  
  // Limpiar modal
  $('licenseAssignDate').value=TODAY;
  $('licenseAssignNotes').value='';
  $('availableLicenseSelect').value='';
  $('assignLicenseSubtitle').textContent='Selecciona una licencia para asignar al equipo';
  
  // Obtener licencias ya asignadas
  const assignedIds=new Set();
  const eqLicRows=$('eqLicensesList')?.querySelectorAll('tr')||[];
  eqLicRows.forEach(row=>{
    const delBtn=row.querySelector('.btn-danger');
    if(delBtn){
      const onclick=delBtn.getAttribute('onclick');
      const match=onclick.match(/removeEquipoLicense\((\d+)/);
      if(match) assignedIds.add(parseInt(match[1]));
    }
  });
  
  // Poblar select con licencias disponibles
  const select=$('availableLicenseSelect');
  select.innerHTML='<option value="">Seleccionar licencia…</option>'+LICENCIAS.filter(lic=>lic.estado==='activa'||lic.estado==='por_vencer').map(lic=>`<option value="${lic.id}">${escapeHtml(lic.nombre)} (${escapeHtml(lic.tipo)}) - Vence: ${fmtDate(lic.fecha_caducidad)}</option>`).join('');
  
  open('ovAssignLicense');
}

async function confirmAssignLicense(){
  const licId=$('availableLicenseSelect').value;
  if(!licId){
    toast('Selecciona una licencia','err');
    return;
  }
  
  const btn=$('confirmAssignLicenseBtn');
  btn.disabled=true;
  btn.textContent='Asignando…';
  
  try{
    const data={
      licencia_id:parseInt(licId),
      fecha_asignacion:$('licenseAssignDate').value,
      notas:$('licenseAssignNotes').value
    };
    
    const res=await api(`/api/equipos/${editEqId}/licencias`,'POST',data);
    if(res.error){
      toast(res.error,'err');
      btn.disabled=false;
      btn.textContent='Asignar';
      return;
    }
    
    close('ovAssignLicense');
    await loadEqLicenses(editEqId);
    toast('Licencia asignada correctamente','ok');
    btn.disabled=false;
    btn.textContent='Asignar';
  }catch(e){
    toast('Error al asignar licencia','err');
    btn.disabled=false;
    btn.textContent='Asignar';
  }
}

async function removeEquipoLicense(asignacionId,eqId){
  if(!confirm('¿Remover esta licencia del equipo?'))return;
  
  try{
    const res=await api(`/api/equipos-licencias/${asignacionId}`,'DELETE');
    if(res.error){
      toast('Error al remover licencia: '+res.error,'err');
      return;
    }
    await loadEqLicenses(eqId);
    toast('Licencia removida','ok');
  }catch(e){
    toast('Error al remover licencia: '+e.message,'err');
  }
}

// Agregar nuevo tipo de equipo
function openAgregarTipo(){
  $('newTipoNombre').value='';
  $('newTipoDesc').value='';
  $('newTipoPrefix').value='';
  open('ovAgregarTipo');
}

async function saveNewTipo(){
  const nombre=$('newTipoNombre').value.trim();
  const descripcion=$('newTipoDesc').value.trim();
  
  if(!nombre){
    toast('El nombre del tipo no puede estar vacío','err');
    return;
  }
  
  if(TIPOS.some(t=>t.nombre.toLowerCase()===nombre.toLowerCase())){
    toast(`El tipo "${nombre}" ya existe`,'err');
    return;
  }
  
  try{
    const serial_prefix=$('newTipoPrefix').value||null;
    const res=await api('/api/tipos-equipos','POST',{nombre,descripcion,serial_prefix});
    
    if(res.nombre){
      TIPOS.push(res);
      TIPOS.sort((a,b)=>a.nombre.localeCompare(b.nombre));
      toast(`Tipo "${nombre}" agregado correctamente`,'ok');
      close('ovAgregarTipo');
      await _refreshEq();DASH=computeDash();
      renderTipos();
      updateTiposInModal();
      setTimeout(()=>{$('eTipo').value=nombre;},100);
    }else{
      toast(res.error||'Error al agregar tipo','err');
    }
  }catch(e){
    toast('Error al agregar tipo','err');
  }
}

async function saveEq(){
  // Prevenir múltiples clics
  if(isSubmitting){
    toast('Por favor espera a que termine el proceso','info');
    return;
  }
  
  const data={nombre:$('eNom').value.trim(),tipo:$('eTipo').value,estado:$('eEst').value,disponibilidad:$('eDisp').value,
    marca:$('eMarca').value,modelo:$('eModelo').value,serial:$('eSerial').value,
    usuario_id:parseInt($('eResponsable').value)||null,
    fecha_adquisicion:$('eFecha').value,
    valor:parseFloat($('eValor').value)||0,descripcion:$('eDesc').value,
    num_factura:$('eNumFactura').value.trim(),nombre_proveedor:$('eNombreProveedor').value.trim(),
    nombre_empresa:$('eEmpresaPago').value,fecha_ingreso:$('eFechaIngreso').value};
  if(!data.nombre||!data.tipo){toast('Nombre y tipo son requeridos','err');return}
  
  // Establecer flag y deshabilitar botón
  isSubmitting=true;
  const btn=$('saveEqBtn');
  btn.disabled=true;
  const btnText=editEqId?'Actualizando...':'Registrando...';
  btn.textContent=btnText;
  
  try{
    const res=editEqId?await api('/api/equipos/'+editEqId,'PUT',data):await api('/api/equipos','POST',data);
    if(res.error){toast(res.error,'err');throw new Error(res.error)}
    close('ovEq');await _refreshEq();DASH=computeDash();renderEq();renderDashboard();
    toast(editEqId?'Equipo actualizado':'Equipo registrado correctamente','ok');editEqId=null;
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Guardar equipo';
  }catch(e){
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Guardar equipo';
  }
}
async function delEq(id){
  await apiDelete('/api/equipos/'+id,{
    confirmar:'¿Eliminar este equipo? Esta acción no se puede deshacer.',
    exito:'Equipo eliminado',
    onOk:async()=>{await _refreshEq();DASH=computeDash();renderEq();renderDashboard();}
  });
}

/* ════════════════════════════════════════════════════
   PAGINACIÓN
════════════════════════════════════════════════════ */
let currentPage={eq:1,usu:1,loan:1,asignaciones:1,mant:1,license:1,aplicativo:1,celular:1,simcard:1,tipos:1,roles:1,entrega:1};
let isSubmitting=false;
const ITEMS_PER_PAGE={eq:10,usu:15,loan:15,asignaciones:10,mant:10,license:15,aplicativo:15,celular:10,simcard:10,tipos:10,roles:10,entrega:10};

function updateItemsPerPage(entityType){
  try{
    const selectId=entityType==='usu'?'itemsPerPageUsr':'itemsPerPage'+entityType.charAt(0).toUpperCase()+entityType.slice(1);
    const select=document.getElementById(selectId);
    if(select){
      ITEMS_PER_PAGE[entityType]=parseInt(select.value)||10;
      currentPage[entityType]=1;
    }
  }catch(e){
  }
}

function createPaginationControls(currentP,totalPages,entityType){
  if(totalPages<=1)return'';
  const prev=Math.max(1,currentP-1);
  const next=Math.min(totalPages,currentP+1);
  const startPage=Math.max(1,currentP-2);
  const endPage=Math.min(totalPages,currentP+2);

  let nums='';
  if(startPage>1){
    nums+=`<button class="btn btn-ghost btn-sm pag-num" onclick="goToPage(1,'${entityType}')">1</button>`;
    if(startPage>2)nums+=`<span class="pag-dots pag-num">…</span>`;
  }
  for(let i=startPage;i<=endPage;i++){
    nums+=`<button class="btn ${i===currentP?'btn-primary':'btn-ghost'} btn-sm pag-num" onclick="goToPage(${i},'${entityType}')">${i}</button>`;
  }
  if(endPage<totalPages){
    if(endPage<totalPages-1)nums+=`<span class="pag-dots pag-num">…</span>`;
    nums+=`<button class="btn btn-ghost btn-sm pag-num" onclick="goToPage(${totalPages},'${entityType}')">${totalPages}</button>`;
  }

  return`<div class="pagination-bar">
    <button class="btn btn-ghost btn-sm" onclick="goToPage(${prev},'${entityType}')" ${currentP===1?'disabled':''}><svg class="icon icon-flecha icon-flip"><use href="#icon-flecha"/></svg> Ant.</button>
    ${nums}
    <span class="pag-info">Pág. ${currentP} / ${totalPages}</span>
    <button class="btn btn-ghost btn-sm" onclick="goToPage(${next},'${entityType}')" ${currentP===totalPages?'disabled':''}>Sig. <svg class="icon icon-flecha"><use href="#icon-flecha"/></svg></button>
  </div>`;
}

function goToPage(page,entityType){
  currentPage[entityType]=page;
  if(entityType==='eq')renderEq();
  else if(entityType==='usu')renderUsr();
  else if(entityType==='loan')renderLoan();
  else if(entityType==='asignaciones')renderAsignaciones();
  else if(entityType==='mant')renderMant();
  else if(entityType==='celular')renderCelulares();
  else if(entityType==='simcard')renderSimcards();
  else if(entityType==='license')renderLicenses();
  else if(entityType==='aplicativo')renderAplicativos();
  else if(entityType==='tipos')renderTipos();
  else if(entityType==='roles')renderRoles();
  else if(entityType==='entrega')renderEntregas();
}

function paginateArray(arr,entityType){
  if(!arr || arr.length===0) return {data:[],totalPages:0,currentPage:1};
  const pageSize=ITEMS_PER_PAGE[entityType]||10;
  const page=currentPage[entityType]||1;
  const start=(page-1)*pageSize;
  const end=start+pageSize;
  const totalPages=Math.ceil(arr.length/pageSize);
  // Validar que la página actual no exceda el total
  const validPage=Math.min(page,totalPages);
  if(validPage!==page) currentPage[entityType]=validPage;
  return {data:arr.slice((validPage-1)*pageSize,((validPage-1)*pageSize)+pageSize),totalPages:totalPages,currentPage:validPage};
}

/* ════════════════════════════════════════════════════
   ADMINISTRACIÓN DE TIPOS
════════════════════════════════════════════════════ */
let editTipoId=null;

function renderTipos(){
  const srch=$('srchTipo').value||'';
  let filtered=searchMultiField(TIPOS,srch,SEARCH_FIELDS.tipos);
  filtered=applyAdvancedFilters('tipos',filtered);
  
  $('tiposCount').textContent=`${filtered.length} tipo${filtered.length!==1?'s':''}`;
  
  const {data:pageData,totalPages,currentPage:cp}=paginateArray(filtered,'tipos');
  
  const tbody=$('tiposTbody');
  if(!filtered.length){
    tbody.innerHTML='<tr><td colspan="5"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-caja"/></svg></div><h3>Sin tipos</h3></div></td></tr>';
    const wrapper=tbody.parentElement.parentElement;
    const oldPagination=wrapper.querySelector('[data-pagination="tipos"]');
    if(oldPagination) oldPagination.remove();
    return;
  }
  
  tbody.innerHTML=pageData.map(t=>`
    <tr>
      <td>${escapeHtml(t.nombre)}</td>
      <td>${escapeHtml(t.descripcion)||'-'}</td>
      <td>${t.serial_prefix?`<span class="mono" style="font-size:12px;font-weight:600;color:var(--blue)">${escapeHtml(t.serial_prefix)}</span>`:'—'}</td>
      <td>${new Date(t.created_at).toLocaleDateString('es-CO')}</td>
      <td style="text-align:center">
        <button class="btn btn-sm btn-ghost" onclick="openEditarTipo(${t.id})" title="Editar"><svg class="icon icon-editar"><use href="#icon-editar"/></svg></button>
        <button class="btn btn-sm btn-ghost" onclick="deleteTipo(${t.id})" title="Eliminar"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
      </td>
    </tr>
  `).join('');
  
  if(totalPages>1){
    const wrapper=tbody.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="tipos"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','tipos');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(cp,totalPages,'tipos');
  }else{
    const wrapper=tbody.parentElement.parentElement;
    const paginationContainer=wrapper.querySelector('[data-pagination="tipos"]');
    if(paginationContainer) paginationContainer.remove();
  }
}

function openTipoModal(){
  editTipoId=null;
  $('newTipoNombre').value='';
  $('newTipoDesc').value='';
  $('newTipoPrefix').value='';
  open('ovAgregarTipo');
}

function openEditarTipo(id){
  editTipoId=id;
  const tipo=TIPOS.find(t=>t.id===id);
  $('editTipoNombre').value=tipo?.nombre||'';
  $('editTipoDesc').value=tipo?.descripcion||'';
  $('editTipoPrefix').value=tipo?.serial_prefix||'';
  open('ovEditarTipo');
}

async function saveEditarTipo(){
  const nombre=$('editTipoNombre').value.trim();
  const descripcion=$('editTipoDesc').value.trim();
  
  if(!nombre){toast('El nombre no puede estar vacío','err');return;}
  
  try {
    const serial_prefix=$('editTipoPrefix').value||null;
    const res=await api(`/api/tipos-equipos/${editTipoId}`,'PUT',{nombre,descripcion,serial_prefix});

    // Si hay error explícito, mostrar
    if(res.error){
      toast(res.error,'err');
      return;
    }

    // Actualizar array local (usar respuesta o al menos actualizar propiedades básicas)
    const idx=TIPOS.findIndex(t=>t.id===editTipoId);
    if(idx>=0){
      TIPOS[idx]={
        ...TIPOS[idx],
        id: res.id || editTipoId,
        nombre: res.nombre || nombre,
        descripcion: res.descripcion !== undefined ? res.descripcion : descripcion,
        serial_prefix: res.serial_prefix !== undefined ? res.serial_prefix : serial_prefix
      };
    }
    
    TIPOS.sort((a,b)=>a.nombre.localeCompare(b.nombre));
    await _refreshEq();DASH=computeDash();
    renderTipos();
    updateTiposInModal();
    close('ovEditarTipo');
    toast(`Tipo "${nombre}" actualizado correctamente`,'ok');
    editTipoId=null;
  } catch(e) {
    toast('Error al actualizar tipo: '+e.message,'err');
  }
}

async function deleteTipo(id){
  const nombre=TIPOS.find(t=>t.id===id)?.nombre||'';
  if(!confirm(`¿Eliminar tipo "${nombre}"? Esta acción no se puede deshacer.`))return;
  
  const res=await api(`/api/tipos-equipos/${id}`,'DELETE');
  
  if(res.ok){
    TIPOS=TIPOS.filter(t=>t.id!==id);
    await _refreshEq();DASH=computeDash();
    renderTipos();
    updateTiposInModal();
    toast(`Tipo "${nombre}" eliminado`,'info');
  }else{
    toast('Error al eliminar el tipo','err');
  }
}

/* ════════════════════════════════════════════════════
   ENTREGA DE LIBRO
════════════════════════════════════════════════════ */
let ENTREGAS=[];
let _entregaSignPad=null;
let _entregaFotoBlob=null;
let _entregasLoaded=false;

async function loadEntregas(){
  if(!_entregasLoaded){
    ENTREGAS=await api('/api/entregas-libro');
    if(!Array.isArray(ENTREGAS))ENTREGAS=[];
    _entregasLoaded=true;
  }
  renderEntregas();
}

function renderEntregas(){
  const srch=$('srchEntrega').value||'';
  const filtered=searchMultiField(ENTREGAS,srch,SEARCH_FIELDS.entrega);

  $('entregaCount').textContent=`${filtered.length} registro${filtered.length!==1?'s':''}`;

  const {data:pageData,totalPages,currentPage:cp}=paginateArray(filtered,'entrega');

  const tbody=$('entregaTbody');
  if(!filtered.length){
    tbody.innerHTML='<tr><td colspan="8"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-libro"/></svg></div><h3>Sin registros</h3></div></td></tr>';
    const wrapper=tbody.parentElement.parentElement;
    wrapper.querySelector('[data-pagination="entrega"]')?.remove();
    return;
  }

  tbody.innerHTML=pageData.map(e=>`
    <tr>
      <td>${escapeHtml(e.nombres)} ${escapeHtml(e.apellidos)}</td>
      <td>${escapeHtml(e.identificacion)}</td>
      <td>${escapeHtml(e.correo)}</td>
      <td>${escapeHtml(e.telefono)}</td>
      <td>${e.firma_url?`<a href="${e.firma_url}" target="_blank" rel="noopener">Ver firma</a>`:'—'}</td>
      <td>${e.foto_url?`<a href="${e.foto_url}" target="_blank" rel="noopener">Ver foto</a>`:'—'}</td>
      <td>${e.created_at?new Date(e.created_at).toLocaleDateString('es-CO'):'—'}</td>
      <td style="text-align:center">
        <button class="btn btn-sm btn-ghost" onclick="deleteEntrega(${e.id})" title="Eliminar"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
      </td>
    </tr>
  `).join('');

  if(totalPages>1){
    const wrapper=tbody.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="entrega"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','entrega');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(cp,totalPages,'entrega');
  }else{
    const wrapper=tbody.parentElement.parentElement;
    wrapper.querySelector('[data-pagination="entrega"]')?.remove();
  }
}

async function openEntregaModal(){
  $('entregaNombres').value='';
  $('entregaApellidos').value='';
  $('entregaCorreo').value='';
  $('entregaTelefono').value='';
  $('entregaIdentificacion').value='';
  $('entregaFoto').value='';
  _entregaFotoBlob=null;
  $('entregaFotoPreview').innerHTML='<span class="img-status">Sin foto</span>';
  open('ovEntrega');
  await loadLib('signpad');
  _initEntregaSignPad();
}

function _initEntregaSignPad(){
  const canvas=$('entregaSignaturePad');
  if(!canvas)return;
  setTimeout(()=>{
    if(_entregaSignPad){_entregaSignPad.off();_entregaSignPad=null;}
    const container=canvas.parentElement;
    canvas.width=Math.max(container.offsetWidth-4,300);
    canvas.height=180;
    if(typeof SignaturePad==='undefined')return;
    _entregaSignPad=new SignaturePad(canvas,{
      penColor:'rgb(59,130,246)',backgroundColor:'rgba(0,0,0,0)',
      minWidth:0.5,maxWidth:2.5,throttle:16,minDistance:5,dotSize:0
    });
    canvas.style.touchAction='none';
    const updateStatus=()=>{
      const st=$('entregaSigStatus');
      if(_entregaSignPad&&!_entregaSignPad.isEmpty()){st.textContent='Firmado';st.style.color='var(--green)';}
      else{st.textContent='Sin firmar';st.style.color='var(--text3)';}
    };
    canvas.addEventListener('pointerdown',updateStatus);
    canvas.addEventListener('pointerup',updateStatus);
    canvas.addEventListener('pointermove',updateStatus);
    updateStatus();
  },150);
}

function clearEntregaFirma(){
  _entregaSignPad?.clear();
  const st=$('entregaSigStatus');
  st.textContent='Sin firmar';
  st.style.color='var(--text3)';
}

function dataURLtoBlob(dataurl){
  const arr=dataurl.split(',');
  const mime=arr[0].match(/:(.*?);/)[1];
  const bstr=atob(arr[1]);
  let n=bstr.length;
  const u8arr=new Uint8Array(n);
  while(n--)u8arr[n]=bstr.charCodeAt(n);
  return new Blob([u8arr],{type:mime});
}

async function compressImage(file,maxWidth=1200,maxHeight=1200,quality=0.82){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=e=>{
      const img=new Image();
      img.onload=()=>{
        let width=img.width,height=img.height;
        if(width>height){if(width>maxWidth){height=Math.round((height*maxWidth)/width);width=maxWidth;}}
        else{if(height>maxHeight){width=Math.round((width*maxHeight)/height);height=maxHeight;}}
        const canvas=document.createElement('canvas');
        canvas.width=width;canvas.height=height;
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#FFFFFF';
        ctx.fillRect(0,0,width,height);
        ctx.drawImage(img,0,0,width,height);
        canvas.toBlob(resolve,'image/jpeg',quality);
      };
      img.src=e.target.result;
    };
    reader.onerror=reject;
    reader.readAsDataURL(file);
  });
}

async function previewEntregaFoto(){
  const file=$('entregaFoto').files[0];
  const preview=$('entregaFotoPreview');
  if(!file){_entregaFotoBlob=null;preview.innerHTML='<span class="img-status">Sin foto</span>';return;}
  if(!file.type.startsWith('image/')){toast('Selecciona una imagen válida','err');$('entregaFoto').value='';return;}
  _entregaFotoBlob=await compressImage(file);
  const url=URL.createObjectURL(_entregaFotoBlob);
  preview.innerHTML=`<img src="${url}" alt="Foto evidencia">`;
}

async function saveEntrega(){
  const nombres=$('entregaNombres').value.trim();
  const apellidos=$('entregaApellidos').value.trim();
  const correo=$('entregaCorreo').value.trim();
  const telefono=$('entregaTelefono').value.trim();
  const identificacion=$('entregaIdentificacion').value.trim();

  if(!nombres||!apellidos||!correo||!telefono||!identificacion){toast('Completa todos los campos','err');return;}
  if(!_entregaSignPad||_entregaSignPad.isEmpty()){toast('Dibuja la firma antes de guardar','err');return;}
  if(!_entregaFotoBlob){toast('Sube o toma una foto de evidencia','err');return;}

  const firmaDataURL=_entregaSignPad.canvas.toDataURL('image/jpeg',0.85);
  const firmaBlob=dataURLtoBlob(firmaDataURL);

  const fd=new FormData();
  fd.append('nombres',nombres);
  fd.append('apellidos',apellidos);
  fd.append('correo',correo);
  fd.append('telefono',telefono);
  fd.append('identificacion',identificacion);
  fd.append('firma',firmaBlob,'firma.jpg');
  fd.append('foto',_entregaFotoBlob,'foto.jpg');

  try{
    const res=await fetch('/api/entregas-libro',{method:'POST',credentials:'include',body:fd});
    const data=await res.json();
    if(!res.ok||data.error){toast(data.error||'Error al guardar el registro','err');return;}
    ENTREGAS.unshift(data);
    renderEntregas();
    close('ovEntrega');
    toast('Registro guardado correctamente','ok');
  }catch(e){
    toast('Error al guardar: '+e.message,'err');
  }
}

async function deleteEntrega(id){
  if(!confirm('¿Eliminar este registro? Esta acción no se puede deshacer.'))return;
  const res=await api(`/api/entregas-libro/${id}`,'DELETE');
  if(res.ok){
    ENTREGAS=ENTREGAS.filter(e=>e.id!==id);
    renderEntregas();
    toast('Registro eliminado','info');
  }else{
    toast(res.error||'Error al eliminar el registro','err');
  }
}

/* ════════════════════════════════════════════════════
   ADMINISTRACIÓN DE ROLES
════════════════════════════════════════════════════ */
let editRolId=null;

function renderRoles(){
  const srch=$('srchRol').value||'';
  let filtered=searchMultiField(ROLES,srch,SEARCH_FIELDS.roles);
  filtered=applyAdvancedFilters('roles',filtered);
  
  $('rolesCount').textContent=`${filtered.length} rol${filtered.length!==1?'es':''}`;
  
  const {data:pageData,totalPages,currentPage:cp}=paginateArray(filtered,'roles');
  
  const deptColors={'Finanzas':'#4f8ef7','Plataformas':'#2dd4bf','Producción':'#a78bfa','Academia':'#fbbf24','Contenido':'#f87171','Gerencia':'#34d399'};
  
  const tbody=$('rolesTbody');
  if(!filtered.length){
    tbody.innerHTML='<tr><td colspan="5"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-candado"/></svg></div><h3>Sin roles</h3></div></td></tr>';
    const wrapper=tbody.parentElement.parentElement;
    const oldPagination=wrapper.querySelector('[data-pagination="roles"]');
    if(oldPagination) oldPagination.remove();
    return;
  }
  
  tbody.innerHTML=pageData.map(r=>{
    const deptColor=deptColors[r.departamento]||'#6b7280';
    return `
      <tr>
        <td data-label="Nombre"><strong>${escapeHtml(r.nombre)}</strong></td>
        <td data-label="Descripción">${escapeHtml(r.descripcion)||'-'}</td>
        <td data-label="Departamento"><span style="font-size:11px;background:${deptColor}20;color:${deptColor};padding:4px 10px;border-radius:6px;display:inline-block;font-weight:600">${escapeHtml(r.departamento)||'Sin asignar'}</span></td>
        <td data-label="Creado">${new Date(r.created_at).toLocaleDateString('es-CO')}</td>
        <td data-label="Acciones" style="text-align:center">
          <button class="btn btn-sm btn-ghost" onclick="openEditarRol(${r.id})" title="Editar"><svg class="icon icon-editar"><use href="#icon-editar"/></svg></button>
          <button class="btn btn-sm btn-ghost" onclick="deleteRol(${r.id})" title="Eliminar" ${['Administrador','Usuario'].includes(r.nombre)?'disabled title="No puedes eliminar roles del sistema"':''}><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
        </td>
      </tr>
    `;
  }).join('');
  
  if(totalPages>1){
    const wrapper=tbody.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="roles"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','roles');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(cp,totalPages,'roles');
  }else{
    const wrapper=tbody.parentElement.parentElement;
    const paginationContainer=wrapper.querySelector('[data-pagination="roles"]');
    if(paginationContainer) paginationContainer.remove();
  }
}

function openRolModal(){
  editRolId=null;
  $('rolModalTitle').textContent='Nuevo rol';
  $('rolNombre').value='';
  $('rolDpto').value='';
  $('rolDesc').value='';
  open('ovTipoRol');
}

function openEditarRol(id){
  editRolId=id;
  const rol=ROLES.find(r=>r.id===id);
  $('rolModalTitle').textContent='Editar rol';
  $('rolNombre').value=rol?.nombre||'';
  $('rolDpto').value=rol?.departamento||'Gerencia';
  $('rolDesc').value=rol?.descripcion||'';
  open('ovTipoRol');
}

async function saveRol(){
  const nombre=$('rolNombre').value.trim();
  const departamento=$('rolDpto').value;
  const descripcion=$('rolDesc').value.trim();
  
  if(!nombre){toast('El nombre del rol no puede estar vacío','err');return;}
  if(!departamento){toast('El departamento es requerido','err');return;}
  
  const method=editRolId?'PUT':'POST';
  const endpoint=editRolId?`/api/roles/${editRolId}`:'/api/roles';
  
  try {
    const res=await api(endpoint,method,{nombre,descripcion,departamento});
    
    // Si hay error explícito, mostrar
    if(res.error){
      toast(res.error,'err');
      return;
    }
    
    // Actualizar array local
    if(editRolId){
      const idx=ROLES.findIndex(r=>r.id===editRolId);
      if(idx>=0){
        ROLES[idx]={
          ...ROLES[idx],
          id: res.id || editRolId,
          nombre: res.nombre || nombre,
          descripcion: res.descripcion !== undefined ? res.descripcion : descripcion,
          departamento: res.departamento || departamento
        };
      }
    }else{
      ROLES.push({
        id: res.id,
        nombre: res.nombre || nombre,
        descripcion: res.descripcion || descripcion,
        departamento: res.departamento || departamento
      });
    }
    
    ROLES.sort((a,b)=>a.nombre.localeCompare(b.nombre));
    renderRoles();
    close('ovTipoRol');
    toast(editRolId?'Rol actualizado correctamente':'Rol creado correctamente','ok');
    editRolId=null;
  } catch(e) {
    toast('Error al guardar rol: '+e.message,'err');
  }
}

async function deleteRol(id){
  const nombre=ROLES.find(r=>r.id===id)?.nombre||'';
  if(!confirm(`¿Eliminar rol "${nombre}"? Esta acción no se puede deshacer.`))return;

  const res=await api(`/api/roles/${id}`,'DELETE');

  if(res.ok){
    ROLES=ROLES.filter(r=>r.id!==id);
    renderRoles();
    toast(`Rol "${nombre}" eliminado`,'info');
  }else{
    toast('Error al eliminar el rol','err');
  }
}

/* ════════════════════════════════════════════════════
   ÁREAS DE ACCESO Y PERMISOS
   El administrador ('admin') siempre ve y modifica todo — esta matriz solo
   configura qué puede ver cada área de acceso restringida.
════════════════════════════════════════════════════ */
function renderPermisos(){
  const cont=$('permisosMatrix');
  if(!cont)return;
  const areas=Object.keys(PERMISOS.areas||{}).sort();
  if(!areas.length){
    cont.innerHTML='<div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-candado"/></svg></div><h3>Sin áreas restringidas</h3><p>Crea una arriba y marca los módulos a los que puede entrar.</p></div>';
    return;
  }
  cont.innerHTML=`<div class="tbl-wrap"><table><thead><tr>
    <th>Módulo</th>${areas.map(a=>`<th style="text-align:center;text-transform:capitalize">${a}</th>`).join('')}<th style="text-align:center">Acciones</th>
  </tr></thead><tbody>
    ${PERMISOS.modulos.map(m=>`
      <tr>
        <td>${m.label}</td>
        ${areas.map(a=>`<td style="text-align:center"><input type="checkbox" class="permiso-check" data-area="${a}" data-modulo="${m.key}" ${(PERMISOS.areas[a]||[]).includes(m.key)?'checked':''}></td>`).join('')}
        <td></td>
      </tr>
    `).join('')}
  </tbody><tfoot><tr>
    <td><strong>Guardar / eliminar</strong></td>
    ${areas.map(a=>`<td style="text-align:center;white-space:nowrap">
      <button class="btn btn-sm btn-primary" onclick="guardarPermisosArea('${a}')" title="Guardar permisos de ${a}">${icon('check')} Guardar</button>
      <button class="btn btn-sm btn-ghost" onclick="eliminarAreaAcceso('${a}')" title="Eliminar área"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
    </td>`).join('')}
    <td></td>
  </tr></tfoot></table></div>`;
}

function _modulosMarcadosDeArea(area){
  return [...document.querySelectorAll(`#permisosMatrix input[data-area="${area}"]:checked`)].map(i=>i.dataset.modulo);
}

async function guardarPermisosArea(area){
  const modulos=_modulosMarcadosDeArea(area);
  const res=await api(`/api/permisos/${encodeURIComponent(area)}`,'PUT',{modulos});
  if(res.error){toast(res.error,'err');return;}
  PERMISOS.areas[area]=modulos;
  toast(`Permisos de "${area}" actualizados`,'ok');
}

async function eliminarAreaAcceso(area){
  if(!confirm(`¿Eliminar el área de acceso "${area}"? Solo es posible si ningún usuario la tiene asignada.`))return;
  const res=await api(`/api/permisos/${encodeURIComponent(area)}`,'DELETE');
  if(res.error){toast(res.error,'err');return;}
  delete PERMISOS.areas[area];
  renderPermisos();
  toast(`Área "${area}" eliminada`,'info');
}

async function crearAreaAcceso(){
  const input=$('nuevaAreaInput');
  const area=(input.value||'').trim().toLowerCase().replace(/[^a-z0-9_-]/g,'');
  if(!area){toast('Escribe un nombre para la nueva área','err');return;}
  if(area==='admin'){toast('"admin" ya existe y no se puede restringir','err');return;}
  if(PERMISOS.areas[area]){toast('Esa área ya existe','err');return;}
  const res=await api(`/api/permisos/${encodeURIComponent(area)}`,'PUT',{modulos:[]});
  if(res.error){toast(res.error,'err');return;}
  PERMISOS.areas[area]=[];
  input.value='';
  renderPermisos();
  toast(`Área "${area}" creada — marca sus módulos y guarda`,'ok');
}

/* ════════════════════════════════════════════════════
   MANTENIMIENTOS
════════════════════════════════════════════════════ */
function clearEqFilters(){
  $('srchEq').value='';
  $('ftTipo').value='';
  $('ftEst').value='';
  $('ftEqDisp').value='';
  $('ftSerial').value='';
  $('ftDueno').value='';
  currentPage['eq']=1;
  sessionStorage.removeItem('eqFilters');
  renderEq();
}

function updateMantEquiposSelect(){
  const sel=$('ftMantEquipo');
  if(!sel) return;
  const current=sel.value;
  const equipos=[...new Map(MANTS.filter(m=>m.equipo_id).map(m=>[m.equipo_id,{id:m.equipo_id,nombre:m.equipo_nombre}])).values()]
    .sort((a,b)=>a.nombre.localeCompare(b.nombre));
  sel.innerHTML='<option value="">Todos los equipos</option>';
  equipos.forEach(e=>{
    const opt=document.createElement('option');
    opt.value=e.id;
    opt.textContent=e.nombre;
    sel.appendChild(opt);
  });
  sel.value=current;
}

function clearMantFilters(){
  $('srchMant').value='';
  $('ftMantEquipo').value='';
  $('ftMantTipo').value='';
  $('ftMantEst').value='';
  currentPage['mant']=1;
  renderMant();
}

function renderMant(){
  const q=($('srchMant')?.value||'');
  const equipo=$('ftMantEquipo')?.value||'';
  const tipo=$('ftMantTipo')?.value||'';
  const est=$('ftMantEst')?.value||'';

  let rows=searchMultiField(MANTS,q,SEARCH_FIELDS.mant);

  rows=rows.filter(m=>
    (!equipo||String(m.equipo_id)===equipo)&&
    (!tipo||m.tipo===tipo)&&
    (!est||m.estado===est));
  
  // Aplicar filtros avanzados anidables
  rows=applyAdvancedFilters('mant',rows);
  
  $('mantCount').textContent=`${rows.length} de ${MANTS.length} registro(s)`;
  
  // Paginación
  const {data:pageData,totalPages,currentPage:cp}=paginateArray(rows,'mant');
  
  const tb=$('mantTbody');
  if(!rows.length){
    tb.innerHTML=`<tr><td colspan="9"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-llave"/></svg></div><h3>Sin registros</h3><p>Agrega mantenimientos desde aquí o desde la hoja de vida</p></div></td></tr>`;
    const wrapper=tb.parentElement.parentElement;
    const oldPagination=wrapper.querySelector('[data-pagination="mant"]');
    if(oldPagination) oldPagination.remove();
    return;
  }
  tb.innerHTML=pageData.map(m=>{
    const overdue=m.proxima_revision&&m.proxima_revision<TODAY&&m.estado==='completado';
    return`<tr>
      <td data-label="Equipo"><div class="av-cell">
        <div class="tipo-av">${TIPO_ICON[m.equipo_tipo]||icon('caja')}</div>
        <div class="name">${escapeHtml(m.equipo_nombre)}</div>
      </div></td>
      <td data-label="Tipo"><span class="bs ${bsClass(m.tipo)}">${bsLabel(m.tipo)}</span></td>
      <td data-label="Descripción" style="max-width:180px;font-size:12px;color:var(--text2)">${escapeHtml((m.descripcion||'').slice(0,70))}${(m.descripcion||'').length>70?'…':''}</td>
      <td data-label="Fecha" class="mono">${fmtDate(m.fecha)}</td>
      <td data-label="Técnico" style="color:var(--text3)">${escapeHtml(m.tecnico)||'—'}</td>
      <td data-label="Costo" class="mono">${m.costo?fmt(m.costo):'—'}</td>
      <td data-label="Estado"><span class="bs ${bsClass(m.estado)}">${bsLabel(m.estado)}</span></td>
      <td data-label="Próx. Revisión" class="mono" style="color:${overdue?'var(--red)':'var(--text3)'}">${fmtDate(m.proxima_revision)}${overdue?' '+icon('advertencia'):''}</td>
      <td data-label="Acciones"><div class="act-cell">
        ${m.estado!=='completado'&&m.estado!=='cancelado'?`<button class="btn btn-teal btn-icon btn-sm" title="Marcar como completado" onclick="quickCompleteMant(${m.id})"><svg class="icon icon-check"><use href="#icon-check"/></svg></button>`:''}
        <button class="btn btn-ghost btn-icon btn-sm" title="Línea de tiempo del equipo" onclick="openMantTimeline(${m.equipo_id})"><svg class="icon icon-reloj"><use href="#icon-reloj"/></svg></button>
        <button class="btn btn-ghost btn-icon btn-sm" title="Editar" onclick="editMant(${m.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg></button>
        <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delMant(${m.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
      </div></td>
    </tr>`;}).join('');
  
  // Agregar/actualizar controles de paginación si hay múltiples páginas
  if(totalPages>1){
    const wrapper=tb.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="mant"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','mant');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(cp,totalPages,'mant');
  }else{
    const wrapper=tb.parentElement.parentElement;
    const paginationContainer=wrapper.querySelector('[data-pagination="mant"]');
    if(paginationContainer) paginationContainer.remove();
  }
}

function openMantModal(equipoId=null){
  editMantId=null;
  $('mantModalTitle').textContent='Nuevo mantenimiento';
  $('mantModalSub').textContent='Registrar mantenimiento vinculado al equipo';
  ['mDesc','mTec','mCosto','mProx'].forEach(id=>$(id).value='');
  $('mTipo').value='preventivo';$('mEst').value='completado';$('mFecha').value=TODAY;
  // Populate equipo select
  const sel=$('mEquipo');
  sel.innerHTML='<option value="">Seleccionar equipo…</option>'+EQ.map(e=>`<option value="${e.id}">${escapeHtml(e.nombre)} (${escapeHtml(e.tipo_nombre||e.tipo)})</option>`).join('');
  if(equipoId)sel.value=equipoId;
  open('ovMant');
}
function editMant(id){
  const m=MANTS.find(x=>x.id===id);if(!m)return;
  editMantId=id;$('mantModalTitle').textContent='Editar mantenimiento';$('mantModalSub').textContent=m.equipo_nombre;
  const sel=$('mEquipo');
  sel.innerHTML='<option value="">Seleccionar equipo…</option>'+EQ.map(e=>`<option value="${e.id}">${escapeHtml(e.nombre)} (${escapeHtml(e.tipo_nombre||e.tipo)})</option>`).join('');
  sel.value=m.equipo_id;$('mTipo').value=m.tipo;$('mEst').value=m.estado;
  $('mDesc').value=m.descripcion;$('mFecha').value=m.fecha;$('mTec').value=m.tecnico||'';
  $('mCosto').value=m.costo||'';$('mProx').value=m.proxima_revision||'';
  open('ovMant');
}
async function saveMant(){
  // Prevenir múltiples clics
  if(isSubmitting){
    toast('Por favor espera a que termine el proceso','info');
    return;
  }
  
  const data={equipo_id:parseInt($('mEquipo').value),tipo:$('mTipo').value,descripcion:$('mDesc').value.trim(),
    fecha:$('mFecha').value,tecnico:$('mTec').value,costo:parseFloat($('mCosto').value)||0,
    estado:$('mEst').value,proxima_revision:$('mProx').value||null};
  if(!data.equipo_id||!data.descripcion||!data.fecha){toast('Equipo, descripción y fecha son requeridos','err');return}
  
  // Establecer flag y deshabilitar botón
  isSubmitting=true;
  const btn=$('saveMantBtn');
  btn.disabled=true;
  const btnText=editMantId?'Actualizando...':'Registrando...';
  btn.textContent=btnText;
  
  try{
    const res=editMantId?await api('/api/mantenimientos/'+editMantId,'PUT',data):await api('/api/mantenimientos','POST',data);
    if(res.error){toast(res.error,'err');throw new Error(res.error)}
    close('ovMant');await _refreshMants();DASH=computeDash();renderMant();renderDashboard();
    toast(editMantId?'Mantenimiento actualizado':'Mantenimiento registrado','ok');editMantId=null;
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar mantenimiento';
    // Si se abrió desde la hoja de vida o la línea de tiempo, retomar esa vista
    if(window._mantSaveHook){const hook=window._mantSaveHook;window._mantSaveHook=null;await hook();}
  }catch(e){
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar mantenimiento';
  }
}
async function delMant(id){
  await apiDelete('/api/mantenimientos/'+id,{
    confirmar:'¿Eliminar este mantenimiento?',
    exito:'Mantenimiento eliminado',
    onOk:async()=>{await _refreshMants();DASH=computeDash();renderMant();renderDashboard();}
  });
}

/* ════════════════════════════════════════════════════
   HOJA DE VIDA
════════════════════════════════════════════════════ */
async function openHV(equipoId){
  curHVId=equipoId;
  const e=EQ.find(x=>x.id===equipoId);
  $('hvTitle').textContent=e.nombre;
  $('hvSub').textContent=`${e.tipo_nombre||e.tipo} · ${[e.marca,e.modelo].filter(Boolean).join(' ')} · Serial: ${e.serial||'—'}`;
  $('hvEquipoMeta').innerHTML=`<div class="mant-info-cards">
    <div class="mant-info-card"><div class="mic-label">Estado</div><div class="mic-val"><span class="bs ${bsClass(e.estado)}">${bsLabel(e.estado)}</span></div></div>
    <div class="mant-info-card"><div class="mic-label">Valor</div><div class="mic-val mono">${fmt(e.valor)}</div></div>
    <div class="mant-info-card"><div class="mic-label">Adquisición</div><div class="mic-val">${fmtDate(e.fecha_adquisicion)}</div></div>
    <div class="mant-info-card"><div class="mic-label">Ubicación</div><div class="mic-val">${escapeHtml(e.ubicacion)||'—'}</div></div>
  </div>`;
  renderHvAvatar(e.foto_url);
  $('hvAdjuntoInput').value='';
  $('hvFotoInput').value='';
  _hvMantsOpen=true;
  _hvRespOpen=true;
  await Promise.all([refreshHV(),refreshAdjuntos()]);
  open('ovHV');
}
function renderHvAvatar(url){
  const img=$('hvAvatarImg'),ph=$('hvAvatarPlaceholder');
  if(url){img.src=url;img.style.display='';ph.style.display='none';}
  else{img.style.display='none';ph.style.display='flex';}
}
async function uploadFotoEquipo(input){
  const file=input.files[0];
  if(!file)return;
  if(file.size>10*1024*1024){toast('Archivo muy grande (máx 10MB)','err');return;}
  const ext=file.name.split('.').pop().toLowerCase();
  const reader=new FileReader();
  reader.onload=async ev=>{
    const b64=ev.target.result.split(',')[1];
    toast('Subiendo foto…','info');
    const r=await api('/api/equipos/'+curHVId+'/foto','POST',{img:b64,ext});
    if(r.error){toast('Error: '+r.error,'err');return;}
    const eq=EQ.find(x=>x.id===curHVId);
    if(eq) eq.foto_url=r.url;
    renderHvAvatar(r.url);
    toast('Foto guardada','ok');
  };
  reader.readAsDataURL(file);
}
const ADJUNTO_LABELS={factura:'Factura',garantia:'Garantía',foto:'Foto',informe:'Informe',otro:'Otro'};
const ADJUNTO_ICONS={factura:'recibo',garantia:'licencia',foto:'camara',informe:'documento',otro:'documento'};
function renderAdjuntos(list){
  const div=$('hvAdjuntos');
  if(!list||!list.length){div.innerHTML='<div style="font-size:12px;color:var(--text3);padding:6px 0">Sin adjuntos</div>';return;}
  div.innerHTML='<div style="display:flex;flex-wrap:wrap;gap:10px">'+list.map(a=>{
    const isPdf=(a.url||'').toLowerCase().includes('.pdf');
    const label=ADJUNTO_LABELS[a.tipo]||ADJUNTO_LABELS.otro;
    const body=isPdf
      ?`<a href="${a.url}" target="_blank" style="display:flex;align-items:center;justify-content:center;width:100%;height:90px;background:var(--surface2);font-size:28px;text-decoration:none">${icon('documento')}</a>`
      :`<img src="${a.url}" alt="${label}" style="width:100%;height:90px;object-fit:cover;cursor:pointer" onclick="openImageLightbox('${a.url}','${label}')">`;
    return `<div style="width:130px;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2)">
        ${body}
        <div style="padding:6px 8px;display:flex;flex-direction:column;gap:4px">
          <div style="font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:4px">${icon(ADJUNTO_ICONS[a.tipo]||'documento')} ${label}</div>
          <button class="btn btn-danger btn-sm" style="padding:2px 6px;font-size:11px" onclick="deleteAdjunto(${a.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
        </div>
      </div>`;
  }).join('')+'</div>';
}
async function refreshAdjuntos(){
  const list=await api('/api/equipos/'+curHVId+'/adjuntos');
  renderAdjuntos(Array.isArray(list)?list:[]);
}
async function deleteAdjunto(id){
  if(!confirm('¿Eliminar este adjunto? Esta acción no se puede deshacer.'))return;
  const r=await api('/api/adjuntos/'+id,'DELETE');
  if(r.error){toast('Error: '+r.error,'err');return;}
  await refreshAdjuntos();
  toast('Adjunto eliminado','info');
}
async function uploadAdjunto(input){
  const file=input.files[0];
  if(!file)return;
  if(file.size>10*1024*1024){toast('Archivo muy grande (máx 10MB)','err');return;}
  const tipo=$('hvAdjuntoTipo').value;
  const ext=file.name.split('.').pop().toLowerCase();
  const reader=new FileReader();
  reader.onload=async ev=>{
    const b64=ev.target.result.split(',')[1];
    toast('Subiendo adjunto…','info');
    const r=await api('/api/equipos/'+curHVId+'/adjuntos','POST',{img:b64,ext,tipo,nombre_archivo:file.name});
    if(r.error){toast('Error: '+r.error,'err');return;}
    input.value='';
    await refreshAdjuntos();
    toast('Adjunto guardado','ok');
  };
  reader.readAsDataURL(file);
}
let _hvMantsOpen=true;
let _hvRespOpen=true;
function toggleHvMants(){
  _hvMantsOpen=!_hvMantsOpen;
  const el=$('hvMants');
  const tog=$('hvMantsToggle');
  el.style.display=_hvMantsOpen?'':'none';
  tog.textContent=_hvMantsOpen?'▼':'▶';
}
function toggleHvResponsables(){
  _hvRespOpen=!_hvRespOpen;
  const el=$('hvResponsables');
  const tog=$('hvRespToggle');
  el.style.display=_hvRespOpen?'flex':'none';
  tog.textContent=_hvRespOpen?'▼':'▶';
}
let _hvEventsCache=[];
async function refreshHV(){
  const [hvs,mants,resps]=await Promise.all([api('/api/equipos/'+curHVId+'/hoja_vida'),api('/api/equipos/'+curHVId+'/mantenimientos'),api('/api/equipos/'+curHVId+'/historial-responsables')]);
  _hvEventsCache=hvs;
  // Mants section — misma línea de tiempo visual que el historial de eventos
  const hmDiv=$('hvMants');
  if(!mants.length){hmDiv.innerHTML='<div class="empty" style="padding:20px"><div class="empty-icon"><svg class="icon"><use href="#icon-llave"/></svg></div><h3>Sin mantenimientos registrados</h3></div>'}
  else{hmDiv.innerHTML='<div class="hv-tl">'+mants.map(m=>{
    const overdue=m.proxima_revision&&m.proxima_revision<TODAY&&m.estado!=='completado';
    const puedeCompletar=m.estado!=='completado'&&m.estado!=='cancelado';
    return`
    <div class="hv-item hv-mant-${m.tipo==='correctivo'?'correctivo':'preventivo'}">
      <div class="hv-card">
        <div class="hv-card-top">
          <div style="min-width:0">
            <h4>${m.tipo==='preventivo'?icon('escudo'):m.tipo==='correctivo'?icon('llave'):icon('buscar')} ${bsLabel(m.tipo)}</h4>
            ${m.descripcion?`<p>${escapeHtml(m.descripcion)}</p>`:''}
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
            <span class="bs ${bsClass(m.estado)} bs-xs">${bsLabel(m.estado)}</span>
            ${puedeCompletar?`<button class="btn btn-teal btn-icon btn-sm" title="Marcar como completado" onclick="quickCompleteMant(${m.id})"><svg class="icon icon-check"><use href="#icon-check"/></svg></button>`:''}
            <button class="btn btn-ghost btn-icon btn-sm" title="Editar" onclick="editMantFromHV(${m.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg></button>
            <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delMantFromHV(${m.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
          </div>
        </div>
        <div class="hv-meta">
          <span>${icon('calendario')} ${fmtDate(m.fecha)}</span>
          ${m.tecnico?`<span>${icon('usuario')} ${escapeHtml(m.tecnico)}</span>`:''}
          ${m.costo?`<span>${icon('dinero')} ${fmt(m.costo)}</span>`:''}
          ${m.proxima_revision?`<span style="color:${overdue?'var(--red)':'var(--text3)'}">${icon('repetir')} Próx: ${fmtDate(m.proxima_revision)}${overdue?' '+icon('advertencia'):''}</span>`:''}
        </div>
      </div>
    </div>`;}).join('')+'</div>'}
  // Timeline: eventos HV + préstamos individuales + préstamos masivos mezclados por fecha
  const tlDiv=$('hvTimeline');
  const hvIcons={adquisicion:icon('agregar'),mantenimiento:icon('llave'),reparacion:icon('advertencia'),proceso:icon('reloj'),otro:icon('info')};
  const loanItems=(LOANS||[]).filter(l=>l.equipo_id===curHVId).map(l=>({_t:'loan',fecha:l.fecha_prestamo||'',_l:l}));
  const masivoItems=(LOANS_MASIVOS||[]).filter(l=>Array.isArray(l._equipos)&&l._equipos.includes(curHVId)).map(l=>({_t:'masivo',fecha:l.fecha_prestamo||'',_l:l}));
  const allItems=[...hvs.map(h=>({_t:'hv',fecha:h.fecha||'',_h:h})),...loanItems,...masivoItems].sort((a,b)=>(b.fecha||'').localeCompare(a.fecha||''));
  if(!allItems.length){tlDiv.innerHTML='<div class="empty" style="padding:20px"><div class="empty-icon"><svg class="icon"><use href="#icon-portapapeles"/></svg></div><h3>Sin eventos registrados</h3></div>'}
  else{tlDiv.innerHTML='<div class="hv-tl">'+allItems.map(item=>{
    if(item._t==='hv'){const h=item._h;return`
    <div class="hv-item hv-${h.tipo}">
      <div class="hv-card">
        <div class="hv-card-top">
          <div>
            <h4>${hvIcons[h.tipo]||icon('info')} ${escapeHtml(h.titulo)}</h4>
            ${h.descripcion?`<p>${escapeHtml(h.descripcion)}</p>`:''}
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
            <span class="bs ${bsClass(h.tipo)} bs-xs">${bsLabel(h.tipo)}</span>
            <button class="btn btn-ghost btn-icon btn-sm" title="Editar" onclick="editHV(${h.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg></button>
            <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delHV(${h.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
          </div>
        </div>
        <div class="hv-meta">
          <span>${icon('calendario')} ${fmtDate(h.fecha)}</span>
          ${h.responsable?`<span>${icon('usuario')} ${escapeHtml(h.responsable)}</span>`:''}
        </div>
      </div>
    </div>`;}
    const l=item._l;const esMasivo=item._t==='masivo';return`
    <div class="hv-item">
      <div class="hv-card" style="border-left:3px solid var(--blue)">
        <div class="hv-card-top">
          <div>
            <h4>${icon('exportar')} Préstamo${esMasivo?' masivo':''}</h4>
            <div style="font-size:12px;color:var(--text2);margin-top:2px">${icon('usuario')} ${escapeHtml(l.usuario_nombre)||'—'}${l.departamento?` · ${escapeHtml(l.departamento)}`:''}</div>
            ${l.notas?`<p style="margin-top:4px;font-size:12px">${escapeHtml(l.notas)}</p>`:''}
          </div>
          <span class="bs ${bsClass(l.estado)} bs-xs" style="flex-shrink:0">${bsLabel(l.estado)}</span>
        </div>
        <div class="hv-meta">
          <span>${icon('calendario')} ${fmtDate(l.fecha_prestamo)}</span>
          ${l.fecha_devolucion_esperada?`<span>${icon('reloj')} Dev. esperada: ${fmtDate(l.fecha_devolucion_esperada)}</span>`:''}
        </div>
      </div>
    </div>`;
  }).join('')+'</div>'}
  // Responsables section
  const rrDiv=$('hvResponsables');
  if(!Array.isArray(resps)||!resps.length){
    rrDiv.innerHTML='<div style="font-size:12px;color:var(--text3);padding:4px 0">Sin historial de responsables</div>';
  }else{
    rrDiv.innerHTML=resps.map(item=>{
      const isActual=item.estado==='actual';
      return`<div style="padding:10px 12px;background:${isActual?'var(--surface2)':'var(--surface)'};border:1px solid ${isActual?'var(--blue)':'var(--border)'};border-radius:8px;border-left:3px solid ${isActual?'var(--blue)':'var(--text3)'};display:flex;gap:10px;align-items:flex-start">
        <div style="width:6px;height:6px;border-radius:50%;background:${isActual?'var(--green)':'var(--text3)'};margin-top:5px;flex-shrink:0"></div>
        <div style="flex:1;min-width:0">
          <div style="font-weight:600;color:var(--text);font-size:13px">${escapeHtml(item.responsable)}</div>
          <div style="font-size:11px;color:var(--text3);margin-top:2px">Desde: ${fmtDate(item.fecha)}</div>
          ${item.notas?`<div style="font-size:11px;background:var(--surface3);padding:4px 6px;border-radius:4px;color:var(--text2);margin-top:4px">${escapeHtml(item.notas)}</div>`:''}
        </div>
        ${isActual?`<div style="background:var(--green-soft);color:var(--green);padding:2px 8px;border-radius:4px;font-size:10px;font-weight:600;white-space:nowrap">ACTUAL</div>`:''}
      </div>`;
    }).join('');
  }
}
const _HV_PRINT_CSS=`*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;font-size:12px;line-height:1.4}.hvp-page{width:210mm;padding:15mm}.hvp-head{display:flex;align-items:center;gap:14px;border-bottom:2px solid #333;padding-bottom:10px;margin-bottom:14px}.hvp-head img{width:56px;height:56px;border-radius:50%;object-fit:cover;border:1px solid #ccc}.hvp-head h1{font-size:18px}.hvp-head p{font-size:12px;color:#555;margin-top:2px}.hvp-meta{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:16px}.hvp-meta div{border:1px solid #ddd;border-radius:4px;padding:6px 8px}.hvp-meta .l{font-size:9px;text-transform:uppercase;color:#888}.hvp-meta .v{font-size:12px;font-weight:600;margin-top:2px}.hvp-sec{margin-bottom:16px}.hvp-sec h2{font-size:13px;border-bottom:1px solid #bbb;padding-bottom:4px;margin-bottom:8px}.hvp-row{border:1px solid #ddd;border-radius:4px;padding:6px 10px;margin-bottom:6px;break-inside:avoid}.hvp-row .t{font-weight:600;font-size:12px}.hvp-row .d{font-size:11px;color:#333;margin-top:2px}.hvp-row .m{font-size:10px;color:#666;margin-top:3px;display:flex;gap:10px;flex-wrap:wrap}.hvp-empty{font-size:11px;color:#888;padding:4px 0}.hvp-adj{display:flex;flex-wrap:wrap;gap:6px}.hvp-adj span{font-size:10px;border:1px solid #ddd;border-radius:4px;padding:3px 6px}@page{size:letter;margin:12mm}`;

function _buildHVPrintHTML(e,timelineItems,mants,resps,adjuntos){
  const hvIcons={adquisicion:icon('agregar'),mantenimiento:icon('llave'),reparacion:icon('advertencia'),proceso:icon('reloj'),otro:icon('info')};
  const metaHtml=`<div class="hvp-meta">
    <div><div class="l">Estado</div><div class="v">${bsLabel(e.estado)}</div></div>
    <div><div class="l">Valor</div><div class="v">${fmt(e.valor)}</div></div>
    <div><div class="l">Adquisición</div><div class="v">${fmtDate(e.fecha_adquisicion)}</div></div>
    <div><div class="l">Ubicación</div><div class="v">${escapeHtml(e.ubicacion)||'—'}</div></div>
  </div>`;
  const respHtml=!resps.length?'<div class="hvp-empty">Sin historial de responsables</div>':resps.map(r=>`
    <div class="hvp-row"><div class="t">${escapeHtml(r.responsable)}${r.estado==='actual'?' · ACTUAL':''}</div><div class="d">Desde: ${fmtDate(r.fecha)}</div>${r.notas?`<div class="d">${escapeHtml(r.notas)}</div>`:''}</div>`).join('');
  const mantsHtml=!mants.length?'<div class="hvp-empty">Sin mantenimientos registrados</div>':mants.map(m=>`
    <div class="hvp-row"><div class="t">${m.tipo==='preventivo'?icon('escudo'):icon('llave')} ${bsLabel(m.tipo)} · ${bsLabel(m.estado)}</div><div class="d">${escapeHtml(m.descripcion)||''}</div>
    <div class="m"><span>${icon('calendario')} ${fmtDate(m.fecha)}</span>${m.tecnico?`<span>${icon('usuario')} ${escapeHtml(m.tecnico)}</span>`:''}${m.costo?`<span>${icon('dinero')} ${fmt(m.costo)}</span>`:''}${m.proxima_revision?`<span>${icon('repetir')} Próx: ${fmtDate(m.proxima_revision)}</span>`:''}</div></div>`).join('');
  const tlHtml=!timelineItems.length?'<div class="hvp-empty">Sin eventos registrados</div>':timelineItems.map(item=>{
    if(item._t==='hv'){const h=item._h;return`<div class="hvp-row"><div class="t">${hvIcons[h.tipo]||icon('info')} ${escapeHtml(h.titulo)} (${bsLabel(h.tipo)})</div>${h.descripcion?`<div class="d">${escapeHtml(h.descripcion)}</div>`:''}<div class="m"><span>${icon('calendario')} ${fmtDate(h.fecha)}</span>${h.responsable?`<span>${icon('usuario')} ${escapeHtml(h.responsable)}</span>`:''}</div></div>`;}
    const l=item._l;const esMasivo=item._t==='masivo';
    return`<div class="hvp-row"><div class="t">${icon('exportar')} Préstamo${esMasivo?' masivo':''} · ${bsLabel(l.estado)}</div><div class="d">${icon('usuario')} ${escapeHtml(l.usuario_nombre)||'—'}${l.departamento?` · ${escapeHtml(l.departamento)}`:''}</div>${l.notas?`<div class="d">${escapeHtml(l.notas)}</div>`:''}<div class="m"><span>${icon('calendario')} ${fmtDate(l.fecha_prestamo)}</span>${l.fecha_devolucion_esperada?`<span>${icon('reloj')} Dev. esperada: ${fmtDate(l.fecha_devolucion_esperada)}</span>`:''}</div></div>`;
  }).join('');
  const adjHtml=!adjuntos.length?'':`<div class="hvp-sec"><h2>${icon('adjunto')} Adjuntos</h2><div class="hvp-adj">${adjuntos.map(a=>`<span>${icon(ADJUNTO_ICONS[a.tipo]||'documento')} ${ADJUNTO_LABELS[a.tipo]||ADJUNTO_LABELS.otro}: ${escapeHtml(a.nombre_archivo||(a.url||'').split('/').pop())}</span>`).join('')}</div></div>`;
  return`<div class="hvp-page">
    <div class="hvp-head">
      ${e.foto_url?`<img src="${e.foto_url}" alt="">`:''}
      <div><h1>${escapeHtml(e.nombre)}</h1><p>${escapeHtml(e.tipo_nombre||e.tipo||'')} · ${escapeHtml([e.marca,e.modelo].filter(Boolean).join(' '))} · Serial: ${escapeHtml(e.serial)||'—'}</p></div>
    </div>
    ${metaHtml}
    ${adjHtml}
    <div class="hvp-sec"><h2>${icon('usuario')} Responsables</h2>${respHtml}</div>
    <div class="hvp-sec"><h2>${icon('llave')} Mantenimientos</h2>${mantsHtml}</div>
    <div class="hvp-sec"><h2>${icon('portapapeles')} Historial de eventos</h2>${tlHtml}</div>
  </div>`;
}

async function printHV(){
  if(!curHVId)return;
  const e=EQ.find(x=>x.id===curHVId);
  if(!e)return;
  toast('Generando HV…','info');
  const [hvs,mants,resps,adjuntos]=await Promise.all([
    api('/api/equipos/'+curHVId+'/hoja_vida'),
    api('/api/equipos/'+curHVId+'/mantenimientos'),
    api('/api/equipos/'+curHVId+'/historial-responsables'),
    api('/api/equipos/'+curHVId+'/adjuntos')
  ]);
  const loanItems=(LOANS||[]).filter(l=>l.equipo_id===curHVId).map(l=>({_t:'loan',fecha:l.fecha_prestamo||'',_l:l}));
  const masivoItems=(LOANS_MASIVOS||[]).filter(l=>Array.isArray(l._equipos)&&l._equipos.includes(curHVId)).map(l=>({_t:'masivo',fecha:l.fecha_prestamo||'',_l:l}));
  const allItems=[...(hvs||[]).map(h=>({_t:'hv',fecha:h.fecha||'',_h:h})),...loanItems,...masivoItems].sort((a,b)=>(b.fecha||'').localeCompare(a.fecha||''));
  const body=_buildHVPrintHTML(e,allItems,mants||[],resps||[],adjuntos||[]);
  _openPrintWindow(body,_HV_PRINT_CSS,`HV - ${e.nombre}`);
}

function openMantFromHV(){
  close('ovHV');
  openMantModal(curHVId);
  // Hook: on save, also refresh HV
  const origSave=window._mantSaveHook;
  window._mantSaveHook=async()=>{await refreshHV();open('ovHV')};
}
async function delMantFromHV(id){
  await apiDelete('/api/mantenimientos/'+id,{
    confirmar:'¿Eliminar este mantenimiento?',
    exito:'Mantenimiento eliminado',
    onOk:async()=>{await _refreshMants();DASH=computeDash();await refreshHV();renderDashboard();}
  });
}
function editMantFromHV(id){
  close('ovHV');
  editMant(id);
  window._mantSaveHook=async()=>{await refreshHV();open('ovHV')};
}
// Marca un mantenimiento como completado sin abrir el formulario completo
async function quickCompleteMant(id){
  const m=MANTS.find(x=>x.id===id);
  if(!m)return;
  const data={equipo_id:m.equipo_id,tipo:m.tipo,descripcion:m.descripcion,fecha:m.fecha,
    tecnico:m.tecnico||'',costo:m.costo||0,estado:'completado',proxima_revision:m.proxima_revision||null};
  const res=await api('/api/mantenimientos/'+id,'PUT',data);
  if(res.error){toast(res.error,'err');return}
  toast('Mantenimiento marcado como completado','ok');
  await _refreshMants();DASH=computeDash();renderDashboard();renderMant();
  if($('ovHV').classList.contains('open'))await refreshHV();
  if($('ovMantTimeline').classList.contains('open'))await openMantTimeline(_mantTlEquipoId);
}

/* ════════════════════════════════════════════════════
   LÍNEA DE TIEMPO DE MANTENIMIENTOS (por equipo)
════════════════════════════════════════════════════ */
let _mantTlEquipoId=null;
async function openMantTimeline(equipoId){
  _mantTlEquipoId=equipoId;
  const e=EQ.find(x=>x.id===equipoId);
  $('mantTlSub').textContent=e?`${e.nombre} · ${e.tipo_nombre||e.tipo||''}`:'Historial cronológico del equipo';
  $('mantTlContent').innerHTML='<div class="empty" style="padding:30px"><div class="empty-icon"><svg class="icon"><use href="#icon-reloj"/></svg></div><h3>Cargando…</h3></div>';
  open('ovMantTimeline');
  const r=await api('/api/equipos/'+equipoId+'/mantenimientos');
  renderMantTimeline(Array.isArray(r)?r:[]);
}
function renderMantTimeline(mants){
  const div=$('mantTlContent');
  if(!mants.length){
    div.innerHTML='<div class="empty" style="padding:30px"><div class="empty-icon"><svg class="icon"><use href="#icon-llave"/></svg></div><h3>Sin mantenimientos registrados</h3><p>Usa "+ Nuevo" para registrar el primero</p></div>';
    return;
  }
  const sorted=[...mants].sort((a,b)=>(b.fecha||'').localeCompare(a.fecha||''));
  div.innerHTML='<div class="hv-tl">'+sorted.map(m=>{
    const overdue=m.proxima_revision&&m.proxima_revision<TODAY&&m.estado!=='completado';
    const puedeCompletar=m.estado!=='completado'&&m.estado!=='cancelado';
    return`
    <div class="hv-item hv-mant-${m.tipo==='correctivo'?'correctivo':'preventivo'}">
      <div class="hv-card">
        <div class="hv-card-top">
          <div style="min-width:0">
            <h4>${m.tipo==='preventivo'?icon('escudo'):m.tipo==='correctivo'?icon('llave'):icon('buscar')} ${bsLabel(m.tipo)}</h4>
            ${m.descripcion?`<p>${escapeHtml(m.descripcion)}</p>`:''}
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
            <span class="bs ${bsClass(m.estado)} bs-xs">${bsLabel(m.estado)}</span>
            ${puedeCompletar?`<button class="btn btn-teal btn-icon btn-sm" title="Marcar como completado" onclick="quickCompleteMant(${m.id})">${icon('check')}</button>`:''}
            <button class="btn btn-ghost btn-icon btn-sm" title="Editar" onclick="editMantFromTimeline(${m.id})">${icon('editar')}</button>
            <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delMantFromTimeline(${m.id})">${icon('eliminar')}</button>
          </div>
        </div>
        <div class="hv-meta">
          <span>${icon('calendario')} ${fmtDate(m.fecha)}</span>
          ${m.tecnico?`<span>${icon('usuario')} ${m.tecnico}</span>`:''}
          ${m.costo?`<span>${icon('dinero')} ${fmt(m.costo)}</span>`:''}
          ${m.proxima_revision?`<span style="color:${overdue?'var(--red)':'var(--text3)'}">${icon('repetir')} Próx: ${fmtDate(m.proxima_revision)}${overdue?' '+icon('advertencia'):''}</span>`:''}
        </div>
      </div>
    </div>`;}).join('')+'</div>';
}
function openMantFromTimeline(){
  const eqId=_mantTlEquipoId;
  close('ovMantTimeline');
  openMantModal(eqId);
  window._mantSaveHook=async()=>{await openMantTimeline(eqId)};
}
function editMantFromTimeline(id){
  const eqId=_mantTlEquipoId;
  close('ovMantTimeline');
  editMant(id);
  window._mantSaveHook=async()=>{await openMantTimeline(eqId)};
}
async function delMantFromTimeline(id){
  const eqId=_mantTlEquipoId;
  await apiDelete('/api/mantenimientos/'+id,{
    confirmar:'¿Eliminar este mantenimiento?',
    exito:'Mantenimiento eliminado',
    onOk:async()=>{await _refreshMants();DASH=computeDash();renderDashboard();renderMant();await openMantTimeline(eqId);}
  });
}
function openMantTimelineFromHV(){
  const eqId=curHVId;
  close('ovHV');
  openMantTimeline(eqId);
}
async function delHV(id){
  await apiDelete('/api/hoja_vida/'+id,{
    confirmar:'¿Eliminar este evento?',
    exito:'Evento eliminado',
    onOk:refreshHV
  });
}
let _editHVId=null;
function open_ovAddHV(){
  _editHVId=null;
  $('ovAddHVTitle').textContent='Agregar evento';
  $('ovAddHVSub').textContent='Registro en hoja de vida';
  $('ovAddHVBtn').textContent='Registrar evento';
  $('hvTipo').value='mantenimiento';
  $('hvFechaEv').value=TODAY;
  ['hvTit','hvDescEv','hvResp'].forEach(id=>$(id).value='');
  open('ovAddHV');
}
function editHV(id){
  const h=_hvEventsCache.find(x=>x.id===id);
  if(!h){toast('Evento no encontrado','err');return;}
  _editHVId=id;
  $('ovAddHVTitle').textContent='Editar evento';
  $('ovAddHVSub').textContent='Modificar registro en hoja de vida';
  $('ovAddHVBtn').textContent='Guardar cambios';
  $('hvTipo').value=h.tipo||'otro';
  $('hvTit').value=h.titulo||'';
  $('hvDescEv').value=h.descripcion||'';
  $('hvFechaEv').value=h.fecha||TODAY;
  $('hvResp').value=h.responsable||'';
  open('ovAddHV');
}
async function saveHVEvent(){
  const data={tipo:$('hvTipo').value,titulo:$('hvTit').value.trim(),descripcion:$('hvDescEv').value,fecha:$('hvFechaEv').value,responsable:$('hvResp').value};
  if(!data.titulo||!data.fecha){toast('Título y fecha requeridos','err');return}
  if(_editHVId){
    await api('/api/hoja_vida/'+_editHVId,'PATCH',data);
    close('ovAddHV');await refreshHV();toast('Evento actualizado','ok');
  }else{
    await api('/api/equipos/'+curHVId+'/hoja_vida','POST',data);
    close('ovAddHV');await refreshHV();toast('Evento registrado','ok');
  }
}

/* ════════════════════════════════════════════════════
   USUARIOS
════════════════════════════════════════════════════ */
function updateDptosSelect(){
  const dptos=[...new Set(USR.map(u=>u.departamento).filter(d=>d))].sort();
  const sel=$('ftUsrDpto');
  const current=sel.value;
  sel.innerHTML='<option value="">Todos los departamentos</option>';
  dptos.forEach(d=>{
    const opt=document.createElement('option');
    opt.value=d;
    opt.textContent=d;
    sel.appendChild(opt);
  });
  sel.value=current;
}
function clearUsrFilters(){
  $('srchUsr').value='';
  $('ftUsrDpto').value='';
  $('ftUsrEst').value='';
  currentPage['usu']=1;
  renderUsr();
}
function renderUsr(){
  const q=($('srchUsr')?.value||'');
  const dpto=$('ftUsrDpto')?.value||'';
  const est=$('ftUsrEst')?.value||'';
  
  // Búsqueda multi-campo en: nombre, email, departamento, telefono
  let rows=searchMultiField(USR,q,SEARCH_FIELDS.usu);
  
  // Aplicar filtros específicos
  rows=rows.filter(u=>(!dpto||u.departamento===dpto)&&(!est||u.estado===est));
  
  // Aplicar filtros avanzados anidables
  rows=applyAdvancedFilters('usu',rows);
  
  $('usrCount').textContent=`${rows.length} de ${USR.length} usuario(s)`;
  
  // Paginación
  const {data:pageData,totalPages,currentPage:cp}=paginateArray(rows,'usu');
  
  const tb=$('usrTbody');
  if(!rows.length){
    tb.innerHTML=`<tr><td colspan="8"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-usuarios"/></svg></div><h3>Sin resultados</h3></div></td></tr>`;
    const wrapper=tb.parentElement.parentElement;
    const oldPagination=wrapper.querySelector('[data-pagination="usu"]');
    if(oldPagination) oldPagination.remove();
    return;
  }
  tb.innerHTML=pageData.map((u,i)=>{
    const rol=ROLES.find(r=>r.id===u.rol_id);
    return `<tr>
      <td data-label="Nombre"><div class="av-cell">
        <div class="av" style="background:${AV_COLORS[i%AV_COLORS.length]}">${escapeHtml((u.nombre||'?').charAt(0))}</div>
        <div class="name">${escapeHtml(u.nombre)}</div>
      </div></td>
      <td data-label="Email" style="color:var(--text3)">${escapeHtml(u.email)}</td>
      <td data-label="Notif.Email" style="color:var(--text3);font-size:13px">${escapeHtml(u.notification_email)||'—'}</td>
      <td data-label="Cargo"><span style="font-size:11px;background:var(--blue-soft);color:var(--blue);padding:4px 8px;border-radius:6px;display:inline-block">${escapeHtml(rol?.nombre)||'—'}</span></td>
      <td data-label="Departamento">${escapeHtml(u.departamento)||'—'}</td>
      <td data-label="Teléfono" class="mono">${escapeHtml(u.telefono)||'—'}</td>
      <td data-label="Estado"><span class="bs ${bsClass(u.estado)}">${bsLabel(u.estado)}</span></td>
      <td data-label="Acciones"><div class="act-cell">
        <button class="btn btn-ghost btn-icon btn-sm" title="Historial de equipos" onclick="showHistorialEquiposUsuario(${u.id})"><svg class="icon icon-reloj"><use href="#icon-reloj"/></svg></button>
        <button class="btn btn-ghost btn-icon btn-sm" title="Editar" onclick="editUsr(${u.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg></button>
        <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delUsr(${u.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
      </div></td>
    </tr>`;
  }).join('');
  
  // Agregar/actualizar controles de paginación si hay múltiples páginas
  if(totalPages>1){
    const wrapper=tb.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="usu"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','usu');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(cp,totalPages,'usu');
  }else{
    const wrapper=tb.parentElement.parentElement;
    const paginationContainer=wrapper.querySelector('[data-pagination="usu"]');
    if(paginationContainer) paginationContainer.remove();
  }
}
// Un responsable sin password queda con area_acceso='sin_acceso' (ver AREA_SIN_ACCESO
// en app.py): nunca entra al aplicativo. El checkbox "Dar acceso" controla si se
// piden/muestran contraseña y área de acceso.
function toggleAccesoFields(){
  const tiene = $('uTieneAcceso')?.checked;
  const passRow = $('uPassRow');
  const areaRow = $('uAreaAccesoRow');
  if(passRow) passRow.style.display = tiene ? '' : 'none';
  if(areaRow) areaRow.style.display = tiene ? '' : 'none';
}

function openUsrModal(){
  editUsrId=null;
  $('usrModalTitle').textContent='Nuevo responsable';

  // Limpiar TODOS los campos explícitamente
  const uNom = $('uNom');
  const uEmail = $('uEmail');
  const uPass = $('uPass');
  const uDpto = $('uDpto');
  const uTel = $('uTel');

  if(uNom) uNom.value='';
  if(uEmail) uEmail.value='';
  if(uPass) uPass.value='';
  if(uDpto) uDpto.value='';
  if(uTel) uTel.value='';
  const uNotifEmail=$('uNotifEmail');
  if(uNotifEmail) uNotifEmail.value='';

  $('uPassLabel').textContent='Contraseña * (min. 6 caracteres)';
  $('uEst').value='activo';
  $('uRol').value='';
  // Por defecto un responsable nuevo NO tiene acceso al sistema (es el caso más común).
  $('uTieneAcceso').checked=false;
  _fillAreaAccesoSelect('admin');
  toggleAccesoFields();

  // Llenar select de roles
  const rolSel=$('uRol');
  rolSel.innerHTML='<option value="">Seleccionar cargo…</option>';
  ROLES.forEach(r=>{
    const opt=document.createElement('option');
    opt.value=r.id;
    opt.textContent=r.nombre;
    rolSel.appendChild(opt);
  });

  open('ovUsr');
}

function editUsr(id){
  const u=USR.find(x=>x.id===id);
  if(!u)return;
  editUsrId=id;
  $('usrModalTitle').textContent='Editar responsable';
  $('uNom').value=u.nombre;
  $('uEmail').value=u.email;
  $('uPass').value='';  // Empty password field - only update if provided
  $('uPassLabel').textContent='Contraseña (dejar vacío para no cambiar)';
  $('uDpto').value=u.departamento||'';
  $('uTel').value=u.telefono||'';
  $('uNotifEmail').value=u.notification_email||'';
  $('uEst').value=u.estado;
  const teniaAcceso = !!(u.area_acceso && u.area_acceso!=='sin_acceso');
  $('uTieneAcceso').checked=teniaAcceso;
  _fillAreaAccesoSelect(u.area_acceso||'admin');
  toggleAccesoFields();

  // Llenar y seleccionar cargo
  const rolSel=$('uRol');
  rolSel.innerHTML='<option value="">Seleccionar cargo…</option>';
  ROLES.forEach(r=>{
    const opt=document.createElement('option');
    opt.value=r.id;
    opt.textContent=r.nombre;
    if(u.rol_id===r.id)opt.selected=true;
    rolSel.appendChild(opt);
  });

  // Actualizar departamento según rol seleccionado
  updateDptoFromRol();

  open('ovUsr');
}
function updateDptoFromRol(){
  const rolId=parseInt($('uRol').value);
  if(!rolId){$('uDpto').value='';return;}
  const rol=ROLES.find(r=>r.id===rolId);
  $('uDpto').value=rol?.departamento||'';
}

async function saveUsr(){
  if(isSubmitting) return;
  
  const emailInput = document.getElementById('uEmail');
  
  const nombre = document.getElementById('uNom')?.value.trim() || '';
  const email = document.getElementById('uEmail')?.value.trim() || '';
  const password = document.getElementById('uPass')?.value.trim() || '';
  const tieneAcceso = $('uTieneAcceso')?.checked || false;
  const rolId = parseInt(document.getElementById('uRol')?.value || '0');
  const selectedRol = ROLES.find(r=>r.id===rolId);
  const departamento = selectedRol?.departamento || '';
  const usrActual = editUsrId ? USR.find(x=>x.id===editUsrId) : null;
  const teniaAcceso = !!(usrActual && usrActual.area_acceso && usrActual.area_acceso!=='sin_acceso');

  // Validaciones
  if(!nombre) { toast('Falta: Nombre completo','err'); return; }
  if(!email) { toast('Falta: Email','err'); return; }
  if(tieneAcceso && !editUsrId && !password) { toast('Falta: Contraseña (mín 6 caracteres)','err'); return; }
  if(tieneAcceso && password && password.length<6) { toast('La contraseña debe tener al menos 6 caracteres','err'); return; }
  if(!rolId) { toast('Falta: Cargo','err'); return; }
  if(!departamento) { toast('El cargo no tiene departamento','err'); return; }

  const data = {
    nombre, email,
    departamento,
    telefono: document.getElementById('uTel')?.value.trim() || '',
    notification_email: document.getElementById('uNotifEmail')?.value.trim() || '',
    estado: document.getElementById('uEst')?.value || 'activo',
    rol_id: rolId
  };
  if(tieneAcceso){
    // Al crear siempre viene con valor (validado arriba); al editar, vacío = no cambiarla.
    if(password) data.password = password;
    // Solo un admin puede asignar el área de acceso — el backend rechaza el campo
    // si lo envía cualquier otra sesión, así que ni se incluye en ese caso.
    if(!CURRENT_USER||CURRENT_USER.area_acceso==='admin'){
      data.area_acceso=document.getElementById('uAreaAcceso')?.value||'admin';
    }
  } else if(editUsrId && teniaAcceso){
    // Se le está quitando el acceso que ya tenía: vuelve a ser responsable simple.
    data.quitar_acceso = true;
  }

  isSubmitting = true;
  const btn = document.getElementById('saveUsrBtn');
  btn.disabled = true;
  btn.textContent = editUsrId ? 'Actualizando...' : 'Guardando...';
  
  try {
    const res = editUsrId ? 
      await api('/api/usuarios/'+editUsrId, 'PUT', data) :
      await api('/api/usuarios', 'POST', data);
    
    if(res.error) {
      toast(res.error, 'err');
    } else {
      close('ovUsr');
      await _refreshUsr();DASH=computeDash();
      renderUsr();
      renderDashboard();
      toast(editUsrId ? 'Usuario actualizado' : 'Usuario creado', 'ok');
      editUsrId = null;
    }
  } catch(e) {
    toast('Error: ' + e.message, 'err');
  } finally {
    isSubmitting = false;
    btn.disabled = false;
    btn.textContent = 'Guardar';
  }
}

async function delUsr(id){
  const u=USR.find(x=>x.id===id);
  if(!confirm('¿Eliminar este responsable?'))return;

  const res=await api('/api/usuarios/'+id,'DELETE');
  if(res.error){
    // Tiene historial: Postgres rechaza el borrado. Se ofrece desactivar.
    if(res.sugerencia==='desactivar'&&u&&u.estado==='activo'&&confirm(res.error+'\n\n¿Desactivarlo ahora?')){
      await desactivarUsr(id);
      return;
    }
    toast(res.error,'err');
    return;
  }
  await _refreshUsr();DASH=computeDash();renderUsr();renderDashboard();
  toast('Responsable eliminado','ok');
}

async function desactivarUsr(id){
  const res=await api('/api/usuarios/'+id,'PUT',{estado:'inactivo'});
  if(res.error){toast(res.error,'err');return;}
  await _refreshUsr();DASH=computeDash();renderUsr();renderDashboard();
  toast('Responsable desactivado — su historial se conserva','ok');
}

/* ════════════════════════════════════════════════════
   DOCUMENTOS
════════════════════════════════════════════════════ */
function renderDocumentos(){
  const sel=$('docUsrSelect');
  const current=sel.value;
  sel.innerHTML='<option value="">Seleccionar usuario…</option>'+
    [...USR].sort((a,b)=>a.nombre.localeCompare(b.nombre)).map(u=>`<option value="${u.id}">${escapeHtml(u.nombre)}</option>`).join('');
  sel.value=current;
}

async function onDocUsrChange(){
  const id=parseInt($('docUsrSelect').value||'0');
  curDocUsrId=id||null;
  $('docCamposContainer').innerHTML='';
  $('docTipoSelect').innerHTML='<option value="">Seleccionar tipo…</option>';
  $('docTipoSelect').disabled=!id;
  $('genDocBtn').disabled=!id;

  if(!id){
    $('docHistorial').innerHTML='<div style="font-size:12px;color:var(--text3);padding:6px 0">Selecciona un usuario para ver su historial</div>';
    $('ftDocTipo').innerHTML='<option value="">Todos los tipos</option>';
    docHistorialRaw=[];
    return;
  }

  curDocUsrFull=await api('/api/usuarios/'+id);
  const u=USR.find(x=>x.id===id);
  if(!TIPOS_DOCUMENTO.length) TIPOS_DOCUMENTO=await api('/api/tipos_documento');
  const tipos=(Array.isArray(TIPOS_DOCUMENTO)?TIPOS_DOCUMENTO:[]).filter(t=>
    !t.aplica_a || !t.aplica_a.length || !u?.tipo_vinculacion || t.aplica_a.includes(u.tipo_vinculacion)
  );
  tipos.forEach(t=>{
    const opt=document.createElement('option');
    opt.value=t.id;
    opt.textContent=t.nombre;
    $('docTipoSelect').appendChild(opt);
  });

  const ftDocTipo=$('ftDocTipo');
  ftDocTipo.innerHTML='<option value="">Todos los tipos</option>'+
    tipos.map(t=>`<option value="${t.id}">${escapeHtml(t.nombre)}</option>`).join('');

  await refreshDocumentosHistorial();
}

function renderCamposDocumento(){
  const cont=$('docCamposContainer');
  cont.innerHTML='';
  const tipoId=parseInt($('docTipoSelect').value||'0');
  const tipo=TIPOS_DOCUMENTO.find(t=>t.id===tipoId);
  if(!tipo)return;
  const u=curDocUsrFull;
  (tipo.campos_requeridos||[]).forEach(c=>{
    const fg=document.createElement('div');
    fg.className='fg';
    const inputType=c.tipo==='textarea'?'textarea':(c.tipo||'text');
    const inputHtml=inputType==='textarea'
      ? `<textarea id="docCampo_${c.key}" placeholder="${escapeHtml(c.label||c.key)}"></textarea>`
      : `<input id="docCampo_${c.key}" type="${inputType}" placeholder="${escapeHtml(c.label||c.key)}">`;
    fg.innerHTML=`<label>${escapeHtml(c.label||c.key)}</label>${inputHtml}`;
    cont.appendChild(fg);
    const valorActual=u?.[c.key];
    if(valorActual!=null && valorActual!=='') $('docCampo_'+c.key).value=valorActual;
  });
}

async function generarDocumento(){
  if(isSubmitting)return;
  const tipoId=parseInt($('docTipoSelect').value||'0');
  if(!tipoId){toast('Selecciona un tipo de documento','err');return;}
  const tipo=TIPOS_DOCUMENTO.find(t=>t.id===tipoId);

  const datos_adicionales={};
  (tipo?.campos_requeridos||[]).forEach(c=>{
    const el=$('docCampo_'+c.key);
    if(el) datos_adicionales[c.key]=el.value.trim();
  });

  isSubmitting=true;
  const btn=$('genDocBtn');
  btn.disabled=true;
  btn.textContent='Generando...';
  try{
    const res=await api(`/api/usuarios/${curDocUsrId}/documentos/generar`,'POST',{tipo_documento_id:tipoId,datos_adicionales});
    if(res.error){
      toast(res.error,'err');
    }else{
      toast('Documento generado','ok');
      if(res.advertencia) toast(res.advertencia,'warn');
      if(res.archivo_url) window.open(res.archivo_url,'_blank');
      await refreshDocumentosHistorial();
      curDocUsrFull=await api('/api/usuarios/'+curDocUsrId);
    }
  }catch(e){
    toast('Error: '+e.message,'err');
  }finally{
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Generar documento';
  }
}

async function refreshDocumentosHistorial(){
  docHistorialRaw=await api('/api/usuarios/'+curDocUsrId+'/documentos');
  renderDocHistorial();
}

function clearDocFilters(){
  $('ftDocTipo').value='';
  renderDocHistorial();
}

function renderDocHistorial(){
  const cont=$('docHistorial');
  const tipoId=$('ftDocTipo')?.value||'';

  if(!tipoId){
    cont.innerHTML='<div style="font-size:12px;color:var(--text3);padding:6px 0">Selecciona un tipo de documento para ver el historial</div>';
    return;
  }

  const list=(Array.isArray(docHistorialRaw)?docHistorialRaw:[])
    .filter(d=>d.tipo_documento_id==tipoId);

  if(!list.length){
    cont.innerHTML='<div style="font-size:12px;color:var(--text3);padding:6px 0">Sin documentos generados</div>';
    return;
  }
  cont.innerHTML=list.map(d=>{
    const tipo=TIPOS_DOCUMENTO.find(t=>t.id===d.tipo_documento_id);
    return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)">
      <div>
        <div style="font-size:13px;font-weight:600">${escapeHtml(tipo?.nombre)||'Documento'}</div>
        <div style="font-size:11px;color:var(--text3)">${fmtDate(d.generado_en)}${d.generado_por?' · '+escapeHtml(d.generado_por):''}</div>
      </div>
      <a href="${d.archivo_url}" target="_blank" class="btn btn-ghost btn-sm">Ver documento</a>
    </div>`;
  }).join('');
}

/* ════════════════════════════════════════════════════
   LICENCIAS
════════════════════════════════════════════════════ */
function updateLicenseProveedoresSelect(){
  const sel=$('ftLicenseProveedor');
  if(!sel) return;
  const current=sel.value;
  const proveedores=[...new Set(LICENCIAS.map(l=>l.proveedor).filter(Boolean))].sort();
  sel.innerHTML='<option value="">Todos los proveedores</option>';
  proveedores.forEach(p=>{
    const opt=document.createElement('option');
    opt.value=p;
    opt.textContent=p;
    sel.appendChild(opt);
  });
  sel.value=current;
}

function clearLicenseFilters(){
  $('srchLicense').value='';
  $('ftLicenseTipo').value='';
  $('ftLicenseProveedor').value='';
  $('ftLicenseEst').value='';
  currentPage['license']=1;
  renderLicenses();
}

function renderLicenses(){
  const q=($('srchLicense')?.value||'');
  const tipo=$('ftLicenseTipo')?.value||'';
  const proveedor=$('ftLicenseProveedor')?.value||'';
  const est=$('ftLicenseEst')?.value||'';

  let rows=searchMultiField(LICENCIAS,q,SEARCH_FIELDS.license);

  rows=rows.filter(l=>(!tipo||l.tipo===tipo)&&(!proveedor||l.proveedor===proveedor)&&(!est||l.estado===est));
  
  // Aplicar filtros avanzados anidables
  rows=applyAdvancedFilters('license',rows);
  
  $('licenseCount').textContent=`${rows.length} de ${LICENCIAS.length} licencia(s)`;
  
  // Paginación
  const {data:pageData,totalPages,currentPage:cp}=paginateArray(rows,'license');
  
  const tb=$('licenseTbody');
  if(!rows.length){
    tb.innerHTML=`<tr><td colspan="8"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-licencia"/></svg></div><h3>Sin licencias</h3></div></td></tr>`;
    // Limpiar pagination
    const wrapper=tb.parentElement.parentElement;
    const oldPagination=wrapper.querySelector('[data-pagination="license"]');
    if(oldPagination) oldPagination.remove();
    return;
  }
  
  tb.innerHTML=pageData.map(l=>{
    const hoy=TODAY;
    const vencida=l.fecha_caducidad<hoy&&l.estado!=='inactiva';
    const porvencer=l.fecha_caducidad>=hoy&&l.fecha_caducidad<=new Date(new Date().setDate(new Date().getDate()+30)).toISOString().split('T')[0]&&l.estado!=='inactiva';
    return`<tr style="${vencida?'background:rgba(248,113,113,.04)':porvencer?'background:rgba(251,191,36,.04)':''}">
      <td data-label="Nombre"><strong>${escapeHtml(l.nombre)}</strong></td>
      <td data-label="Tipo"><span style="font-size:12px;background:var(--blue-soft);color:var(--blue);padding:4px 8px;border-radius:4px;display:inline-block">${escapeHtml(l.tipo)}</span></td>
      <td data-label="Inicio" class="mono">${fmtDate(l.fecha_inicio)}</td>
      <td data-label="Caducidad" class="mono" style="color:${vencida?'var(--red)':porvencer?'var(--amber)':'var(--text3)'}">
        ${fmtDate(l.fecha_caducidad)}
        ${vencida?'<div style="font-size:10px;color:var(--red);font-weight:700">VENCIDA</div>':''}
        ${porvencer?'<div style="font-size:10px;color:var(--amber);font-weight:700">Por vencer</div>':''}
      </td>
      <td data-label="Proveedor">${escapeHtml(l.proveedor)||'—'}</td>
      <td data-label="Costo" class="mono">${l.costo?fmt(l.costo):'—'}</td>
      <td data-label="Estado"><span class="bs ${bsClass(l.estado)}">${bsLabel(l.estado)}</span></td>
      <td data-label="Acciones"><div class="act-cell">
        <button class="btn btn-warning btn-sm" onclick="openLicenseModal(${l.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg> Editar</button>
        <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delLicense(${l.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
      </div></td>
    </tr>`;}).join('');
  
  // Agregar/actualizar controles de paginación si hay múltiples páginas
  if(totalPages>1){
    const wrapper=tb.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="license"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','license');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(cp,totalPages,'license');
  }else{
    // Remover pagination si no es necesaria
    const wrapper=tb.parentElement.parentElement;
    const paginationContainer=wrapper.querySelector('[data-pagination="license"]');
    if(paginationContainer) paginationContainer.remove();
  }
}

function openLicenseModal(license_id=null){
  editLicenseId=null;
  if(license_id){
    const lic=LICENCIAS.find(l=>l.id===license_id);
    if(!lic)return;
    editLicenseId=license_id;
    $('licenseModalTitle').textContent='Editar licencia';
    $('licenseModalSub').textContent=lic.nombre;
    $('lName').value=lic.nombre;
    $('lTipo').value=lic.tipo;
    $('lStart').value=lic.fecha_inicio;
    $('lExpiry').value=lic.fecha_caducidad;
    $('lProvider').value=lic.proveedor||'';
    $('lCost').value=lic.costo||'';
    $('lDesc').value=lic.descripcion||'';
    $('lNotes').value=lic.notas||'';
  }else{
    $('licenseModalTitle').textContent='Nueva licencia';
    $('licenseModalSub').textContent='Registrar nueva licencia';
    $('lName').value='';
    $('lTipo').value='Sist. Operativo';
    $('lStart').value=TODAY;
    $('lExpiry').value='';
    $('lProvider').value='';
    $('lCost').value='';
    $('lDesc').value='';
    $('lNotes').value='';
  }
  open('ovLicense');
}

async function saveLicense(){
  if(isSubmitting){
    toast('Por favor espera a que termine el proceso','info');
    return;
  }
  
  const nombre=$('lName').value.trim();
  const tipo=$('lTipo').value;
  const fecha_inicio=$('lStart').value;
  const fecha_caducidad=$('lExpiry').value;
  
  if(!nombre||!tipo||!fecha_inicio||!fecha_caducidad){
    toast('Nombre, tipo y fechas son requeridos','err');
    return;
  }
  
  const data={
    nombre:nombre,
    tipo:tipo,
    fecha_inicio:fecha_inicio,
    fecha_caducidad:fecha_caducidad,
    proveedor:$('lProvider').value||'',
    costo:parseFloat($('lCost').value)||0,
    descripcion:$('lDesc').value||'',
    notas:$('lNotes').value||''
  };
  
  isSubmitting=true;
  const btn=$('saveLicenseBtn');
  btn.disabled=true;
  const btnText=editLicenseId?'Actualizando...':'Registrando...';
  btn.textContent=btnText;
  
  try{
    const res=editLicenseId?await api('/api/licencias/'+editLicenseId,'PUT',data):await api('/api/licencias','POST',data);
    if(res.error){toast(res.error,'err');throw new Error(res.error)}
    close('ovLicense');await _refreshLics();renderLicenses();renderDashboard();
    toast(editLicenseId?'Licencia actualizada':'Licencia registrada','ok');editLicenseId=null;
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar licencia';
  }catch(e){
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar licencia';
  }
}

async function delLicense(id){
  await apiDelete('/api/licencias/'+id,{
    confirmar:'¿Eliminar esta licencia?',
    exito:'Licencia eliminada',
    onOk:async()=>{await _refreshLics();renderLicenses();renderDashboard();}
  });
}

/* ════════════════════════════════════════════════════
   APLICATIVOS
════════════════════════════════════════════════════ */
let currentAppId=null;
let editAplicativoId=null;

function clearAplicativoFilters(){
  $('srchAplicativo').value='';
  $('ftAplicativoPeriodicidad').value='';
  $('ftAplicativoEst').value='';
  currentPage['aplicativo']=1;
  renderAplicativos();
}

function renderAplicativos(){
  const q=($('srchAplicativo')?.value||'');
  const periodicidad=$('ftAplicativoPeriodicidad')?.value||'';
  const est=$('ftAplicativoEst')?.value||'';
  
  let rows=searchMultiField(APLICATIVOS,q,SEARCH_FIELDS.aplicativo);
  
  rows=rows.filter(a=>{
    if(periodicidad&&a.periodicidad!==periodicidad)return false;
    if(est){
      const hoy=TODAY;
      const vencido=a.fecha_caducidad<hoy&&a.estado!=='inactivo';
      const porvencer=a.fecha_caducidad>=hoy&&a.fecha_caducidad<=new Date(new Date().setDate(new Date().getDate()+30)).toISOString().split('T')[0]&&a.estado!=='inactivo';
      if(est==='vencido'&&!vencido)return false;
      if(est==='por_vencer'&&!porvencer)return false;
      if(est!=='vencido'&&est!=='por_vencer'&&a.estado!==est)return false;
    }
    return true;
  });
  
  // Aplicar filtros avanzados anidables
  rows=applyAdvancedFilters('aplicativo',rows);
  
  $('aplicativoCount').textContent=`${rows.length} de ${APLICATIVOS.length} aplicativo(s)`;
  
  const {data:pageData,totalPages,currentPage:cp}=paginateArray(rows,'aplicativo');
  
  const tb=$('aplicativoTbody');
  if(!rows.length){
    tb.innerHTML=`<tr><td colspan="8"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-apps"/></svg></div><h3>Sin aplicativos</h3></div></td></tr>`;
    const wrapper=tb.parentElement.parentElement;
    const oldPagination=wrapper.querySelector('[data-pagination="aplicativo"]');
    if(oldPagination) oldPagination.remove();
    return;
  }
  
  tb.innerHTML=pageData.map(a=>{
    const hoy=TODAY;
    const vencido=a.fecha_caducidad<hoy&&a.estado!=='inactivo';
    const porvencer=a.fecha_caducidad>=hoy&&a.fecha_caducidad<=new Date(new Date().setDate(new Date().getDate()+30)).toISOString().split('T')[0]&&a.estado!=='inactivo';
    return`<tr style="${vencido?'background:rgba(248,113,113,.04)':porvencer?'background:rgba(251,191,36,.04)':''}">
      <td data-label="Nombre"><strong>${escapeHtml(a.nombre)}</strong></td>
      <td data-label="Próximo Pago" class="mono">${fmtDate(a.fecha_pago)}</td>
      <td data-label="Caducidad" class="mono" style="color:${vencido?'var(--red)':porvencer?'var(--amber)':'var(--text3)'}">
        ${fmtDate(a.fecha_caducidad)}
        ${vencido?'<div style="font-size:10px;color:var(--red);font-weight:700">VENCIDO</div>':''}
        ${porvencer?'<div style="font-size:10px;color:var(--amber);font-weight:700">Por vencer</div>':''}
      </td>
      <td data-label="Periodicidad"><span style="font-size:12px;background:var(--teal-soft);color:var(--teal);padding:4px 8px;border-radius:4px;display:inline-block">${escapeHtml(a.periodicidad)}</span></td>
      <td data-label="Tarjeta"><span style="font-size:12px;background:var(--violet-soft);color:var(--violet);padding:4px 8px;border-radius:4px;display:inline-block;font-family:var(--mono)">${a.tarjeta?'***'+escapeHtml((a.tarjeta+'').slice(-4)):'—'}</span></td>
      <td data-label="Monto" class="mono">${a.monto?fmt(a.monto):'—'}</td>
      <td data-label="Estado"><span class="bs ${bsClass(a.estado)}">${bsLabel(a.estado)}</span></td>
      <td data-label="Acciones"><div class="act-cell">
        <button class="btn btn-warning btn-sm" onclick="openAplicativoModal(${a.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg> Editar</button>
        <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delAplicativo(${a.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
      </div></td>
    </tr>`;}).join('');
  
  if(totalPages>1){
    const wrapper=tb.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="aplicativo"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','aplicativo');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(cp,totalPages,'aplicativo');
  }else{
    const wrapper=tb.parentElement.parentElement;
    const paginationContainer=wrapper.querySelector('[data-pagination="aplicativo"]');
    if(paginationContainer) paginationContainer.remove();
  }
}

async function openAplicativoModal(app_id=null){
  editAplicativoId=null;
  currentAppId=app_id;

  if(app_id){
    const app=APLICATIVOS.find(a=>a.id===app_id);
    if(!app)return;
    editAplicativoId=app_id;
    $('aplicativoModalTitle').textContent='Editar Aplicativo';
    $('aplicativoModalSub').textContent=app.nombre;
    $('aName').value=app.nombre;
    $('aFechaPago').value=app.fecha_pago;
    $('aFechaCaducidad').value=app.fecha_caducidad||'';
    $('aPeriodicidad').value=app.periodicidad;
    $('aTarjeta').value=app.tarjeta;
    $('aMonto').value=app.monto||'';
  }else{
    $('aplicativoModalTitle').textContent='Nuevo Aplicativo';
    $('aplicativoModalSub').textContent='Registrar nuevo aplicativo';
    $('aName').value='';
    $('aFechaPago').value=TODAY;
    $('aFechaCaducidad').value='';
    $('aPeriodicidad').value='Mensual';
    $('aTarjeta').value='4184';
    $('aMonto').value='';
  }
  open('ovAplicativo');
}

async function saveAplicativo(){
  if(isSubmitting){
    toast('Por favor espera a que termine el proceso','info');
    return;
  }
  
  const nombre=$('aName').value.trim();
  const fecha_pago=$('aFechaPago').value;
  const fecha_caducidad=$('aFechaCaducidad').value;
  const periodicidad=$('aPeriodicidad').value;
  const tarjeta=$('aTarjeta').value;
  const monto=$('aMonto').value;

  if(!nombre||!fecha_pago||!periodicidad||!tarjeta){
    toast('Nombre, fecha de pago, periodicidad y tarjeta son requeridos','err');
    return;
  }

  const data={
    nombre:nombre,
    fecha_pago:fecha_pago,
    fecha_caducidad:fecha_caducidad||null,
    periodicidad:periodicidad,
    tarjeta:tarjeta,
    monto:monto?parseFloat(monto):null
  };
  
  isSubmitting=true;
  const btn=$('saveAplicativoBtn');
  btn.disabled=true;
  const btnText=editAplicativoId?'Actualizando...':'Registrando...';
  btn.textContent=btnText;
  
  try{
    const res=editAplicativoId?await api('/api/aplicativos/'+editAplicativoId,'PUT',data):await api('/api/aplicativos','POST',data);
    if(res.error){toast(res.error,'err');throw new Error(res.error)}
    close('ovAplicativo');await _refreshApps();renderAplicativos();renderDashboard();
    toast(editAplicativoId?'Aplicativo actualizado':'Aplicativo registrado','ok');editAplicativoId=null;
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar Aplicativo';
  }catch(e){
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar Aplicativo';
  }
}

async function delAplicativo(id){
  await apiDelete('/api/aplicativos/'+id,{
    confirmar:'¿Eliminar este aplicativo?',
    exito:'Aplicativo eliminado',
    onOk:async()=>{await _refreshApps();renderAplicativos();renderDashboard();}
  });
}

/* ════════════════════════════════════════════════════
   CELULARES
════════════════════════════════════════════════════ */
let editCelularId=null;

function updateCelularMarcasSelect(){
  const sel=$('ftCelularMarca');
  if(!sel) return;
  const current=sel.value;
  const marcas=[...new Set(CELULARES.map(c=>c.marca).filter(Boolean))].sort();
  sel.innerHTML='<option value="">Todas las marcas</option>';
  marcas.forEach(m=>{
    const opt=document.createElement('option');
    opt.value=m;
    opt.textContent=m;
    sel.appendChild(opt);
  });
  sel.value=current;
}

function clearCelularFilters(){
  $('srchCelular').value='';
  $('ftCelularMarca').value='';
  $('ftCelularEst').value='';
  currentPage['celular']=1;
  renderCelulares();
}

function renderCelulares(){
  const q=($('srchCelular')?.value||'');
  const marca=$('ftCelularMarca')?.value||'';
  const est=$('ftCelularEst')?.value||'';

  let rows=searchMultiField(CELULARES,q,SEARCH_FIELDS.celular);

  rows=rows.filter(c=>(!marca||c.marca===marca)&&(!est||c.estado===est));

  rows=applyAdvancedFilters('celular',rows);
  
  $('celularCount').textContent=`${rows.length} de ${CELULARES.length} celular(es)`;
  
  const {data:pageData,totalPages,currentPage:cp}=paginateArray(rows,'celular');
  
  const tb=$('celularTbody');
  if(!rows.length){
    tb.innerHTML=`<tr><td colspan="7"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-celular"/></svg></div><h3>Sin celulares</h3></div></td></tr>`;
    const wrapper=tb.parentElement.parentElement;
    const oldPagination=wrapper.querySelector('[data-pagination="celular"]');
    if(oldPagination) oldPagination.remove();
    return;
  }
  
  tb.innerHTML=pageData.map(c=>{
    const sims=Array.isArray(c.simcard)?c.simcard:[];
    const simsDisplay=sims.slice(0,3).map(s=>{
      const appLabel=s.app==='whatsapp_business'?'WA Business':'WA Messenger';
      const numColor=s.estado==='bloqueado'?'var(--red)':'var(--blue)';
      const bgColor=s.estado==='bloqueado'?'var(--red-soft)':'var(--blue-soft)';
      return `<div style="font-size:11px;padding:4px 6px;background:${bgColor};color:${numColor};border-radius:4px;margin-bottom:3px;font-weight:500"><div style="font-size:10px;opacity:0.8">${appLabel}</div>${escapeHtml(s.numero)}</div>`;
    }).join('');
    const masIndicador=sims.length>3?`<div style="font-size:10px;color:var(--text3);padding:4px 6px;font-weight:600">+${sims.length-3} más</div>`:'';
    return`<tr>
      <td data-label="Nombre"><strong>${escapeHtml(c.nombre)}</strong></td>
      <td data-label="Marca">${escapeHtml(c.marca)}</td>
      <td data-label="IMEI" class="mono">${escapeHtml(c.imei)}</td>
      <td data-label="IMEI 2" class="mono">${c.imei2?escapeHtml(c.imei2):'—'}</td>
      <td data-label="Números SIM"><div style="max-width:180px">${simsDisplay?simsDisplay+masIndicador:'<span style="color:var(--text3)">—</span>'}</div></td>
      <td data-label="Estado"><span class="bs ${bsClass(c.estado)}">${bsLabel(c.estado)}</span></td>
      <td data-label="Acciones"><div class="act-cell">
        <button class="btn btn-secondary btn-sm" onclick="showSimsDelCelular(${c.id})" title="Ver todas las SIM"><svg class="icon icon-ver"><use href="#icon-ver"/></svg> SIM</button>
        <button class="btn btn-warning btn-sm" onclick="openCelularModal(${c.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg> Editar</button>
        <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delCelular(${c.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
      </div></td>
    </tr>`;}).join('');
  
  if(totalPages>1){
    const wrapper=tb.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="celular"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','celular');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(cp,totalPages,'celular');
  }else{
    const wrapper=tb.parentElement.parentElement;
    const paginationContainer=wrapper.querySelector('[data-pagination="celular"]');
    if(paginationContainer) paginationContainer.remove();
  }
}

function openCelularModal(cel_id=null){
  editCelularId=null;
  
  if(cel_id){
    const cel=CELULARES.find(c=>c.id===cel_id);
    if(!cel)return;
    editCelularId=cel_id;
    $('celularModalTitle').textContent='Editar Celular';
    $('celularModalSub').textContent=cel.nombre;
    $('cNombre').value=cel.nombre;
    $('cMarca').value=cel.marca;
    $('cImei').value=cel.imei;
    $('cImei2').value=cel.imei2||'';
    $('cWhatsapp').value=cel.whatsapp;
    $('cEstado').value=cel.estado||'bueno';
  }else{
    $('celularModalTitle').textContent='Nuevo Celular';
    $('celularModalSub').textContent='Registrar nuevo dispositivo';
    $('cNombre').value='';
    $('cMarca').value='';
    $('cImei').value='';
    $('cImei2').value='';
    $('cWhatsapp').value='activo';
    $('cEstado').value='bueno';
  }
  open('ovCelular');
}

async function saveCelular(){
  if(isSubmitting){
    toast('Por favor espera a que termine el proceso','info');
    return;
  }
  
  const nombre=$('cNombre').value.trim();
  const marca=$('cMarca').value.trim();
  const imei=$('cImei').value.trim();
  const imei2=$('cImei2').value.trim();
  const whatsapp=$('cWhatsapp').value;
  const estado=$('cEstado').value;
  
  if(!nombre||!marca||!imei){
    toast('Nombre, marca e IMEI son requeridos','err');
    return;
  }
  
  const data={nombre:nombre,marca:marca,imei:imei,imei2:imei2,whatsapp:whatsapp,estado:estado};
  
  isSubmitting=true;
  const btn=$('saveCelularBtn');
  btn.disabled=true;
  const btnText=editCelularId?'Actualizando...':'Registrando...';
  btn.textContent=btnText;
  
  try{
    const res=editCelularId?await api('/api/celulares/'+editCelularId,'PUT',data):await api('/api/celulares','POST',data);
    if(res.error){toast(res.error,'err');throw new Error(res.error)}
    close('ovCelular');await _refreshCels();renderCelulares();renderDashboard();
    toast(editCelularId?'Celular actualizado':'Celular registrado','ok');editCelularId=null;
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar Celular';
  }catch(e){
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar Celular';
  }
}

async function delCelular(id){
  await apiDelete('/api/celulares/'+id,{
    confirmar:'¿Eliminar este celular?',
    exito:'Celular eliminado',
    onOk:async()=>{await _refreshCels();renderCelulares();renderDashboard();}
  });
}

async function showSimsDelCelular(celular_id){
  const celular=CELULARES.find(c=>c.id===celular_id);
  if(!celular)return;
  
  // Mapeo de colores para operadores
  const operadorColors={'Movistar':'var(--blue)','Claro':'var(--amber)','Tigo':'var(--red)','WOM':'var(--teal)'};
  const operadorColorsSoft={'Movistar':'var(--blue-soft)','Claro':'var(--amber-soft)','Tigo':'var(--red-soft)','WOM':'var(--teal-soft)'};
  
  // Obtener historial del servidor
  const historialRes=await api(`/api/celulares/${celular_id}/historial-sims`,'GET');
  const historial=Array.isArray(historialRes)?historialRes:[];
  
  const simsActuales=Array.isArray(celular.simcard)?celular.simcard:[];
  
  let html=`<div style="display:flex;gap:12px;margin-bottom:16px">
    <button class="btn btn-secondary" style="flex:1;border-bottom:3px solid var(--blue);cursor:pointer" onclick="switchSimTab('actual')">${icon('simcard')} SIM Actuales (${simsActuales.length})</button>
    <button class="btn btn-secondary" style="flex:1;cursor:pointer" onclick="switchSimTab('historial')"><svg class="icon icon-reloj"><use href="#icon-reloj"/></svg> Historial (${historial.length})</button>
  </div>`;
  
  // TAB 1: SIM Cards Actuales
  html+=`<div id="simTabActual">
    <table class="grid">
      <thead>
        <tr>
          <th>Número</th>
          <th>Operador</th>
          <th>Estado</th>
          <th>App</th>
          <th>Acciones</th>
        </tr>
      </thead>
      <tbody>`;
  
  if(simsActuales.length>0){
    simsActuales.forEach(s=>{
      const opColor=operadorColors[s.operador]||'var(--blue)';
      const opColorSoft=operadorColorsSoft[s.operador]||'var(--blue-soft)';
      html+=`<tr>
        <td data-label="Número" class="mono"><strong>${escapeHtml(s.numero)}</strong></td>
        <td data-label="Operador"><span class="bs" style="background:${opColorSoft};color:${opColor}">${escapeHtml(s.operador)}</span></td>
        <td data-label="Estado"><span class="bs ${bsClass(s.estado)}">${bsLabel(s.estado)}</span></td>
        <td data-label="App">${s.app==='whatsapp_business'?'WhatsApp Biz':'WhatsApp'}</td>
        <td data-label="Acciones"><div class="act-cell">
          <button class="btn btn-warning btn-sm" onclick="openSimcardModal(${s.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg> Editar</button>
          <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delSimcard(${s.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
        </div></td>
      </tr>`;
    });
  }else{
    html+=`<tr><td colspan="5" style="text-align:center;color:var(--text3)">Sin SIM cards actualmente</td></tr>`;
  }
  
  html+=`</tbody></table></div>`;
  
  // TAB 2: Historial de Cambios
  html+=`<div id="simTabHistorial" style="display:none">
    <table class="grid">
      <thead>
        <tr>
          <th>Número</th>
          <th>Operador</th>
          <th>Fecha Agregada</th>
          <th>Fecha Removida</th>
          <th>Duración</th>
        </tr>
      </thead>
      <tbody>`;
  
  if(historial.length>0){
    historial.forEach(h=>{
      const sim=h.simcard;
      const fechaAg=new Date(h.fecha_agregada);
      const fechaRem=h.fecha_removida?new Date(h.fecha_removida):null;
      const duracion=fechaRem?Math.floor((fechaRem-fechaAg)/(1000*60*60*24))+' días':h.fecha_removida?'Removida':'Activa';
      const statusBg=h.fecha_removida?'background:var(--red-soft);color:var(--red)':'background:var(--green-soft);color:var(--green)';
      const opColor=sim?operadorColors[sim.operador]||'var(--blue)':'var(--text2)';
      const opColorSoft=sim?operadorColorsSoft[sim.operador]||'var(--blue-soft)':'var(--text2-soft)';
      
      html+=`<tr>
        <td data-label="Número" class="mono"><strong>${sim?escapeHtml(sim.numero):'[Eliminada]'}</strong></td>
        <td data-label="Operador"><span class="bs" style="background:${opColorSoft};color:${opColor}">${sim?escapeHtml(sim.operador):'N/A'}</span></td>
        <td data-label="Fecha Agregada">${fechaAg.toLocaleDateString('es-CO')}<br><small style="color:var(--text3)">${fechaAg.toLocaleTimeString('es-CO',{hour:'2-digit',minute:'2-digit'})}</small></td>
        <td data-label="Fecha Removida">${fechaRem?fechaRem.toLocaleDateString('es-CO')+'<br><small style="color:var(--text3)">'+fechaRem.toLocaleTimeString('es-CO',{hour:'2-digit',minute:'2-digit'})+'</small>':'<span style="color:var(--text3)">—</span>'}</td>
        <td data-label="Duración" style="${statusBg};border-radius:8px;padding:8px;text-align:center">${duracion}</td>
      </tr>`;
    });
  }else{
    html+=`<tr><td colspan="5" style="text-align:center;color:var(--text3)">Sin historial</td></tr>`;
  }
  
  html+=`</tbody></table></div>`;
  
  $('simsDelCelularContent').innerHTML=html;
  open('ovSimsDelCelular');
}

function switchSimTab(tab){
  const actual=$('simTabActual');
  const hist=$('simTabHistorial');
  const btns=document.querySelectorAll('#simsDelCelularContent~button');
  
  if(tab==='actual'){
    actual.style.display='block';
    hist.style.display='none';
  }else{
    actual.style.display='none';
    hist.style.display='block';
  }
}

/* ════════════════════════════════════════════════════
   SIM CARDS
════════════════════════════════════════════════════ */
let currentSimcardId=null;
let currentSimcardBloqueos=[];
let editSimcardId=null;

function clearSimcardFilters(){
  $('srchSimcard').value='';
  $('srchSimcardIMEI').value='';
  $('ftSimcardOperador').value='';
  $('ftSimcardEst').value='';
  currentPage['simcard']=1;
  renderSimcards();
}

function renderSimcards(){
  const q=($('srchSimcard')?.value||'');
  const qIMEI=($('srchSimcardIMEI')?.value||'').toLowerCase();
  const operador=$('ftSimcardOperador')?.value||'';
  const estado=$('ftSimcardEst')?.value||'';
  
  // Búsqueda multi-campo en: numero, operador
  let rows=searchMultiField(SIMCARDS,q,['numero','operador']);
  
  // Si hay búsqueda de IMEI, filtrar por IMEI o IMEI2 del celular asociado
  if(qIMEI){
    rows=rows.filter(s=>{
      if(!s.celular_id) return false; // Excluir SIM sin celular
      const cel=CELULARES.find(c=>c.id===s.celular_id);
      if(!cel) return false;
      const imei1=(cel.imei||'').toLowerCase();
      const imei2=(cel.imei2||'').toLowerCase();
      return imei1.includes(qIMEI) || imei2.includes(qIMEI);
    });
  }
  
  // Aplicar filtros específicos
  rows=rows.filter(s=>(!operador||s.operador===operador)&&(!estado||s.estado===estado));
  
  // Aplicar filtros avanzados anidables
  rows=applyAdvancedFilters('simcard',rows);
  
  $('simcardCount').textContent=`${rows.length} de ${SIMCARDS.length} SIM(s)`;
  
  const {data:pageData,totalPages,currentPage:cp}=paginateArray(rows,'simcard');
  
  const tb=$('simcardTbody');
  if(!rows.length){
    tb.innerHTML=`<tr><td colspan="8"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-simcard"/></svg></div><h3>Sin SIM cards</h3></div></td></tr>`;
    const wrapper=tb.parentElement.parentElement;
    const oldPagination=wrapper.querySelector('[data-pagination="simcard"]');
    if(oldPagination) oldPagination.remove();
    return;
  }
  
  tb.innerHTML=pageData.map(s=>{
    const cel=s.celular?s.celular:null;
    const numColor=s.estado==='bloqueado'?'var(--red)':'var(--text)';
    const appLabel=s.app==='whatsapp_business'?'WA Business':'WA Messenger';
    return`<tr>
      <td data-label="Número" class="mono"><strong style="color:${numColor}">${escapeHtml(s.numero)}</strong><br><small style="font-size:11px;opacity:0.7">${appLabel}</small></td>
      <td data-label="Operador"><span style="font-size:12px;background:var(--teal-soft);color:var(--teal);padding:4px 8px;border-radius:4px;display:inline-block">${escapeHtml(s.operador)}</span></td>
      <td data-label="Serial" class="mono">${escapeHtml(s.serial)||'—'}</td>
      <td data-label="Celular">${cel?escapeHtml(cel.nombre):'—'}</td>
      <td data-label="Estado"><span class="bs ${bsClass(s.estado)}">${bsLabel(s.estado)}</span></td>
      <td data-label="Bloqueos"><button class="btn btn-secondary btn-sm" onclick="showBloqueoDetalle(${s.id})"><svg class="icon icon-ver"><use href="#icon-ver"/></svg></button></td>
      <td data-label="Acciones"><div class="act-cell">
        <button class="btn btn-warning btn-sm" onclick="openSimcardModal(${s.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg> Editar</button>
        <button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delSimcard(${s.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>
      </div></td>
    </tr>`;}).join('');
  
  if(totalPages>1){
    const wrapper=tb.parentElement.parentElement;
    let paginationContainer=wrapper.querySelector('[data-pagination="simcard"]');
    if(!paginationContainer){
      paginationContainer=document.createElement('div');
      paginationContainer.setAttribute('data-pagination','simcard');
      paginationContainer.className='pagination-wrap';
      wrapper.appendChild(paginationContainer);
    }
    paginationContainer.innerHTML=createPaginationControls(cp,totalPages,'simcard');
  }else{
    const wrapper=tb.parentElement.parentElement;
    const paginationContainer=wrapper.querySelector('[data-pagination="simcard"]');
    if(paginationContainer) paginationContainer.remove();
  }
}

async function openSimcardModal(sim_id=null){
  editSimcardId=null;
  currentSimcardId=sim_id;
  currentSimcardBloqueos=[];
  
  // Cargar lista de celulares en el select
  const select=$('sCelularId');
  select.innerHTML='<option value="">Ninguno</option>'+CELULARES.map(c=>`<option value="${c.id}">${escapeHtml(c.nombre)}</option>`).join('');
  
  if(sim_id){
    const sim=SIMCARDS.find(s=>s.id===sim_id);
    if(!sim)return;
    editSimcardId=sim_id;
    $('simcardModalTitle').textContent='Editar SIM Card';
    $('simcardModalSub').textContent=sim.numero;
    $('sNumero').value=sim.numero;
    $('sSerial').value=sim.serial||'';
    $('sOperador').value=sim.operador;
    $('sEstado').value=sim.estado;
    $('sApp').value=sim.app;
    $('sSendflow').value=sim.sendflow||'no';
    $('sCelularId').value=sim.celular_id||'';
    
    // Cargar bloqueos
    try{
      const bloqueos=await api(`/api/simcards/${sim_id}/bloqueos`);
      currentSimcardBloqueos=Array.isArray(bloqueos)?bloqueos:[];
      renderSimcardBloqueos();
    }catch(e){
      currentSimcardBloqueos=[];
    }
  }else{
    $('simcardModalTitle').textContent='Nueva SIM Card';
    $('simcardModalSub').textContent='Registrar nuevatarjeta SIM';
    $('sNumero').value='';
    $('sSerial').value='';
    $('sOperador').value='Movistar';
    $('sEstado').value='activo';
    $('sApp').value='whatsapp';
    $('sSendflow').value='no';
    $('sCelularId').value='';
    currentSimcardBloqueos=[];
    renderSimcardBloqueos();
  }
  open('ovSimcard');
}

function renderSimcardBloqueos(){
  const container=$('simcardBloqueoContainer');
  if(!currentSimcardBloqueos.length){
    container.innerHTML=`<div style="text-align:center;color:var(--text3);padding:20px">Sin bloqueos registrados</div>`;
    return;
  }
  
  container.innerHTML=`<div style="background:var(--surface2);border-radius:var(--radius-sm);overflow:hidden">
    ${currentSimcardBloqueos.map((b,idx)=>`<div style="padding:12px;border-bottom:${idx<currentSimcardBloqueos.length-1?'1px solid var(--border)':'none'}">
      <div style="font-size:12px;color:var(--text3)">Bloqueo #${idx+1}</div>
      <div style="font-size:13px;font-weight:600">${fmtDate(b.fecha_bloqueo)}</div>
      ${b.razon?`<div style="font-size:12px;color:var(--text3)">Razón: ${escapeHtml(b.razon)}</div>`:''}
    </div>`).join('')}
  </div>`;
}

async function showBloqueoDetalle(sim_id){
  try{
    const sim=SIMCARDS.find(s=>s.id===sim_id);
    if(!sim)return;
    
    const bloqueos=await api(`/api/simcards/${sim_id}/bloqueos`);
    const bloqueosList=Array.isArray(bloqueos)?bloqueos:[];
    
    $('bloqueoDetalleTitle').textContent=`Bloqueos - ${sim.numero} (${sim.operador})`;
    const tb=$('bloqueoDetalleTbody');
    
    if(!bloqueosList.length){
      tb.innerHTML=`<tr><td colspan="4"><div class="empty" style="padding:30px"><div class="empty-icon"><svg class="icon"><use href="#icon-bloqueo"/></svg></div><h3>Sin bloqueos</h3></div></td></tr>`;
    }else{
      tb.innerHTML=bloqueosList.map(b=>`<tr>
        <td data-label="Fecha Bloqueo" class="mono">${fmtDate(b.fecha_bloqueo)}</td>
        <td data-label="Razón">${escapeHtml(b.razon)||'—'}</td>
        <td data-label="Notas" style="font-size:12px;color:var(--text3)">${escapeHtml(b.notas)||'—'}</td>
        <td data-label="Acciones"><button class="btn btn-danger btn-icon btn-sm" title="Eliminar" onclick="delBloqueo(${b.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button></td>
      </tr>`).join('');
    }
    
    open('ovBloqueoDetalle');
  }catch(e){
    toast('Error al cargar historial de bloqueos','err');
  }
}

async function saveSimcard(){
  if(isSubmitting){
    toast('Por favor espera a que termine el proceso','info');
    return;
  }
  
  const numero=$('sNumero').value.trim();
  const serial=$('sSerial').value.trim();
  const operador=$('sOperador').value;
  const estado=$('sEstado').value;
  const app=$('sApp').value;
  const sendflow=$('sSendflow').value;
  const celular_id=$('sCelularId').value||null;
  
  if(!numero||!operador){
    toast('Número y operador son requeridos','err');
    return;
  }
  
  const data={numero:numero,serial:serial,operador:operador,estado:estado,app:app,sendflow:sendflow,celular_id:celular_id?parseInt(celular_id):null};
  
  isSubmitting=true;
  const btn=$('saveSimcardBtn');
  btn.disabled=true;
  const btnText=editSimcardId?'Actualizando...':'Registrando...';
  btn.textContent=btnText;
  
  try{
    const res=editSimcardId?await api('/api/simcards/'+editSimcardId,'PUT',data):await api('/api/simcards','POST',data);
    if(res.error){toast(res.error,'err');throw new Error(res.error)}
    close('ovSimcard');await Promise.all([_refreshSims(),_refreshCels()]);renderSimcards();renderDashboard();
    toast(editSimcardId?'SIM Card actualizada':'SIM Card registrada','ok');editSimcardId=null;
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar SIM Card';
  }catch(e){
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar SIM Card';
  }
}

async function delSimcard(id){
  await apiDelete('/api/simcards/'+id,{
    confirmar:'¿Eliminar esta SIM Card?',
    exito:'SIM Card eliminada',
    onOk:async()=>{await Promise.all([_refreshSims(),_refreshCels()]);renderSimcards();renderDashboard();}
  });
}

function addBloqueoModal(){
  $('bFecha').value=TODAY;
  $('bRazon').value='';
  $('bNotas').value='';
  open('ovAgregarBloqueo');
}

async function saveBloqueo(){
  const fecha_bloqueo=$('bFecha').value;
  const razon=$('bRazon').value||'';
  const notas=$('bNotas').value||'';
  
  if(!fecha_bloqueo){
    toast('La fecha del bloqueo es requerida','err');
    return;
  }
  
  if(!currentSimcardId){
    toast('Error: No se seleccionó SIM card','err');
    return;
  }
  
  const data={fecha_bloqueo:fecha_bloqueo,razon:razon,notas:notas};
  
  try{
    const res=await api(`/api/simcards/${currentSimcardId}/bloqueos`,'POST',data);
    if(res.error){toast(res.error,'err');throw new Error(res.error)}
    close('ovAgregarBloqueo');
    
    // Recargar bloqueos
    try{
      const bloqueos=await api(`/api/simcards/${currentSimcardId}/bloqueos`);
      currentSimcardBloqueos=Array.isArray(bloqueos)?bloqueos:[];
      renderSimcardBloqueos();
    }catch(e){}
    
    toast('Bloqueo registrado correctamente','ok');
  }catch(e){
    toast('Error al registrar bloqueo','err');
  }
}

async function delBloqueo(bloqueo_id){
  if(!confirm('¿Eliminar este bloqueo?'))return;
  
  try{
    await api('/api/bloqueos/'+bloqueo_id,'DELETE');
    toast('Bloqueo eliminado','info');
    
    // Recargar si estamos en modal
    if(currentSimcardId){
      const bloqueos=await api(`/api/simcards/${currentSimcardId}/bloqueos`);
      currentSimcardBloqueos=Array.isArray(bloqueos)?bloqueos:[];
      renderSimcardBloqueos();
    }
  }catch(e){
    toast('Error al eliminar bloqueo','err');
  }
}

/* ════════════════════════════════════════════════════
   PRÉSTAMOS
════════════════════════════════════════════════════ */
// Individual: sin_firmar=solicitado · Masivo: sin_firmar=activo (mismo estado, dos códigos distintos en BD)
function loanMatchesEstado(p,est,tipo){
  if(!est) return true;
  if(est==='sin_firmar') return tipo==='individual'?p.estado==='solicitado':p.estado==='activo';
  return p.estado===est;
}

function renderLoan(){
  const q=($('srchLoan')?.value||'');
  const est=$('ftLoanEst')?.value||'';
  const dpto=$('ftLoanDpto')?.value||'';
  const vencido=$('ftLoanVencido')?.value||'';
  const fecha=$('ftLoanFecha')?.value||'';

  // ── Individuales: lógica original intacta ──────────────────────
  let individualRows=searchMultiField(LOANS,q,SEARCH_FIELDS.loan);
  individualRows=individualRows.filter(p=>{
    if(!loanMatchesEstado(p,est,'individual')) return false;
    if(dpto&&p.departamento!==dpto) return false;
    if(fecha&&p.fecha_prestamo!==fecha) return false;
    if(vencido){
      const dl=daysLeft(p.fecha_devolucion_esperada);
      const isOverdue=p.estado==='firmado'&&!p.fecha_devolucion_real&&p.fecha_devolucion_esperada&&p.fecha_devolucion_esperada<TODAY;
      const isNear=p.estado==='firmado'&&!p.fecha_devolucion_real&&dl!==null&&dl>=0&&dl<=7;
      if(vencido==='vencido'&&!isOverdue) return false;
      if(vencido==='proximo'&&!isNear) return false;
    }
    return true;
  });
  individualRows=applyAdvancedFilters('loan',individualRows);

  // ── Masivos: filtros equivalentes ──────────────────────────────
  const masivosArr=Array.isArray(LOANS_MASIVOS)?LOANS_MASIVOS:[];
  let masivoRows=masivosArr.filter(p=>{
    if(q){
      const hay=(p.usuario_nombre+' '+(p.departamento||'')+' masivo').toLowerCase();
      if(!hay.includes(q.toLowerCase())) return false;
    }
    if(!loanMatchesEstado(p,est,'masivo')) return false;
    if(dpto&&p.departamento!==dpto) return false;
    if(fecha&&p.fecha_prestamo!==fecha) return false;
    if(vencido){
      const dl=daysLeft(p.fecha_devolucion_esperada);
      const isOverdue=p.estado==='firmado'&&!p.fecha_devolucion_real&&p.fecha_devolucion_esperada&&p.fecha_devolucion_esperada<TODAY;
      const isNear=p.estado==='firmado'&&!p.fecha_devolucion_real&&dl!==null&&dl>=0&&dl<=7;
      if(vencido==='vencido'&&!isOverdue) return false;
      if(vencido==='proximo'&&!isNear) return false;
    }
    return true;
  });

  // ── Combinar y ordenar por fecha de creación ───────────────────
  const allRows=[
    ...individualRows.map(r=>({...r,_tipo:'individual'})),
    ...masivoRows.map(r=>({...r,_tipo:'masivo'}))
  ].sort((a,b)=>(b.creado_en||'').localeCompare(a.creado_en||''));

  const total=LOANS.length+masivosArr.length;
  $('loanCount').textContent=`${allRows.length} de ${total} préstamo(s)`;

  const {data:pageData,totalPages,currentPage:cp}=paginateArray(allRows,'loan');

  const tb=$('loanTbody');
  if(!allRows.length){
    tb.innerHTML=`<tr><td colspan="8"><div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-repetir"/></svg></div><h3>Sin préstamos</h3></div></td></tr>`;
    $('loanPaginationContainer').innerHTML='';
    return;
  }

  tb.innerHTML=pageData.map(p=>{
    const overdue=p.estado==='firmado'&&!p.fecha_devolucion_real&&p.fecha_devolucion_esperada&&p.fecha_devolucion_esperada<TODAY;
    const dl=daysLeft(p.fecha_devolucion_esperada);
    const near=p.estado==='firmado'&&!p.fecha_devolucion_real&&dl!==null&&dl>=0&&dl<=7;
    const rowBg=overdue?'background:rgba(248,113,113,.04)':near?'background:rgba(251,191,36,.04)':'';

    if(p._tipo==='masivo'){
      return`<tr style="${rowBg}">
        <td data-label="Equipo"><div class="av-cell">
          <div class="tipo-av">${icon('caja')}</div>
          <div>
            <div class="name" style="font-weight:600">${p.num_equipos||0} equipo(s)</div>
            <span style="font-size:10px;font-weight:700;color:var(--blue);background:rgba(99,179,237,.15);padding:2px 6px;border-radius:4px">MASIVO</span>
          </div>
        </div></td>
        <td data-label="Responsable">${escapeHtml(p.usuario_nombre)}<div style="font-size:11px;color:var(--text3)">${escapeHtml(p.departamento)||''}</div></td>
        <td data-label="Fecha Préstamo" class="mono">${fmtDate(p.fecha_prestamo)}</td>
        <td data-label="Devolver Antes" class="mono" style="color:${overdue?'var(--red)':near?'var(--amber)':'var(--text3)'}">
          ${fmtDate(p.fecha_devolucion_esperada)}
          ${overdue?`<div style="font-size:10px;color:var(--red);font-weight:700">Venció hace ${Math.abs(dl)} día(s)</div>`:''}
          ${near&&!overdue?`<div style="font-size:10px;color:var(--amber);font-weight:700">En ${dl} día(s)</div>`:''}
        </td>
        <td data-label="Devuelto" class="mono">${fmtDate(p.fecha_devolucion_real)}</td>
        <td data-label="Estado"><span class="bs ${overdue?'bs-vencido':bsClass(p.estado,'loan')}">${overdue?'Vencido':bsLabel(p.estado,'loan')}</span></td>
        <td data-label="Notas" style="max-width:140px;font-size:12px;color:var(--text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(p.notas)||'—'}</td>
        <td data-label="Acciones"><div class="act-cell">
          <button class="btn btn-primary btn-sm" onclick="viewLoanMasivoItems(${p.id})"><svg class="icon icon-ver"><use href="#icon-ver"/></svg> Ver equipos</button>
          ${(p.firma_url||p.firma_devolucion_url)?`<button class="btn btn-info btn-sm" onclick="viewLoanMasivoDocuments(${p.id})"><svg class="icon icon-ver"><use href="#icon-ver"/></svg> Firma/Fotos</button>`:''}
          ${p.estado!=='devuelto'?`<button class="btn btn-success btn-sm" onclick="sendMasivoFirmaLink(${p.id})"><svg class="icon icon-enlace"><use href="#icon-enlace"/></svg> Enlace Firma</button>`:''}
          ${p.estado==='firmado'?`<button class="btn btn-teal btn-sm" onclick="returnLoanMasivo(${p.id})"><svg class="icon icon-devolver"><use href="#icon-devolver"/></svg> Devolver</button>`:''}
          <button class="btn btn-danger btn-icon btn-sm" onclick="delLoanMasivo(${p.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg> Eliminar</button>
        </div></td>
      </tr>`;
    }

    return`<tr style="${rowBg}">
      <td data-label="Equipo"><div class="av-cell">
        <div class="tipo-av">${TIPO_ICON[p.equipo_tipo]||icon('caja')}</div>
        <div class="name">${escapeHtml(p.equipo_nombre)}</div>
      </div></td>
      <td data-label="Responsable">${escapeHtml(p.usuario_nombre)}<div style="font-size:11px;color:var(--text3)">${escapeHtml(p.departamento)||''}</div></td>
      <td data-label="Fecha Préstamo" class="mono">${fmtDate(p.fecha_prestamo)}</td>
      <td data-label="Devolver Antes" class="mono" style="color:${overdue?'var(--red)':near?'var(--amber)':'var(--text3)'}">
        ${fmtDate(p.fecha_devolucion_esperada)}
        ${overdue?`<div style="font-size:10px;color:var(--red);font-weight:700">Venció hace ${Math.abs(dl)} día(s)</div>`:''}
        ${near&&!overdue?`<div style="font-size:10px;color:var(--amber);font-weight:700">En ${dl} día(s)</div>`:''}
      </td>
      <td data-label="Devuelto" class="mono">${fmtDate(p.fecha_devolucion_real)}</td>
      <td data-label="Estado"><span class="bs ${overdue?'bs-vencido':bsClass(p.estado)}">${overdue?'Vencido':bsLabel(p.estado)}</span></td>
      <td data-label="Notas" style="max-width:140px;font-size:12px;color:var(--text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(p.notas)||'—'}</td>
      <td data-label="Acciones"><div class="act-cell">
        <button class="btn btn-info btn-sm" onclick="viewLoanDetails(${p.id})" title="Ver detalles"><svg class="icon icon-ver"><use href="#icon-ver"/></svg> Detalles</button>
        ${p.estado==='solicitado'?`<button class="btn btn-warning btn-sm" onclick="openLoanModal(${p.id})"><svg class="icon icon-editar"><use href="#icon-editar"/></svg> Editar</button>`:``}
        ${p.estado!=='devuelto'?`<button class="btn btn-success btn-sm" onclick="showSignatureLinkModal(${p.id})"><svg class="icon icon-enlace"><use href="#icon-enlace"/></svg> Enviar Link</button>`:''}
        ${p.estado==='firmado'?`<button class="btn btn-teal btn-sm" onclick="returnLoan(${p.id})"><svg class="icon icon-devolver"><use href="#icon-devolver"/></svg> Devolver</button>`:''}
        <button class="btn btn-danger btn-icon btn-sm" onclick="delLoan(${p.id})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg> Eliminar</button>
      </div></td>
    </tr>`;
  }).join('');

  $('loanPaginationContainer').innerHTML=createPaginationControls(cp,totalPages,'loan');
}
function updateLoanDptosSelect(){
  const dptos=[...new Set([...LOANS,...LOANS_MASIVOS].map(p=>p.departamento).filter(d=>d))].sort();
  const sel=$('ftLoanDpto');
  if(!sel) return;
  const current=sel.value;
  sel.innerHTML='<option value="">Todos los departamentos</option>';
  dptos.forEach(d=>{
    const opt=document.createElement('option');
    opt.value=d;
    opt.textContent=d;
    sel.appendChild(opt);
  });
  sel.value=current;
}

function clearLoanFilters(){
  $('srchLoan').value='';
  $('ftLoanEst').value='';
  $('ftLoanDpto').value='';
  $('ftLoanVencido').value='';
  $('ftLoanFecha').value='';
  currentPage['loan']=1;
  renderLoan();
}

/* ── PRÉSTAMOS MASIVOS ────────────────────────────────────────── */
let _lmSelectedIds=[];
let _lmScannerInstance=null;
let _lmLastScanTime=0;
let _masivoScanTimer=null;

async function toggleLmScanner(){
  if(_lmScannerInstance) await closeLmScanner();
  else await openLmScanner();
}

async function openLmScanner(){
  const area=$('lmScanArea'),label=$('lmScanLabel'),icon=$('lmScanIcon'),status=$('lmScanStatus');
  if(!area)return;
  area.style.display='block';
  if(label)label.textContent='Detener scanner';
  if(icon)icon.textContent='⏹';
  if(status)status.textContent='Iniciando cámara…';
  if(!await loadLib('qrcode')){if(status)status.textContent='Librería no disponible';return;}
  await new Promise(r=>setTimeout(r,200));
  _lmScannerInstance=new Html5Qrcode('lmScannerRegion');
  const config={fps:25,qrbox:{width:260,height:80},experimentalFeatures:{useBarCodeDetectorIfSupported:true}};
  if(typeof Html5QrcodeSupportedFormats!=='undefined'){
    config.formatsToSupport=[Html5QrcodeSupportedFormats.CODE_128,Html5QrcodeSupportedFormats.QR_CODE];
  }
  try{
    await _lmScannerInstance.start({facingMode:'environment'},config,(text)=>_onLmScanSuccess(text),()=>{});
    if(status)status.textContent='Apunta al código de barras del equipo';
  }catch(err){
    if(status)status.textContent='Sin acceso a cámara: '+(err.message||err);
    _lmScannerInstance=null;
    if(area)area.style.display='none';
    if(label)label.textContent='Escanear código de barras';
    if(icon)icon.innerHTML='<svg class="icon icon-escanear"><use href="#icon-escanear"/></svg>';
  }
}

async function closeLmScanner(){
  if(_lmScannerInstance){
    try{if(_lmScannerInstance.isScanning)await _lmScannerInstance.stop();_lmScannerInstance.clear();}catch{}
    _lmScannerInstance=null;
  }
  const region=$('lmScannerRegion');if(region)region.innerHTML='';
  const area=$('lmScanArea');if(area)area.style.display='none';
  const label=$('lmScanLabel');if(label)label.textContent='Escanear código de barras';
  const icon=$('lmScanIcon');if(icon)icon.innerHTML='<svg class="icon icon-escanear"><use href="#icon-escanear"/></svg>';
  const status=$('lmScanStatus');if(status)status.textContent='';
}

function _onLmScanSuccess(text){
  // Debounce: ignorar el mismo código si llega en menos de 1.5s
  const now=Date.now();
  if(now-_lmLastScanTime<1500)return;
  _lmLastScanTime=now;

  let targetId=null;
  try{const url=new URL(text);const m=url.pathname.match(/\/equipo\/(\d+)/);if(m)targetId=parseInt(m[1]);}
  catch{if(/^\d+$/.test(text.trim()))targetId=parseInt(text.trim());}

  // Fallback: buscar por serial si no es ID numérico
  if(!targetId){
    const bySerial=(window.equiposMasivoDisponibles||[]).find(e=>e.serial&&e.serial===text.trim());
    if(bySerial)targetId=bySerial.id;
  }

  if(!targetId){toast('Código no reconocido','err');return;}
  if(_lmSelectedIds.includes(targetId)){toast('Este equipo ya fue agregado','info');return;}
  const eq=(window.equiposMasivoDisponibles||[]).find(e=>e.id===targetId);
  if(!eq){
    const inAll=EQ.find(e=>e.id===targetId);
    toast(inAll?`${inAll.nombre} no está disponible`:'Equipo no encontrado','err');
    return;
  }
  _lmSelectedIds.push(targetId);
  _lmRenderChips();
  toast(`${eq.nombre} agregado`,'ok');
}

function openLoanMasivoModal(){
  closeLmScanner();
  clearTimeout(_masivoScanTimer);
  _lmSelectedIds=[];
  const conPrestamo=new Set(
    LOANS.filter(l=>l.estado==='firmado'||l.estado==='activo').map(l=>l.equipo_id)
  );
  const enMasivo=new Set(
    (LOANS_MASIVOS||[]).filter(m=>m.estado!=='devuelto').flatMap(m=>m.equipo_ids||[])
  );
  window.equiposMasivoDisponibles=EQ.filter(e=>
    !conPrestamo.has(e.id)&&!enMasivo.has(e.id)&&e.disponibilidad!=='Retirado'
  );
  _lmRenderChips();
  $('lmEqSearch').value='';
  $('lmEqList').style.display='none';
  $('lmFecha').value=TODAY;
  $('lmDevol').value='';
  $('lmNotas').value='';
  $('lmUsr').innerHTML='<option value="">Seleccionar responsable…</option>'+
    USR.filter(u=>u.estado==='activo').map(u=>`<option value="${u.id}">${escapeHtml(u.nombre)} — ${escapeHtml(u.departamento)||''}</option>`).join('');
  open('ovLoanMasivo');
}

function _lmRenderChips(){
  const container=$('lmChips');
  container.innerHTML=_lmSelectedIds.map(id=>{
    const eq=EQ.find(e=>e.id===id)||{};
    return`<span style="display:inline-flex;align-items:center;gap:4px;padding:4px 8px;background:var(--surface3);border:1px solid var(--border);border-radius:20px;font-size:12px">
      ${escapeHtml(eq.nombre)||'Equipo '+id}
      <button onclick="_lmRemoveEquipo(${id})" style="background:none;border:none;cursor:pointer;color:var(--text3);font-size:14px;line-height:1;padding:0 2px">&times;</button>
    </span>`;
  }).join('');
  $('lmEqCount').textContent=`${_lmSelectedIds.length} equipo(s) seleccionado(s)`;
}

function _lmRemoveEquipo(id){
  _lmSelectedIds=_lmSelectedIds.filter(x=>x!==id);
  _lmRenderChips();
  filterEquiposMasivo();
}

// La búsqueda es solo informativa: para AGREGAR un equipo es obligatorio escanear
// su código (cámara) o escribir el código/serial EXACTO y presionar Enter. Así
// se evita agregar equipos "a ojo" sin tener el activo físico en mano.
function filterEquiposMasivo(){
  clearTimeout(_masivoScanTimer);
  const q=($('lmEqSearch').value||'').trim();
  const ql=q.toLowerCase();
  const list=$('lmEqList');
  const base=(window.equiposMasivoDisponibles||[]).filter(e=>!_lmSelectedIds.includes(e.id));

  if(!q){list.style.display='none';return;}

  const filtered=base.filter(e=>
    (e.nombre||'').toLowerCase().includes(ql)||
    (e.serial||'').toLowerCase().includes(ql)||
    (e.marca||'').toLowerCase().includes(ql)||
    (e.tipo_nombre||e.tipo||'').toLowerCase().includes(ql)
  );

  list.style.display='block';
  if(!filtered.length){
    list.innerHTML='<div style="padding:12px;color:var(--text3);font-size:12px">No hay equipos disponibles</div>';
  }else{
    list.innerHTML=filtered.slice(0,30).map(e=>`
      <div style="padding:10px 12px;border-bottom:1px solid var(--border)">
        <div style="font-size:13px;font-weight:600;color:var(--text)">${escapeHtml(e.nombre)}</div>
        <div style="font-size:11px;color:var(--text3)">${escapeHtml(e.tipo_nombre||e.tipo||'')} ${e.serial?'· Serial: '+escapeHtml(e.serial):''}</div>
      </div>
    `).join('');
  }

  // Auto-add tras 150ms de pausa solo si es coincidencia EXACTA de código/serial
  // (así se comporta un escáner de código de barras tipo teclado).
  _masivoScanTimer=setTimeout(()=>{
    const exact=base.find(e=>(e.serial&&e.serial.toLowerCase()===ql)||String(e.id)===q);
    if(exact){_lmAddEquipo(exact.id);toast(`${exact.nombre} agregado`,'ok');}
  },150);
}

function _lmAddEquipo(id){
  if(!_lmSelectedIds.includes(id)) _lmSelectedIds.push(id);
  $('lmEqSearch').value='';
  $('lmEqList').style.display='none';
  _lmRenderChips();
}

function filterEquiposMasivoKey(e){
  if(e.key!=='Enter')return;
  e.preventDefault();
  const q=($('lmEqSearch').value||'').trim();
  if(!q)return;
  const base=(window.equiposMasivoDisponibles||[]).filter(eq=>!_lmSelectedIds.includes(eq.id));
  const ql=q.toLowerCase();
  // Coincidencia exacta por serial o ID (escáner de código de barras)
  const exact=base.find(eq=>(eq.serial&&eq.serial.toLowerCase()===ql)||String(eq.id)===q);
  if(exact){_lmAddEquipo(exact.id);toast(`${exact.nombre} agregado`,'ok');return;}
  toast('Código/serial no encontrado — escanea o escribe el código exacto del equipo','err');
}

document.addEventListener('click',function(e){
  if(e.target.id!=='lmEqSearch'&&!e.target.closest('#lmEqList')){
    const l=$('lmEqList');
    if(l) l.style.display='none';
  }
});

async function saveLoanMasivo(){
  if(!_lmSelectedIds.length){toast('Selecciona al menos 1 equipo','err');return;}
  const usuario_id=parseInt($('lmUsr').value);
  const fecha_prestamo=$('lmFecha').value;
  if(!usuario_id||!fecha_prestamo){toast('Responsable y fecha son requeridos','err');return;}

  const btn=$('saveLoanMasivoBtn');
  btn.disabled=true;btn.textContent='Registrando…';

  try{
    const res=await api('/api/prestamos/masivos','POST',{
      equipo_ids:_lmSelectedIds,
      usuario_id,
      fecha_prestamo,
      fecha_devolucion_esperada:$('lmDevol').value||null,
      notas:$('lmNotas').value
    });
    if(res.error){toast(res.error,'err');return;}
    await closeLmScanner();
    close('ovLoanMasivo');
    await Promise.all([_refreshLoans(),_refreshLoansMasivos()]);
    DASH=computeDash();renderLoan();renderDashboard();
    toast(`Préstamo masivo registrado con ${_lmSelectedIds.length} equipo(s)`,'ok');
  }catch(e){
    toast('Error al registrar: '+e.message,'err');
  }finally{
    btn.disabled=false;btn.textContent='Registrar préstamo masivo';
  }
}

let _currentMasivoId=null;
function viewLoanMasivoItems(id){
  _currentMasivoId=id;
  const masivo=LOANS_MASIVOS.find(m=>m.id===id);
  if(!masivo){return;}
  $('lmItemsSub').textContent=`${masivo.usuario_nombre} · ${fmtDate(masivo.fecha_prestamo)}`;

  const editable=masivo.estado!=='devuelto';
  const addBox=$('lmItemsAddBox');
  if(addBox){
    addBox.style.display=editable?'':'none';
    if(editable){
      const conPrestamo=new Set(LOANS.filter(l=>l.estado==='firmado'||l.estado==='activo').map(l=>l.equipo_id));
      const enOtroMasivo=new Set((LOANS_MASIVOS||[]).filter(m=>m.id!==id&&m.estado!=='devuelto').flatMap(m=>m.equipo_ids||[]));
      const yaEnEste=new Set(masivo.equipo_ids||[]);
      window.equiposMasivoEditDisponibles=EQ.filter(e=>
        !conPrestamo.has(e.id)&&!enOtroMasivo.has(e.id)&&!yaEnEste.has(e.id)&&e.disponibilidad!=='Retirado'
      );
    }
    $('lmItemsAddSearch').value='';
    $('lmItemsAddList').style.display='none';
  }

  // Usar equipo_ids ya en memoria + EQ para evitar API call extra
  const equipoIds=masivo.equipo_ids||[];
  if(!equipoIds.length){
    $('lmItemsContent').innerHTML='<p style="color:var(--text3);padding:12px 0">Sin equipos registrados.</p>';
    document.getElementById('ovLoanMasivoItems').classList.add('open');
    return;
  }
  const puedeQuitar=editable&&equipoIds.length>1;
  const rows=equipoIds.map((eqId,i)=>{
    const eq=EQ.find(e=>e.id===eqId)||{};
    const detailBtn=eq.id?`<button class="btn btn-ghost btn-icon btn-sm" title="Ver hoja de vida" onclick="document.getElementById('ovLoanMasivoItems').classList.remove('open');openHV(${eq.id})"><svg class="icon icon-ver"><use href="#icon-ver"/></svg></button>`:'';
    const removeBtn=editable?`<button class="btn btn-danger btn-icon btn-sm" title="${puedeQuitar?'Quitar del préstamo':'El préstamo debe conservar al menos 1 equipo'}" ${puedeQuitar?'':'disabled'} onclick="removeEquipoFromMasivo(${id},${eqId})"><svg class="icon icon-eliminar"><use href="#icon-eliminar"/></svg></button>`:'';
    return`<tr style="border-bottom:1px solid var(--border)">
      <td style="padding:8px 4px;color:var(--text3)">${i+1}</td>
      <td style="padding:8px 4px;font-weight:600">${escapeHtml(eq.nombre)||'Equipo '+eqId}</td>
      <td style="padding:8px 4px;color:var(--text3)">${escapeHtml(eq.tipo_nombre||eq.tipo)||'—'}</td>
      <td style="padding:8px 4px;color:var(--text3)">${escapeHtml(eq.marca)||'—'}</td>
      <td style="padding:8px 4px;color:var(--text3);font-family:monospace">${escapeHtml(eq.serial)||'—'}</td>
      <td style="padding:8px 4px;text-align:center;white-space:nowrap">${detailBtn}${removeBtn}</td>
    </tr>`;
  }).join('');
  $('lmItemsContent').innerHTML=`
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <thead><tr style="border-bottom:2px solid var(--border)">
        <th style="padding:8px 4px;text-align:left">#</th>
        <th style="padding:8px 4px;text-align:left">Equipo</th>
        <th style="padding:8px 4px;text-align:left">Tipo</th>
        <th style="padding:8px 4px;text-align:left">Marca</th>
        <th style="padding:8px 4px;text-align:left">Serial</th>
        <th style="padding:8px 4px;text-align:center">Acciones</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`;

  const firmaBtn=$('lmItemsFirmaBtn');
  if(firmaBtn) firmaBtn.style.display=masivo.estado==='devuelto'?'none':'';
  document.getElementById('ovLoanMasivoItems').classList.add('open');
}

// Igual que en la creación: la lista es solo informativa, agregar exige
// escanear o escribir el código/serial exacto (ver filterEquiposMasivoEditKey).
function filterEquiposMasivoEdit(){
  const q=($('lmItemsAddSearch').value||'').trim().toLowerCase();
  const list=$('lmItemsAddList');
  if(!q){list.style.display='none';return;}
  const base=window.equiposMasivoEditDisponibles||[];
  const filtered=base.filter(e=>
    (e.nombre||'').toLowerCase().includes(q)||
    (e.serial||'').toLowerCase().includes(q)||
    (e.marca||'').toLowerCase().includes(q)||
    (e.tipo_nombre||e.tipo||'').toLowerCase().includes(q)
  );
  list.style.display='block';
  if(!filtered.length){
    list.innerHTML='<div style="padding:12px;color:var(--text3);font-size:12px">No hay equipos disponibles</div>';
  }else{
    list.innerHTML=filtered.slice(0,30).map(e=>`
      <div style="padding:10px 12px;border-bottom:1px solid var(--border)">
        <div style="font-size:13px;font-weight:600;color:var(--text)">${escapeHtml(e.nombre)}</div>
        <div style="font-size:11px;color:var(--text3)">${escapeHtml(e.tipo_nombre||e.tipo||'')} ${e.serial?'· Serial: '+escapeHtml(e.serial):''}</div>
      </div>
    `).join('');
  }
}

function filterEquiposMasivoEditKey(e){
  if(e.key!=='Enter')return;
  e.preventDefault();
  const q=($('lmItemsAddSearch').value||'').trim();
  if(!q)return;
  const ql=q.toLowerCase();
  const base=window.equiposMasivoEditDisponibles||[];
  const exact=base.find(eq=>(eq.serial&&eq.serial.toLowerCase()===ql)||String(eq.id)===q);
  if(exact){
    $('lmItemsAddSearch').value='';
    $('lmItemsAddList').style.display='none';
    addEquipoToMasivo(_currentMasivoId,exact.id);
  }else{
    toast('Código/serial no encontrado — escanea o escribe el código exacto del equipo','err');
  }
}

document.addEventListener('click',function(e){
  if(e.target.id!=='lmItemsAddSearch'&&!e.target.closest('#lmItemsAddList')){
    const l=$('lmItemsAddList');
    if(l) l.style.display='none';
  }
});

async function addEquipoToMasivo(masivoId,equipoId){
  const res=await api(`/api/prestamos/masivos/${masivoId}/items`,'POST',{equipo_ids:[equipoId]});
  if(res.error){toast(res.error,'err');return;}
  await _refreshLoansMasivos();
  toast('Equipo agregado al préstamo','ok');
  viewLoanMasivoItems(masivoId);
}

async function removeEquipoFromMasivo(masivoId,equipoId){
  const eq=EQ.find(e=>e.id===equipoId);
  if(!confirm(`¿Quitar "${eq?eq.nombre:'este equipo'}" del préstamo masivo?`))return;
  const res=await api(`/api/prestamos/masivos/${masivoId}/items/${equipoId}`,'DELETE');
  if(res.error){toast(res.error,'err');return;}
  await _refreshLoansMasivos();
  toast('Equipo quitado del préstamo','ok');
  viewLoanMasivoItems(masivoId);
}

async function exportarPrestamoMasivoPDF(id){
  const masivoId=id||_currentMasivoId;
  if(!masivoId) return;
  const btn=$('lmItemsPdfBtn');
  if(btn){btn.disabled=true;btn.textContent='Generando…';}
  try{
    const r=await fetch(`/api/prestamos/masivos/${masivoId}/exportar-pdf`,{credentials:'include'});
    if(!r.ok){
      const msg=await r.json().catch(()=>({}));
      toast(msg.error||'No se pudo generar el PDF','err');
      return;
    }
    const blob=await r.blob();
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;
    a.download=`prestamo_masivo_${masivoId}_${TODAY}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('PDF generado','ok');
  }catch(e){
    toast('Error al generar el PDF: '+e.message,'err');
  }finally{
    if(btn){btn.disabled=false;btn.innerHTML='<svg class="icon icon-exportar"><use href="#icon-exportar"/></svg> Descargar PDF';}
  }
}

function renderExtraFotosGrid(urls,labelPrefix,heightPx){
  if(!Array.isArray(urls)||urls.length===0) return '';
  const h=heightPx||150;
  return urls.map((url,i)=>`<div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2);cursor:pointer" onclick="openImageLightbox('${url}','${labelPrefix} ${i+1}')">
        <img src="${url}" style="width:100%;height:${h}px;object-fit:cover" onerror="this.style.display='none';" onload="this.style.display='block'">
        <div style="padding:8px;background:var(--surface2);font-size:11px;color:var(--text3)">${labelPrefix} ${i+1}</div>
      </div>`).join('');
}

function viewLoanMasivoDocuments(id){
  const masivo=LOANS_MASIVOS.find(m=>m.id===id);
  if(!masivo){toast('Préstamo masivo no encontrado','err');return;}

  let html=`<div style="margin-bottom:20px"><h3>${escapeHtml(masivo.usuario_nombre)}</h3><p style="color:var(--text3);font-size:12px">${masivo.num_equipos||0} equipo(s) — ${fmtDate(masivo.fecha_prestamo)}</p></div>`;

  if(masivo.firma_url){
    html+=`<div style="margin-bottom:20px">
      <div class="card-title"><svg class="icon icon-firma"><use href="#icon-firma"/></svg> Firma Digital</div>
      <div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-top:8px;background:var(--surface2);cursor:pointer" onclick="openImageLightbox('${masivo.firma_url}','Firma Inicial')">
        <img src="${masivo.firma_url}" style="max-width:100%;height:auto;border-radius:6px;background:white;padding:8px" onerror="this.style.display='none';" onload="this.style.display='block'">
      </div>
    </div>`;
  }

  if(masivo.imagen1_url||masivo.imagen2_url){
    html+=`<div style="margin-bottom:20px"><div class="card-title">${icon('camara')} Evidencia Fotográfica</div><div class="img-grid">`;
    if(masivo.imagen1_url){
      html+=`<div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2);cursor:pointer" onclick="openImageLightbox('${masivo.imagen1_url}','Foto 1')">
        <img src="${masivo.imagen1_url}" style="width:100%;height:150px;object-fit:cover" onerror="this.style.display='none';" onload="this.style.display='block'">
        <div style="padding:8px;background:var(--surface2);font-size:11px;color:var(--text3)">Foto 1</div>
      </div>`;
    }
    if(masivo.imagen2_url){
      html+=`<div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2);cursor:pointer" onclick="openImageLightbox('${masivo.imagen2_url}','Foto 2')">
        <img src="${masivo.imagen2_url}" style="width:100%;height:150px;object-fit:cover" onerror="this.style.display='none';" onload="this.style.display='block'">
        <div style="padding:8px;background:var(--surface2);font-size:11px;color:var(--text3)">Foto 2</div>
      </div>`;
    }
    html+=renderExtraFotosGrid(masivo.imagenes_extra_urls,'Foto adicional');
    html+=`</div></div>`;
  }

  if(masivo.firma_devolucion_url){
    html+=`<div style="margin-bottom:20px">
      <div class="card-title"><svg class="icon icon-firma"><use href="#icon-firma"/></svg> Firma Digital (Devolución)</div>
      <div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-top:8px;background:var(--surface2);cursor:pointer" onclick="openImageLightbox('${masivo.firma_devolucion_url}','Firma Devolución')">
        <img src="${masivo.firma_devolucion_url}" style="max-width:100%;height:auto;border-radius:6px;background:white;padding:8px" onerror="this.style.display='none';" onload="this.style.display='block'">
      </div>
    </div>`;
  }

  if(masivo.imagen1_devolucion_url||masivo.imagen2_devolucion_url){
    html+=`<div style="margin-bottom:20px"><div class="card-title">${icon('camara')} Evidencia Fotográfica (Devolución)</div><div class="img-grid">`;
    if(masivo.imagen1_devolucion_url){
      html+=`<div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2);cursor:pointer" onclick="openImageLightbox('${masivo.imagen1_devolucion_url}','Foto 1')">
        <img src="${masivo.imagen1_devolucion_url}" style="width:100%;height:150px;object-fit:cover" onerror="this.style.display='none';" onload="this.style.display='block'">
        <div style="padding:8px;background:var(--surface2);font-size:11px;color:var(--text3)">Foto 1</div>
      </div>`;
    }
    if(masivo.imagen2_devolucion_url){
      html+=`<div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2);cursor:pointer" onclick="openImageLightbox('${masivo.imagen2_devolucion_url}','Foto 2')">
        <img src="${masivo.imagen2_devolucion_url}" style="width:100%;height:150px;object-fit:cover" onerror="this.style.display='none';" onload="this.style.display='block'">
        <div style="padding:8px;background:var(--surface2);font-size:11px;color:var(--text3)">Foto 2</div>
      </div>`;
    }
    html+=renderExtraFotosGrid(masivo.imagenes_extra_devolucion_urls,'Foto adicional');
    html+=`</div></div>`;
  }

  if(!masivo.firma_url&&!masivo.imagen1_url&&!masivo.imagen2_url&&!masivo.firma_devolucion_url&&!masivo.imagen1_devolucion_url&&!masivo.imagen2_devolucion_url){
    html+=`<div style="padding:20px;text-align:center;color:var(--text3)"><p>Sin documentos registrados aún</p></div>`;
  }

  $('loanDocsContent').innerHTML=html;
  open('ovLoanDocs');
}

async function sendMasivoFirmaLink(id){
  const masivoId=id||_currentMasivoId;
  if(!masivoId) return;
  const masivo=LOANS_MASIVOS.find(m=>m.id===masivoId);
  if(!masivo) return;
  const res=await api(`/api/prestamos/masivos/${masivoId}/link-firma`);
  if(res.error){toast(res.error,'err');return;}
  const url=`${window.location.origin}/firma/${masivoId}?doc=masivo&token=${res.token}`;
  // Reusar el modal de link de firma existente
  const inp=$('sigLinkUrl');
  if(inp){inp.value=url;}
  document.getElementById('ovLoanMasivoItems').classList.remove('open');
  open('ovSignLink');
}

async function returnLoanMasivo(id){
  const res=await api(`/api/prestamos/masivos/${id}/link-firma`);
  if(res.error){toast(res.error,'err');return;}
  const url=`${window.location.origin}/firma/${id}?doc=masivo&tipo=devolucion&token=${res.token}`;
  const inp=$('returnLinkUrl');
  if(inp){inp.value=url;}
  open('ovReturnLink');
}

async function delLoanMasivo(id){
  if(!confirm('¿Eliminar este préstamo masivo? Esta acción no se puede deshacer.')) return;
  const res=await api(`/api/prestamos/masivos/${id}`,'DELETE');
  if(res.error){toast(res.error,'err');return;}
  await _refreshLoansMasivos();
  DASH=computeDash();renderLoan();renderDashboard();
  toast('Préstamo masivo eliminado','ok');
}

function openLoanModal(loan_id=null){
  editLoanId=null;

  // Excluir equipos que YA tienen préstamos NO devueltos (no solo 'activo')
  // Pero si estamos editando, excluir solo los demás préstamos activos
  const excludeLoanId=loan_id||null;
  const asignados=new Set(LOANS.filter(p=>p.estado!=='devuelto'&&p.id!==excludeLoanId).map(p=>p.equipo_id));
  const enMasivo=new Set((LOANS_MASIVOS||[]).filter(m=>m.estado!=='devuelto').flatMap(m=>m.equipo_ids||[]));
  window.equiposDisponibles=EQ.filter(e=>!asignados.has(e.id)&&!enMasivo.has(e.id)&&e.disponibilidad!=='Retirado');
  
  if(loan_id){
    // Modo edición
    const loan=LOANS.find(l=>l.id===loan_id);
    if(!loan)return;
    editLoanId=loan_id;
    $('loanModalTitle').textContent='Editar préstamo';
    $('loanModalSub').textContent=loan.equipo_nombre;
    
    // Llenar datos existentes
    $('lEq').value=loan.equipo_id;
    $('lUsr').value=loan.usuario_id;
    $('lFecha').value=loan.fecha_prestamo;
    $('lDevol').value=loan.fecha_devolucion_esperada||'';
    $('lNotas').value=loan.notas||'';
    $('lEqSearch').value=loan.equipo_nombre||'';  // Mostrar nombre del equipo
    $('lEqList').style.display='none';  // Ocultar lista
  }else{
    // Modo crear
    $('loanModalTitle').textContent='Nuevo préstamo';
    $('loanModalSub').textContent='Registrar préstamo vinculado a equipo';
    $('lEqSearch').value='';
    $('lEq').value='';
    $('lFecha').value=TODAY;
    $('lDevol').value='';
    $('lNotas').value='';
  }
  
  filterEquipos();
  $('lUsr').innerHTML='<option value="">Seleccionar responsable…</option>'+USR.filter(u=>u.estado==='activo').map(u=>`<option value="${u.id}">${escapeHtml(u.nombre)} — ${escapeHtml(u.departamento)||''}</option>`).join('');
  open('ovLoan');
}

function filterEquipos(){
  clearTimeout(_loanScanTimer);
  const q=($('lEqSearch').value||'').trim();
  const ql=q.toLowerCase();
  const list=$('lEqList');
  const equipos=window.equiposDisponibles||[];

  if(!q){list.style.display='none';return;}

  const filtered=equipos.filter(e=>
    (e.nombre||'').toLowerCase().includes(ql)||
    (e.serial||'').toLowerCase().includes(ql)||
    (e.marca||'').toLowerCase().includes(ql)||
    (e.tipo_nombre||e.tipo||'').toLowerCase().includes(ql)
  );

  // Mostrar dropdown inmediatamente (búsqueda manual normal)
  list.style.display='block';
  if(!filtered.length){
    list.innerHTML='<div style="padding:12px;color:var(--text3);font-size:12px">No hay equipos disponibles</div>';
  }else{
    list.innerHTML=filtered.slice(0,30).map(e=>`
      <div style="padding:10px 12px;cursor:pointer;border-bottom:1px solid var(--border);transition:background 0.15s"
           onmouseover="this.style.background='var(--surface3)'"
           onmouseout="this.style.background='transparent'"
           onclick="selectEquipoById(${e.id})">
        <div style="font-size:13px;font-weight:600;color:var(--text)">${escapeHtml(e.nombre)}</div>
        <div style="font-size:11px;color:var(--text3)">${e.serial?'Serial: '+escapeHtml(e.serial):''}</div>
      </div>
    `).join('');
  }

  // Auto-select tras 150ms de pausa: el escáner escribe todo en <100ms y para;
  // un humano sigue escribiendo y el timer se resetea en cada tecla
  _loanScanTimer=setTimeout(()=>{
    const exact=equipos.find(e=>(e.serial&&e.serial.toLowerCase()===ql)||String(e.id)===q);
    if(exact){selectEquipo(exact.id,exact.nombre);toast(`${exact.nombre} seleccionado`,'ok');return;}
    if(filtered.length===1){selectEquipo(filtered[0].id,filtered[0].nombre);toast(`${filtered[0].nombre} seleccionado`,'ok');}
  },150);
}

function selectEquipo(id,nombre){
  $('lEq').value=id;
  $('lEqSearch').value=nombre;
  $('lEqList').style.display='none';
}
function selectEquipoById(id){
  const eq=(window.equiposDisponibles||[]).find(e=>e.id===id);
  if(eq) selectEquipo(eq.id,eq.nombre);
}

function filterEquiposKey(e){
  if(e.key!=='Enter')return;
  e.preventDefault();
  const q=($('lEqSearch').value||'').trim();
  if(!q)return;
  const equipos=window.equiposDisponibles||[];
  const ql=q.toLowerCase();
  // Coincidencia exacta por serial o ID (escáner de código de barras)
  const exact=equipos.find(eq=>(eq.serial&&eq.serial.toLowerCase()===ql)||String(eq.id)===q);
  if(exact){selectEquipo(exact.id,exact.nombre);toast(`${exact.nombre} seleccionado`,'ok');return;}
  // Única coincidencia en búsqueda general
  const filtered=equipos.filter(eq=>
    (eq.nombre||'').toLowerCase().includes(ql)||
    (eq.serial||'').toLowerCase().includes(ql)||
    (eq.marca||'').toLowerCase().includes(ql)||
    (eq.tipo_nombre||eq.tipo||'').toLowerCase().includes(ql)
  );
  if(filtered.length===1){selectEquipo(filtered[0].id,filtered[0].nombre);toast(`${filtered[0].nombre} seleccionado`,'ok');}
  else if(!filtered.length)toast('Equipo no encontrado','err');
}

// Cerrar dropdown de equipos al hacer click fuera
document.addEventListener('click',function(e){
  if(e.target.id!=='lEqSearch'&&!e.target.closest('#lEqList')){
    $('lEqList').style.display='none';
  }
});
async function saveLoan(){
  // Prevenir múltiples clics
  if(isSubmitting){
    toast('Por favor espera a que termine el proceso','info');
    return;
  }
  
  const equipo_id=parseInt($('lEq').value);
  const usuario_id=parseInt($('lUsr').value);
  const fecha_prestamo=$('lFecha').value;
  const fecha_devolucion_esperada=$('lDevol').value||null;
  const notas=$('lNotas').value;
  
  if(!equipo_id||!usuario_id||!fecha_prestamo){
    toast('Equipo, responsable y fecha son requeridos','err');
    return;
  }
  
  const data={
    equipo_id:equipo_id,
    usuario_id:usuario_id,
    fecha_prestamo:fecha_prestamo,
    fecha_devolucion_esperada:fecha_devolucion_esperada,
    notas:notas
  };
  
  // Establecer flag y deshabilitar botón
  isSubmitting=true;
  const btn=$('saveLoanBtn');
  btn.disabled=true;
  const btnText=editLoanId?'Actualizando...':'Registrando...';
  btn.textContent=btnText;
  
  try{
    const res=editLoanId?await api('/api/prestamos/'+editLoanId,'PUT',data):await api('/api/prestamos','POST',data);
    
    if(res.error){
      toast(res.error,'err');
      isSubmitting=false;
      btn.disabled=false;
      btn.textContent=editLoanId?'Actualizar':'Registrar préstamo';
      return;
    }
    
    // Obtener el ID del préstamo
    let loanId=res.id||editLoanId;
    
    if(!loanId){
      toast('Error: No se pudo obtener el ID del préstamo','err');
      isSubmitting=false;
      btn.disabled=false;
      btn.textContent=editLoanId?'Actualizar':'Registrar préstamo';
      return;
    }
    
    close('ovLoan');
    await _refreshLoans();DASH=computeDash();
    renderLoan();
    renderDashboard();
    toast(editLoanId?'Préstamo actualizado':'Préstamo registrado','ok');
    editLoanId=null;
    
    // Reiniciar estado
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Registrar préstamo';
    
    // Mostrar modal para compartir link de firma solo si es nuevo préstamo
    if(!editLoanId){
      setTimeout(()=>{
        showSignatureLinkModal(loanId);
      },500);
    }
  }catch(e){
    toast('Error al registrar: '+e.message,'err');
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent=editLoanId?'Actualizar':'Registrar préstamo';
  }
}
function viewLoanDocuments(id){
  const loan=LOANS.find(l=>l.id===id);
  if(!loan){toast('Préstamo no encontrado','err');return}
  
  let html=`<div style="margin-bottom:20px"><h3>${escapeHtml(loan.equipo_nombre)}</h3><p style="color:var(--text3);font-size:12px">${escapeHtml(loan.usuario_nombre)} — ${fmtDate(loan.fecha_prestamo)}</p></div>`;
  
  // ═══════════════════════════════════════════════════════════════
  // DOCUMENTOS DE FIRMA INICIAL
  // ═══════════════════════════════════════════════════════════════
  
  // Mostrar firma inicial
  if(loan.firma_url){
    html+=`<div style="margin-bottom:20px">
      <div class="card-title"><svg class="icon icon-firma"><use href="#icon-firma"/></svg> Firma Digital (Préstamo)</div>
      <div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-top:8px;background:var(--surface2)">
        <img src="${loan.firma_url}" style="max-width:100%;height:auto;border-radius:6px;background:white;padding:8px" onerror="this.style.display='none';" onload="this.style.display='block'">
      </div>
    </div>`;
  }
  
  // Mostrar imágenes iniciales
  if(loan.imagen1_url||loan.imagen2_url){
    html+=`<div style="margin-bottom:20px"><div class="card-title">${icon('camara')} Evidencia Fotográfica</div><div class="img-grid">`;

    if(loan.imagen1_url){
      html+=`<div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2)">
        <img src="${loan.imagen1_url}" style="width:100%;height:150px;object-fit:cover" onerror="this.style.display='none';" onload="this.style.display='block'">
        <div style="padding:8px;background:var(--surface2);font-size:11px;color:var(--text3)">Foto 1</div>
      </div>`;
    }

    if(loan.imagen2_url){
      html+=`<div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2)">
        <img src="${loan.imagen2_url}" style="width:100%;height:150px;object-fit:cover" onerror="this.style.display='none';" onload="this.style.display='block'">
        <div style="padding:8px;background:var(--surface2);font-size:11px;color:var(--text3)">Foto 2</div>
      </div>`;
    }

    html+=renderExtraFotosGrid(loan.imagenes_extra_urls,'Foto adicional');
    html+=`</div></div>`;
  }
  
  // ═══════════════════════════════════════════════════════════════
  // DOCUMENTOS DE FIRMA DEVOLUCIÓN (si existen)
  // ═══════════════════════════════════════════════════════════════
  
  // Mostrar firma de devolución
  if(loan.firma_devolucion_url){
    html+=`<div style="margin-bottom:20px">
      <div class="card-title"><svg class="icon icon-firma"><use href="#icon-firma"/></svg> Firma Digital (Devolución)</div>
      <div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-top:8px;background:var(--surface2)">
        <img src="${loan.firma_devolucion_url}" style="max-width:100%;height:auto;border-radius:6px;background:white;padding:8px" onerror="this.style.display='none';" onload="this.style.display='block'">
      </div>
    </div>`;
  }
  
  // Mostrar imágenes de devolución
  if(loan.imagen1_devolucion_url||loan.imagen2_devolucion_url){
    html+=`<div style="margin-bottom:20px"><div class="card-title">${icon('camara')} Evidencia Fotográfica (Devolución)</div><div class="img-grid">`;

    if(loan.imagen1_devolucion_url){
      html+=`<div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2)">
        <img src="${loan.imagen1_devolucion_url}" style="width:100%;height:150px;object-fit:cover" onerror="this.style.display='none';" onload="this.style.display='block'">
        <div style="padding:8px;background:var(--surface2);font-size:11px;color:var(--text3)">Foto 1</div>
      </div>`;
    }

    if(loan.imagen2_devolucion_url){
      html+=`<div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2)">
        <img src="${loan.imagen2_devolucion_url}" style="width:100%;height:150px;object-fit:cover" onerror="this.style.display='none';" onload="this.style.display='block'">
        <div style="padding:8px;background:var(--surface2);font-size:11px;color:var(--text3)">Foto 2</div>
      </div>`;
    }

    html+=renderExtraFotosGrid(loan.imagenes_extra_devolucion_urls,'Foto adicional');
    html+=`</div></div>`;
  }
  
  // Si no hay documentos
  if(!loan.firma_url&&!loan.imagen1_url&&!loan.imagen2_url&&!loan.firma_devolucion_url&&!loan.imagen1_devolucion_url&&!loan.imagen2_devolucion_url){
    html+=`<div style="padding:20px;text-align:center;color:var(--text3)"><p>Sin documentos registrados aún</p></div>`;
  }
  
  $('loanDocsContent').innerHTML=html;
  open('ovLoanDocs');
}

function _buildLoanTimeline(loan, fotos={}){
  const f={...loan,...fotos};
  const timeline=[];
  if(f.fecha_prestamo) timeline.push({icono:icon('portapapeles'),titulo:'Préstamo Solicitado',fecha:f.fecha_prestamo,completado:true});
  if(f.fecha_firma) timeline.push({icono:icon('firma'),titulo:'Documento Firmado',fecha:f.fecha_firma,completado:true});
  else if(f.firma_url) timeline.push({icono:icon('reloj'),titulo:'Pendiente de Firma',fecha:'Pendiente de firmar',completado:false});
  else timeline.push({icono:icon('reloj'),titulo:'Pendiente de Firma',fecha:'No iniciado',completado:false});
  if(f.fecha_devolucion_esperada) timeline.push({icono:icon('calendario'),titulo:'Fecha Esperada de Devolución',fecha:f.fecha_devolucion_esperada,completado:f.estado==='devuelto'});
  if(f.fecha_devolucion_real) timeline.push({icono:icon('check'),titulo:'Equipo Devuelto',fecha:f.fecha_devolucion_real,completado:true});
  else if(f.estado==='devuelto') timeline.push({icono:icon('check'),titulo:'Equipo Devuelto',fecha:'Completado',completado:true});
  else timeline.push({icono:icon('reloj'),titulo:'Pendiente de Devolución',fecha:'Pendiente',completado:false});
  return timeline;
}

function _renderLoanFotos(fotos){
  let h='';
  const {firma_url,imagen1_url,imagen2_url,imagenes_extra_urls,firma_devolucion_url,imagen1_devolucion_url,imagen2_devolucion_url,imagenes_extra_devolucion_urls}=fotos;
  if(firma_url||imagen1_url||imagen2_url){
    h+=`<div class="card" style="margin-bottom:16px"><div class="card-title">${icon('documento')} Firma Inicial + Evidencia Fotográfica</div><div class="img-grid-3">`;
    if(firma_url) h+=`<div style="border:1px solid var(--border);border-radius:6px;overflow:hidden;cursor:pointer" onclick="openImageLightbox('${firma_url}','Firma Inicial')"><img src="${firma_url}" style="width:100%;height:80px;object-fit:cover;background:var(--surface2)"><div style="padding:8px;background:var(--surface2);text-align:center;font-weight:600">${icon('firma')} Firma</div></div>`;
    if(imagen1_url) h+=`<div style="border:1px solid var(--border);border-radius:6px;overflow:hidden;cursor:pointer" onclick="openImageLightbox('${imagen1_url}','Foto 1')"><img src="${imagen1_url}" style="width:100%;height:80px;object-fit:cover"><div style="padding:8px;background:var(--surface2);text-align:center;font-weight:600">${icon('camara')} Foto 1</div></div>`;
    if(imagen2_url) h+=`<div style="border:1px solid var(--border);border-radius:6px;overflow:hidden;cursor:pointer" onclick="openImageLightbox('${imagen2_url}','Foto 2')"><img src="${imagen2_url}" style="width:100%;height:80px;object-fit:cover"><div style="padding:8px;background:var(--surface2);text-align:center;font-weight:600">${icon('camara')} Foto 2</div></div>`;
    h+=renderExtraFotosGrid(imagenes_extra_urls,'Foto',80);
    h+=`</div></div>`;
  }
  if(firma_devolucion_url||imagen1_devolucion_url||imagen2_devolucion_url){
    h+=`<div class="card"><div class="card-title">${icon('documento')} Firma Devolución + Evidencia Fotográfica</div><div class="img-grid-3">`;
    if(firma_devolucion_url) h+=`<div style="border:1px solid var(--border);border-radius:6px;overflow:hidden;cursor:pointer" onclick="openImageLightbox('${firma_devolucion_url}','Firma Devolución')"><img src="${firma_devolucion_url}" style="width:100%;height:80px;object-fit:cover;background:var(--surface2)"><div style="padding:8px;background:var(--surface2);text-align:center;font-weight:600">${icon('firma')} Firma Dev.</div></div>`;
    if(imagen1_devolucion_url) h+=`<div style="border:1px solid var(--border);border-radius:6px;overflow:hidden;cursor:pointer" onclick="openImageLightbox('${imagen1_devolucion_url}','Foto 1 — Devolución')"><img src="${imagen1_devolucion_url}" style="width:100%;height:80px;object-fit:cover"><div style="padding:8px;background:var(--surface2);text-align:center;font-weight:600">${icon('camara')} Foto 1 Dev.</div></div>`;
    if(imagen2_devolucion_url) h+=`<div style="border:1px solid var(--border);border-radius:6px;overflow:hidden;cursor:pointer" onclick="openImageLightbox('${imagen2_devolucion_url}','Foto 2 — Devolución')"><img src="${imagen2_devolucion_url}" style="width:100%;height:80px;object-fit:cover"><div style="padding:8px;background:var(--surface2);text-align:center;font-weight:600">${icon('camara')} Foto 2 Dev.</div></div>`;
    h+=renderExtraFotosGrid(imagenes_extra_devolucion_urls,'Foto Dev.',80);
    h+=`</div></div>`;
  }
  if(!h) h=`<div style="padding:20px;text-align:center;color:var(--text3)"><p>Sin documentos registrados aún</p></div>`;
  return h;
}

async function viewLoanDetails(id){
  const loan=LOANS.find(l=>l.id===id);
  if(!loan){toast('Préstamo no encontrado','err');return;}

  // Encabezado y timeline desde datos locales — abre el modal al instante
  const timeline=_buildLoanTimeline(loan);
  let timelineHtml=`<div class="card" style="margin-bottom:16px"><div class="card-title">${icon('calendario')} Historial de Estados</div><div style="margin-top:16px">`;
  timeline.forEach((item,idx)=>{
    const isLast=idx===timeline.length-1;
    const color=item.completado?'var(--green)':'var(--amber)';
    timelineHtml+=`<div style="display:flex;position:relative;margin-bottom:24px">
      <div style="width:40px;height:40px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0;background:${color};color:white">${item.icono}</div>
      <div style="margin-left:16px;flex:1">
        <div style="font-weight:600;color:var(--text);margin-bottom:4px">${item.titulo}</div>
        <div style="font-size:13px;color:var(--text2)">${icon('calendario')} ${item.fecha}</div>
        <div style="font-size:11px;color:${color};margin-top:4px;font-weight:600">${item.completado?icon('check')+' Completado':icon('reloj')+' Pendiente'}</div>
      </div>
      ${!isLast?`<div style="position:absolute;left:19px;top:40px;width:2px;height:25px;background:var(--border)"></div>`:''}
    </div>`;
  });
  timelineHtml+=`</div></div>`;

  const header=`<div style="margin-bottom:24px">
    <h2 style="margin-bottom:8px">${escapeHtml(loan.equipo_nombre)||'Equipo'}</h2>
    <p style="color:var(--text3);font-size:13px">Responsable: ${escapeHtml(loan.usuario_nombre)||'Usuario'}</p>
  </div>`;

  $('loanDetailsContent').innerHTML=header+timelineHtml+`<div id="loanFotosSection"><div style="padding:16px;text-align:center;color:var(--text3);font-size:13px">Cargando fotos...</div></div>`;
  open('ovLoanDetails');

  // Fetch fotos en background — query mínima, sin enriquecimiento
  try{
    const fotos=await api(`/api/prestamos/${id}/fotos`);
    const fotosEl=$('loanFotosSection');
    if(fotosEl) fotosEl.innerHTML=_renderLoanFotos(fotos.error?{}:fotos);
  }catch(e){
    const fotosEl=$('loanFotosSection');
    if(fotosEl) fotosEl.innerHTML=`<div style="padding:16px;text-align:center;color:var(--text3)">Sin documentos</div>`;
  }
}

async function returnLoan(id){
  if(!confirm('¿Confirmar devolución del equipo?\n\nSe enviará un link al usuario para que firme la devolución'))return;
  showReturnLinkModal(id);
}
async function delLoan(id){
  await apiDelete('/api/prestamos/'+id,{
    confirmar:'¿Eliminar este préstamo?',
    exito:'Préstamo eliminado',
    onOk:async()=>{await _refreshLoans();DASH=computeDash();renderLoan();renderDashboard();}
  });
}

/* ════════════════════════════════════════════════════
   CALENDARIO
════════════════════════════════════════════════════ */
function _computeCalEvents(){
  const events=[];
  for(const m of MANTS){
    if(!m.proxima_revision)continue;
    const tipo=m.tipo||'';
    events.push({date:m.proxima_revision,type:'mantenimiento',title:escapeHtml(m.equipo_nombre)||'Equipo desconocido',sub:`${tipo.charAt(0).toUpperCase()+tipo.slice(1)} · ${escapeHtml(m.equipo_tipo)||''}`,id:m.id,estado:m.estado,descripcion:escapeHtml(m.descripcion)||''});
  }
  for(const p of LOANS){
    let lbl='Para devolver';
    if(p.estado==='devuelto')lbl='Devuelto';
    else if(p.estado==='solicitado')lbl='Pendiente firma';
    if(p.fecha_devolucion_esperada){
      events.push({date:p.fecha_devolucion_esperada,type:'prestamo',title:escapeHtml(p.equipo_nombre)||'Equipo desconocido',sub:`${lbl} · ${escapeHtml(p.equipo_tipo)||''}`,detail:`Responsable: ${escapeHtml(p.usuario_nombre)||'—'}`,id:p.id,estado:p.estado,notas:escapeHtml(p.notas)||''});
    }else if(p.fecha_prestamo){
      events.push({date:p.fecha_prestamo,type:'prestamo',title:escapeHtml(p.equipo_nombre)||'Equipo desconocido',sub:`Préstamo iniciado · ${escapeHtml(p.equipo_tipo)||''}`,detail:`Responsable: ${escapeHtml(p.usuario_nombre)||'—'}`,id:p.id,estado:p.estado,notas:escapeHtml(p.notas)||''});
    }
  }
  return events;
}

function renderCal(){
  const events=_computeCalEvents();
  const today=TODAY;
  const upcoming=events.filter(e=>e.date>=today);
  const overdue=events.filter(e=>e.date<today);

  function evHTML(e){
    const isOverdue=e.date<today;
    const cls=isOverdue?'cal-vencido':`cal-${e.type}`;
    const dl=daysLeft(e.date);
    return`<div class="cal-event ${cls}" onclick="nav('${e.type==='prestamo'?'prestamos':'mantenimientos'}')">
      <div class="cal-event-dot"></div>
      <div class="cal-event-body">
        <div class="cal-event-title">${e.type==='prestamo'?icon('repetir'):icon('llave')} ${e.title}</div>
        <div class="cal-event-sub">${e.sub}${e.detail?' · '+e.detail.slice(0,40):e.descripcion?' · '+e.descripcion.slice(0,40):e.notas?' · '+e.notas.slice(0,40):''}</div>
      </div>
      <div class="cal-event-date">${fmtDate(e.date)}${dl!==null&&!isOverdue?` (${dl}d)`:''}${isOverdue?' '+icon('advertencia'):''}</div>
    </div>`;
  }

  // Group by month
  function groupByMonth(evs){
    const months={};
    evs.forEach(e=>{const mo=e.date.slice(0,7);if(!months[mo])months[mo]=[];months[mo].push(e)});
    return months;
  }
  const monthNames=['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  function renderMonths(evs){
    const g=groupByMonth(evs);
    return Object.keys(g).sort().map(mo=>{
      const[y,m]=mo.split('-');
      return`<div class="cal-month">${monthNames[parseInt(m)-1]} ${y}</div>`+g[mo].map(evHTML).join('');
    }).join('');
  }

  $('calUpcoming').innerHTML=upcoming.length?renderMonths(upcoming):'<div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-check"/></svg></div><h3>Sin eventos próximos</h3><p>Todo al día</p></div>';
  $('calOverdue').innerHTML=overdue.length?overdue.map(evHTML).join(''):'<div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-check"/></svg></div><h3>Sin vencidos</h3><p>Excelente gestión</p></div>';
}

/* ════════════════════════════════════════════════════
   REPORTES
════════════════════════════════════════════════════ */
function renderReportes(){
  const totalValor=EQ.reduce((a,e)=>a+(e.valor||0),0);
  const byTipo={};EQ.forEach(e=>{const tipoName=e.tipo_nombre||e.tipo||'Sin tipo';byTipo[tipoName]=(byTipo[tipoName]||0)+1});
  const sorted=Object.entries(byTipo).sort((a,b)=>b[1]-a[1]);
  const totalMantCost=MANTS.reduce((a,m)=>a+(m.costo||0),0);

  $('reportesContent').innerHTML=`
    <div class="stats-row" style="margin-bottom:22px">
      <div class="stat-card" style="--accent-color:var(--blue)">
        <div class="stat-label">Valor total inventario</div>
        <div class="stat-value" style="color:var(--blue);font-size:26px">$${(totalValor/1000000).toFixed(1)}M</div>
        <div class="stat-sub">${Number(totalValor).toLocaleString('es-CO')} COP</div>
      </div>
      <div class="stat-card" style="--accent-color:var(--green)">
        <div class="stat-label">Equipos en buen estado</div>
        <div class="stat-value" style="color:var(--green)">${EQ.filter(e=>e.estado==='bueno').length}</div>
        <div class="stat-sub">${EQ.length?Math.round(EQ.filter(e=>e.estado==='bueno').length/EQ.length*100):0}% del total</div>
      </div>
      <div class="stat-card" style="--accent-color:var(--amber)">
        <div class="stat-label">Costo en mantenimientos</div>
        <div class="stat-value" style="color:var(--amber);font-size:26px">$${(totalMantCost/1000).toFixed(0)}K</div>
        <div class="stat-sub">${MANTS.length} mantenimiento(s) histórico(s)</div>
      </div>
      <div class="stat-card" style="--accent-color:var(--violet)">
        <div class="stat-label">Tipos de equipos</div>
        <div class="stat-value" style="color:var(--violet)">${Object.keys(byTipo).length}</div>
        <div class="stat-sub">Categorías diferentes</div>
      </div>
    </div>
    <div class="rep-grid">
      <div class="card">
        <div class="card-header"><div class="card-title">Distribución por tipo</div></div>
        <div class="card-body card-body-scrollable">${sorted.map(([t,c])=>`
          <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid var(--border)">
            <div style="display:flex;align-items:center;gap:8px">${TIPO_ICON[t]||icon('caja')} <span style="font-size:13px">${escapeHtml(t)}</span></div>
            <div style="display:flex;align-items:center;gap:10px">
              <div style="width:100px;height:5px;background:var(--surface3);border-radius:3px;overflow:hidden">
                <div style="width:${Math.round(c/EQ.length*100)}%;height:100%;background:var(--blue);border-radius:3px"></div>
              </div>
              <span style="font-family:var(--font-d);font-weight:700;color:var(--text);min-width:24px;text-align:right">${c}</span>
            </div>
          </div>`).join('')}
        </div>
      </div>
      <div class="card">
        <div class="card-header"><div class="card-title">Últimos préstamos</div></div>
        <div class="card-body">${LOANS.slice(0,8).map(p=>`
          <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid var(--border)">
            <div><div style="font-size:13px;font-weight:600;color:var(--text)">${escapeHtml(p.equipo_nombre)}</div>
            <div style="font-size:11px;color:var(--text3)">${escapeHtml(p.usuario_nombre)}</div></div>
            <span class="bs ${bsClass(p.estado)}">${bsLabel(p.estado)}</span>
          </div>`).join('')||'<div class="empty"><p>Sin préstamos</p></div>'}
        </div>
      </div>
    </div>`;
}

/* ════════════════════════════════════════════════════
   MODAL CLOSE ON BACKDROP
════════════════════════════════════════════════════ */
document.querySelectorAll('.overlay').forEach(ov=>{
  ov.addEventListener('click',e=>{if(e.target===ov)ov.classList.remove('open')});
});

// Attach close handlers to all close buttons
document.querySelectorAll('.m-close').forEach(btn=>{
  btn.addEventListener('click',e=>{
    e.preventDefault();
    e.stopPropagation();
    const overlay=btn.closest('.overlay');
    if(overlay)overlay.classList.remove('open');
  });
});

// Attach close handlers to all Cancelar buttons
document.querySelectorAll('.modal-body .btn-ghost').forEach(btn=>{
  if(btn.textContent.trim()==='Cancelar'){
    btn.addEventListener('click',e=>{
      e.preventDefault();
      e.stopPropagation();
      const overlay=btn.closest('.overlay');
      if(overlay)overlay.classList.remove('open');
    });
  }
});

// Attach close handlers to Listo buttons (ovSignLink, ovReturnLink)
// Bug: onclick="close(...)" en inline handlers resuelve document.close(), no la función custom.
// Los botones X y Cancelar tienen addEventListener como fallback; Listo no lo tenía.
document.querySelectorAll('.modal-body .btn-primary').forEach(btn=>{
  if(btn.textContent.trim().includes('Listo')){
    btn.addEventListener('click',e=>{
      e.preventDefault();
      e.stopPropagation();
      const overlay=btn.closest('.overlay');
      if(overlay)overlay.classList.remove('open');
    });
  }
});

// Override open for hoja de vida add event button
document.querySelectorAll('[onclick="open(\'ovAddHV\')"]').forEach(b=>{
  b.setAttribute('onclick','open_ovAddHV()');
});

/* ════════════════════════════════════════════════════
   GENERA LINKS PÚBLICOS PARA FIRMA
════════════════════════════════════════════════════ */

async function showSignatureLinkModal(loanId){
  if(!loanId){
    toast('Error: ID de préstamo inválido','err');
    return;
  }

  try{
    const res=await api(`/api/prestamos/${loanId}/link-firma`);
    if(res.error){toast(res.error,'err');return;}
    const sigUrl=`${window.location.origin}/firma/${loanId}?token=${res.token}`;
    const urlInput=$('sigLinkUrl');
    if(urlInput){
      urlInput.value=sigUrl;
    }
    open('ovSignLink');
  }catch(e){
    toast('Error al preparar link de firma: '+e.message,'err');
  }
}

async function showReturnLinkModal(loanId){
  if(!loanId){
    toast('Error: ID de préstamo inválido','err');
    return;
  }

  try{
    const res=await api(`/api/prestamos/${loanId}/link-firma`);
    if(res.error){toast(res.error,'err');return;}
    const returnUrl=`${window.location.origin}/firma/${loanId}?tipo=devolucion&token=${res.token}`;
    const urlInput=$('returnLinkUrl');
    if(urlInput){
      urlInput.value=returnUrl;
    }
    open('ovReturnLink');
  }catch(e){
    toast('Error al preparar link de devolución: '+e.message,'err');
  }
}

function copySignatureLink(){
  const url=$('sigLinkUrl').value;
  navigator.clipboard.writeText(url).then(()=>{
    toast('Link copiado al portapapeles','ok');
  }).catch(err=>{
    toast('Error al copiar','err');
  });
}

function copyReturnLink(){
  const url=$('returnLinkUrl').value;
  navigator.clipboard.writeText(url).then(()=>{
    toast('Link copiado al portapapeles','ok');
  }).catch(err=>{
    toast('Error al copiar al portapapeles','err');
  });
}

function copyDesasignLink(){
  const url=$('desasignLink').value;
  navigator.clipboard.writeText(url).then(()=>{
    toast('Link copiado al portapapeles','ok');
  }).catch(err=>{
    toast('Error al copiar al portapapeles','err');
  });
}

function toggleUserMenu(){
  const menu=$('userMenu');
  menu.style.display=menu.style.display==='none'?'block':'none';
  document.addEventListener('click',function closeUserMenu(e){
    if(!e.target.closest('.user-pill')){
      menu.style.display='none';
      document.removeEventListener('click',closeUserMenu);
    }
  });
}

function openChangePasswordModal(){
  $('userMenu').style.display='none';
  $('cpCurrent').value='';
  $('cpNew').value='';
  $('cpConfirm').value='';
  open('ovChangePass');
}

async function saveChangePassword(){
  if(isSubmitting) return;

  const current_password=$('cpCurrent')?.value.trim()||'';
  const new_password=$('cpNew')?.value.trim()||'';
  const confirm_password=$('cpConfirm')?.value.trim()||'';

  if(!current_password){ toast('Falta: Contraseña actual','err'); return; }
  if(!new_password||new_password.length<6){ toast('La nueva contraseña debe tener al menos 6 caracteres','err'); return; }
  if(new_password!==confirm_password){ toast('Las contraseñas no coinciden','err'); return; }

  isSubmitting=true;
  const btn=$('saveChangePassBtn');
  btn.disabled=true;
  btn.textContent='Guardando...';

  try{
    const res=await api('/api/user/password','POST',{current_password,new_password});
    if(res.error){
      toast(res.error,'err');
    }else{
      close('ovChangePass');
      toast('Contraseña actualizada','ok');
    }
  } finally {
    isSubmitting=false;
    btn.disabled=false;
    btn.textContent='Guardar';
  }
}

/* ════════════════════════════════════════════════════
   ASIGNACIONES DE EQUIPOS
════════════════════════════════════════════════════ */
let selectedEquiposAsignacion={}; // {equipo_id: true, ...}

async function loadAsignaciones(){
  try{
    const res=await api('/api/asignaciones-equipos','GET');
    ASIGNACIONES=Array.isArray(res)?res:[];
    actualizarFiltrosAsignaciones();
    renderAsignaciones();
  }catch(err){
    ASIGNACIONES=[];
  }
}

function renderAsignaciones(){
  const search=$('srchAsig')?.value||'';
  const responsableFilter=parseInt($('ftAsigResponsableValue')?.value)||0;
  const equipoFilter=parseInt($('ftAsigEquipoValue')?.value)||0;
  const firmaFilter=$('ftAsigFirmaValue')?.value||'';
  const estadoFilter=$('ftAsigEstadoValue')?.value||'';
  const politicaFilter=$('ftAsigPoliticaValue')?.value||'';
  const fechaFilter=$('ftAsigFechaValue')?.value||'';

  // Búsqueda multi-campo en: equipo.nombre, equipo.serial, usuario.nombre, usuario.departamento
  let filtered=searchMultiField(ASIGNACIONES,search,SEARCH_FIELDS.asignaciones);

  // Filtros específicos (combinados con AND, igual que en el resto de páginas)
  filtered=filtered.filter(a=>{
    if(responsableFilter&&a.usuario_id!==responsableFilter)return false;
    if(equipoFilter&&a.equipo_id!==equipoFilter)return false;
    if(firmaFilter){
      const tieneEnt=!!a.firma_entrada_url;
      if(firmaFilter==='pendiente'&&tieneEnt)return false;
      if(firmaFilter==='firmado'&&!tieneEnt)return false;
    }
    if(estadoFilter&&a.estado!==estadoFilter)return false;
    if(politicaFilter){
      if(politicaFilter==='si'&&!a.politica_aceptada)return false;
      if(politicaFilter==='no'&&a.politica_aceptada)return false;
    }
    if(fechaFilter){
      const asigDate=a.fecha_asignacion?new Date(a.fecha_asignacion).toISOString().split('T')[0]:'';
      if(asigDate!==fechaFilter)return false;
    }
    return true;
  });

  // Aplicar filtros avanzados anidables
  filtered=applyAdvancedFilters('asignaciones',filtered);
  
  const {data:pageData,totalPages,currentPage:cp}=paginateArray(filtered,'asignaciones');
  
  // Renderizar tabla
  const tbody=$('asigTbody');
  tbody.innerHTML=pageData.map(a=>{
    const eq=a.equipo||{};
    const usr=a.usuario||{};
    const fechaAsig=a.fecha_asignacion?new Date(a.fecha_asignacion).toLocaleDateString('es-ES'):'—';
    const tieneEntrada=!!a.firma_entrada_url;
    const tieneSalida=!!a.firma_salida_url;
    
    return `<tr>
      <td><strong>${escapeHtml(eq.nombre)||'—'}</strong><br><small style="color:var(--text3)">${escapeHtml(eq.serial)||''}</small></td>
      <td>${escapeHtml(usr.nombre)||'—'}<br><small style="color:var(--text3)">${escapeHtml(usr.departamento)||''}</small></td>
      <td>${fechaAsig}</td>
      <td><span class="badge">${escapeHtml(a.estado_equipo_entrada)||'—'}</span></td>
      <td>${tieneEntrada?icon('check')+' Firmada':icon('reloj')+' Pendiente'}</td>
      <td><span style="font-weight:600;color:${a.politica_aceptada?'var(--green)':'var(--text3)'}">${a.politica_aceptada?icon('check')+' Aceptó':icon('reloj')+' Pendiente'}</span></td>
      <td><span class="badge ${a.estado==='abierta'?'badge-blue':'badge-green'}">${a.estado}</span></td>
      <td style="display:flex;gap:4px;flex-wrap:wrap">
        ${!tieneEntrada?`<button class="btn btn-primary btn-sm" onclick="generateSignLink(${a.id}, 'entrada')">Firmar Entrada</button>`:''}
        ${tieneEntrada?`<button class="btn btn-info btn-sm" onclick="viewSignature(${a.id}, 'entrada')"><svg class="icon icon-ver"><use href="#icon-ver"/></svg> Ver Firma</button>`:''}
        ${tieneEntrada&&!tieneSalida?`<button class="btn btn-teal btn-sm" onclick="generateSignLink(${a.id}, 'salida')">Devolver</button>`:''}
        ${tieneSalida?`<button class="btn btn-secondary btn-sm" onclick="viewSignature(${a.id}, 'salida')"><svg class="icon icon-ver"><use href="#icon-ver"/></svg> Ver Salida</button>`:''}
        ${tieneEntrada?`<button class="btn btn-ghost btn-sm" title="Descargar comprobante en PDF" onclick="exportarAsignacionPDF(${a.id})"><svg class="icon icon-exportar"><use href="#icon-exportar"/></svg> PDF</button>`:''}
        ${a.estado!=='desasignada'?`<button class="btn btn-danger btn-sm" onclick="deleteAsignacion(${a.id})" style="background:var(--error);color:white">Eliminar</button>`:''}
      </td>

    </tr>`;
  }).join('');
  
  // Renderizar paginación
  $('asigPaginationContainer').innerHTML=createPaginationControls(cp,totalPages,'asignaciones');
  
  // Actualizar contador
  $('asigCount').textContent=`${filtered.length} de ${ASIGNACIONES.length} asignación(es)`;
}

function showHistorialEquiposUsuario(usuarioId){
  const usr=USR.find(u=>u.id===usuarioId);
  if(!usr){toast('Responsable no encontrado','err');return;}
  $('histEquiposUsuarioSub').textContent=`Equipos que ha tenido asignados ${usr.nombre}`;

  const asigs=ASIGNACIONES.filter(a=>a.usuario_id===usuarioId)
    .sort((a,b)=>new Date(b.fecha_asignacion||0)-new Date(a.fecha_asignacion||0));

  if(!asigs.length){
    $('histEquiposUsuarioContent').innerHTML='<div class="empty"><div class="empty-icon"><svg class="icon"><use href="#icon-caja"/></svg></div><h3>Sin equipos asignados</h3><p>Este responsable no tiene equipos en su historial.</p></div>';
    open('ovHistorialEquiposUsuario');
    return;
  }

  // Sin bolita de emoji: el color del texto ya comunica el estado (igual que el sistema .bs)
  const ESTADO_INFO={
    abierta:{label:'En uso',color:'var(--green)'},
    cerrada:{label:'Devuelto',color:'var(--text3)'},
    desasignada:{label:'Desasignado',color:'var(--text3)'}
  };

  $('histEquiposUsuarioContent').innerHTML=asigs.map(a=>{
    const eq=a.equipo||{};
    const info=ESTADO_INFO[a.estado]||{label:a.estado||'—',color:'var(--text3)'};
    const fechaInicio=a.fecha_asignacion?fmtDate(a.fecha_asignacion):'—';
    const fechaFin=a.fecha_firma_desasignacion||a.fecha_firma_salida;
    return `<div style="display:flex;align-items:center;gap:12px;padding:12px;background:var(--surface2);border:1px solid var(--border);border-radius:10px">
      <div style="flex:1">
        <div style="font-weight:600;font-size:13px">${escapeHtml(eq.nombre)||'Equipo desconocido'}</div>
        <div style="font-size:11px;color:var(--text3)">${escapeHtml(eq.tipo_nombre||eq.tipo)||'—'} ${eq.serial?'· Serial: '+escapeHtml(eq.serial):''}</div>
        <div style="font-size:11px;color:var(--text3);margin-top:2px">Desde ${fechaInicio}${fechaFin?' · hasta '+fmtDate(fechaFin):''}</div>
      </div>
      <span style="font-size:12px;font-weight:600;color:${info.color};white-space:nowrap">${info.label}</span>
      ${a.firma_entrada_url?`<button class="btn btn-ghost btn-sm" title="Descargar comprobante en PDF" onclick="exportarAsignacionPDF(${a.id})"><svg class="icon icon-exportar"><use href="#icon-exportar"/></svg></button>`:''}
    </div>`;
  }).join('');
  open('ovHistorialEquiposUsuario');
}

async function exportarAsignacionPDF(asigId){
  try{
    const r=await fetch(`/api/asignaciones-equipos/${asigId}/exportar-pdf`,{credentials:'include'});
    if(!r.ok){
      const msg=await r.json().catch(()=>({}));
      toast(msg.error||'No se pudo generar el PDF','err');
      return;
    }
    const blob=await r.blob();
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;
    a.download=`asignacion_${asigId}_${TODAY}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('PDF generado','ok');
  }catch(e){
    toast('Error al generar el PDF: '+e.message,'err');
  }
}

function viewSignature(asigId, tipo){
  const asig = ASIGNACIONES.find(a => a.id === asigId);
  if (!asig) return;
  
  const firmaUrl = tipo === 'entrada' ? asig.firma_entrada_url : asig.firma_salida_url;
  if (!firmaUrl) {
    toast('No hay firma disponible', 'error');
    return;
  }
  
  const titulo = tipo === 'entrada' ? 'Firma de Entrada' : 'Firma de Salida';
  const container = document.createElement('div');
  container.id = 'firmaViewerContainer';
  container.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;z-index:9999;background:rgba(0,0,0,0.7)';
  container.innerHTML = `
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:0;max-width:600px;width:90%;max-height:80vh;display:flex;flex-direction:column">
      <div style="padding:16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">
        <h3 style="margin:0">${titulo}</h3>
        <button onclick="document.getElementById('firmaViewerContainer').remove()" style="background:none;border:none;font-size:24px;cursor:pointer;padding:0"><svg class="icon icon-cerrar"><use href="#icon-cerrar"/></svg></button>
      </div>
      <div style="flex:1;overflow:auto;padding:16px;text-align:center">
        <img src="${firmaUrl}" style="max-width:100%;max-height:100%;object-fit:contain;border:1px solid var(--border);border-radius:4px">
      </div>
      <div style="padding:12px;border-top:1px solid var(--border);display:flex;gap:8px;justify-content:flex-end">
        <a href="${firmaUrl}" target="_blank" class="btn btn-primary btn-sm"><svg class="icon icon-exportar"><use href="#icon-exportar"/></svg> Descargar</a>
        <button class="btn btn-ghost btn-sm" onclick="document.getElementById('firmaViewerContainer').remove()">Cerrar</button>
      </div>
    </div>
  `;
  document.body.appendChild(container);
}

function actualizarFiltrosAsignaciones(){
  // Llenar filtro de responsables
  const ftRespValue=$('ftAsigResponsableValue');
  if(ftRespValue){
    while(ftRespValue.options.length>1) ftRespValue.removeChild(ftRespValue.lastChild);
    
    const responsablesIds=new Set(ASIGNACIONES.map(a=>a.usuario_id).filter(Boolean));
    const responsables=USR.filter(u=>responsablesIds.has(u.id)).sort((a,b)=>a.nombre.localeCompare(b.nombre));
    
    responsables.forEach(u=>{
      const opt=document.createElement('option');
      opt.value=u.id;
      opt.textContent=u.nombre;
      ftRespValue.appendChild(opt);
    });
  }
  
  // Llenar filtro de equipos
  const ftEqValue=$('ftAsigEquipoValue');
  if(ftEqValue){
    while(ftEqValue.options.length>1) ftEqValue.removeChild(ftEqValue.lastChild);
    
    const equiposIds=new Set(ASIGNACIONES.map(a=>a.equipo_id).filter(Boolean));
    const equipos=EQ.filter(e=>equiposIds.has(e.id)).sort((a,b)=>a.nombre.localeCompare(b.nombre));
    
    equipos.forEach(e=>{
      const opt=document.createElement('option');
      opt.value=e.id;
      opt.textContent=e.nombre+' ('+( e.serial||'—')+')';
      ftEqValue.appendChild(opt);
    });
  }
}

function clearAsigFilters(){
  $('srchAsig').value='';
  $('ftAsigResponsableValue').value='';
  $('ftAsigEquipoValue').value='';
  $('ftAsigFirmaValue').value='';
  $('ftAsigEstadoValue').value='';
  $('ftAsigPoliticaValue').value='';
  $('ftAsigFechaValue').value='';
  currentPage['asignaciones']=1;
  renderAsignaciones();
}

function openAsignacionModal(){
  selectedEquiposAsignacion={};
  $('asigModalTitle').textContent='Nueva Asignación de Equipos';
  $('asigModalSub').textContent='Selecciona uno o varios equipos para asignar';
  
  // Llenar select de usuarios activos
  $('aUsr').innerHTML='<option value="">Seleccionar responsable…</option>'+USR.filter(u=>u.estado==='activo').map(u=>`<option value="${u.id}">${escapeHtml(u.nombre)} — ${escapeHtml(u.departamento)||''}</option>`).join('');
  
  // Limpiar búsqueda y campos
  $('aEqSearch').value='';
  $('aEstado').value='bueno';
  $('aNotas').value='';
  
  // Renderizar equipos disponibles
  filterEquiposAsignacion();
  updateAEqCount();
  
  open('ovAsignacion');
}

function updateAEqCount(){
  const count=Object.values(selectedEquiposAsignacion).filter(Boolean).length;
  $('aEqCount').textContent=count;
}

function toggleEquipoAsignacion(equipoId){
  selectedEquiposAsignacion[equipoId]=!selectedEquiposAsignacion[equipoId];
  const checkbox=document.querySelector(`input[data-eq-id="${equipoId}"]`);
  if(checkbox)checkbox.checked=selectedEquiposAsignacion[equipoId];
  updateAEqCount();
}

function filterEquiposAsignacion(){
  const q=$('aEqSearch').value.toLowerCase();
  const list=$('aEqList');
  
  // Excluir equipos que tienen asignación abierta Y responsable activo.
  // Si usuario_id es null, la asignación abierta es huérfana y el equipo debe poder reasignarse.
  const asignadosConResponsable=new Set(
    ASIGNACIONES.filter(a=>a.estado==='abierta').map(a=>a.equipo_id)
      .filter(eqId=>{const eq=EQ.find(e=>e.id===eqId);return eq&&eq.usuario_id;})
  );
  const equiposDisp=EQ.filter(e=>{
    const disp=(e.disponibilidad||'').toLowerCase();
    return !asignadosConResponsable.has(e.id)&&!disp.includes('retirado')&&!disp.includes('baja');
  });
  
  const filtered=equiposDisp.filter(e=>
    !q||e.nombre.toLowerCase().includes(q)||
    (e.marca||'').toLowerCase().includes(q)||
    (e.serial||'').toLowerCase().includes(q)||
    (e.tipo_nombre||'').toLowerCase().includes(q)
  );
  
  if(filtered.length===0){
    list.innerHTML='<div style="padding:12px;color:var(--text3);font-size:12px;text-align:center">No hay equipos disponibles</div>';
  }else{
    list.innerHTML=filtered.map(e=>`
      <div style="padding:6px 8px;border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center;cursor:pointer;transition:background 0.15s;background:${selectedEquiposAsignacion[e.id]?'var(--surface3)':'transparent'}" 
           onmouseover="this.style.background='var(--surface3)'" 
           onmouseout="this.style.background='${selectedEquiposAsignacion[e.id]?'var(--surface3)':'transparent'}'" 
           onclick="toggleEquipoAsignacion(${e.id})">
        <input type="checkbox" data-eq-id="${e.id}" ${selectedEquiposAsignacion[e.id]?'checked':''} style="cursor:pointer;margin:0;min-width:16px;width:16px;height:16px;flex-shrink:0">
        <div style="flex:1;min-width:0">
          <div style="font-size:12px;font-weight:600;color:var(--text);line-height:1.2">${escapeHtml(e.nombre)}</div>
          <div style="font-size:10px;color:var(--text3);line-height:1.2">${e.serial?'Serial: '+escapeHtml(e.serial):''} • ${escapeHtml(e.tipo_nombre)||''}</div>
        </div>
      </div>
    `).join('');
  }
}

function selectEquipoAsignacion(id,nombre){
  // Esta función ya no se usa (reemplazada por toggleEquipoAsignacion)
}

async function saveAsignacion(){
  if(isSubmitting){
    toast('Por favor espera…','info');
    return;
  }
  
  const usuario_id_str=$('aUsr').value;
  const estado_equipo=$('aEstado').value||'bueno';
  const notas=$('aNotas').value||'';
  
  // Validar usuario
  const usuario_id=parseInt(usuario_id_str,10);
  if(!usuario_id||isNaN(usuario_id)){
    toast('Selecciona un responsable','err');
    return;
  }
  
  // Obtener equipos seleccionados
  const equiposSeleccionados=Object.keys(selectedEquiposAsignacion).filter(id=>selectedEquiposAsignacion[id]).map(id=>parseInt(id,10));
  
  if(equiposSeleccionados.length===0){
    toast('Selecciona al menos un equipo','err');
    return;
  }
  
  isSubmitting=true;
  $('saveAsigBtn').disabled=true;
  $('saveAsigBtn').textContent=`Creando ${equiposSeleccionados.length} asignación(nes)…`;
  
  try{
    let successCount=0;
    let errorCount=0;
    const createdAsignacionIds=[];
    
    // Crear una asignación por cada equipo
    for(const equipo_id of equiposSeleccionados){
      const payload={
        equipo_id:equipo_id,
        usuario_id:usuario_id,
        estado_equipo:estado_equipo,
        notas:notas
      };
      
      const res=await api('/api/asignaciones-equipos','POST',payload);
      
      if(res.id){
        successCount++;
        createdAsignacionIds.push(res.id);
      }else{
        errorCount++;
      }
    }
    
    // Mostrar resultado
    if(successCount>0){
      close('ovAsignacion');
      toast(`${successCount} asignación(nes) creada(s) exitosamente${errorCount>0?' - '+errorCount+' errores':''} - Próximo paso: firmar entrada`,'ok');
      await Promise.all([_refreshAsigs(),_refreshEq()]);DASH=computeDash();
      renderAsignaciones();
      renderDashboard();
    }else{
      toast(`No se pudo crear ninguna asignación`,'err');
    }
  }catch(err){
    toast(err.message||'Error creando asignaciones','err');
  }finally{
    isSubmitting=false;
    $('saveAsigBtn').disabled=false;
    $('saveAsigBtn').textContent='Crear asignaciones';
  }
}



function viewAsignacionDetail(asigId){
  const asig=ASIGNACIONES.find(a=>a.id===asigId);
  if(!asig){
    toast('Asignación no encontrada','error');
    return;
  }
  
  const eq=asig.equipo||{};
  const usr=asig.usuario||{};
  
  // Formatear fechas
  const fecAsig = asig.fecha_asignacion ? new Date(asig.fecha_asignacion).toLocaleDateString('es-ES', {year:'numeric', month:'long', day:'numeric', hour:'2-digit', minute:'2-digit'}) : '—';
  const fecDesasig = asig.fecha_firma_desasignacion ? new Date(asig.fecha_firma_desasignacion).toLocaleDateString('es-ES', {year:'numeric', month:'long', day:'numeric', hour:'2-digit', minute:'2-digit'}) : '—';
  const fecFirmaEntrada = asig.fecha_firma_entrada ? new Date(asig.fecha_firma_entrada).toLocaleDateString('es-ES', {year:'numeric', month:'long', day:'numeric', hour:'2-digit', minute:'2-digit'}) : '—';
  const fecFirmaSalida = asig.fecha_firma_salida ? new Date(asig.fecha_firma_salida).toLocaleDateString('es-ES', {year:'numeric', month:'long', day:'numeric', hour:'2-digit', minute:'2-digit'}) : '—';
  
  let html = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px">
      <div>
        <strong style="color:var(--text3);font-size:11px;text-transform:uppercase">Equipo</strong>
        <div style="margin-top:4px;font-weight:600">${escapeHtml(eq.nombre)||'—'}</div>
      </div>
      <div>
        <strong style="color:var(--text3);font-size:11px;text-transform:uppercase">Responsable</strong>
        <div style="margin-top:4px;font-weight:600">${escapeHtml(usr.nombre)||'—'}</div>
      </div>
      <div>
        <strong style="color:var(--text3);font-size:11px;text-transform:uppercase">${icon('calendario')} Fecha Asignación</strong>
        <div style="margin-top:4px">${fecAsig}</div>
      </div>
      <div>
        <strong style="color:var(--text3);font-size:11px;text-transform:uppercase">${icon('firma')} Firma Entrada</strong>
        <div style="margin-top:4px;color:${asig.fecha_firma_entrada?'var(--green)':'var(--text3)'};">${fecFirmaEntrada}</div>
      </div>
      <div>
        <strong style="color:var(--text3);font-size:11px;text-transform:uppercase">${icon('exportar')} Firma Salida</strong>
        <div style="margin-top:4px;color:${asig.fecha_firma_salida?'var(--green)':'var(--text3)'};">${fecFirmaSalida}</div>
      </div>
      <div>
        <strong style="color:var(--text3);font-size:11px;text-transform:uppercase">${icon('repetir')} Desasignada</strong>
        <div style="margin-top:4px;color:${asig.fecha_firma_desasignacion?'var(--green)':'var(--amber)'};">${fecDesasig}</div>
      </div>
    </div>
    
    <div style="background:var(--surface2);padding:12px;border-radius:6px;margin-top:12px">
      <strong style="color:var(--text3);font-size:11px;text-transform:uppercase">Estado</strong>
      <div style="margin-top:8px">
        <span class="badge" style="background:${asig.estado==='desasignada'?'var(--red)':asig.estado==='cerrada'?'var(--amber)':'var(--green)'};color:white;padding:4px 8px;border-radius:4px">
          ${asig.estado==='desasignada'?'Desasignada':asig.estado==='cerrada'?'Cerrada':'Abierta'}
        </span>
      </div>
    </div>
  `;
  
  $('asignacionDetContent').innerHTML = html;
  open('ovAsignacionDet');
}



async function deleteAsignacion(asigId){
  if(!confirm('¿Eliminar esta asignación permanentemente? Se borrará el registro completo y todo su historial.'))return;
  
  try{
    const res=await fetch(`/api/asignaciones-equipos/${asigId}`,{
      method:'DELETE',
      credentials:'include'
    });
    
    if(res.ok){
      toast('Asignación eliminada permanentemente del sistema','ok');
      await Promise.all([_refreshAsigs(),_refreshEq()]);DASH=computeDash();
      renderEq();
      renderAsignaciones();
    }else{
      const err=await res.json();
      toast(err.error||'Error al eliminar la asignación','err');
    }
  }catch(err){
    toast(err.message||'Error en la eliminación','err');
  }
}


async function generateSignLink(asigId, tipo) {
  if(!asigId) return;
  const res=await api(`/api/asignaciones-equipos/${asigId}/link-firma`);
  if(res.error){toast(res.error,'err');return;}

  const baseUrl = window.location.origin;
  const signLink = `${baseUrl}/firma/${asigId}?doc=asignacion&tipo=${tipo}&token=${res.token}`;

  navigator.clipboard.writeText(signLink).then(() => {
    toast(`Link de ${tipo === 'entrada' ? 'recepción' : 'devolución'} copiado al portapapeles`, 'ok');
  }).catch(err => {
    toast('Error al copiar al portapapeles', 'err');
  });
}

async function unassignAsignacion(asigId){
  if(!confirm('Desasignar este equipo del responsable? Se generará un enlace de firma para confirmar la desasignación.'))return;
  
  try{
    // Obtener datos de la asignación para saber el equipo
    const asig = ASIGNACIONES.find(a => a.id === asigId);
    if(!asig){
      toast('Asignación no encontrada','err');
      return;
    }
    
    // Guardar el equipo_id para usarlo después
    window.equipoDesasignadoId = asig.equipo_id;

    const res=await api(`/api/asignaciones-equipos/${asigId}/link-firma`);
    if(res.error){toast(res.error,'err');return;}

    // Mostrar modal con enlace de firma para desasignación
    const desasigUrl=`${window.location.origin}/firma/${asigId}?doc=asignacion&tipo=desasignacion&token=${res.token}`;
    const urlInput=$('desasignLink');
    if(urlInput){
      urlInput.value=desasigUrl;
    }
    open('ovDesasignLink');
  }catch(err){
    toast(err.message||'Error generando enlace de desasignación','err');
  }
}

async function completeDesasignAndAssign(){
  close('ovDesasignLink');
  
  // Mostrar feedback mientras se refrescan datos
  try {
    toast('Refrescando datos...', 'info');
    await Promise.all([_refreshAsigs(),_refreshEq()]);DASH=computeDash();
    
    // Abrir modal de nueva asignación
    openAsignacionModal();
    
    // Pre-seleccionar el equipo que se acaba de desasignar
    if(window.equipoDesasignadoId){
      selectedEquiposAsignacion[window.equipoDesasignadoId] = true;
      
      // Actualizar UI
      const checkbox = document.querySelector(`input[data-eq-id="${window.equipoDesasignadoId}"]`);
      if(checkbox) checkbox.checked = true;
      updateAEqCount();
      
      // Scroll al equipo seleccionado
      const equipoEl = document.querySelector(`input[data-eq-id="${window.equipoDesasignadoId}"]`);
      if(equipoEl) equipoEl.scrollIntoView({behavior: 'smooth', block: 'nearest'});
      
      // Limpiar la variable
      window.equipoDesasignadoId = null;
      
      toast('Equipo disponible para reasignar', 'ok');
    }
  } catch(err) {
    toast('Error al refrescar datos: ' + err.message, 'err');
  }
}

/* ════════════════════════════════════════════════════
   SCANNER QR / BARCODE
════════════════════════════════════════════════════ */
let _html5Scanner=null;

async function openScanner(){
  open('ovScanner');
  $('scanStatus').textContent='Iniciando cámara…';
  if(!await loadLib('qrcode')){
    $('scanStatus').textContent='Librería de escáner no disponible';
    return;
  }
  // Esperar a que el modal sea visible antes de iniciar la cámara
  await new Promise(r=>setTimeout(r,200));
  _html5Scanner=new Html5Qrcode('scannerRegion');
  const _scanConfig={fps:25,qrbox:{width:240,height:90},experimentalFeatures:{useBarCodeDetectorIfSupported:true}};
  if(typeof Html5QrcodeSupportedFormats!=='undefined'){
    _scanConfig.formatsToSupport=[Html5QrcodeSupportedFormats.CODE_128,Html5QrcodeSupportedFormats.QR_CODE];
  }
  try{
    await _html5Scanner.start(
      {facingMode:'environment'},
      _scanConfig,
      (text)=>_onScanSuccess(text),
      ()=>{}
    );
    $('scanStatus').textContent='Apunta al código del equipo';
  }catch(err){
    $('scanStatus').textContent='Sin acceso a cámara: '+(err.message||err);
    _html5Scanner=null;
  }
}

async function closeScanner(){
  if(_html5Scanner){
    try{
      if(_html5Scanner.isScanning)await _html5Scanner.stop();
      _html5Scanner.clear();
    }catch{}
    _html5Scanner=null;
  }
  const region=$('scannerRegion');
  if(region)region.innerHTML='';
  $('scanStatus').textContent='';
  close('ovScanner');
}

function _onScanSuccess(text){
  closeScanner();
  try{
    let targetId=null;
    try{
      const url=new URL(text);
      const m=url.pathname.match(/\/equipo\/(\d+)/);
      if(m)targetId=parseInt(m[1]);
    }catch{
      if(/^\d+$/.test(text.trim()))targetId=parseInt(text.trim());
    }
    if(!targetId){toast('Código no reconocido como equipo','err');return;}
    nav('equipos');
    const eq=EQ.find(e=>e.id===targetId);
    if(eq){toast(`Equipo encontrado: ${eq.nombre}`,'ok');editEq(targetId);}
    else toast('Equipo no encontrado en inventario','err');
  }catch{
    toast('Error al procesar el código','err');
  }
}

/* ════════════════════════════════════════════════════
   ETIQUETAS
════════════════════════════════════════════════════ */
const LABELS_PER_PAGE=108;
let _labelsPage=0;

function getLabelLogoUrl(){return localStorage.getItem('label_logo_url')||'';}

function saveLabelLogo(){
  const url=($('labelLogoUrl').value||'').trim();
  if(url)localStorage.setItem('label_logo_url',url);
  else localStorage.removeItem('label_logo_url');
  renderEtiquetas();
  toast('Logo actualizado','ok');
}

function clearLabelLogo(){
  localStorage.removeItem('label_logo_url');
  const inp=$('labelLogoUrl');if(inp)inp.value='';
  const prev=$('labelLogoPreview');if(prev){prev.style.display='none';prev.src='';}
  renderEtiquetas();
}

function updateLabelLogoPreview(){
  const url=($('labelLogoUrl').value||'').trim();
  const prev=$('labelLogoPreview');
  if(!prev)return;
  if(url){prev.src=url;prev.style.display='block';}
  else{prev.style.display='none';prev.src='';}
}

function _labelCardHtml(eq,logoUrl){
  const serial=eq.serial||eq.serialno||'—';
  const logoHtml=logoUrl
    ?`<img src="${logoUrl}" class="label-logo-img" alt="" onerror="this.style.display='none'">`
    :`<div class="label-logo-empty"></div>`;
  return`<div class="label-card">
    <div class="label-left">${logoHtml}</div>
    <div class="label-right"><svg id="lqr-${eq.id}" class="label-bc"></svg><div class="label-serial">${escapeHtml(serial)}</div></div>
  </div>`;
}

function openGenerarReservaModal(){
  const sel=$('reservaTipoId');
  const conPrefijo=TIPOS.filter(t=>t.serial_prefix);
  if(!conPrefijo.length){
    toast('Ningún tipo de equipo tiene prefijo de serial configurado (asígnalo en Tipos de Equipos)','err');
    return;
  }
  sel.innerHTML=conPrefijo.map(t=>`<option value="${t.id}">${t.nombre} (${t.serial_prefix})</option>`).join('');
  $('reservaCantidad').value=50;
  updateReservaUltimoSerial();
  open('ovGenerarReserva');
}

function updateReservaUltimoSerial(){
  const tipoId=parseInt($('reservaTipoId').value,10);
  const tipo=TIPOS.find(t=>t.id===tipoId);
  const out=$('reservaUltimoSerial');
  if(!tipo||!tipo.serial_prefix){out.textContent='';return;}
  const prefix=tipo.serial_prefix.toUpperCase();
  const patron=new RegExp(`^${prefix}(\\d+)$`,'i');
  const nums=EQ.map(e=>e.serial||'').map(s=>patron.exec(s)).filter(Boolean).map(m=>parseInt(m[1],10));
  const ultimo=nums.length?Math.max(...nums):0;
  const siguiente=String(ultimo+1).padStart(4,'0');
  out.textContent=ultimo
    ?`Último serial usado: ${prefix}${String(ultimo).padStart(4,'0')} → se generará desde ${prefix}${siguiente}`
    :`Sin seriales de este tipo todavía → se generará desde ${prefix}${siguiente}`;
}

async function saveGenerarReserva(){
  const tipo_id=$('reservaTipoId').value;
  const cantidad=parseInt($('reservaCantidad').value,10);
  if(!tipo_id){toast('Selecciona un tipo de equipo','err');return;}
  if(!cantidad||cantidad<1){toast('Cantidad inválida','err');return;}
  const res=await api('/api/etiquetas/generar-reserva','POST',{tipo_id,cantidad});
  if(res.error){toast(res.error,'err');return;}
  toast(`${res.creados} etiquetas de reserva generadas (${res.primer_serial} → ${res.ultimo_serial})`,'ok');
  close('ovGenerarReserva');
  const eqs=await api('/api/equipos');
  if(!eqs.error&&Array.isArray(eqs))EQ=eqs;
  renderEtiquetas();
}

function renderEtiquetas(){
  const grid=$('etiquetasGrid');
  const pag=$('etiquetasPagination');
  if(!grid)return;

  // Sincronizar campo de URL con localStorage
  const storedLogo=getLabelLogoUrl();
  const inp=$('labelLogoUrl');
  if(inp&&!inp.value&&storedLogo){inp.value=storedLogo;updateLabelLogoPreview();}

  if(!EQ.length){
    grid.innerHTML='<p style="color:var(--text3);text-align:center;padding:40px 0;grid-column:1/-1">No hay equipos cargados.</p>';
    if(pag)pag.innerHTML='';
    return;
  }
  const total=EQ.length;
  const totalPages=Math.ceil(total/LABELS_PER_PAGE);
  if(_labelsPage>=totalPages)_labelsPage=totalPages-1;
  if(_labelsPage<0)_labelsPage=0;
  const start=_labelsPage*LABELS_PER_PAGE;
  const pageEqs=EQ.slice(start,start+LABELS_PER_PAGE);

  grid.innerHTML=pageEqs.map(eq=>_labelCardHtml(eq,storedLogo)).join('');

  if(pag){
    pag.innerHTML=`
      <button class="btn btn-ghost btn-sm" onclick="_labelsNav(-1)" ${_labelsPage===0?'disabled':''}><svg class="icon icon-flecha icon-flip"><use href="#icon-flecha"/></svg> Anterior</button>
      <span style="font-size:13px;color:var(--text3)">Pág. ${_labelsPage+1}/${totalPages} &nbsp;·&nbsp; ${start+1}–${Math.min(start+LABELS_PER_PAGE,total)} de ${total}</span>
      <button class="btn btn-ghost btn-sm" onclick="_labelsNav(1)" ${_labelsPage>=totalPages-1?'disabled':''}>Siguiente <svg class="icon icon-flecha"><use href="#icon-flecha"/></svg></button>`;
  }

  // Los códigos se pintan cuando la librería termina de cargar; el HTML de las
  // tarjetas ya está en pantalla, así que la lista no espera por la descarga.
  loadLib('barcode').then(ok=>{
    if(!ok)return;
    pageEqs.forEach(eq=>{
      const el=$(`lqr-${eq.id}`);
      if(!el)return;
      try{JsBarcode(el,String(eq.serial||eq.serialno||eq.id),{format:'CODE128',width:1.2,height:18,displayValue:false,margin:1});}catch{}
    });
  });
}

function _labelsNav(dir){
  _labelsPage+=dir;
  renderEtiquetas();
  window.scrollTo(0,0);
}

const _LABEL_PRINT_CSS=`*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;background:#fff}.pg{width:216mm;height:279mm;padding:5mm;display:grid;grid-template-columns:repeat(6,30mm);gap:1.5mm;align-content:start;page-break-after:always}.pg:last-child{page-break-after:avoid}.lc{border:1px solid #ccc;border-radius:2px;padding:1mm;height:13mm;display:flex;flex-direction:row;align-items:center;gap:1mm;overflow:hidden}.lft{flex-shrink:0;width:20%;display:flex;align-items:center;justify-content:center}.ll{max-width:100%;max-height:14px;object-fit:contain;display:block}.le{width:10px;height:10px;border:1px dashed #bbb;border-radius:2px}.lrt{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}.lb svg{width:100%!important;height:auto!important;display:block}.ls{font-size:8px;font-family:monospace;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#222}@page{size:letter;margin:0}`;

function _buildLabelPageHTML(eqs){
  const logoUrl=getLabelLogoUrl();
  const logoHtml=logoUrl?`<img src="${logoUrl}" class="ll" alt="">`:`<div class="le"></div>`;
  const getBC=(id)=>{
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.style.cssText='position:absolute;left:-9999px;top:-9999px';
    document.body.appendChild(svg);
    try{JsBarcode(svg,String(id),{format:'CODE128',width:1.0,height:16,displayValue:false,margin:1});}catch{}
    const xml=new XMLSerializer().serializeToString(svg);
    document.body.removeChild(svg);
    return xml;
  };
  return`<div class="pg">${eqs.map(eq=>`<div class="lc"><div class="lft">${logoHtml}</div><div class="lrt"><div class="lb">${getBC(eq.serial||eq.serialno||eq.id)}</div><div class="ls">${escapeHtml(eq.serial||eq.serialno)||'—'}</div></div></div>`).join('')}</div>`;
}

function _openPrintWindow(bodyHTML,css=_LABEL_PRINT_CSS,title='Etiquetas'){
  const iframe=document.createElement('iframe');
  iframe.style.cssText='position:absolute;left:-9999px;top:-9999px;width:0;height:0;border:none';
  document.body.appendChild(iframe);
  const doc=iframe.contentDocument||iframe.contentWindow.document;
  doc.open();
  doc.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${escapeHtml(title)}</title><style>${css}</style></head><body>${bodyHTML}</body></html>`);
  doc.close();
  setTimeout(()=>{
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(()=>document.body.removeChild(iframe),2000);
  },400);
}

async function printEtiquetas(){
  if(!await loadLib('barcode')){toast('Librería barcode no disponible','err');return;}
  const start=_labelsPage*LABELS_PER_PAGE;
  const eqs=EQ.slice(start,start+LABELS_PER_PAGE);
  if(!eqs.length){toast('Sin etiquetas en esta página','err');return;}
  _openPrintWindow(_buildLabelPageHTML(eqs));
}

async function printAllEtiquetas(){
  if(!await loadLib('barcode')){toast('Librería barcode no disponible','err');return;}
  const PER=108;
  toast('Generando etiquetas…','info');
  const body=Array.from({length:Math.ceil(EQ.length/PER)},(_,pi)=>
    _buildLabelPageHTML(EQ.slice(pi*PER,(pi+1)*PER))
  ).join('');
  _openPrintWindow(body);
}

/* ── Etiquetas por rango ──────────────────────────────
   Genera un PDF con los seriales desde–hasta de una sección (prefijo) sin crear
   equipos en la base: sirve para imprimir por adelantado y para reimprimir.
   Se arma en el navegador para no cargar el servidor con lotes grandes. */
const MAX_ETIQUETAS_RANGO=5000;
const MAX_NUMERO_SERIAL=99999;
// Medidas en mm: misma hoja que _LABEL_PRINT_CSS (carta, 6 × 18 = LABELS_PER_PAGE).
const HOJA_ETIQUETAS={margen:5,cols:6,ancho:30,alto:13,sep:1.5};

/* Varios tipos pueden compartir prefijo; la numeración es una sola por prefijo. */
function _seccionesEtiquetas(){
  const porPrefijo=new Map();
  TIPOS.forEach(t=>{
    const prefijo=(t.serial_prefix||'').trim().toUpperCase();
    if(!prefijo)return;
    if(!porPrefijo.has(prefijo))porPrefijo.set(prefijo,[]);
    porPrefijo.get(prefijo).push(t.nombre);
  });
  return [...porPrefijo].map(([prefijo,nombres])=>({prefijo,nombres})).sort((a,b)=>a.prefijo.localeCompare(b.prefijo));
}

function _serialEtiqueta(prefijo,num){return prefijo+String(num).padStart(4,'0');}

function openRangoEtiquetasModal(){
  const secciones=_seccionesEtiquetas();
  if(!secciones.length){
    toast('Ningún tipo de equipo tiene prefijo de serial configurado (asígnalo en Tipos de Equipos)','err');
    return;
  }
  $('rangoSeccion').innerHTML='<option value="">Todas las secciones</option>'+secciones.map(s=>
    `<option value="${escapeHtml(s.prefijo)}">${escapeHtml(s.prefijo)} — ${escapeHtml(s.nombres.join(', '))}</option>`).join('');
  $('rangoSeccion').value=secciones[0].prefijo;
  _pintarLogoRango();
  updateRangoResumen();
  open('ovRangoEtiquetas');
}

/* Logo subido desde el computador para el PDF por rango. Se guarda en este navegador
   y tiene prioridad sobre la URL de "Logo empresa", que puede no permitir su lectura. */
const LOGO_RANGO_KEY='label_logo_archivo';
function _logoRangoUrl(){return localStorage.getItem(LOGO_RANGO_KEY)||getLabelLogoUrl();}

function _pintarLogoRango(){
  const url=_logoRangoUrl();
  const prev=$('rangoLogoPreview');
  if(url)prev.src=url;else prev.removeAttribute('src');
  prev.style.display=url?'block':'none';
  $('rangoLogoQuitar').style.display=localStorage.getItem(LOGO_RANGO_KEY)?'':'none';
  $('rangoLogoSubir').textContent=url?'Cambiar logo':'Añadir logo';
}

async function subirLogoRango(input){
  const archivo=input.files[0];
  input.value='';
  if(!archivo)return;
  const url=URL.createObjectURL(archivo);
  try{
    const logo=await _logoParaPdf(url);
    localStorage.setItem(LOGO_RANGO_KEY,logo.data);
    _pintarLogoRango();
    toast('Logo añadido','ok');
  }catch{
    toast('No se pudo usar esa imagen. Prueba con un PNG o JPG','err');
  }finally{
    URL.revokeObjectURL(url);
  }
}

function quitarLogoRango(){
  localStorage.removeItem(LOGO_RANGO_KEY);
  _pintarLogoRango();
}

/* Lee y valida el formulario. Devuelve {error} o {prefijos,desde,hasta,total}. */
function _leerRangoEtiquetas(){
  const desde=Number($('rangoDesde').value);
  const hasta=Number($('rangoHasta').value);
  if(!Number.isInteger(desde)||!Number.isInteger(hasta)||desde<1||hasta<1)return{error:'Escribe números enteros desde 1'};
  if(hasta<desde)return{error:'El número final debe ser mayor o igual al inicial'};
  if(hasta>MAX_NUMERO_SERIAL)return{error:`El número máximo es ${MAX_NUMERO_SERIAL}`};
  const porSeccion=hasta-desde+1;
  if(porSeccion>MAX_ETIQUETAS_RANGO)return{error:`Máximo ${MAX_ETIQUETAS_RANGO} etiquetas por sección en cada descarga`};
  const elegido=$('rangoSeccion').value;
  const prefijos=elegido?[elegido]:_seccionesEtiquetas().map(s=>s.prefijo);
  return{prefijos,desde,hasta,porSeccion,total:porSeccion*prefijos.length};
}

function updateRangoResumen(){
  const out=$('rangoResumen');
  const r=_leerRangoEtiquetas();
  $('btnRangoEtiquetas').disabled=!!r.error;
  if(r.error){out.textContent=r.error;return;}
  const hojas=Math.ceil(r.porSeccion/LABELS_PER_PAGE)*r.prefijos.length;
  const muestra=r.prefijos.length===1
    ?`${_serialEtiqueta(r.prefijos[0],r.desde)} → ${_serialEtiqueta(r.prefijos[0],r.hasta)}`
    :`${r.prefijos.join(', ')}: ${_serialEtiqueta('',r.desde)} → ${_serialEtiqueta('',r.hasta)} cada una`;
  out.textContent=`${muestra} · ${r.total} etiquetas · ${hojas} hojas tamaño carta`;
}

/* Descarga el logo y lo reduce a PNG. Lanza si el servidor del logo no permite leerlo. */
async function _logoParaPdf(url){
  const img=new Image();
  img.crossOrigin='anonymous';
  img.src=url;
  await img.decode();
  const w=img.naturalWidth||300,h=img.naturalHeight||300;
  const escala=Math.min(1,300/Math.max(w,h));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(w*escala));
  canvas.height=Math.max(1,Math.round(h*escala));
  canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
  return{data:canvas.toDataURL('image/png'),proporcion:canvas.width/canvas.height};
}

/* Código de barras a todo el ancho; debajo, centrados, el logo y el serial. */
function _dibujarEtiquetaPdf(doc,serial,x,y,logo){
  const {ancho,alto}=HOJA_ETIQUETAS;
  doc.roundedRect(x,y,ancho,alto,0.5,0.5,'S');
  const codigo={};
  JsBarcode(codigo,serial,{format:'CODE128'});
  const bits=codigo.encodings.map(e=>e.data).join('');
  // Margen blanco de 8 módulos a cada lado para que el lector encuentre el código.
  const modulo=(ancho-1)/(bits.length+16);
  const inicio=x+0.5+8*modulo;
  for(const m of bits.matchAll(/1+/g))doc.rect(inicio+m.index*modulo,y+1,m[0].length*modulo,5.8,'F');

  const centroFila=y+9.85;
  const anchoTexto=doc.getTextWidth(serial);
  let izq=x+(ancho-anchoTexto)/2;
  if(logo){
    const sep=1.2;
    const anchoMax=Math.min(13.5,ancho-2-sep-anchoTexto);
    const h=Math.min(5.2,anchoMax/logo.proporcion),w=h*logo.proporcion;
    izq=x+(ancho-w-sep-anchoTexto)/2;
    doc.addImage(logo.data,'PNG',izq,centroFila-h/2,w,h,'logo');
    izq+=w+sep;
  }
  doc.text(serial,izq,centroFila+0.9);
}

/* Montserrat Bold en base64 para incrustarla en el PDF; se descarga una sola vez. */
let _montserratPdf=null;
async function _fuenteMontserratPdf(){
  if(_montserratPdf)return _montserratPdf;
  const r=await fetch('/static/fonts/Montserrat-Bold.ttf');
  if(!r.ok)throw new Error('no se pudo cargar la tipografía Montserrat');
  const blob=await r.blob();
  const dataUrl=await new Promise((ok,mal)=>{
    const lector=new FileReader();
    lector.onload=()=>ok(lector.result);
    lector.onerror=()=>mal(lector.error);
    lector.readAsDataURL(blob);
  });
  return _montserratPdf=dataUrl.slice(dataUrl.indexOf(',')+1);
}

async function _pdfEtiquetasRango({prefijos,desde,hasta},logo,onProgreso){
  const {margen,cols,ancho,alto,sep}=HOJA_ETIQUETAS;
  const doc=new jspdf.jsPDF({unit:'mm',format:'letter',compress:true});
  doc.addFileToVFS('Montserrat-Bold.ttf',await _fuenteMontserratPdf());
  doc.addFont('Montserrat-Bold.ttf','Montserrat','bold');
  doc.setFont('Montserrat','bold');
  doc.setFontSize(8);
  doc.setLineWidth(0.15);
  doc.setDrawColor(190);
  doc.setFillColor(0);
  let primera=true;
  for(const prefijo of prefijos){
    for(let num=desde;num<=hasta;num++){
      const pos=(num-desde)%LABELS_PER_PAGE;
      if(pos===0){
        if(!primera)doc.addPage();
        primera=false;
        onProgreso(prefijo,num);
        await new Promise(r=>setTimeout(r));  // deja respirar a la interfaz
      }
      _dibujarEtiquetaPdf(doc,_serialEtiqueta(prefijo,num),
        margen+(pos%cols)*(ancho+sep),margen+Math.floor(pos/cols)*(alto+sep),logo);
    }
  }
  return doc;
}

async function descargarEtiquetasRango(){
  const r=_leerRangoEtiquetas();
  if(r.error){toast(r.error,'err');return;}
  const btn=$('btnRangoEtiquetas');
  const original=btn.innerHTML;
  btn.disabled=true;btn.textContent='Generando…';
  try{
    const libs=await Promise.all([loadLib('barcode'),loadLib('jspdf')]);
    if(!libs.every(Boolean)){toast('No se pudo cargar la librería para generar el PDF','err');return;}
    let logo=null;
    const logoUrl=_logoRangoUrl();
    if(logoUrl){
      try{logo=await _logoParaPdf(logoUrl);}
      catch{if(!confirm('No se pudo incluir el logo en el PDF (el sitio donde está la imagen no lo permite). Puedes subirlo con «Cambiar logo». ¿Descargar las etiquetas sin logo?'))return;}
    }
    const doc=await _pdfEtiquetasRango(r,logo,(prefijo,num)=>{btn.textContent=`Generando ${_serialEtiqueta(prefijo,num)}…`;});
    const nombre=r.prefijos.length===1?r.prefijos[0]:'todas';
    doc.save(`etiquetas_${nombre}_${_serialEtiqueta('',r.desde)}-${_serialEtiqueta('',r.hasta)}.pdf`);
    toast(`PDF generado con ${r.total} etiquetas`,'ok');
    close('ovRangoEtiquetas');
  }catch(e){
    toast('Error al generar el PDF: '+e.message,'err');
  }finally{
    btn.disabled=false;btn.innerHTML=original;
  }
}

/* ════════════════════════════════════════════════════
   BOOT
════════════════════════════════════════════════════ */
init();