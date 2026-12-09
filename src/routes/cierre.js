const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const db = require('../db');
const sucursales = require('../sucursales');
const { enviarCSV, enviarXLSXMultiHoja } = require('../export');
const { procesarCorteMes } = require('../importadorCorte');
const { MARCAS, SUCURSAL_LABORATORIO } = require('../constants');
const { requireAdmin } = require('../auth');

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
  { header: 'Sucursal', key: 'sucursal', width: 18 },
  { header: 'Ingreso', key: 'ingreso', width: 16 },
  { header: 'Gasto', key: 'gasto', width: 16 },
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
  const gastos = db.prepare("SELECT sucursal, monto FROM gastos WHERE substr(fecha, 1, 7) = ? AND marca = ?").all(mes, marca);
  const ingresos = db.prepare('SELECT sucursal, monto FROM ingresos WHERE mes = ? AND marca = ?').all(mes, marca);

  // Laboratorio no se reparte por clinica (su gasto es unico), asi que se
  // muestra como un solo renglon con el total en vez de tabla por sucursal.
  if (marca === 'laboratorio') {
    const ingreso = ingresos.reduce((s, i) => s + i.monto, 0);
    const gasto = gastos.reduce((s, g) => s + g.monto, 0);
    const utilidad = ingreso - gasto;
    return [{ sucursal: SUCURSAL_LABORATORIO, ingreso, gasto, utilidad, margen: margenTexto(ingreso, utilidad) }];
  }

  // Las sucursales activas cubren los meses futuros; las que ya se dieron de
  // baja se siguen mostrando en los meses donde alcanzaron a tener actividad,
  // para no perder la utilidad historica de ese cierre.
  const nombresSucursales = new Set(sucursales.listarActivas());
  for (const g of gastos) nombresSucursales.add(g.sucursal);
  for (const i of ingresos) nombresSucursales.add(i.sucursal);

  const filas = [...nombresSucursales].map((sucursal) => {
    const ingreso = ingresos.filter((i) => i.sucursal === sucursal).reduce((s, i) => s + i.monto, 0);
    const gasto = gastos.filter((g) => g.sucursal === sucursal).reduce((s, g) => s + g.monto, 0);
    const utilidad = ingreso - gasto;
    return { sucursal, ingreso, gasto, utilidad, margen: margenTexto(ingreso, utilidad) };
  });

  const totalIngreso = filas.reduce((s, f) => s + f.ingreso, 0);
  const totalGasto = filas.reduce((s, f) => s + f.gasto, 0);
  const totalUtilidad = totalIngreso - totalGasto;
  filas.push({
    sucursal: 'TOTAL',
    ingreso: totalIngreso,
    gasto: totalGasto,
    utilidad: totalUtilidad,
    margen: margenTexto(totalIngreso, totalUtilidad),
  });

  return filas;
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

  res.json({ sucursal, mes, total });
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

  return { ingresos, gastos, cuentas };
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

  const { ingresos, gastos, cuentas } = datosDelMes(params.mes, params.marca);
  res.json({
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

  const { ingresos, gastos, cuentas } = datosDelMes(params.mes, params.marca);

  db.exec('BEGIN');
  try {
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

  res.json({ ...params, ingresos: ingresos.length, gastos: gastos.length, cuentas: cuentas.length });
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
