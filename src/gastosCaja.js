// Gastos de caja transcritos de los cortes. Al subir un corte se copian tal
// cual a gastos_caja (pendientes); no cuentan como gasto hasta que alguien
// los clasifica. Clasificar crea los renglones en gastos; cambiar la
// clasificacion los borra y los vuelve a crear.
const db = require('./db');
const sucursalesDb = require('./sucursales');
const { calcularDivision, nuevoGrupoId } = require('./division');
const { TIPOS_GASTO, TIPO_DIRECCION, SUCURSAL_ADMINISTRACION, SUCURSAL_LABORATORIO } = require('./constants');

const CLASIFICACIONES = ['clinica', 'otra', 'dividir', 'personal', 'laboratorio', 'tomox', 'no_contar'];

// Clave para reconocer el mismo renglon si se vuelve a subir el corte: fecha,
// concepto y monto, mas el numero de repeticion (puede haber dos gastos
// iguales el mismo dia).
function asignarClaves(gastos) {
  const vistos = {};
  return gastos.map((g) => {
    const base = `${g.fecha}|${g.concepto.toUpperCase()}|${Number(g.monto).toFixed(2)}`;
    vistos[base] = (vistos[base] || 0) + 1;
    return { ...g, clave: `${base}|${vistos[base]}` };
  });
}

function borrarGastosDeFila(fila) {
  if (fila.grupo_id) db.prepare('DELETE FROM gastos WHERE grupo_id = ?').run(fila.grupo_id);
  if (fila.gasto_id) db.prepare('DELETE FROM gastos WHERE id = ?').run(fila.gasto_id);
}

function enTransaccion(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Sube (o vuelve a subir) los gastos de un corte. Lo ya clasificado se
// conserva; los renglones nuevos quedan pendientes; los que ya no vienen en
// el corte se quitan (junto con los gastos que hubieran generado).
function sincronizarCorte(sucursal, mes, gastos) {
  return enTransaccion(() => {
    const existentes = db.prepare('SELECT * FROM gastos_caja WHERE sucursal_origen = ? AND mes = ?').all(sucursal, mes);
    const porClave = new Map(existentes.map((f) => [f.clave, f]));
    const nuevasClaves = new Set();
    let nuevos = 0;

    const insertar = db.prepare(
      'INSERT INTO gastos_caja (sucursal_origen, mes, fecha, concepto, metodo, monto, clave) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const g of asignarClaves(gastos)) {
      nuevasClaves.add(g.clave);
      if (porClave.has(g.clave)) continue;
      insertar.run(sucursal, mes, g.fecha, g.concepto, g.metodo, g.monto, g.clave);
      nuevos++;
    }

    let quitados = 0;
    for (const f of existentes) {
      if (nuevasClaves.has(f.clave)) continue;
      borrarGastosDeFila(f);
      db.prepare('DELETE FROM gastos_caja WHERE id = ?').run(f.id);
      quitados++;
    }

    const pendientes = db
      .prepare('SELECT COUNT(*) AS n FROM gastos_caja WHERE sucursal_origen = ? AND mes = ? AND clasificacion IS NULL')
      .get(sucursal, mes).n;
    return { total: gastos.length, nuevos, conservados: gastos.length - nuevos, quitados, pendientes };
  });
}

function sufijoCaja(fila) {
  return ` (caja ${fila.sucursal_origen})`;
}

// Valida la clasificacion pedida y la deja lista para aplicarse a cada fila.
function prepararClasificacion(body) {
  const clasificacion = body.clasificacion;
  if (clasificacion !== null && !CLASIFICACIONES.includes(clasificacion)) return { error: 'Clasificacion invalida' };
  if (clasificacion === null || clasificacion === 'no_contar' || clasificacion === 'personal') return { clasificacion };

  const tipo_gasto = String(body.tipo_gasto || '').trim();
  if (!tipo_gasto) return { error: 'Elige el tipo de gasto' };
  if (['clinica', 'otra', 'dividir'].includes(clasificacion) && !TIPOS_GASTO.includes(tipo_gasto)) {
    return { error: 'Tipo de gasto invalido' };
  }

  if (clasificacion === 'otra') {
    if (!body.sucursal) return { error: 'Elige la clinica' };
    if (!sucursalesDb.existeActiva(body.sucursal)) return { error: 'Clinica invalida' };
    return { clasificacion, tipo_gasto, sucursal: body.sucursal };
  }
  if (clasificacion === 'tomox') {
    // Sin clinica elegida se usa la del corte.
    if (body.sucursal && !sucursalesDb.existeActiva(body.sucursal)) return { error: 'Clinica invalida' };
    return { clasificacion, tipo_gasto, sucursal: body.sucursal || null };
  }
  if (clasificacion === 'dividir') {
    const division = body.division || {};
    const modo = division.modo || 'igual';
    const partes = Array.isArray(division.partes) ? division.partes.map((p) => ({ sucursal: p.sucursal, valor: p.valor })) : [];
    // Se valida con un monto de prueba; con el monto real se recalcula por fila.
    const prueba = calcularDivision(modo, partes, 100, (s) => sucursalesDb.existeActiva(s));
    if (prueba.error) return { error: prueba.error };
    return { clasificacion, tipo_gasto, division: { modo, partes } };
  }
  return { clasificacion, tipo_gasto };
}

function crearGasto({ sucursal, tipo_gasto, concepto, fecha, monto, marca, grupo_id = null, monto_total = null }) {
  return db
    .prepare(
      'INSERT INTO gastos (sucursal, tipo_gasto, concepto, fecha, monto, marca, grupo_id, monto_total) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(sucursal, tipo_gasto, concepto, fecha, monto, marca, grupo_id, monto_total).lastInsertRowid;
}

function aplicarAFila(fila, c) {
  borrarGastosDeFila(fila);
  let gastoId = null;
  let grupoId = null;
  let detalle = null;
  const base = { fecha: fila.fecha, monto: fila.monto };

  switch (c.clasificacion) {
    case 'clinica':
      detalle = { tipo_gasto: c.tipo_gasto, sucursal: fila.sucursal_origen };
      gastoId = crearGasto({ ...base, sucursal: fila.sucursal_origen, tipo_gasto: c.tipo_gasto, concepto: fila.concepto, marca: 'dazujo' });
      break;
    case 'otra':
      detalle = { tipo_gasto: c.tipo_gasto, sucursal: c.sucursal };
      gastoId = crearGasto({ ...base, sucursal: c.sucursal, tipo_gasto: c.tipo_gasto, concepto: fila.concepto + sufijoCaja(fila), marca: 'dazujo' });
      break;
    case 'dividir': {
      const r = calcularDivision(c.division.modo, c.division.partes, fila.monto, (s) => sucursalesDb.existeActiva(s));
      if (r.error) throw new Error(r.error);
      grupoId = nuevoGrupoId();
      for (const f of r.filas) {
        crearGasto({ fecha: fila.fecha, monto: f.monto, sucursal: f.sucursal, tipo_gasto: c.tipo_gasto, concepto: fila.concepto + sufijoCaja(fila), marca: 'dazujo', grupo_id: grupoId, monto_total: fila.monto });
      }
      detalle = { tipo_gasto: c.tipo_gasto, division: c.division };
      break;
    }
    case 'personal':
      detalle = { tipo_gasto: TIPO_DIRECCION };
      gastoId = crearGasto({ ...base, sucursal: SUCURSAL_ADMINISTRACION, tipo_gasto: TIPO_DIRECCION, concepto: fila.concepto + sufijoCaja(fila), marca: 'dazujo' });
      break;
    case 'laboratorio':
      detalle = { tipo_gasto: c.tipo_gasto };
      gastoId = crearGasto({ ...base, sucursal: SUCURSAL_LABORATORIO, tipo_gasto: c.tipo_gasto, concepto: fila.concepto + sufijoCaja(fila), marca: 'laboratorio' });
      break;
    case 'tomox': {
      const sucursal = c.sucursal || fila.sucursal_origen;
      detalle = { tipo_gasto: c.tipo_gasto, sucursal };
      gastoId = crearGasto({ ...base, sucursal, tipo_gasto: c.tipo_gasto, concepto: fila.concepto + sufijoCaja(fila), marca: 'tomox' });
      break;
    }
    default:
      break; // no_contar o null (pendiente): no se crea gasto
  }

  db.prepare(
    `UPDATE gastos_caja SET clasificacion = ?, detalle = ?, gasto_id = ?, grupo_id = ?,
     clasificado_at = CASE WHEN ? IS NULL THEN NULL ELSE datetime('now') END WHERE id = ?`
  ).run(c.clasificacion, detalle ? JSON.stringify(detalle) : null, gastoId, grupoId, c.clasificacion, fila.id);
}

function clasificar(ids, body) {
  const c = prepararClasificacion(body);
  if (c.error) return { error: c.error };
  if (!Array.isArray(ids) || ids.length === 0) return { error: 'Selecciona al menos un gasto' };

  try {
    return enTransaccion(() => {
      const obtener = db.prepare('SELECT * FROM gastos_caja WHERE id = ?');
      let aplicados = 0;
      for (const id of ids) {
        const fila = obtener.get(id);
        if (!fila) continue;
        aplicarAFila(fila, c);
        aplicados++;
      }
      return { aplicados };
    });
  } catch (err) {
    return { error: err.message || 'No se pudo clasificar' };
  }
}

// Si se borra a mano (en Gastos) un gasto que vino de la caja, su renglon
// regresa a pendiente y se quitan las demas partes si estaba dividido.
function liberarPorGasto(gasto) {
  const fila = db
    .prepare('SELECT * FROM gastos_caja WHERE gasto_id = ? OR (grupo_id IS NOT NULL AND grupo_id = ?)')
    .get(gasto.id, gasto.grupo_id || '');
  if (!fila) return;
  borrarGastosDeFila(fila);
  db.prepare(
    'UPDATE gastos_caja SET clasificacion = NULL, detalle = NULL, gasto_id = NULL, grupo_id = NULL, clasificado_at = NULL WHERE id = ?'
  ).run(fila.id);
}

function listar(mes) {
  return db
    .prepare('SELECT * FROM gastos_caja WHERE mes = ? ORDER BY sucursal_origen, fecha, id')
    .all(mes)
    .map((f) => ({ ...f, detalle: f.detalle ? JSON.parse(f.detalle) : null }));
}

module.exports = { CLASIFICACIONES, sincronizarCorte, clasificar, liberarPorGasto, listar, borrarGastosDeFila };
