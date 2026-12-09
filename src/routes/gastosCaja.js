const express = require('express');
const gastosCaja = require('../gastosCaja');

const router = express.Router();

router.get('/', (req, res) => {
  const mes = String(req.query.mes || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return res.status(400).json({ error: 'Mes invalido' });
  res.json(gastosCaja.listar(mes));
});

// body: { ids: [..], clasificacion, tipo_gasto?, sucursal?, division? }
// clasificacion null regresa los renglones a pendiente.
router.post('/clasificar', (req, res) => {
  const { ids, ...resto } = req.body || {};
  const resultado = gastosCaja.clasificar(ids, { ...resto, clasificacion: resto.clasificacion ?? null });
  if (resultado.error) return res.status(400).json({ error: resultado.error });
  res.json(resultado);
});

module.exports = router;
