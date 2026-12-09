// Gastos de caja por clasificar (Cierre de mes, solo Dazujo).
// Usa de cierre.js: SUCURSALES, fmtMoneda, escapeHtml, mesActual, mesAnterior,
// cargarGastos, renderTodo, marcaActual.

const CAJA_NOMBRES = {
  clinica: 'De la clinica',
  otra: 'Otra clinica',
  dividir: 'Dividido',
  personal: 'Gasto personal',
  laboratorio: 'Laboratorio',
  tomox: 'Tomox',
  no_contar: 'No contar',
};

let CAJA_FILAS = [];
let CAJA_TIPOS = [];
const cajaSeleccion = new Set();

const cajaEl = (id) => document.getElementById(id);

function cajaMes() {
  return cajaEl('caja-mes').value || mesAnterior(mesActual());
}

function cajaDescribir(f) {
  if (!f.clasificacion) return '<span class="caja-pendiente">Pendiente</span>';
  const d = f.detalle || {};
  let texto = CAJA_NOMBRES[f.clasificacion] || f.clasificacion;
  if (f.clasificacion === 'otra' || f.clasificacion === 'tomox') texto += `: ${d.sucursal}`;
  if (f.clasificacion === 'dividir' && d.division) {
    const partes = d.division.partes.map((p) => (d.division.modo === 'porcentaje' ? `${p.sucursal} ${p.valor}%` : p.sucursal));
    texto += `: ${partes.join(', ')}`;
  }
  if (d.tipo_gasto && f.clasificacion !== 'personal') texto += ` (${d.tipo_gasto})`;
  return escapeHtml(texto);
}

function cajaFiltradas() {
  const suc = cajaEl('caja-filtro-sucursal').value;
  const soloPendientes = cajaEl('caja-filtro-estado').value === 'pendientes';
  return CAJA_FILAS.filter((f) => (!suc || f.sucursal_origen === suc) && (!soloPendientes || !f.clasificacion));
}

function renderCajaResumen() {
  const porSucursal = {};
  for (const f of CAJA_FILAS) {
    const r = (porSucursal[f.sucursal_origen] ||= { total: 0, pendientes: 0, montoPendiente: 0 });
    r.total++;
    if (!f.clasificacion) {
      r.pendientes++;
      r.montoPendiente += f.monto;
    }
  }
  const sucursales = Object.keys(porSucursal).sort();
  const filtro = cajaEl('caja-filtro-sucursal');
  const previo = filtro.value;
  filtro.innerHTML = '<option value="">Todas</option>' + sucursales.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  if (sucursales.includes(previo)) filtro.value = previo;

  if (sucursales.length === 0) {
    cajaEl('caja-resumen').innerHTML = `<p class="hint">No hay gastos de caja de ${escapeHtml(cajaMes())}. Se agregan al importar los cortes del mes.</p>`;
    return;
  }
  const chips = sucursales.map((s) => {
    const r = porSucursal[s];
    const estado = r.pendientes ? `${r.pendientes} pendientes (${fmtMoneda(r.montoPendiente)})` : 'todo clasificado';
    return `<span class="caja-chip${r.pendientes ? ' caja-chip-pendiente' : ''}">${escapeHtml(s)}: ${estado}</span>`;
  });
  cajaEl('caja-resumen').innerHTML = `<div class="caja-chips">${chips.join('')}</div>`;
}

function renderCajaTabla() {
  const filas = cajaFiltradas();
  const visibles = new Set(filas.map((f) => f.id));
  for (const id of [...cajaSeleccion]) if (!visibles.has(id)) cajaSeleccion.delete(id);

  cajaEl('caja-body').innerHTML = filas.length
    ? filas
        .map(
          (f) => `<tr>
        <td><input type="checkbox" data-caja-id="${f.id}" ${cajaSeleccion.has(f.id) ? 'checked' : ''} aria-label="Seleccionar" /></td>
        <td>${escapeHtml(f.sucursal_origen)}</td>
        <td>${escapeHtml(f.fecha)}</td>
        <td>${escapeHtml(f.concepto)}</td>
        <td>${fmtMoneda(f.monto)}</td>
        <td>${cajaDescribir(f)}</td>
      </tr>`
        )
        .join('')
    : `<tr><td colspan="6" class="hint">${CAJA_FILAS.length ? 'No hay renglones con este filtro.' : 'Sin gastos de caja.'}</td></tr>`;
  renderCajaSeleccion();
}

function renderCajaSeleccion() {
  const filas = CAJA_FILAS.filter((f) => cajaSeleccion.has(f.id));
  const total = filas.reduce((a, f) => a + f.monto, 0);
  cajaEl('caja-seleccion').textContent = filas.length
    ? `${filas.length} renglon(es) seleccionados: ${fmtMoneda(total)}`
    : 'Ningun renglon seleccionado.';
  const visibles = cajaFiltradas();
  const todos = cajaEl('caja-todos');
  todos.checked = visibles.length > 0 && visibles.every((f) => cajaSeleccion.has(f.id));
  todos.indeterminate = !todos.checked && visibles.some((f) => cajaSeleccion.has(f.id));
}

function renderCajaCampos() {
  const c = cajaEl('caja-clasificacion').value;
  const conTipo = ['clinica', 'otra', 'dividir', 'laboratorio', 'tomox'].includes(c);
  const tipoLibre = c === 'laboratorio' || c === 'tomox';
  cajaEl('caja-campo-tipo').hidden = !conTipo;
  cajaEl('caja-tipo').hidden = tipoLibre;
  cajaEl('caja-tipo-libre').hidden = !tipoLibre;
  cajaEl('caja-campo-sucursal').hidden = !(c === 'otra' || c === 'tomox');
  cajaEl('caja-campo-modo').hidden = c !== 'dividir';
  cajaEl('caja-campo-division').hidden = c !== 'dividir';

  const sucursal = cajaEl('caja-sucursal');
  const previo = sucursal.value;
  const opciones = (c === 'tomox' ? ['<option value="">La clinica del corte</option>'] : []).concat(
    SUCURSALES.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`)
  );
  sucursal.innerHTML = opciones.join('');
  if ([...sucursal.options].some((o) => o.value === previo)) sucursal.value = previo;

  if (c === 'dividir') renderCajaDivision();
}

function renderCajaDivision() {
  const porcentaje = cajaEl('caja-modo').value === 'porcentaje';
  const cont = cajaEl('caja-campo-division');
  const marcadas = new Set([...cont.querySelectorAll('input[type=checkbox]:checked')].map((i) => i.value));
  const valores = Object.fromEntries([...cont.querySelectorAll('input[data-pct]')].map((i) => [i.dataset.pct, i.value]));
  const clinicas = SUCURSALES.filter((s) => s !== REPARTO.sucursalAdministracion);
  cont.innerHTML =
    `<p class="hint">Elige entre que clinicas se divide${porcentaje ? ' y el porcentaje de cada una (deben sumar 100)' : ''}.
      <button type="button" class="link-btn" id="caja-div-todas">Todas</button> ·
      <button type="button" class="link-btn" id="caja-div-ninguna">Ninguna</button></p>
    <div class="caja-division-lista">` +
    clinicas
      .map(
        (s) => `<label class="caja-division-item">
          <input type="checkbox" value="${escapeHtml(s)}" ${marcadas.has(s) ? 'checked' : ''} /> ${escapeHtml(s)}
          ${porcentaje ? `<input type="number" min="0" max="100" step="0.01" data-pct="${escapeHtml(s)}" value="${escapeHtml(valores[s] || '')}" placeholder="%" />` : ''}
        </label>`
      )
      .join('') +
    '</div>';
  cajaEl('caja-div-todas').onclick = () => cont.querySelectorAll('input[type=checkbox]').forEach((i) => (i.checked = true));
  cajaEl('caja-div-ninguna').onclick = () => cont.querySelectorAll('input[type=checkbox]').forEach((i) => (i.checked = false));
}

async function cargarCaja() {
  const mes = cajaMes();
  try {
    const res = await fetch(`/api/gastos-caja?mes=${encodeURIComponent(mes)}`);
    CAJA_FILAS = res.ok ? await res.json() : [];
  } catch {
    CAJA_FILAS = [];
  }
  renderCajaResumen();
  renderCajaTabla();
}

// Lo llama cierre.js despues de importar un corte.
function mostrarCajaDelMes(mes, sucursal) {
  cajaEl('caja-mes').value = mes;
  refrescarSelectorMes('caja-mes');
  cajaEl('caja-filtro-estado').value = 'pendientes';
  cajaSeleccion.clear();
  cargarCaja().then(() => {
    cajaEl('caja-filtro-sucursal').value = sucursal;
    renderCajaTabla();
  });
  if (typeof avisoCajaPendiente === 'function') avisoCajaPendiente(document.getElementById('mes-cierre').value || mesActual());
}

// Aviso en el tablero cuando el mes tiene gastos de caja sin clasificar.
async function avisoCajaPendiente(mes) {
  const aviso = cajaEl('tablero-caja-aviso');
  if (!aviso) return;
  if (marcaActual() !== 'dazujo') {
    aviso.innerHTML = '';
    return;
  }
  try {
    const res = await fetch(`/api/gastos-caja?mes=${encodeURIComponent(mes)}`);
    const filas = res.ok ? await res.json() : [];
    const pendientes = filas.filter((f) => !f.clasificacion);
    if (mes !== (document.getElementById('mes-cierre').value || mesActual())) return;
    aviso.innerHTML = pendientes.length
      ? `<div class="alert alert-error">Hay ${pendientes.length} gastos de caja sin clasificar (${fmtMoneda(pendientes.reduce((a, f) => a + f.monto, 0))}) en este mes. No se cuentan en el cierre hasta que los clasifiques en "Gastos de caja por clasificar".</div>`
      : '';
  } catch {
    aviso.innerHTML = '';
  }
}

function cajaMensaje(texto, error) {
  cajaEl('caja-mensaje').innerHTML = texto ? `<div class="alert${error ? ' alert-error' : ''}">${escapeHtml(texto)}</div>` : '';
}

cajaEl('caja-body').addEventListener('change', (e) => {
  const id = Number(e.target.dataset.cajaId);
  if (!id) return;
  if (e.target.checked) cajaSeleccion.add(id);
  else cajaSeleccion.delete(id);
  renderCajaSeleccion();
});
cajaEl('caja-todos').addEventListener('change', (e) => {
  for (const f of cajaFiltradas()) {
    if (e.target.checked) cajaSeleccion.add(f.id);
    else cajaSeleccion.delete(f.id);
  }
  renderCajaTabla();
});
cajaEl('caja-mes').addEventListener('change', () => {
  cajaSeleccion.clear();
  cargarCaja();
});
cajaEl('caja-filtro-sucursal').addEventListener('change', renderCajaTabla);
cajaEl('caja-filtro-estado').addEventListener('change', renderCajaTabla);
cajaEl('caja-clasificacion').addEventListener('change', renderCajaCampos);
cajaEl('caja-modo').addEventListener('change', renderCajaDivision);

cajaEl('caja-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  cajaMensaje('');
  const ids = [...cajaSeleccion];
  if (!ids.length) return cajaMensaje('Selecciona al menos un renglon de la tabla.', true);

  const c = cajaEl('caja-clasificacion').value;
  const body = { ids, clasificacion: c === 'pendiente' ? null : c };
  if (c === 'laboratorio' || c === 'tomox') body.tipo_gasto = cajaEl('caja-tipo-libre').value.trim();
  else body.tipo_gasto = cajaEl('caja-tipo').value;
  if (c === 'otra' || c === 'tomox') body.sucursal = cajaEl('caja-sucursal').value;
  if (c === 'dividir') {
    const modo = cajaEl('caja-modo').value;
    const cont = cajaEl('caja-campo-division');
    const partes = [...cont.querySelectorAll('input[type=checkbox]:checked')].map((i) => ({
      sucursal: i.value,
      valor: modo === 'porcentaje' ? cont.querySelector(`input[data-pct="${CSS.escape(i.value)}"]`).value : null,
    }));
    if (partes.length < 2) return cajaMensaje('Elige al menos dos clinicas para dividir.', true);
    body.division = { modo, partes };
  }

  const boton = cajaEl('caja-aplicar');
  boton.disabled = true;
  try {
    const res = await fetch('/api/gastos-caja/clasificar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return cajaMensaje(data.error || 'No se pudo clasificar.', true);
    cajaMensaje(`Listo: ${data.aplicados} renglon(es) clasificados.`);
    cajaSeleccion.clear();
    await Promise.all([cargarCaja(), cargarGastos()]);
    renderTodo();
  } catch {
    cajaMensaje('No se pudo conectar con el servidor.', true);
  } finally {
    boton.disabled = false;
  }
});

async function iniciarCaja() {
  inicializarSelectorMes('caja-mes');
  cajaEl('caja-mes').value = mesAnterior(mesActual());
  refrescarSelectorMes('caja-mes');
  try {
    const res = await fetch('/api/config');
    const cfg = await res.json();
    CAJA_TIPOS = (cfg.tiposGasto || []).filter((t) => t !== cfg.tipoDireccion);
  } catch {
    CAJA_TIPOS = [];
  }
  cajaEl('caja-tipo').innerHTML = CAJA_TIPOS.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  // Espera a que cierre.js cargue las sucursales.
  const esperar = () => (typeof SUCURSALES !== 'undefined' && SUCURSALES.length ? Promise.resolve() : new Promise((r) => setTimeout(() => r(esperar()), 100)));
  await esperar();
  renderCajaCampos();
  cargarCaja();
}

iniciarCaja();
