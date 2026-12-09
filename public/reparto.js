// Reglas del cierre para repartir gastos entre clinicas. Son las mismas que
// aplica el servidor en src/reparto.js (exportaciones); si se cambia algo
// aqui, hay que cambiarlo alla tambien.
//
// - Gastos de direccion (tipo "Gastos personales de direccion"): no se restan
//   a ninguna clinica; el cierre los muestra aparte.
// - Gastos operativos de Oficina = Administracion: se reparten en partes
//   iguales entre las clinicas del mes.
// - Clinicas del mes: las sucursales activas mas las dadas de baja que
//   tuvieron ingresos o gastos ese mes, sin contar Oficina.
const REPARTO = {
  tipoDireccion: 'Gastos personales de dirección (no operativo)',
  sucursalAdministracion: 'Oficina',
  sucursalLaboratorio: 'Laboratorio',
  activas: [],
};

function configurarReparto(config) {
  if (config.tipoDireccion) REPARTO.tipoDireccion = config.tipoDireccion;
  if (config.sucursalAdministracion) REPARTO.sucursalAdministracion = config.sucursalAdministracion;
  if (config.sucursalLaboratorio) REPARTO.sucursalLaboratorio = config.sucursalLaboratorio;
  REPARTO.activas = config.sucursales || [];
}

function esGastoDireccion(g) {
  return g.tipo_gasto === REPARTO.tipoDireccion;
}

// gastos/ingresos: listas completas; se filtran aqui por mes y marca.
function resumenGastosMes(gastos, ingresos, mes, marca) {
  const delMes = gastos.filter((g) => g.marca === marca && g.fecha.slice(0, 7) === mes);
  const ingresosMes = ingresos.filter((i) => i.marca === marca && i.mes === mes);

  const direccion = delMes.filter(esGastoDireccion).reduce((s, g) => s + g.monto, 0);
  const operativos = delMes.filter((g) => !esGastoDireccion(g));

  const ingreso = {};
  for (const i of ingresosMes) ingreso[i.sucursal] = (ingreso[i.sucursal] || 0) + i.monto;

  if (marca === 'laboratorio') {
    const lab = REPARTO.sucursalLaboratorio;
    return {
      clinicas: [lab],
      ingreso: { [lab]: ingresosMes.reduce((s, i) => s + i.monto, 0) },
      directo: { [lab]: operativos.reduce((s, g) => s + g.monto, 0) },
      administracion: 0,
      parteAdministracion: 0,
      direccion,
    };
  }

  const nombres = new Set(REPARTO.activas);
  for (const g of delMes) nombres.add(g.sucursal);
  for (const i of ingresosMes) nombres.add(i.sucursal);
  nombres.delete(REPARTO.sucursalAdministracion);
  const clinicas = [...nombres];

  const directo = {};
  let administracion = 0;
  for (const g of operativos) {
    if (g.sucursal === REPARTO.sucursalAdministracion) administracion += g.monto;
    else directo[g.sucursal] = (directo[g.sucursal] || 0) + g.monto;
  }

  return {
    clinicas,
    ingreso,
    directo,
    administracion,
    parteAdministracion: clinicas.length ? administracion / clinicas.length : 0,
    direccion,
  };
}

// Gasto operativo de una clinica: su gasto directo mas su parte de
// Administracion (sin gastos de direccion).
function gastoDeClinica(resumen, sucursal) {
  const parte = resumen.clinicas.includes(sucursal) ? resumen.parteAdministracion : 0;
  return (resumen.directo[sucursal] || 0) + parte;
}
