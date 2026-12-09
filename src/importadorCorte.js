const XLSX = require('xlsx');
const sucursalesDb = require('./sucursales');

function normalizar(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .trim();
}

// Alias de nombres historicos/alternos hacia el nombre canonico de la sucursal
// (el mismo criterio que se uso para mapear los Excel de cierre de mes).
const ALIAS_SUCURSAL = [
  ['RAMOS', 'Benavides'],
  ['BENAVIDES', 'Benavides'],
  ['NAZAS', 'Torreón'],
  ['TORREON', 'Torreón'],
  ['LAS TORRES', 'Las Torres'],
  ['TORRES', 'Las Torres'],
  ['TERESITAS', 'Cardenas'],
  ['CARDENAS', 'Cardenas'],
  ['SATELITE', 'Satélite'],
  ['ROMA', 'Satélite'],
  ['FLORES', 'Flores'],
  ['MIRASIERRA', 'Mirasierra'],
  ['SEMINARIO', 'Seminario'],
  ['IXTLERO', 'Ixtlero'],
  ['CENTRO', 'Centro'],
  ['PARRAS', 'Parras'],
  ['ETNIAS', 'Etnias'],
  ['OFICINA', 'Oficina'],
];

function mapearSucursal(etiqueta) {
  const t = normalizar(etiqueta);
  if (!t) return null;
  const encontrado = ALIAS_SUCURSAL.find(([alias]) => t.includes(alias));
  return encontrado ? encontrado[1] : null;
}

function extraerSucursalDeTitulo(filas) {
  for (let r = 0; r < Math.min(10, filas.length); r++) {
    for (const celda of filas[r] || []) {
      if (typeof celda === 'string' && /CORTE\s+DE\s+CAJA/i.test(celda)) {
        return celda.replace(/CORTE\s+DE\s+CAJA/i, '').trim();
      }
    }
  }
  return null;
}

function encontrarEncabezadoTabla(filas) {
  for (let r = 0; r < filas.length; r++) {
    const fila = filas[r] || [];
    const colMonto = fila.findIndex((c) => typeof c === 'string' && /MONTO\s*PAGO/i.test(c));
    if (colMonto === -1) continue;
    const colFecha = fila.findIndex((c) => typeof c === 'string' && /FECHA\s*PAGO/i.test(c));
    return { filaHeader: r, colMonto, colFecha };
  }
  return null;
}

function extraerTotalYMes(filas, filaHeader, colMonto, colFecha) {
  const conteoMeses = {};

  for (let r = filaHeader + 1; r < filas.length; r++) {
    const fila = filas[r] || [];
    const primerTexto = fila.find((c) => typeof c === 'string' && c.trim());

    if (primerTexto && normalizar(primerTexto) === 'TOTAL') {
      const total = Number(fila[colMonto]);
      if (Number.isNaN(total)) return null;
      return { total, conteoMeses };
    }

    if (colFecha !== -1) {
      const valor = fila[colFecha];
      const fecha = valor instanceof Date ? valor : typeof valor === 'string' && valor ? new Date(valor) : null;
      if (fecha && !Number.isNaN(fecha.getTime())) {
        const clave = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
        conteoMeses[clave] = (conteoMeses[clave] || 0) + 1;
      }
    }
  }

  return null;
}

// Fecha de un gasto: Date de Excel, "dd/mm/aaaa" o "aaaa-mm-dd" -> "aaaa-mm-dd".
function fechaISO(valor) {
  if (valor instanceof Date && !Number.isNaN(valor.getTime())) {
    return `${valor.getFullYear()}-${String(valor.getMonth() + 1).padStart(2, '0')}-${String(valor.getDate()).padStart(2, '0')}`;
  }
  const texto = String(valor || '').trim();
  let m = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

// Tabla "GASTOS" del corte de CMP (lo que salio de la caja de la clinica):
// encabezado Concepto | Metodo Pago | Fecha Gasto | Importe, hasta "Total:".
function extraerGastosCaja(filas) {
  const filaHeader = filas.findIndex((f) => (f || []).some((c) => typeof c === 'string' && /FECHA\s*GASTO/i.test(c)));
  if (filaHeader === -1) return [];

  const header = filas[filaHeader];
  const col = (re) => header.findIndex((c) => typeof c === 'string' && re.test(normalizar(c)));
  const colConcepto = col(/^CONCEPTO/);
  const colMetodo = col(/^METODO/);
  const colFecha = col(/^FECHA\s*GASTO/);
  const colImporte = col(/^IMPORTE/);
  if (colConcepto === -1 || colFecha === -1 || colImporte === -1) return [];

  const gastos = [];
  for (let r = filaHeader + 1; r < filas.length; r++) {
    const fila = filas[r] || [];
    if (fila.some((c) => typeof c === 'string' && /^TOTAL/i.test(c.trim()))) break;
    const concepto = String(fila[colConcepto] ?? '').trim();
    const monto = Number(fila[colImporte]);
    const fecha = fechaISO(fila[colFecha]);
    if (!concepto || !fecha || Number.isNaN(monto) || monto === 0) continue;
    gastos.push({ concepto, metodo: colMetodo === -1 ? null : String(fila[colMetodo] ?? '').trim() || null, fecha, monto });
  }
  return gastos;
}

function procesarHoja(sheet) {
  const filas = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });

  const tituloSucursal = extraerSucursalDeTitulo(filas);
  if (!tituloSucursal) return { error: 'No se encontro el titulo "CORTE DE CAJA <sucursal>" en el archivo.' };

  const sucursal = mapearSucursal(tituloSucursal);
  if (!sucursal) return { error: `No se pudo identificar la sucursal a partir de "${tituloSucursal}".` };
  if (!sucursalesDb.existeActiva(sucursal)) {
    return { error: `La sucursal "${sucursal}" no esta activa; no se puede importar.` };
  }

  const encabezado = encontrarEncabezadoTabla(filas);
  if (!encabezado) return { error: 'No se encontro la columna "Monto Pago" de la primera tabla.' };

  const resultado = extraerTotalYMes(filas, encabezado.filaHeader, encabezado.colMonto, encabezado.colFecha);
  if (!resultado) return { error: 'No se encontro la fila "Total" de la primera tabla, o su monto no es valido.' };

  const meses = Object.entries(resultado.conteoMeses).sort((a, b) => b[1] - a[1]);
  if (meses.length === 0) return { error: 'No se pudieron leer fechas en la primera tabla para determinar el mes.' };

  return {
    sucursal,
    mes: meses[0][0],
    total: Math.round(resultado.total * 100) / 100,
    gastos: extraerGastosCaja(filas),
  };
}

// ---------------------------------------------------------------------------
// Formato "Reporte de ventas" (sistema de cobro de Etnias, distinto a CMP).
// La hoja "Resumen" trae:
//   CLÍNICA DENTAL DAZUJO · Sucursal Etnias
//   Reporte de ventas
//   Periodo: del 01/11/2026 al 30/11/2026
//   Concepto | Tickets | Importe
//   Ventas del periodo | 107 | 30685
// El ingreso del mes es el importe de "Ventas del periodo".
// ---------------------------------------------------------------------------

function textoCeldas(filas, maxFilas) {
  const textos = [];
  for (let r = 0; r < Math.min(maxFilas, filas.length); r++) {
    for (const celda of filas[r] || []) {
      if (typeof celda === 'string' && celda.trim()) textos.push(celda.trim());
    }
  }
  return textos;
}

function extraerSucursalReporteVentas(filas) {
  for (const texto of textoCeldas(filas, 10)) {
    const m = texto.match(/SUCURSAL\s+(.+)$/i);
    if (m) return m[1].trim();
  }
  return null;
}

// "dd/mm/aaaa" -> "aaaa-mm"
function mesDeFechaDMY(texto) {
  const m = String(texto).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  return `${m[3]}-${m[2].padStart(2, '0')}`;
}

function extraerMesDelPeriodo(filas) {
  for (const texto of textoCeldas(filas, 10)) {
    const m = texto.match(/PERIODO:?\s*DEL\s+(\S+)\s+AL\s+(\S+)/i);
    if (m) return { desde: mesDeFechaDMY(m[1]), hasta: mesDeFechaDMY(m[2]) };
  }
  return null;
}

function extraerVentasDelPeriodo(filas) {
  return extraerImporteDeConcepto(filas, 'VENTAS DEL PERIODO');
}

function extraerImporteDeConcepto(filas, concepto) {
  for (let r = 0; r < filas.length; r++) {
    const fila = filas[r] || [];
    const colConcepto = fila.findIndex((c) => typeof c === 'string' && normalizar(c) === concepto);
    if (colConcepto === -1) continue;

    // La columna "Importe" se toma del encabezado de esa tabla; si no se
    // encuentra, se usa el ultimo numero del renglon.
    let colImporte = -1;
    for (let h = r - 1; h >= Math.max(0, r - 3) && colImporte === -1; h--) {
      colImporte = (filas[h] || []).findIndex((c) => typeof c === 'string' && normalizar(c) === 'IMPORTE');
    }
    const valor = colImporte !== -1 ? fila[colImporte] : [...fila].reverse().find((c) => typeof c === 'number');
    const total = typeof valor === 'number' ? valor : Number(String(valor ?? '').replace(/[$,\s]/g, ''));
    return valor === null || valor === undefined || Number.isNaN(total) ? null : total;
  }
  return null;
}

function procesarHojaReporteVentas(sheet) {
  const filas = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });

  const textos = textoCeldas(filas, 10).map(normalizar);
  if (!textos.some((t) => t.startsWith('REPORTE DE VENTAS'))) {
    return { error: 'No es un corte "Reporte de ventas".' };
  }

  const nombreSucursal = extraerSucursalReporteVentas(filas);
  if (!nombreSucursal) return { error: 'No se encontro "Sucursal <nombre>" en el titulo del reporte.' };

  const sucursal = mapearSucursal(nombreSucursal);
  if (!sucursal) return { error: `No se pudo identificar la sucursal a partir de "${nombreSucursal}".` };
  if (!sucursalesDb.existeActiva(sucursal)) {
    return { error: `La sucursal "${sucursal}" no esta activa; no se puede importar.` };
  }

  const periodo = extraerMesDelPeriodo(filas);
  if (!periodo || !periodo.desde) return { error: 'No se encontro el renglon "Periodo: del ... al ..." del reporte.' };
  if (periodo.hasta && periodo.hasta !== periodo.desde) {
    return { error: 'El periodo del reporte abarca mas de un mes; genera el reporte solo del mes a cerrar.' };
  }

  const total = extraerVentasDelPeriodo(filas);
  if (total === null) return { error: 'No se encontro el importe de "Ventas del periodo".' };

  // Este reporte no trae el detalle de los gastos, solo el total: se
  // transcribe como un solo renglon para clasificarlo.
  const gastos = [];
  const totalGastos = extraerImporteDeConcepto(filas, 'GASTOS DEL PERIODO');
  if (totalGastos) {
    const [y, m] = periodo.desde.split('-').map(Number);
    const ultimoDia = new Date(y, m, 0).getDate();
    gastos.push({ concepto: 'Gastos del periodo (total del reporte de ventas)', metodo: null, fecha: `${periodo.desde}-${String(ultimoDia).padStart(2, '0')}`, monto: Math.round(totalGastos * 100) / 100 });
  }

  return { sucursal, mes: periodo.desde, total: Math.round(total * 100) / 100, gastos };
}

function procesarCorteMes(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });

  const errores = [];
  // Primero se intenta el formato de CMP (corte de caja) y despues el
  // "Reporte de ventas" que usa Etnias.
  for (const procesar of [procesarHoja, procesarHojaReporteVentas]) {
    for (const nombreHoja of workbook.SheetNames) {
      const resultado = procesar(workbook.Sheets[nombreHoja]);
      if (!resultado.error) return resultado;
      errores.push(`${nombreHoja}: ${resultado.error}`);
    }
  }

  // Si el archivo si es un "Reporte de ventas" pero algo fallo al leerlo, ese
  // error es mas util que el de "no se encontro CORTE DE CAJA".
  const errorReporte = errores.find((e) => !e.includes('No es un corte "Reporte de ventas"') && !e.includes('CORTE DE CAJA'));
  if (errorReporte) throw new Error(errorReporte);

  throw new Error(errores[0] || 'No se pudo leer el archivo.');
}

module.exports = { procesarCorteMes };
