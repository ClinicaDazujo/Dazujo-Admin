const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const { enviarCSV, enviarXLSX } = require('../export');
const { TIPOS_GASTO, MARCAS, SUCURSAL_LABORATORIO } = require('../constants');
const sucursalesDb = require('../sucursales');
const { calcularDivision, nuevoGrupoId } = require('../division');
const gastosCaja = require('../gastosCaja');

const router = express.Router();

const DIR_COMPROBANTES = path.join(__dirname, '..', '..', 'data', 'comprobantes');
fs.mkdirSync(DIR_COMPROBANTES, { recursive: true });

const EXTENSIONES_PERMITIDAS = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic' };

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, DIR_COMPROBANTES),
    filename: (req, file, cb) => {
      const ext = EXTENSIONES_PERMITIDAS[file.mimetype] || path.extname(file.originalname) || '';
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!EXTENSIONES_PERMITIDAS[file.mimetype]) return cb(new Error('El comprobante debe ser una imagen (jpg, png o webp)'));
    cb(null, true);
  },
});

function borrarComprobante(nombreArchivo) {
  if (!nombreArchivo) return;
  fs.unlink(path.join(DIR_COMPROBANTES, nombreArchivo), () => {});
}

const COLUMNAS = [
  { header: 'Marca', key: 'marca', width: 14 },
  { header: 'Sucursal', key: 'sucursal', width: 18 },
  { header: 'Tipo de Gasto', key: 'tipo_gasto', width: 25 },
  { header: 'Concepto', key: 'concepto', width: 25 },
  { header: 'Fecha', key: 'fecha', width: 15 },
  { header: 'Monto', key: 'monto', width: 15 },
  { header: 'Compartido', key: 'compartido', width: 14 },
  { header: 'Monto Total Compartido', key: 'monto_total', width: 22 },
];

function paraExportar(gastos) {
  return gastos.map((g) => ({ ...g, compartido: g.grupo_id ? 'Si' : 'No' }));
}

// Valida que la sucursal tenga sentido para la marca indicada. Para
// Laboratorio no se le pide sucursal al usuario: siempre se usa la misma
// sucursal ficticia fija (el gasto de Laboratorio no se reparte por clinica).
function sucursalValidaParaMarca(sucursal, marca) {
  if (marca === 'laboratorio') return sucursal === SUCURSAL_LABORATORIO;
  return sucursalesDb.existeActiva(sucursal);
}

function normalizarMarcaYSucursal(body) {
  const marca = MARCAS.includes(body.marca) ? body.marca : 'dazujo';
  if (marca === 'laboratorio') body.sucursal = SUCURSAL_LABORATORIO;
  return marca;
}

// Dazujo usa el catalogo fijo de TIPOS_GASTO; Tomox y Laboratorio lo escriben
// libremente (no comparten ese catalogo con Dazujo).
function tipoGastoValidoParaMarca(tipoGasto, marca) {
  if (marca === 'dazujo') return TIPOS_GASTO.includes(tipoGasto);
  return typeof tipoGasto === 'string' && tipoGasto.trim().length > 0;
}

function validarGasto(body, marca) {
  const requeridos = ['sucursal', 'tipo_gasto', 'concepto', 'fecha', 'monto'];
  for (const campo of requeridos) {
    if (body[campo] === undefined || body[campo] === null || body[campo] === '') {
      return `Falta el campo: ${campo}`;
    }
  }
  if (!sucursalValidaParaMarca(body.sucursal, marca)) return 'Sucursal invalida';
  if (!tipoGastoValidoParaMarca(body.tipo_gasto, marca)) return 'Tipo de gasto invalido';
  if (Number.isNaN(Number(body.monto))) return 'El monto debe ser un numero';
  return null;
}

function manejarErrorMulter(err, req, res, next) {
  if (err) return res.status(400).json({ error: err.message || 'Error al subir el comprobante' });
  next();
}

router.get('/', (req, res) => {
  const gastos = db.prepare('SELECT * FROM gastos ORDER BY fecha DESC, id DESC').all();
  res.json(gastos);
});

router.get('/comprobante/:archivo', (req, res) => {
  const existe = db.prepare('SELECT id FROM gastos WHERE comprobante = ?').get(req.params.archivo);
  if (!existe) return res.status(404).json({ error: 'No encontrado' });
  res.sendFile(path.join(DIR_COMPROBANTES, req.params.archivo));
});

router.post('/', upload.single('comprobante'), manejarErrorMulter, (req, res) => {
  const marca = normalizarMarcaYSucursal(req.body);
  const error = validarGasto(req.body, marca);
  if (error) {
    borrarComprobante(req.file?.filename);
    return res.status(400).json({ error });
  }

  const { sucursal, tipo_gasto, concepto, fecha, monto } = req.body;
  const info = db
    .prepare(
      `INSERT INTO gastos (sucursal, tipo_gasto, concepto, fecha, monto, comprobante, marca)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(sucursal, tipo_gasto, concepto, fecha, Number(monto), req.file?.filename || null, marca);

  const nuevo = db.prepare('SELECT * FROM gastos WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(nuevo);
});

router.post('/compartido', upload.single('comprobante'), manejarErrorMulter, (req, res) => {
  const { tipo_gasto, concepto, fecha } = req.body;
  const modo = req.body.modo || 'igual';
  const marca = MARCAS.includes(req.body.marca) ? req.body.marca : 'dazujo';

  let partes = req.body.partes;
  if (typeof partes === 'string') {
    try {
      partes = JSON.parse(partes);
    } catch {
      partes = [];
    }
  }

  const fallar = (error) => {
    borrarComprobante(req.file?.filename);
    return res.status(400).json({ error });
  };

  if (marca === 'laboratorio') return fallar('Laboratorio no admite gastos divididos por sucursal');

  const division = calcularDivision(modo, partes, req.body.monto, (s) => sucursalValidaParaMarca(s, marca));
  if (division.error) return fallar(division.error);
  if (!tipoGastoValidoParaMarca(tipo_gasto, marca)) return fallar('Tipo de gasto invalido');
  if (!concepto) return fallar('Falta el campo: concepto');
  if (!fecha) return fallar('Falta el campo: fecha');

  const { filas: filasMonto, montoTotal } = division;
  const grupoId = nuevoGrupoId();
  const insert = db.prepare(
    `INSERT INTO gastos (sucursal, tipo_gasto, concepto, fecha, monto, grupo_id, monto_total, comprobante, marca)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const creados = filasMonto.map((f) => {
    const info = insert.run(f.sucursal, tipo_gasto, concepto, fecha, f.monto, grupoId, montoTotal, req.file?.filename || null, marca);
    return db.prepare('SELECT * FROM gastos WHERE id = ?').get(info.lastInsertRowid);
  });

  res.status(201).json(creados);
});

router.put('/:id', upload.single('comprobante'), manejarErrorMulter, (req, res) => {
  const existente = db.prepare('SELECT * FROM gastos WHERE id = ?').get(req.params.id);
  if (!existente) {
    borrarComprobante(req.file?.filename);
    return res.status(404).json({ error: 'No encontrado' });
  }

  const sucursal = req.body.sucursal ?? existente.sucursal;
  const tipo_gasto = req.body.tipo_gasto ?? existente.tipo_gasto;
  const concepto = req.body.concepto ?? existente.concepto;
  const fecha = req.body.fecha ?? existente.fecha;
  const monto = req.body.monto !== undefined ? Number(req.body.monto) : existente.monto;
  const comprobante = req.file ? req.file.filename : existente.comprobante;

  db.prepare(
    `UPDATE gastos
     SET sucursal = ?, tipo_gasto = ?, concepto = ?, fecha = ?, monto = ?, comprobante = ?
     WHERE id = ?`
  ).run(sucursal, tipo_gasto, concepto, fecha, monto, comprobante, req.params.id);

  if (req.file && existente.comprobante) borrarComprobante(existente.comprobante);

  const actualizado = db.prepare('SELECT * FROM gastos WHERE id = ?').get(req.params.id);
  res.json(actualizado);
});

router.delete('/:id', (req, res) => {
  const existente = db.prepare('SELECT id, grupo_id, comprobante FROM gastos WHERE id = ?').get(req.params.id);
  if (!existente) return res.status(404).json({ error: 'No encontrado' });
  // Si el gasto vino de la caja de un corte, ese renglon regresa a "por
  // clasificar" (y si estaba dividido se quitan tambien las otras partes).
  gastosCaja.liberarPorGasto(existente);
  db.prepare('DELETE FROM gastos WHERE id = ?').run(req.params.id);
  if (existente.comprobante) borrarComprobante(existente.comprobante);
  res.status(204).end();
});

function gastosFiltrados(query) {
  const condiciones = [];
  const parametros = [];

  if (query.sucursal) {
    condiciones.push('sucursal = ?');
    parametros.push(query.sucursal);
  }
  if (query.mes && /^\d{2}$/.test(query.mes)) {
    condiciones.push("substr(fecha, 6, 2) = ?");
    parametros.push(query.mes);
  }
  if (query.anio && /^\d{4}$/.test(query.anio)) {
    condiciones.push("substr(fecha, 1, 4) = ?");
    parametros.push(query.anio);
  }
  if (query.marca && MARCAS.includes(query.marca)) {
    condiciones.push('marca = ?');
    parametros.push(query.marca);
  }

  const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
  return db.prepare(`SELECT * FROM gastos ${where} ORDER BY fecha DESC, id DESC`).all(...parametros);
}

function nombreArchivoExport(query) {
  const partes = ['gastos', query.marca, query.sucursal, query.anio, query.mes].filter(Boolean);
  return partes.join('_');
}

function conFilaTotal(filas) {
  const suma = Math.round(filas.reduce((s, f) => s + f.monto, 0) * 100) / 100;
  return [...filas, { marca: '', sucursal: '', tipo_gasto: '', concepto: 'TOTAL', fecha: '', monto: suma, compartido: '', monto_total: '' }];
}

router.get('/export/csv', (req, res) => {
  const gastos = gastosFiltrados(req.query);
  enviarCSV(res, nombreArchivoExport(req.query), COLUMNAS, conFilaTotal(paraExportar(gastos)));
});

router.get('/export/xlsx', async (req, res) => {
  const gastos = gastosFiltrados(req.query);
  await enviarXLSX(res, nombreArchivoExport(req.query), 'Gastos', COLUMNAS, conFilaTotal(paraExportar(gastos)));
});

module.exports = router;
