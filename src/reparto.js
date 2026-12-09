// Reglas del cierre para repartir gastos entre clinicas. El navegador
// (public/cierre.js) aplica exactamente las mismas reglas para el tablero;
// si se cambia algo aqui, hay que cambiarlo alla tambien.
//
// - Gastos personales de la duena (TIPO_DIRECCION): no se restan a ninguna clinica.
// - Gastos operativos de Oficina (SUCURSAL_ADMINISTRACION) = Administracion:
//   se reparten en partes iguales entre las clinicas del mes.
// - Clinicas del mes: las sucursales activas mas las dadas de baja que
//   tuvieron ingresos o gastos ese mes, sin contar Oficina.
const db = require('./db');
const sucursales = require('./sucursales');
const { TIPO_DIRECCION, SUCURSAL_ADMINISTRACION, SUCURSAL_LABORATORIO } = require('./constants');

function resumenGastosMes(mes, marca) {
  const gastos = db
    .prepare('SELECT sucursal, tipo_gasto, monto FROM gastos WHERE substr(fecha, 1, 7) = ? AND marca = ?')
    .all(mes, marca);
  const ingresos = db.prepare('SELECT sucursal, monto FROM ingresos WHERE mes = ? AND marca = ?').all(mes, marca);

  const direccion = gastos.filter((g) => g.tipo_gasto === TIPO_DIRECCION).reduce((s, g) => s + g.monto, 0);
  const operativos = gastos.filter((g) => g.tipo_gasto !== TIPO_DIRECCION);

  const ingresoPorSucursal = {};
  for (const i of ingresos) ingresoPorSucursal[i.sucursal] = (ingresoPorSucursal[i.sucursal] || 0) + i.monto;

  // Laboratorio no se reparte por clinica (su gasto es unico).
  if (marca === 'laboratorio') {
    const directo = operativos.reduce((s, g) => s + g.monto, 0);
    return {
      clinicas: [SUCURSAL_LABORATORIO],
      ingreso: { [SUCURSAL_LABORATORIO]: ingresos.reduce((s, i) => s + i.monto, 0) },
      directo: { [SUCURSAL_LABORATORIO]: directo },
      administracion: 0,
      parteAdministracion: 0,
      direccion,
    };
  }

  const nombres = new Set(sucursales.listarActivas());
  for (const g of gastos) nombres.add(g.sucursal);
  for (const i of ingresos) nombres.add(i.sucursal);
  nombres.delete(SUCURSAL_ADMINISTRACION);
  const clinicas = [...nombres];

  const directo = {};
  let administracion = 0;
  for (const g of operativos) {
    if (g.sucursal === SUCURSAL_ADMINISTRACION) administracion += g.monto;
    else directo[g.sucursal] = (directo[g.sucursal] || 0) + g.monto;
  }

  return {
    clinicas,
    ingreso: ingresoPorSucursal,
    directo,
    administracion,
    parteAdministracion: clinicas.length ? administracion / clinicas.length : 0,
    direccion,
  };
}

// Gasto operativo de una clinica en el mes: su gasto directo mas su parte de
// Administracion (sin gastos de direccion).
function gastoDeClinica(resumen, sucursal) {
  const parte = resumen.clinicas.includes(sucursal) ? resumen.parteAdministracion : 0;
  return (resumen.directo[sucursal] || 0) + parte;
}

module.exports = { resumenGastosMes, gastoDeClinica };
