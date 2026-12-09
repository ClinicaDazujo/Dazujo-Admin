const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const db = require('../db');
const { enviarCSV, enviarXLSXMultiHoja } = require('../export');
const { procesarCorteMes } = require('../importadorCorte');
const { MARCAS, SUCURSAL_LABORATORIO } = require('../constants');
const { requireAdmin } = require('../auth');
const { resumenGastosMes } = require('../reparto');
const gastosCaja = require('../gastosCaja');

const router = express.Router();

const uploadCorte = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!/\.xlsx?$/i.test(file.originalname)) return cb(new Error('El archivo debe ser un Excel (.xls o .xlsx)'));
    cb(null, true);
  },
});

function manejarErrorMulter(err, req, res, next) {
  if (err) return res.status(400).json({ error: err.message || 'Error al subir el archivo' });
  next();
}

const COLUMNAS = [
  { header: 'Sucursal', key: 'sucursal', width: 22 },
  { header: 'Ingreso', key: 'ingreso', width: 16 },
  { header: 'Gasto directo', key: 'directo', width: 16 },
  { header: 'Administracion', key: 'administracion', width: 16 },
  { header: 'Gasto total', key: 'gasto', width: 16 },
  { header: 'Utilidad', key: 'utilidad', width: 16 },
  { header: 'Margen', key: 'margen', width: 12 },
];

function mesActual() {
  const hoy = new Date();
  return `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`;
}

function margenTexto(ingreso, utilidad) {
  return ingreso > 0 ? `${((utilidad / ingreso) * 100).toFixed(1)}%` : '-';
}

function resumenMes(mes, marca) {
  const r = resumenGastosMes(mes, marca);

  const filas = r.clinicas.map((sucursal) => {
    const ingreso = r.ingreso[sucursal] || 0;
    const directo = r.directo[sucursal] || 0;
    const administracion = marca === 'laboratorio' ? 0 : r.parteAdministracion;
    const gasto = directo + administracion;
    const utilidad = ingreso - gasto;
    return { sucursal, ingreso, directo, administracion, gasto, utilidad, margen: margenTexto(ingreso, utilidad) };
  });

  const suma = (k) => filas.reduce((s, f) => s + f[k], 0);
  const totalIngreso = suma('ingreso');
  // El total usa la Administracion completa (por si no hubiera clinicas entre
  // las cuales repartirla, no se pierde).
  const totalDirecto = suma('directo');
  const totalAdministracion = marca === 'laboratorio' ? 0 : r.administracion;
  const totalGasto = totalDirecto + totalAdministracion;
  const totalUtilidad = totalIngreso - totalGasto;

  if (marca !== 'laboratorio') {
    filas.push({
      sucursal: 'TOTAL CLINICAS',
      ingreso: totalIngreso,
      directo: totalDirecto,
      administracion: totalAdministracion,
      gasto: totalGasto,
      utilidad: totalUtilidad,
      margen: margenTexto(totalIngreso, totalUtilidad),
    });
  }

  if (r.direccion > 0 || marca === 'dazujo') {
    filas.push({ sucursal: 'Gastos personales (no operativos)', gasto: r.direccion, utilidad: -r.direccion });
    const final = totalUtilidad - r.direccion;
    filas.push({ sucursal: 'UTILIDAD FINAL', utilidad: final, margen: margenTexto(totalIngreso, final) });
  }

  // Centavos redondeados para la exportacion (el reparto puede dejar decimales).
  const redondear = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);
  return filas.map((f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, redondear(v)])));
}

function mesValido(valor) {
  return /^\d{4}-\d{2}$/.test(valor) ? valor : mesActual();
}

function marcaValida(valor) {
  return MARCAS.includes(valor) ? valor : 'dazujo';
}

router.post('/importar', uploadCorte.single('archivo'), manejarErrorMulter, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Falta el archivo' });

  let resultado;
  try {
    resultado = procesarCorteMes(req.file.buffer);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'No se pudo leer el archivo' });
  }

  const { sucursal, mes, total } = resultado;
  // El corte de caja siempre es ingreso de Dazujo (no aplica a Tomox/Laboratorio).
  db.prepare("DELETE FROM ingresos WHERE sucursal = ? AND mes = ? AND marca = 'dazujo'").run(sucursal, mes);
  db.prepare("INSERT INTO ingresos (sucursal, mes, monto, concepto, marca) VALUES (?, ?, ?, ?, 'dazujo')").run(
    sucursal,
    mes,
    total,
    'Importado de corte de caja'
  );

  // Los gastos de la caja del corte se transcriben para clasificarlos.
  let caja = null;
  try {
    caja = gastosCaja.sincronizarCorte(sucursal, mes, resultado.gastos || []);
  } catch (err) {
    caja = { error: 'Se registro el ingreso, pero no se pudieron transcribir los gastos de caja.' };
  }

  res.json({ sucursal, mes, total, caja });
});

// ---------------------------------------------------------------------------
// Borrar mes: elimina todos los ingresos y gastos de un mes de una marca para
// poder rehacer el cierre desde cero. Las cuentas por pagar cuyo pago genero
// alguno de esos gastos se regresan a "pendiente" (igual que al desmarcarlas
// a mano), para que no queden como pagadas sin gasto.
// ---------------------------------------------------------------------------
const DIR_COMPROBANTES = path.join(__dirname, '..', '..', 'data', 'comprobantes');
const MES_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

function datosDelMes(mes, marca) {
  const ingresos = db.prepare('SELECT id, monto FROM ingresos WHERE mes = ? AND marca = ?').all(mes, marca);
  const gastos = db
    .prepare('SELECT id, monto, grupo_id, comprobante FROM gastos WHERE substr(fecha, 1, 7) = ? AND marca = ?')
    .all(mes, marca);

  const idsGasto = new Set(gastos.map((g) => g.id));
  const grupos = new Set(gastos.map((g) => g.grupo_id).filter(Boolean));
  const cuentas = db
    .prepare('SELECT id, gasto_id, gasto_grupo_id FROM cuentas_por_pagar WHERE pagada = 1')
    .all()
    .filter((c) => idsGasto.has(c.gasto_id) || grupos.has(c.gasto_grupo_id));

  // Gastos de caja transcritos de los cortes (los cortes son de Dazujo): al
  // borrar el mes de Dazujo se borran tambien, junto con los gastos que hayan
  // generado aunque esten en Tomox o Laboratorio.
  const caja = marca === 'dazujo' ? db.prepare('SELECT * FROM gastos_caja WHERE mes = ?').all(mes) : [];

  return { ingresos, gastos, cuentas, caja };
}

function leerMesYMarca(fuente) {
  const mes = String(fuente.mes || '');
  if (!MES_REGEX.test(mes)) return { error: 'Mes invalido' };
  if (!MARCAS.includes(fuente.marca)) return { error: 'Marca invalida' };
  return { mes, marca: fuente.marca };
}

router.get('/borrar-mes', requireAdmin, (req, res) => {
  const params = leerMesYMarca(req.query);
  if (params.error) return res.status(400).json({ error: params.error });

  const { ingresos, gastos, cuentas, caja } = datosDelMes(params.mes, params.marca);
  res.json({
    caja: caja.length,
    ...params,
    ingresos: ingresos.length,
    totalIngresos: ingresos.reduce((s, i) => s + i.monto, 0),
    gastos: gastos.length,
    totalGastos: gastos.reduce((s, g) => s + g.monto, 0),
    cuentas: cuentas.length,
  });
});

router.post('/borrar-mes', requireAdmin, (req, res) => {
  const params = leerMesYMarca(req.body || {});
  if (params.error) return res.status(400).json({ error: params.error });

  const { ingresos, gastos, cuentas, caja } = datosDelMes(params.mes, params.marca);
  const idsBorrados = new Set(gastos.map((g) => g.id));
  const gruposBorrados = new Set(gastos.map((g) => g.grupo_id).filter(Boolean));

  db.exec('BEGIN');
  try {
    for (const f of caja) {
      gastosCaja.borrarGastosDeFila(f);
      db.prepare('DELETE FROM gastos_caja WHERE id = ?').run(f.id);
    }
    // Tomox/Laboratorio: si alguno de los gastos que se borran vino de la
    // caja de un corte, ese renglon regresa a pendiente.
    if (params.marca !== 'dazujo') {
      const ligados = db.prepare('SELECT id, gasto_id, grupo_id FROM gastos_caja WHERE gasto_id IS NOT NULL OR grupo_id IS NOT NULL').all();
      for (const f of ligados) {
        if (idsBorrados.has(f.gasto_id) || gruposBorrados.has(f.grupo_id)) {
          db.prepare(
            'UPDATE gastos_caja SET clasificacion = NULL, detalle = NULL, gasto_id = NULL, grupo_id = NULL, clasificado_at = NULL WHERE id = ?'
          ).run(f.id);
        }
      }
    }

    const regresarAPendiente = db.prepare(
      'UPDATE cuentas_por_pagar SET pagada = 0, gasto_id = NULL, gasto_grupo_id = NULL WHERE id = ?'
    );
    for (const c of cuentas) regresarAPendiente.run(c.id);

    const borrarGasto = db.prepare('DELETE FROM gastos WHERE id = ?');
    for (const g of gastos) borrarGasto.run(g.id);

    const borrarIngreso = db.prepare('DELETE FROM ingresos WHERE id = ?');
    for (const i of ingresos) borrarIngreso.run(i.id);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: 'No se pudo borrar el mes; no se borro nada.' });
  }

  // Las fotos de comprobante se borran ya que la base de datos quedo bien.
  for (const g of gastos) {
    if (g.comprobante) fs.unlink(path.join(DIR_COMPROBANTES, g.comprobante), () => {});
  }

  res.json({ ...params, ingresos: ingresos.length, gastos: gastos.length, cuentas: cuentas.length, caja: caja.length });
});

router.get('/export/csv', (req, res) => {
  const mes = mesValido(req.query.mes);
  const marca = marcaValida(req.query.marca);
  enviarCSV(res, `cierre_${mes}_${marca}`, COLUMNAS, resumenMes(mes, marca));
});

const COLUMNAS_TENDENCIA = [
  { header: 'Mes', key: 'mes', width: 14 },
  { header: 'Ingreso', key: 'ingreso', width: 16 },
  { header: 'Gasto', key: 'gasto', width: 16 },
  { header: 'Utilidad', key: 'utilidad', width: 16 },
];

// POST (no GET) porque va con las imagenes de las graficas ya renderizadas en
// el navegador, que no caben de forma practica en la URL de un enlace normal.
router.post('/export/xlsx', async (req, res) => {
  const mes = mesValido(req.body.mes);
  const marca = marcaValida(req.body.marca);
  const graficas = Array.isArray(req.body.graficas) ? req.body.graficas : [];

  const hojas = [{ nombre: 'Cierre de mes', columnas: COLUMNAS, filas: resumenMes(mes, marca), graficas }];

  const tendencia = req.body.tendencia;
  if (tendencia && Array.isArray(tendencia.filas)) {
    hojas.push({
      nombre: 'Tendencia',
      columnas: COLUMNAS_TENDENCIA,
      filas: tendencia.filas,
      graficas: Array.isArray(tendencia.graficas) ? tendencia.graficas : [],
    });
  }

  await enviarXLSXMultiHoja(res, `cierre_${mes}_${marca}`, hojas);
});

module.exports = router;
