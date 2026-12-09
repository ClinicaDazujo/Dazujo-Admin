let GASTOS = [];
let INGRESOS = [];
let SUCURSALES = [];

const CHARTS = {};

const TAMANO_PAGINA_INGRESOS = 10;
let ingresosPaginaActual = 1;

let ultimaTendencia = null;

const fmtMoneda = (n) => Number(n || 0).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const fmtPct = (n) => (n === null || n === undefined || !isFinite(n) ? '-' : `${(n * 100).toFixed(1)}%`);

async function exportarExcelConGraficas(url, payload, nombreArchivo, boton) {
  const textoOriginal = boton.textContent;
  boton.disabled = true;
  boton.textContent = 'Generando...';
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert(data.error || 'Ocurrio un error al generar el Excel.');
      return;
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = objectUrl;
    enlace.download = `${nombreArchivo}.xlsx`;
    enlace.click();
    URL.revokeObjectURL(objectUrl);
  } finally {
    boton.disabled = false;
    boton.textContent = textoOriginal;
  }
}

function mesActual() {
  const hoy = new Date();
  return `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`;
}

function mesAnterior(mes) {
  const [y, m] = mes.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function ultimosMeses(mesFinal, cantidad) {
  const meses = [];
  let actual = mesFinal;
  for (let i = 0; i < cantidad; i++) {
    meses.unshift(actual);
    actual = mesAnterior(actual);
  }
  return meses;
}

function mesSiguiente(mes) {
  const [y, m] = mes.split('-').map(Number);
  const d = new Date(y, m, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function rangoMeses(mesInicio, mesFin) {
  let inicio = mesInicio;
  let fin = mesFin;
  if (inicio > fin) [inicio, fin] = [fin, inicio];

  const meses = [];
  let actual = inicio;
  let tope = 0;
  while (actual <= fin && tope < 240) {
    meses.push(actual);
    actual = mesSiguiente(actual);
    tope++;
  }
  return meses;
}

function nombreMes(mes) {
  const [y, m] = mes.split('-').map(Number);
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('es-MX', { month: 'short', year: 'numeric' });
}

// Resumen de gastos del mes con las reglas de reparto (ver reparto.js). Se
// guarda en memoria porque el tablero, la tendencia y las alertas lo piden
// muchas veces; se limpia cada vez que se recargan gastos o ingresos.
const CACHE_RESUMEN = new Map();
function resumenDelMes(mes) {
  const clave = `${marcaActual()}|${mes}`;
  if (!CACHE_RESUMEN.has(clave)) CACHE_RESUMEN.set(clave, resumenGastosMes(GASTOS, INGRESOS, mes, marcaActual()));
  return CACHE_RESUMEN.get(clave);
}

// Gasto operativo de la clinica: directo + su parte de Administracion.
function gastoDeSucursalEnMes(sucursal, mes) {
  return gastoDeClinica(resumenDelMes(mes), sucursal);
}

// Gasto operativo total del mes (incluye Administracion completa, sin
// gastos de direccion).
function gastoTotalEnMes(mes, sucursal) {
  if (sucursal) return gastoDeSucursalEnMes(sucursal, mes);
  const r = resumenDelMes(mes);
  return Object.values(r.directo).reduce((s, v) => s + v, 0) + r.administracion;
}

function ingresoDeSucursalEnMes(sucursal, mes) {
  return INGRESOS.filter((i) => i.marca === marcaActual() && i.sucursal === sucursal && i.mes === mes).reduce(
    (sum, i) => sum + i.monto,
    0
  );
}

function ingresoTotalEnMes(mes, sucursal) {
  if (sucursal) return ingresoDeSucursalEnMes(sucursal, mes);
  return INGRESOS.filter((i) => i.marca === marcaActual() && i.mes === mes).reduce((sum, i) => sum + i.monto, 0);
}

function resumen(mes, sucursal) {
  const ingreso = ingresoTotalEnMes(mes, sucursal);
  const gasto = gastoTotalEnMes(mes, sucursal);
  const utilidad = ingreso - gasto;
  const margen = ingreso > 0 ? utilidad / ingreso : null;
  return { ingreso, gasto, utilidad, margen };
}

async function cargarConfig() {
  const res = await fetch('/api/config');
  const data = await res.json();
  SUCURSALES = data.sucursales;
  configurarReparto(data);

  actualizarSucursalesUI();
}

// Sucursales con las que se puede registrar un ingreso: todas las marcas
// facturan en cualquier clinica activa de Dazujo.
function sucursalesParaIngreso() {
  return SUCURSALES;
}

// Sucursales con las que se arma el tablero, la tendencia y el comparar:
// Tomox usa las mismas que Dazujo; Laboratorio no se reparte por clinica
// (su gasto es unico), asi que no ofrece desglose por sucursal.
function sucursalesDelNegocio() {
  const marca = marcaActual();
  if (marca === 'laboratorio') return [];
  // Oficina no es clinica: sus gastos (Administracion) se reparten entre ellas.
  return SUCURSALES.filter((s) => s !== REPARTO.sucursalAdministracion);
}

// Renglones del tablero de un mes: las sucursales activas, mas las que ya se
// dieron de baja pero tuvieron gastos o ingresos ese mes (para no perder su
// historial ni descuadrar los totales de los cierres pasados). Oficina no
// aparece: sus gastos se reparten entre las clinicas como Administracion.
function sucursalesDelTablero(mes) {
  return resumenDelMes(mes).clinicas;
}

function actualizarSucursalesUI() {
  const paraIngreso = sucursalesParaIngreso();
  const paraNegocio = sucursalesDelNegocio();

  document.getElementById('ing-sucursal').innerHTML = paraIngreso.map((s) => `<option value="${s}">${s}</option>`).join('');

  const opcionesNegocio = paraNegocio.map((s) => `<option value="${s}">${s}</option>`).join('');
  document.getElementById('cmp-clin-a').innerHTML = opcionesNegocio;
  document.getElementById('cmp-clin-b').innerHTML = opcionesNegocio;
  if (paraNegocio.length > 1) document.getElementById('cmp-clin-b').value = paraNegocio[1];

  const opcionesConTodas = '<option value="">Todas las clinicas</option>' + opcionesNegocio;
  document.getElementById('tendencia-sucursal').innerHTML = opcionesConTodas;
  document.getElementById('cmp-mes-sucursal').innerHTML = opcionesConTodas;

  // Laboratorio no tiene desglose por clinica: se quita por completo la
  // opcion de "clinica vs clinica" del comparar (solo queda "mes vs mes",
  // comparando el total).
  const sinDesglose = paraNegocio.length === 0;
  document.getElementById('comparar-modo-row').hidden = sinDesglose;
  if (sinDesglose) {
    document.getElementById('modo-meses').checked = true;
  }

  // En Tomox y Laboratorio, "Registrar ingreso mensual" se muestra primero;
  // en Dazujo se queda en su lugar original (dashboards antes que captura).
  document.getElementById('seccion-ingreso').style.order = marcaActual() === 'dazujo' ? '' : '-1';
}

async function cargarGastos() {
  const res = await fetch('/api/gastos');
  GASTOS = await res.json();
  CACHE_RESUMEN.clear();
}

async function cargarIngresos() {
  const res = await fetch('/api/ingresos');
  INGRESOS = await res.json();
  CACHE_RESUMEN.clear();
  ingresosPaginaActual = 1;
  renderTablaIngresos();
}

function renderTablaIngresos() {
  const body = document.getElementById('ingresos-body');
  const anteriorBtn = document.getElementById('ing-pagina-anterior');
  const siguienteBtn = document.getElementById('ing-pagina-siguiente');
  const info = document.getElementById('ing-pagina-info');

  const ingresosMarca = INGRESOS.filter((i) => i.marca === marcaActual());
  const totalPaginas = Math.max(1, Math.ceil(ingresosMarca.length / TAMANO_PAGINA_INGRESOS));
  if (ingresosPaginaActual > totalPaginas) ingresosPaginaActual = totalPaginas;
  const inicio = (ingresosPaginaActual - 1) * TAMANO_PAGINA_INGRESOS;
  const filas = ingresosMarca.slice(inicio, inicio + TAMANO_PAGINA_INGRESOS);

  info.textContent = `Página ${ingresosPaginaActual} de ${totalPaginas}`;
  anteriorBtn.disabled = ingresosPaginaActual <= 1;
  siguienteBtn.disabled = ingresosPaginaActual >= totalPaginas;

  body.innerHTML = filas
    .map(
      (i) => `
    <tr>
      <td>${escapeHtml(i.sucursal)}</td>
      <td>${nombreMes(i.mes)}</td>
      <td>${fmtMoneda(i.monto)}</td>
      <td class="acciones-cell"><button class="small danger" data-id="${i.id}">Eliminar</button></td>
    </tr>`
    )
    .join('');

  body.querySelectorAll('button[data-id]').forEach((btn) => {
    btn.addEventListener('click', () => eliminarIngreso(btn.dataset.id));
  });
}

async function eliminarIngreso(id) {
  if (!confirm('¿Eliminar este ingreso?')) return;
  await fetch(`/api/ingresos/${id}`, { method: 'DELETE' });
  await cargarIngresos();
  renderTodo();
}

function tipoPrincipalDeIncremento(sucursal, mes, previo) {
  const porTipoActual = {};
  const porTipoPrevio = {};

  GASTOS.filter((g) => g.marca === marcaActual() && g.sucursal === sucursal && g.fecha.slice(0, 7) === mes && !esGastoDireccion(g)).forEach((g) => {
    porTipoActual[g.tipo_gasto] = (porTipoActual[g.tipo_gasto] || 0) + g.monto;
  });
  GASTOS.filter((g) => g.marca === marcaActual() && g.sucursal === sucursal && g.fecha.slice(0, 7) === previo && !esGastoDireccion(g)).forEach((g) => {
    porTipoPrevio[g.tipo_gasto] = (porTipoPrevio[g.tipo_gasto] || 0) + g.monto;
  });

  // La parte de Administracion tambien cuenta como posible causa del aumento.
  const etiquetaAdmin = 'Administracion (reparto)';
  const parteActual = resumenDelMes(mes).clinicas.includes(sucursal) ? resumenDelMes(mes).parteAdministracion : 0;
  const partePrevia = resumenDelMes(previo).clinicas.includes(sucursal) ? resumenDelMes(previo).parteAdministracion : 0;
  if (parteActual) porTipoActual[etiquetaAdmin] = parteActual;
  if (partePrevia) porTipoPrevio[etiquetaAdmin] = partePrevia;

  let mejorTipo = null;
  let mejorIncremento = 0;
  Object.keys(porTipoActual).forEach((tipo) => {
    const incremento = porTipoActual[tipo] - (porTipoPrevio[tipo] || 0);
    if (incremento > mejorIncremento) {
      mejorIncremento = incremento;
      mejorTipo = tipo;
    }
  });

  return mejorTipo;
}

function renderAlertas(mes) {
  const previo = mesAnterior(mes);
  const contenedor = document.getElementById('alertas-lista');
  const alertas = [];

  // Laboratorio no se reparte por clinica: se revisa como un solo bucket.
  const sucursalesARevisar = marcaActual() === 'laboratorio' ? ['Laboratorio'] : sucursalesDelNegocio();

  sucursalesARevisar.forEach((s) => {
    const actual = gastoDeSucursalEnMes(s, mes);
    const anterior = gastoDeSucursalEnMes(s, previo);

    if (anterior > 0) {
      const variacion = (actual - anterior) / anterior;
      if (variacion >= 0.2 && actual - anterior >= 500) {
        alertas.push({ sucursal: s, actual, anterior, variacion, principal: tipoPrincipalDeIncremento(s, mes, previo) });
      }
    } else if (actual >= 1000) {
      alertas.push({ sucursal: s, actual, anterior: 0, variacion: null, principal: null });
    }
  });

  if (alertas.length === 0) {
    contenedor.innerHTML = '<p class="alerta-vacia">Sin incrementos significativos de gasto este mes.</p>';
    return;
  }

  alertas.sort((a, b) => b.actual - b.anterior - (a.actual - a.anterior));

  contenedor.innerHTML = alertas
    .map((a) => {
      const detalle =
        a.variacion === null
          ? `Gasto nuevo de ${fmtMoneda(a.actual)} sin historial el mes anterior.`
          : `Subio ${fmtPct(a.variacion)} (${fmtMoneda(a.anterior)} → ${fmtMoneda(a.actual)})${
              a.principal ? `, principalmente por ${escapeHtml(a.principal)}` : ''
            }.`;
      return `<div class="alerta-item">⚠️ <div><strong>${escapeHtml(a.sucursal)}</strong>: ${detalle}</div></div>`;
    })
    .join('');
}

function dibujarIngresoGasto(filas) {
  const ctx = document.getElementById('chart-ingreso-gasto');
  if (CHARTS.ingresoGasto) CHARTS.ingresoGasto.destroy();
  CHARTS.ingresoGasto = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: filas.map((f) => f.sucursal),
      datasets: [
        { label: 'Ingreso', data: filas.map((f) => f.ingreso), backgroundColor: '#326ff8' },
        { label: 'Gasto', data: filas.map((f) => f.gasto), backgroundColor: '#e0433c' },
      ],
    },
    options: { responsive: true, plugins: { legend: { position: 'bottom' } } },
  });
}

function dibujarUtilidad(filas) {
  const ctx = document.getElementById('chart-utilidad');
  if (CHARTS.utilidad) CHARTS.utilidad.destroy();
  CHARTS.utilidad = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: filas.map((f) => f.sucursal),
      datasets: [
        {
          label: 'Utilidad',
          data: filas.map((f) => f.utilidad),
          backgroundColor: filas.map((f) => (f.utilidad < 0 ? '#e0433c' : '#2e9e5b')),
        },
      ],
    },
    options: { responsive: true, plugins: { legend: { display: false } } },
  });
}

function renderTablero() {
  const mes = document.getElementById('mes-cierre').value || mesActual();
  const totales = resumen(mes);

  document.getElementById('tablero-export-csv').href = `/api/cierre/export/csv?mes=${mes}&marca=${marcaActual()}`;

  const r = resumenDelMes(mes);
  const esLab = marcaActual() === 'laboratorio';
  const utilidadFinal = totales.utilidad - r.direccion;
  const mostrarDireccion = r.direccion > 0 || marcaActual() === 'dazujo';
  const kpi = (etiqueta, valor, clase = '') =>
    `<div class="kpi-card"><div class="kpi-label">${etiqueta}</div><div class="kpi-value ${clase}">${valor}</div></div>`;
  const signo = (n) => (n < 0 ? 'negativo' : 'positivo');

  document.getElementById('kpi-row').innerHTML =
    kpi('Ingreso total', fmtMoneda(totales.ingreso)) +
    kpi('Gasto total', fmtMoneda(totales.gasto)) +
    kpi(esLab ? 'Utilidad total' : 'Utilidad de clinicas', fmtMoneda(totales.utilidad), signo(totales.utilidad)) +
    kpi('Margen', fmtPct(totales.margen)) +
    (mostrarDireccion
      ? kpi('Gastos personales', fmtMoneda(r.direccion)) +
        kpi('Utilidad final', fmtMoneda(utilidadFinal), signo(utilidadFinal))
      : '');

  const notas = [];
  if (!esLab && r.administracion > 0) {
    notas.push(
      `Administracion (gastos de ${escapeHtml(REPARTO.sucursalAdministracion)}): ${fmtMoneda(r.administracion)} repartidos en partes iguales entre ${r.clinicas.length} clinicas (${fmtMoneda(r.parteAdministracion)} cada una).`
    );
  }
  if (r.direccion > 0) {
    notas.push(`Gastos personales: ${fmtMoneda(r.direccion)}. No se restan a ninguna clinica; se descuentan solo de la utilidad final.`);
  }
  document.getElementById('tablero-notas').innerHTML = notas.map((n) => `<p class="hint">${n}</p>`).join('');
  if (typeof avisoCajaPendiente === 'function') avisoCajaPendiente(mes);

  // Laboratorio no se reparte por clinica (su gasto es unico): se muestra un
  // solo renglon con el total en vez de la tabla por sucursal.
  const filas = esLab
    ? [{ sucursal: 'Laboratorio', ...totales, directo: totales.gasto, administracion: 0 }]
    : sucursalesDelTablero(mes).map((s) => ({
        sucursal: s,
        ...resumen(mes, s),
        directo: r.directo[s] || 0,
        administracion: r.parteAdministracion,
      }));

  document.getElementById('clinicas-body').innerHTML = filas
    .map(
      (f) => `
    <tr>
      <td>${escapeHtml(f.sucursal)}</td>
      <td>${fmtMoneda(f.ingreso)}</td>
      <td>${fmtMoneda(f.directo)}</td>
      <td>${fmtMoneda(f.administracion)}</td>
      <td>${fmtMoneda(f.gasto)}</td>
      <td class="${f.utilidad < 0 ? 'negativo' : ''}">${fmtMoneda(f.utilidad)}</td>
      <td>${fmtPct(f.margen)}</td>
    </tr>`
    )
    .join('');

  dibujarIngresoGasto(filas);
  dibujarUtilidad(filas);
  renderAlertas(mes);
}

function renderTendencia() {
  const sucursal = document.getElementById('tendencia-sucursal').value;
  const desde = document.getElementById('tendencia-desde').value || mesActual();
  const hasta = document.getElementById('tendencia-hasta').value || mesActual();
  const meses = rangoMeses(desde, hasta);
  const datos = meses.map((m) => resumen(m, sucursal || null));

  const ctx = document.getElementById('chart-tendencia');
  if (CHARTS.tendencia) CHARTS.tendencia.destroy();
  CHARTS.tendencia = new Chart(ctx, {
    type: 'line',
    data: {
      labels: meses.map(nombreMes),
      datasets: [
        { label: 'Ingreso', data: datos.map((d) => d.ingreso), borderColor: '#326ff8', backgroundColor: '#326ff8', tension: 0.3 },
        { label: 'Gasto', data: datos.map((d) => d.gasto), borderColor: '#e0433c', backgroundColor: '#e0433c', tension: 0.3 },
        { label: 'Utilidad', data: datos.map((d) => d.utilidad), borderColor: '#2e9e5b', backgroundColor: '#2e9e5b', tension: 0.3 },
      ],
    },
    options: { responsive: true, plugins: { legend: { position: 'bottom' } } },
  });

  ultimaTendencia = { meses, datos };
}

function dibujarComparar(etiquetas, resumenes) {
  const ctx = document.getElementById('chart-comparar');
  if (CHARTS.comparar) CHARTS.comparar.destroy();
  CHARTS.comparar = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: ['Ingreso', 'Gasto', 'Utilidad'],
      datasets: etiquetas.map((etq, i) => ({
        label: etq,
        data: [resumenes[i].ingreso, resumenes[i].gasto, resumenes[i].utilidad],
        backgroundColor: i === 0 ? '#326ff8' : '#5ea5fd',
      })),
    },
    options: { responsive: true, plugins: { legend: { position: 'bottom' } } },
  });
}

function renderComparar() {
  const modoClinicas = document.getElementById('modo-clinicas').checked;
  const encabezado = document.getElementById('comparar-encabezado');
  const body = document.getElementById('comparar-body');

  if (modoClinicas) {
    const mes = document.getElementById('cmp-clin-mes').value || mesActual();
    const a = document.getElementById('cmp-clin-a').value;
    const b = document.getElementById('cmp-clin-b').value;
    if (!a || !b) return;
    const ra = resumen(mes, a);
    const rb = resumen(mes, b);

    encabezado.innerHTML = `<th>Metrica</th><th>${escapeHtml(a)}</th><th>${escapeHtml(b)}</th>`;
    body.innerHTML = `
      <tr><td>Ingreso</td><td>${fmtMoneda(ra.ingreso)}</td><td>${fmtMoneda(rb.ingreso)}</td></tr>
      <tr><td>Gasto</td><td>${fmtMoneda(ra.gasto)}</td><td>${fmtMoneda(rb.gasto)}</td></tr>
      <tr><td>Utilidad</td><td>${fmtMoneda(ra.utilidad)}</td><td>${fmtMoneda(rb.utilidad)}</td></tr>
      <tr><td>Margen</td><td>${fmtPct(ra.margen)}</td><td>${fmtPct(rb.margen)}</td></tr>
    `;

    dibujarComparar([a, b], [ra, rb]);
  } else {
    const sucursal = document.getElementById('cmp-mes-sucursal').value;
    const mesA = document.getElementById('cmp-mes-a').value;
    const mesB = document.getElementById('cmp-mes-b').value;
    if (!mesA || !mesB) return;
    const ra = resumen(mesA, sucursal || null);
    const rb = resumen(mesB, sucursal || null);

    const etiquetaA = nombreMes(mesA);
    const etiquetaB = nombreMes(mesB);
    const variacion = (x, y) => (x === 0 ? '-' : fmtPct((y - x) / x));

    encabezado.innerHTML = `<th>Metrica</th><th>${etiquetaA}</th><th>${etiquetaB}</th><th>Variacion</th>`;
    body.innerHTML = `
      <tr><td>Ingreso</td><td>${fmtMoneda(ra.ingreso)}</td><td>${fmtMoneda(rb.ingreso)}</td><td>${variacion(ra.ingreso, rb.ingreso)}</td></tr>
      <tr><td>Gasto</td><td>${fmtMoneda(ra.gasto)}</td><td>${fmtMoneda(rb.gasto)}</td><td>${variacion(ra.gasto, rb.gasto)}</td></tr>
      <tr><td>Utilidad</td><td>${fmtMoneda(ra.utilidad)}</td><td>${fmtMoneda(rb.utilidad)}</td><td>${variacion(ra.utilidad, rb.utilidad)}</td></tr>
      <tr><td>Margen</td><td>${fmtPct(ra.margen)}</td><td>${fmtPct(rb.margen)}</td><td>-</td></tr>
    `;

    dibujarComparar([etiquetaA, etiquetaB], [ra, rb]);
  }
}

function actualizarModoComparar() {
  const esClinicas = document.getElementById('modo-clinicas').checked;
  document.getElementById('comparar-clinicas').hidden = !esClinicas;
  document.getElementById('comparar-meses').hidden = esClinicas;
  renderComparar();
}

function renderTodo() {
  renderTablero();
  renderTendencia();
  renderComparar();
}

const IDS_SELECTOR_MES = [
  'ing-mes', 'mes-cierre', 'tendencia-desde', 'tendencia-hasta',
  'cmp-clin-mes', 'cmp-mes-a', 'cmp-mes-b',
];

function inicializarFechas() {
  IDS_SELECTOR_MES.forEach((id) => inicializarSelectorMes(id));

  const actual = mesActual();
  document.getElementById('ing-mes').value = actual;
  document.getElementById('mes-cierre').value = actual;
  document.getElementById('tendencia-desde').value = ultimosMeses(actual, 12)[0];
  document.getElementById('tendencia-hasta').value = actual;
  document.getElementById('cmp-clin-mes').value = actual;
  document.getElementById('cmp-mes-a').value = mesAnterior(actual);
  document.getElementById('cmp-mes-b').value = actual;

  IDS_SELECTOR_MES.forEach((id) => refrescarSelectorMes(id));
}

document.getElementById('ing-pagina-anterior').addEventListener('click', () => {
  ingresosPaginaActual -= 1;
  renderTablaIngresos();
});
document.getElementById('ing-pagina-siguiente').addEventListener('click', () => {
  ingresosPaginaActual += 1;
  renderTablaIngresos();
});

document.getElementById('ingreso-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    sucursal: document.getElementById('ing-sucursal').value,
    mes: document.getElementById('ing-mes').value,
    monto: document.getElementById('ing-monto').value,
    marca: marcaActual(),
  };

  const res = await fetch('/api/ingresos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    alert(data.error || 'Ocurrio un error al guardar el ingreso.');
    return;
  }

  document.getElementById('ing-monto').value = '';
  await cargarIngresos();
  renderTodo();
});

const importarCorteForm = document.getElementById('importar-corte-form');
const importarCorteBtn = document.getElementById('importar-corte-btn');
const importarCorteResultado = document.getElementById('importar-corte-resultado');

importarCorteForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const archivo = document.getElementById('importar-corte-archivo').files[0];
  if (!archivo) return;

  const datos = new FormData();
  datos.set('archivo', archivo);

  importarCorteBtn.disabled = true;
  importarCorteBtn.textContent = 'Importando...';
  importarCorteResultado.innerHTML = '';

  try {
    const res = await fetch('/api/cierre/importar', { method: 'POST', body: datos });
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      importarCorteResultado.innerHTML = `<div class="alert alert-error">${escapeHtml(data.error || 'Ocurrio un error al importar el archivo.')}</div>`;
      return;
    }

    let caja = '';
    if (data.caja?.error) {
      caja = `<div class="alert alert-error">${escapeHtml(data.caja.error)}</div>`;
    } else if (data.caja) {
      caja = data.caja.total > 0
        ? `<br>Gastos de caja transcritos: ${data.caja.total} (${data.caja.nuevos} nuevos). Pendientes de clasificar: <strong>${data.caja.pendientes}</strong>. Clasificalos abajo, en "Gastos de caja por clasificar".`
        : '<br>El corte no trae gastos de caja.';
    }
    importarCorteResultado.innerHTML = `<div class="alert">Registrado el ingreso de <strong>${escapeHtml(data.sucursal)}</strong> para <strong>${escapeHtml(data.mes)}</strong>: ${fmtMoneda(data.total)}${data.caja && !data.caja.error ? caja : ''}</div>${data.caja?.error ? caja : ''}`;
    if (typeof mostrarCajaDelMes === 'function') mostrarCajaDelMes(data.mes, data.sucursal);

    await cargarIngresos();
    renderTodo();
  } finally {
    importarCorteBtn.disabled = false;
    importarCorteBtn.textContent = 'Importar';
    importarCorteForm.reset();
  }
});

document.getElementById('tablero-export-xlsx').addEventListener('click', (e) => {
  const mes = document.getElementById('mes-cierre').value || mesActual();

  const graficas = [
    { titulo: 'Ingreso vs gasto por clinica', dataUrl: CHARTS.ingresoGasto ? CHARTS.ingresoGasto.toBase64Image() : null },
    { titulo: 'Utilidad por clinica', dataUrl: CHARTS.utilidad ? CHARTS.utilidad.toBase64Image() : null },
  ].filter((g) => g.dataUrl);

  const payload = { mes, marca: marcaActual(), graficas };

  if (ultimaTendencia) {
    payload.tendencia = {
      filas: ultimaTendencia.meses.map((m, i) => ({
        mes: nombreMes(m),
        ingreso: ultimaTendencia.datos[i].ingreso,
        gasto: ultimaTendencia.datos[i].gasto,
        utilidad: ultimaTendencia.datos[i].utilidad,
      })),
      graficas: CHARTS.tendencia ? [{ titulo: 'Tendencia', dataUrl: CHARTS.tendencia.toBase64Image() }] : [],
    };
  }

  exportarExcelConGraficas('/api/cierre/export/xlsx', payload, `cierre_${mes}_${marcaActual()}`, e.currentTarget);
});

document.getElementById('mes-cierre').addEventListener('change', renderTodo);
document.getElementById('tendencia-sucursal').addEventListener('change', renderTendencia);
document.getElementById('tendencia-desde').addEventListener('change', renderTendencia);
document.getElementById('tendencia-hasta').addEventListener('change', renderTendencia);
document.getElementById('cmp-clin-mes').addEventListener('change', renderComparar);
document.getElementById('cmp-clin-a').addEventListener('change', renderComparar);
document.getElementById('cmp-clin-b').addEventListener('change', renderComparar);
document.getElementById('cmp-mes-sucursal').addEventListener('change', renderComparar);
document.getElementById('cmp-mes-a').addEventListener('change', renderComparar);
document.getElementById('cmp-mes-b').addEventListener('change', renderComparar);
document.getElementById('modo-clinicas').addEventListener('change', actualizarModoComparar);
document.getElementById('modo-meses').addEventListener('change', actualizarModoComparar);

window.addEventListener('marcaCambiada', () => {
  actualizarSucursalesUI();
  actualizarModoComparar();
  renderTablaIngresos();
  renderTodo();
});

// ---------------------------------------------------------------------------
// Borrar mes (solo administradores): primero se pregunta al servidor cuanto se
// va a borrar, se muestra en una ventana de confirmacion, y solo se borra si
// se presiona "Si, borrar todo".
// ---------------------------------------------------------------------------
const borrarMesDialog = document.getElementById('borrar-mes-dialog');
const borrarMesBtn = document.getElementById('borrar-mes-btn');
const borrarMesResultado = document.getElementById('borrar-mes-resultado');
let borrarMesPendiente = null;

function inicializarBorrarMes() {
  const input = document.getElementById('borrar-mes');
  if (!input) return; // usuario sin permisos de administrador
  input.value = mesAnterior(mesActual());
  inicializarSelectorMes('borrar-mes');
}

function mesAnterior(mes) {
  const [y, m] = mes.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function nombreMesLargo(mes) {
  const [y, m] = mes.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });
}

if (borrarMesBtn) {
  borrarMesBtn.addEventListener('click', async () => {
    const mes = document.getElementById('borrar-mes').value;
    const marca = marcaActual();
    borrarMesResultado.innerHTML = '';

    const res = await fetch(`/api/cierre/borrar-mes?mes=${encodeURIComponent(mes)}&marca=${encodeURIComponent(marca)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      borrarMesResultado.innerHTML = `<div class="alert alert-error">${escapeHtml(data.error || 'No se pudo revisar el mes.')}</div>`;
      return;
    }

    const titulo = `<strong>${escapeHtml(nombreMesLargo(mes))}</strong> de <strong>${escapeHtml(NOMBRES_MARCA[marca] || marca)}</strong>`;
    if (data.ingresos === 0 && data.gastos === 0) {
      borrarMesResultado.innerHTML = `<div class="alert">${titulo} no tiene ingresos ni gastos registrados; no hay nada que borrar.</div>`;
      return;
    }

    let detalle = `Se borraran de ${titulo}:<br>
      • ${data.ingresos} ingreso(s) por ${fmtMoneda(data.totalIngresos)}<br>
      • ${data.gastos} gasto(s) por ${fmtMoneda(data.totalGastos)}`;
    if (data.cuentas > 0) detalle += `<br>• ${data.cuentas} cuenta(s) por pagar regresaran a pendiente`;
    if (data.caja > 0) detalle += `<br>• ${data.caja} gasto(s) de caja transcritos de los cortes (con lo que se haya clasificado a Tomox o Laboratorio)`;
    document.getElementById('borrar-mes-detalle').innerHTML = detalle;

    borrarMesPendiente = { mes, marca };
    borrarMesDialog.showModal();
  });

  document.getElementById('borrar-mes-cancelar').addEventListener('click', () => {
    borrarMesPendiente = null;
    borrarMesDialog.close();
  });
  borrarMesDialog.addEventListener('close', () => {
    // Cerrar con Esc tambien cancela.
    if (borrarMesDialog.returnValue !== 'borrado') borrarMesPendiente = null;
    borrarMesDialog.returnValue = '';
  });

  document.getElementById('borrar-mes-confirmar').addEventListener('click', async (e) => {
    if (!borrarMesPendiente) return;
    const boton = e.currentTarget;
    boton.disabled = true;
    boton.textContent = 'Borrando...';
    try {
      const res = await fetch('/api/cierre/borrar-mes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(borrarMesPendiente),
      });
      const data = await res.json().catch(() => ({}));
      borrarMesDialog.close('borrado');
      borrarMesPendiente = null;

      if (!res.ok) {
        borrarMesResultado.innerHTML = `<div class="alert alert-error">${escapeHtml(data.error || 'No se pudo borrar el mes.')}</div>`;
        return;
      }

      let mensaje = `Se borro ${escapeHtml(nombreMesLargo(data.mes))}: ${data.ingresos} ingreso(s) y ${data.gastos} gasto(s).`;
      if (data.cuentas > 0) mensaje += ` ${data.cuentas} cuenta(s) por pagar regresaron a pendiente.`;
      if (data.caja > 0) mensaje += ` Se borraron ${data.caja} gasto(s) de caja de los cortes.`;
      borrarMesResultado.innerHTML = `<div class="alert">${mensaje}</div>`;

      await Promise.all([cargarGastos(), cargarIngresos()]);
      renderTodo();
    } finally {
      boton.disabled = false;
      boton.textContent = 'Si, borrar todo';
    }
  });
}

requireAuth().then(async (user) => {
  if (!user) return;
  inicializarFechas();
  inicializarBorrarMes();
  await cargarConfig();
  await Promise.all([cargarGastos(), cargarIngresos()]);
  renderTodo();
});
