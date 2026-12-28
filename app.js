// Cuentas de Ventas — PWA con Firebase (Auth + Firestore)
import { firebaseConfig } from "./firebase-config.js";
import * as P from "./plan.js";
import { openShare } from "./share.js";

const OWNER_EMAIL = "dixonfrdez@gmail.com"; // dueño / admin principal
const PAGO_DOC = "pagoVentas";
const APP_NAME = "Cuentas de Ventas";
const SDK = "https://www.gstatic.com/firebasejs/10.14.1";

const $app = document.getElementById("app");
const $modal = document.getElementById("modal-root");
const $toast = document.getElementById("toast");

// ---------- utilidades ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmt = (n, d = 2) => (Number(n) || 0).toLocaleString("es-VE", { minimumFractionDigits: d, maximumFractionDigits: d });
const usd = (n) => "$" + fmt(n);
const bs = (n) => "Bs " + fmt(n);
const qtyFmt = (n) => (Number(n) || 0).toLocaleString("es-VE", { maximumFractionDigits: 3 });

/** 📦 Compré por bulto/gavera: costo por unidad y precio con % de ganancia (sobre el costo).
 *  Ej: gavera de 24 en Bs 1.000 → costo Bs 41,67; con 20 % se vende en Bs 50 y se ganan Bs 200.
 *  precioVenta directo manda sobre pct. Bs redondea a entero; $ a 2 decimales. */
export function bultoCalc({ moneda = "bs", total, bultos, porBulto, pct = null, precioVenta = null, tasa = 0 } = {}) {
  total = Number(total); bultos = Number(bultos); porBulto = Number(porBulto); tasa = Number(tasa) || 0;
  if (!(total > 0 && bultos > 0 && porBulto > 0)) return null;
  const totalUnidades = bultos * porBulto;
  const costoUnidad = total / totalUnidades;
  let precioRaw;
  if (Number(precioVenta) > 0) precioRaw = Number(precioVenta);
  else if (pct != null && Number.isFinite(Number(pct)) && Number(pct) > -100) precioRaw = costoUnidad * (1 + Number(pct) / 100);
  else return null;
  const precioUnidad = moneda === "bs" ? Math.round(precioRaw) : Math.round(precioRaw * 100) / 100;
  const gananciaUnidad = precioUnidad - costoUnidad;
  const gananciaTotal = gananciaUnidad * totalUnidades;
  const totalVenta = precioUnidad * totalUnidades;
  const enUsd = (n) => (moneda === "usd" ? n : tasa > 0 ? n / tasa : null);
  const enBs = (n) => (moneda === "bs" ? n : tasa > 0 ? n * tasa : null);
  return { moneda, total, bultos, porBulto, totalUnidades, costoUnidad, precioUnidad, gananciaUnidad, gananciaTotal, totalVenta,
    pctEfectivo: costoUnidad > 0 ? (precioUnidad / costoUnidad - 1) * 100 : 0,
    costoUnidadUsd: enUsd(costoUnidad), costoUnidadBs: enBs(costoUnidad),
    precioUnidadUsd: enUsd(precioUnidad), precioUnidadBs: enBs(precioUnidad),
    gananciaTotalUsd: enUsd(gananciaTotal), gananciaTotalBs: enBs(gananciaTotal),
    totalVentaUsd: enUsd(totalVenta), totalVentaBs: enBs(totalVenta) };
}

/** Lee números escritos con coma o punto. thousandsDot: en Bs "1.060,3" o "1.060" = mil sesenta */
export function parseNum(raw, { thousandsDot = false } = {}) {
  let s = String(raw ?? "").trim().replace(/\s|\$|bs/gi, "");
  if (!s) return NaN;
  if (s.includes(",")) {
    s = s.replace(/\./g, "").replace(",", ".");
    s = s.replace(/,/g, "");
  } else if ((s.match(/\./g) || []).length > 1) {
    s = s.replace(/\./g, "");
  } else if (thousandsDot && /^\d{1,3}\.\d{3}$/.test(s)) {
    s = s.replace(".", "");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

/** Abono en $ o en Bs: si escribe Bs, convierte con la tasa guardada. Devuelve {usd, bs|null} o null. */
export function abonoCalc({ usdAmt = NaN, bsAmt = NaN, tasa = 0 } = {}) {
  if (Number(usdAmt) > 0) return { usd: Math.round(Number(usdAmt)*100)/100, bs: null };
  if (Number(bsAmt) > 0 && Number(tasa) > 0) return { usd: Math.round((Number(bsAmt)/Number(tasa))*100)/100, bs: Math.round(Number(bsAmt)*100)/100 };
  return null;
}

function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => $toast.classList.remove("show"), 2600);
}

// Fechas en hora de Venezuela
const TZ = "America/Caracas";
const dayKey = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
function weekStartKey(ms) {
  const k = dayKey(ms);
  const [y, m, d] = k.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const wd = (dt.getUTCDay() + 6) % 7; // lunes = 0
  dt.setUTCDate(dt.getUTCDate() - wd);
  return dt.toISOString().slice(0, 10);
}
function inPeriod(ms, period, now = Date.now()) {
  if (period === "todo") return true;
  const k = dayKey(ms);
  if (period === "hoy") return k === dayKey(now);
  if (period === "semana") return k >= weekStartKey(now) && k <= dayKey(now);
  if (period === "mes") return k.slice(0, 7) === dayKey(now).slice(0, 7);
  return true;
}
const whenFmt = (ms) => new Intl.DateTimeFormat("es-VE", { timeZone: TZ, day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const tsToMs = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : typeof v === "number" ? v : null);

// ---------- cálculos (puros, testeables) ----------
/** Recorre compras y ventas en orden y calcula costo promedio, ganancia por venta e inventario. */
/** base (opcional) = estado guardado de todo lo anterior a base.asOf: { asOf, prod: {id: {qty,cost,bought,sold,n}}, debts: {id: {f,p,n}} }.
 *  Así la app solo escucha lo reciente y el inventario, el costo promedio y las deudas siguen exactos. */
export function compute({ products = [], purchases = [], sales = [], customers = [], payments = [], consumos = [] }, base = null) {
  const prod = {};
  const asOf = base ? Number(base.asOf) || 0 : -Infinity;
  if (base) {
    for (const [id, b] of Object.entries(base.prod || {})) prod[id] = { id, name: b.n || "Producto", qty: Number(b.qty) || 0, cost: Number(b.cost) || 0, bought: Number(b.bought) || 0, sold: Number(b.sold) || 0, consumed: Number(b.m) || 0 };
    const after = (x) => !((x.at || 0) < asOf);
    purchases = purchases.filter(after); sales = sales.filter(after); payments = payments.filter(after); consumos = consumos.filter(after);
  }
  for (const p of products) prod[p.id] = { ...p, qty: 0, cost: 0, bought: 0, sold: 0, consumed: 0, ...(prod[p.id] ? { qty: prod[p.id].qty, cost: prod[p.id].cost, bought: prod[p.id].bought, sold: prod[p.id].sold, consumed: prod[p.id].consumed } : {}) };
  const events = [
    ...purchases.map((x) => ({ t: "c", x })),
    ...sales.map((x) => ({ t: "v", x })),
    ...consumos.map((x) => ({ t: "m", x })),
  ].sort((a, b) => (a.x.at || 0) - (b.x.at || 0) || (a.t === "c" ? -1 : b.t === "c" ? 1 : 0));
  const saleInfo = {}, consumoInfo = {};
  for (const e of events) {
    const p = prod[e.x.productId] || (prod[e.x.productId] = { id: e.x.productId, name: e.x.productName || "Producto", qty: 0, cost: 0, bought: 0, sold: 0, consumed: 0 });
    if (e.t === "c") {
      p.qty += e.x.qty;
      p.cost += e.x.qty * e.x.unitCost;
      p.bought += e.x.qty;
    } else if (e.t === "m") {
      // 🍽️ Consumo/merma: sale del inventario y se pierde solo el costo promedio.
      const avg = p.qty > 0 ? p.cost / p.qty : (Number(e.x.unitCost) || 0);
      const costOf = avg * e.x.qty;
      consumoInfo[e.x.id] = { avg, cost: costOf };
      p.qty -= e.x.qty;
      p.cost -= costOf;
      if (p.qty <= 1e-9) { p.qty = Math.max(0, p.qty); if (p.qty === 0) p.cost = 0; }
      p.consumed = (p.consumed || 0) + e.x.qty;
    } else {
      const avg = p.qty > 0 ? p.cost / p.qty : (e.x.unitCostFallback || 0);
      const costOf = avg * e.x.qty;
      const total = e.x.qty * e.x.unitPrice;
      saleInfo[e.x.id] = { avg, cost: costOf, total, profit: total - costOf };
      p.qty -= e.x.qty;
      p.cost -= costOf;
      if (p.qty <= 1e-9) { p.qty = Math.max(0, p.qty); if (p.qty === 0) p.cost = 0; }
      p.sold += e.x.qty;
    }
  }
  const debts = {};
  if (base) for (const [id, b] of Object.entries(base.debts || {})) debts[id] = { id, name: b.n || "Cliente", fiado: Number(b.f) || 0, paid: Number(b.p) || 0, balance: 0 };
  for (const c of customers) debts[c.id] = { ...c, fiado: debts[c.id]?.fiado || 0, paid: debts[c.id]?.paid || 0, balance: 0 };
  for (const s of sales) if (s.type === "fiado" && s.customerId) {
    const d = debts[s.customerId] || (debts[s.customerId] = { id: s.customerId, name: s.customerName || "Cliente", fiado: 0, paid: 0, balance: 0 });
    d.fiado += s.qty * s.unitPrice;
  }
  for (const pay of payments) {
    const d = debts[pay.customerId] || (debts[pay.customerId] = { id: pay.customerId, name: pay.customerName || "Cliente", fiado: 0, paid: 0, balance: 0 });
    d.paid += pay.amount;
  }
  for (const d of Object.values(debts)) d.balance = r2(d.fiado - d.paid);
  return { prod, saleInfo, consumoInfo, debts };
}

/** Pasa a la base todo lo que hay entre base.asOf y newAsOf (los documentos ya vienen filtrados por fecha). */
export function rollBase(base, { purchases = [], sales = [], payments = [], consumos = [] }, newAsOf) {
  const c = compute({ products: [], purchases, sales, customers: [], payments, consumos }, base && !base.reset ? base : null);
  const r6 = (n) => Math.round((Number(n) || 0) * 1e6) / 1e6;
  const prod = {}, debts = {};
  for (const [id, p] of Object.entries(c.prod)) prod[id] = { qty: r6(p.qty), cost: r6(p.cost), bought: r6(p.bought), sold: r6(p.sold), m: r6(p.consumed || 0), n: p.name || "Producto" };
  for (const [id, d] of Object.entries(c.debts)) debts[id] = { f: r6(d.fiado), p: r6(d.paid), n: d.name || "Cliente" };
  return { asOf: newAsOf, prod, debts };
}
/** Desde cuándo se escucha en vivo: inicio de la semana (lunes) o ayer, lo que sea antes (hora de Venezuela). */
const keyMs = (key) => Date.parse(key + "T00:00:00-04:00");
export function windowStart(now = Date.now()) { return Math.min(keyMs(weekStartKey(now)), keyMs(dayKey(now - 864e5))); }
export function periodStart(period, now = Date.now()) {
  if (period === "hoy") return keyMs(dayKey(now));
  if (period === "semana") return keyMs(weekStartKey(now));
  if (period === "mes") return keyMs(dayKey(now).slice(0, 7) + "-01");
  return 0;
}

// ---------- 📅 fecha prometida de pago («Me paga el…») ----------
const DIAS_C = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"], MESES_C = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const keyToUTC = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
/** Día que corresponde a cada botón rápido (hora de Venezuela). viernes: el que viene (hoy si es viernes); 15: el próximo 15 (hoy si es 15); fin: último día del mes. */
export function promesaQuick(kind, now = Date.now()) {
  const dt = keyToUTC(dayKey(now)), d = dt.getUTCDate();
  if (kind === "manana") dt.setUTCDate(d + 1);
  else if (kind === "viernes") dt.setUTCDate(d + ((5 - dt.getUTCDay() + 7) % 7));
  else if (kind === "15") { if (d > 15) dt.setUTCMonth(dt.getUTCMonth() + 1, 15); else dt.setUTCDate(15); }
  else if (kind === "fin") dt.setUTCMonth(dt.getUTCMonth() + 1, 0);
  return keyMs(dt.toISOString().slice(0, 10));
}
/** «vie 12 dic» */
export function diaCorto(ms) { const dt = keyToUTC(dayKey(ms)); return `${DIAS_C[dt.getUTCDay()]} ${dt.getUTCDate()} ${MESES_C[dt.getUTCMonth()]}`; }
/** «12 dic 2026» */
export function diaLargo(ms) { const dt = keyToUTC(dayKey(ms)); return `${dt.getUTCDate()} ${MESES_C[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`; }
/** Clasifica la fecha prometida: atrasado (antes de hoy), hoy, proximo (1–7 días) o luego. */
export function promesaInfo(promesa, now = Date.now()) {
  const p = Number(promesa); if (!(p > 0)) return null;
  const diff = Math.round((keyToUTC(dayKey(p)) - keyToUTC(dayKey(now))) / 864e5);
  const cls = diff < 0 ? "atrasado" : diff === 0 ? "hoy" : diff <= 7 ? "proximo" : "luego";
  const label = diff < 0 ? `hace ${-diff} día${diff === -1 ? "" : "s"}` : diff === 0 ? "hoy" : diff === 1 ? "mañana" : diaCorto(p);
  return { diff, cls, label, dia: diaCorto(p) };
}
/** Quién debe y prometió pagar, separado en atrasados / hoy / próximos 7 días / más adelante. Sin deuda, la fecha no cuenta. */
export function cobrosList(debts, now = Date.now()) {
  const out = { atrasados: [], hoy: [], proximos: [], luego: [] };
  for (const d of Object.values(debts || {})) {
    if (!(Number(d.balance) > 0.004)) continue;
    const info = promesaInfo(d.promesa, now); if (!info) continue;
    const x = { ...d, info };
    ({ atrasado: out.atrasados, hoy: out.hoy, proximo: out.proximos, luego: out.luego })[info.cls].push(x);
  }
  const byDate = (a, b) => a.promesa - b.promesa || b.balance - a.balance;
  out.atrasados.sort(byDate); out.hoy.sort((a, b) => b.balance - a.balance); out.proximos.sort(byDate); out.luego.sort(byDate);
  return out;
}

// ---------- 🧾 estado de cuenta de un cliente ----------
/** movs: [{ at, t: "fiado" | "abono", usd, txt }]. debe = lo que debe de verdad (si el historial no lo explica todo, sale una fila «Saldo anterior»).
 *  Por defecto solo el ciclo actual: desde la última vez que quedó en cero. all = todo el historial. */
export function estadoCuenta(movs, { all = false, debe = null } = {}) {
  const list = (movs || []).filter((m) => Number(m.usd) > 0).sort((a, b) => (a.at || 0) - (b.at || 0));
  const sum = list.reduce((a, m) => a + (m.t === "fiado" ? Number(m.usd) : -Number(m.usd)), 0);
  const rows = []; let saldo = 0, start = 0;
  if (debe != null && Math.abs(Number(debe) - sum) > 0.004) { saldo = r2(Number(debe) - sum); rows.push({ at: list[0]?.at ?? null, t: "anterior", usd: saldo, txt: "Saldo anterior", saldo }); }
  for (const m of list) {
    saldo = r2(saldo + (m.t === "fiado" ? Number(m.usd) : -Number(m.usd)));
    rows.push({ ...m, usd: r2(m.usd), saldo });
    if (saldo <= 0.004) start = rows.length;
  }
  const alDia = saldo <= 0.004;
  const shown = all ? rows : rows.slice(start);
  let totalFiado = 0, totalAbonado = 0, anterior = 0;
  for (const r of shown) { if (r.t === "fiado") totalFiado += r.usd; else if (r.t === "abono") totalAbonado += r.usd; else anterior += r.usd; }
  return { rows: shown, totalFiado: r2(totalFiado), totalAbonado: r2(totalAbonado), anterior: r2(anterior), debe: r2(Math.max(0, saldo)), alDia, ciclo: !all && start > 0, desde: shown[0]?.at ?? null, total: rows.length };
}

export function totals(data, calc, period) {
  let vendido = 0, contado = 0, fiado = 0, costo = 0, gastado = 0, cobrado = 0;
  for (const s of data.sales) if (inPeriod(s.at, period)) {
    const i = calc.saleInfo[s.id] || { total: 0, cost: 0 };
    vendido += i.total; costo += i.cost;
    if (s.type === "fiado") fiado += i.total; else contado += i.total;
  }
  for (const c of data.purchases) if (inPeriod(c.at, period)) gastado += c.qty * c.unitCost;
  for (const p of data.payments) if (inPeriod(p.at, period)) cobrado += p.amount;
  let gastos = 0;
  for (const g of data.expenses || []) if (inPeriod(g.at, period)) gastos += Number(g.amount) || 0;
  let consumos = 0;
  for (const m of data.consumos || []) if (inPeriod(m.at, period)) consumos += (calc.consumoInfo?.[m.id]?.cost) ?? (Number(m.qty) || 0) * (Number(m.unitCost) || 0);
  const porCobrar = Object.values(calc.debts).reduce((a, d) => a + Math.max(0, d.balance), 0);
  const inventario = Object.values(calc.prod).reduce((a, p) => a + Math.max(0, p.cost), 0);
  const ganancia = vendido - costo - consumos;
  return { vendido, contado, fiado, costo, consumos, ganancia, gastado, cobrado, porCobrar, inventario, gastos, queda: ganancia - gastos };
}

/** 🏆 Ganancia por producto en un período: lo vendido y lo ya cobrado.
 *  Contado = cobrado completo. Fiado: los abonos de cada cliente se aplican a sus
 *  ventas fiadas más viejas primero (todas, sin importar el período) y se reporta
 *  la parte cobrada de las ventas que caen en el período. La ganancia cobrada de
 *  una venta es su ganancia × (cobrado de esa venta / total de esa venta). */
export function gananciaPorProducto(data, calc, period = "todo", now = Date.now()) {
  const sales = data.sales || [], payments = data.payments || [];
  const pagadoPorCliente = {};
  for (const p of payments) if (p.customerId) pagadoPorCliente[p.customerId] = (pagadoPorCliente[p.customerId] || 0) + (Number(p.amount) || 0);
  const cobradoVenta = {};
  const fiadasPorCliente = {};
  for (const s of sales) {
    if (s.type !== "fiado") { cobradoVenta[s.id] = (calc.saleInfo[s.id]?.total) ?? s.qty * s.unitPrice; continue; }
    if (!s.customerId) { cobradoVenta[s.id] = 0; continue; }
    (fiadasPorCliente[s.customerId] ||= []).push(s);
  }
  for (const [cid, list] of Object.entries(fiadasPorCliente)) {
    let resto = pagadoPorCliente[cid] || 0;
    for (const s of [...list].sort((a, b) => (a.at || 0) - (b.at || 0) || String(a.id).localeCompare(String(b.id)))) {
      const total = (calc.saleInfo[s.id]?.total) ?? s.qty * s.unitPrice;
      cobradoVenta[s.id] = Math.max(0, Math.min(total, resto));
      resto -= cobradoVenta[s.id];
    }
  }
  const porProd = {};
  for (const s of sales) {
    if (!inPeriod(s.at, period, now)) continue;
    const i = calc.saleInfo[s.id] || { total: s.qty * s.unitPrice, cost: 0, profit: s.qty * s.unitPrice };
    const r = porProd[s.productId] ||= { id: s.productId, name: calc.prod[s.productId]?.name || s.productName || "Producto",
      unidades: 0, vendido: 0, costo: 0, ganancia: 0, cobrado: 0, gananciaCobrada: 0 };
    const cobrado = cobradoVenta[s.id] || 0;
    r.unidades += Number(s.qty) || 0;
    r.vendido += i.total; r.costo += i.cost; r.ganancia += i.profit; r.cobrado += cobrado;
    r.gananciaCobrada += i.total > 0 ? i.profit * (cobrado / i.total) : 0;
  }
  // 🍽️ Consumo/merma del período: baja la ganancia (vendida y cobrada) solo por el costo.
  for (const m of data.consumos || []) {
    if (!inPeriod(m.at, period, now)) continue;
    const costoM = (calc.consumoInfo?.[m.id]?.cost) ?? (Number(m.qty) || 0) * (Number(m.unitCost) || 0);
    const r = porProd[m.productId] ||= { id: m.productId, name: calc.prod[m.productId]?.name || m.productName || "Producto",
      unidades: 0, vendido: 0, costo: 0, ganancia: 0, cobrado: 0, gananciaCobrada: 0 };
    r.consumidas = (r.consumidas || 0) + (Number(m.qty) || 0);
    r.costoConsumo = (r.costoConsumo || 0) + costoM;
    r.ganancia -= costoM; r.gananciaCobrada -= costoM;
  }
  const finish = (r) => ({ ...r, porCobrar: r.vendido - r.cobrado, margen: r.vendido > 0 ? (r.ganancia / r.vendido) * 100 : null });
  const rows = Object.values(porProd).map(finish).sort((a, b) => b.ganancia - a.ganancia || b.vendido - a.vendido);
  const t = { unidades: 0, vendido: 0, costo: 0, ganancia: 0, cobrado: 0, gananciaCobrada: 0, consumidas: 0, costoConsumo: 0 };
  for (const r of rows) for (const k of Object.keys(t)) t[k] += r[k] || 0;
  return { rows, totals: finish(t) };
}

// ---------- 💰 capital y liquidación (todo el historial, no un período) ----------
/** Separa capital de ganancia y dice cuánto se puede retirar sin descapitalizar.
 *  OJO definiciones del código: totals().ganancia (vendida) y gananciaCobrada YA
 *  restan el costo del consumo/merma; los gastos van aparte (queda = ganancia − gastos).
 *  Por eso el consumo NO se resta otra vez aquí.
 *  efectivo = capital neto + cobrado (contado + abonos) − compras − gastos − retiros de ganancia
 *  − pagos de capital con ganancia.
 *  Cuadre: efectivo + inventario + por cobrar = capital neto + ganancia vendida − gastos − retiros
 *  − pagos de capital.
 *  Disponible para pasarle = ganancia cobrada − gastos − retiros ya hechos − pagos de capital
 *  (nunca negativo), y no puede pasar del efectivo que debería haber.
 *  Capital prestado vs propio: aporte/retiro_capital llevan dueno ("prestado"|"propio");
 *  los aportes viejos sin dueno cuentan como prestado. «Pagar capital con ganancia»
 *  (pago_capital): prestado −monto, propio +monto (total igual), disponible −monto y
 *  efectivo −monto (la plata sale para pagarle al que prestó). Ej: prestaron $22,
 *  gana $10 cobrados y los paga: prestado $12, propio $10, total $22, disponible $0. */
export function liquidacion(data, calc) {
  const t = totals(data, calc, "todo");
  const gp = gananciaPorProducto(data, calc, "todo").totals;
  let aportado = 0, retiradoCapital = 0, retirosGanancia = 0, pagosCapital = 0;
  let aportadoPrestado = 0, aportadoPropio = 0, retiradoPrestado = 0, retiradoPropio = 0;
  for (const m of data.capital || []) {
    const a = Number(m.amount) || 0;
    const propio = m.dueno === "propio";
    if (m.tipo === "aporte") { aportado += a; if (propio) aportadoPropio += a; else aportadoPrestado += a; }
    else if (m.tipo === "retiro_capital") { retiradoCapital += a; if (propio) retiradoPropio += a; else retiradoPrestado += a; }
    else if (m.tipo === "retiro_ganancia") retirosGanancia += a;
    else if (m.tipo === "pago_capital") pagosCapital += a;
  }
  const capitalPrestado = aportadoPrestado - retiradoPrestado - pagosCapital;
  const capitalPropio = aportadoPropio - retiradoPropio + pagosCapital;
  const capitalNeto = capitalPrestado + capitalPropio;
  const cobradoTotal = t.contado + t.cobrado;
  const efectivo = capitalNeto + cobradoTotal - t.gastado - t.gastos - retirosGanancia - pagosCapital;
  const total = efectivo + t.inventario + t.porCobrar;
  const deberia = capitalNeto + t.ganancia - t.gastos - retirosGanancia - pagosCapital;
  const disponible = Math.max(0, gp.gananciaCobrada - t.gastos - retirosGanancia - pagosCapital);
  const disponibleEfectivo = Math.min(disponible, Math.max(0, efectivo));
  return { aportado, retiradoCapital, capitalNeto, retirosGanancia, pagosCapital,
    aportadoPrestado, aportadoPropio, retiradoPrestado, retiradoPropio, capitalPrestado, capitalPropio,
    inventario: t.inventario, porCobrar: t.porCobrar, efectivo, total, deberia,
    diferencia: total - deberia, cuadra: Math.abs(total - deberia) <= 0.01,
    vendido: t.vendido, compras: t.gastado, cobradoTotal,
    gananciaVendida: t.ganancia, gananciaCobrada: gp.gananciaCobrada,
    consumos: t.consumos, gastos: t.gastos, disponible, disponibleEfectivo,
    faltaEfectivo: disponible - disponibleEfectivo };
}

/** 🧮 Cuadre: compara lo que hay de verdad contra el efectivo esperado.
 *  diferencia < 0 falta (gasto de ajuste +), > 0 sobra (ingreso: gasto negativo). */
export function cuadreCaja(esperado, hay, capitalNeto = 0) {
  const diferencia = Math.round(((Number(hay)||0) - (Number(esperado)||0)) * 100) / 100;
  const grande = Math.abs(diferencia) > 0.004 && (capitalNeto > 0 ? Math.abs(diferencia) >= capitalNeto * 0.5 : Math.abs(diferencia) >= 10);
  return { esperado: Number(esperado)||0, hay: Number(hay)||0, diferencia, ajuste: -diferencia, grande,
    tipo: Math.abs(diferencia) <= 0.004 ? "cuadra" : diferencia < 0 ? "falta" : "sobra" };
}

// ---------- estado ----------
const S = {
  fb: null, user: null, profile: null, isAdmin: false,
  data: { products: [], purchases: [], sales: [], customers: [], payments: [], expenses: [], consumos: [], capital: [] },
  cobro: cleanCobro({}), mensajeCobro: "", tasa: 0, rateSource: "manual", rateDate: null, manualTasa: 0, rateErr: false, rateLoading: false, period: "hoy", gpPeriod: "mes", tab: "inicio", unsub: [], adminUsers: [], adminUnsub: null,
  deferredPrompt: null,
  cutoff: 0, base: null, old: null, oldLoading: false,
};
// Lo que crece todos los días se escucha solo desde el lunes/ayer; lo viejo se carga una vez cuando hace falta.
const GROW = ["purchases", "sales", "payments", "consumos"];
const baseReady = () => !!(S.base && !S.base.reset && S.base.asOf >= S.cutoff);
/** Datos para las cuentas: si ya se cargó todo el historial, todo junto; si no, lo reciente + la base. */
function D() {
  if (!S.old) return S.data;
  const m = (c) => [...S.old[c].filter((x) => !((x.at || 0) >= S.cutoff)), ...S.data[c]];
  return { ...S.data, purchases: m("purchases"), sales: m("sales"), payments: m("payments"), consumos: m("consumos") };
}
const computeNow = () => (S.old ? compute(D()) : compute(S.data, baseReady() ? S.base : null));
let oldP = null, oldFailAt = 0;
function loadOld() {
  if (S.old) return Promise.resolve();
  if (oldP) return oldP;
  if (Date.now() - oldFailAt < 60000) return Promise.reject(new Error("reintenta luego"));
  const { F } = S.fb, uid = S.user.uid; S.oldLoading = true; scheduleRender();
  oldP = Promise.all(GROW.map((c) => F.getDocs(F.query(userCol(c), F.where("at", "<", S.cutoff))).then((qs) => [c, qs.docs.map((d) => ({ id: d.id, ...d.data() }))])))
    .then((pairs) => { if (S.user?.uid === uid) S.old = Object.fromEntries(pairs); })
    .catch((e) => { console.error(e); oldFailAt = Date.now(); toast("No se pudo cargar el historial (¿sin internet?)"); throw e; })
    .finally(() => { oldP = null; S.oldLoading = false; scheduleRender(); });
  return oldP;
}
let baseBusy = false;
async function ensureBase() {
  if (baseBusy || baseReady() || !S.user || !canUse()) return;
  baseBusy = true;
  const { F } = S.fb, uid = S.user.uid, to = S.cutoff;
  const start = S.base && !S.base.reset ? S.base : null, from = start ? Number(start.asOf) || 0 : 0;
  try {
    const get = F.getDocsFromServer || F.getDocs; // del servidor: el caché del teléfono ya no tiene lo viejo completo
    const q = (c) => get(F.query(userCol(c), ...(from > 0 ? [F.where("at", ">=", from)] : []), F.where("at", "<", to))).then((qs) => qs.docs.map((d) => ({ id: d.id, ...d.data() })));
    const [purchases, sales, payments, consumos] = await Promise.all(GROW.map(q));
    if (S.user?.uid !== uid) return;
    const nb = rollBase(start, { purchases, sales, payments, consumos }, to);
    S.base = nb; scheduleRender();
    if (!readOnly()) F.setDoc(settingsRef(), { base: nb }, { mergeFields: ["base"] }).catch(() => {});
  } catch (e) { console.warn("base", e); }
  finally { baseBusy = false; }
}
const money = (n) => `${usd(n)}${S.tasa > 0 ? ` · ${bs(n * S.tasa)}` : ""}`;
const bsOnly = (n) => (S.tasa > 0 ? bs(n * S.tasa) : "Pon la tasa para ver Bs");
// Bs de un registro: usa la tasa guardada en ese registro (histórica); si no tiene, la actual.
const recTasa = (x) => (Number(x?.tasa) > 0 ? Number(x.tasa) : S.tasa);
const bsRec = (n, x) => (recTasa(x) > 0 ? bs(n * recTasa(x)) : "");

// ---------- estilos (4: Rosa, Lila, Marino, Ejecutivo) ----------
const ESTILOS = {
  mujer: { icon: "🌸", label: "Rosa", group: "Mujer", theme: "#ec4899", sw: ["#f472b6", "#db2777"], sub: "🌸" },
  lila: { icon: "💜", label: "Lila", group: "Mujer", theme: "#7c5a9e", sw: ["#c4b5fd", "#b8860b"], sub: "💜" },
  hombre: { icon: "🎩", label: "Marino", group: "Hombre", theme: "#1e293b", sw: ["#1e3a5f", "#c9a54c"], sub: "💼" },
  ejecutivo: { icon: "🖤", label: "Ejecutivo", group: "Hombre", theme: "#18181b", sw: ["#27272a", "#10b981"], sub: "💼" },
};
const okEstilo = (e) => (Object.prototype.hasOwnProperty.call(ESTILOS, e) ? e : "mujer");
let estilo = (() => { try { return okEstilo(localStorage.getItem("cv-estilo")); } catch { return "mujer"; } })();
function applyEstilo(e) {
  estilo = okEstilo(e);
  const root = document.documentElement;
  if (root && root.dataset) { if (estilo !== "mujer") root.dataset.estilo = estilo; else delete root.dataset.estilo; }
  const m = document.querySelector ? document.querySelector('meta[name="theme-color"]') : null; if (m) m.content = ESTILOS[estilo].theme;
  try { localStorage.setItem("cv-estilo", estilo); } catch {}
  if (document.querySelectorAll) document.querySelectorAll("[data-estilo-toggle]").forEach((b) => { b.textContent = `${ESTILOS[estilo].icon} ▾`; b.setAttribute("aria-label", `Cambiar estilo, ahora: ${ESTILOS[estilo].label}`); });
}
applyEstilo(estilo);
const estiloBtn = (cls = "btn sec small estilo-btn") => `<button class="${cls}" data-estilo-toggle title="Cambiar estilo" aria-label="Cambiar estilo, ahora: ${ESTILOS[estilo].label}">${ESTILOS[estilo].icon} ▾</button>`;
const estiloFloat = () => estiloBtn("btn sec small estilo-btn estilo-float");
function sheetEstilo() {
  const row = (k) => { const e = ESTILOS[k]; return `<button class="estilo-opt${k === estilo ? " on" : ""}" data-estilo-pick="${k}"><span class="sw" style="background:linear-gradient(135deg, ${e.sw[0]} 0 55%, ${e.sw[1]} 55% 100%)"></span><span class="nm">${e.icon} ${e.label}</span><span class="ck">${k === estilo ? "✓" : ""}</span></button>`; };
  openSheet("Elige tu estilo", `<p class="note">Se guarda para ti. Puedes cambiarlo cuando quieras.</p>
    <div class="estilo-grp">Mujer</div>${row("mujer")}${row("lila")}
    <div class="estilo-grp">Hombre</div>${row("hombre")}${row("ejecutivo")}`);
}
function pickEstilo(next) {
  next = okEstilo(next);
  applyEstilo(next);
  closeSheet();
  toast(`Estilo ${ESTILOS[next].label} ${ESTILOS[next].icon}`);
  if (S.fb && S.user && S.profile?.status === "aprobado" && !readOnly()) {
    S.fb.F.setDoc(settingsRef(), { estilo: next, updatedAt: S.fb.F.serverTimestamp() }, { merge: true }).catch(() => {});
  }
}
document.addEventListener("click", (ev) => {
  if (!ev.target.closest) return;
  const pk = ev.target.closest("[data-estilo-pick]");
  if (pk) { pickEstilo(pk.dataset.estiloPick); return; }
  if (ev.target.closest("[data-estilo-toggle]")) { sheetEstilo(); return; }
  if (ev.target.closest("[data-share]")) openShare({ key: "ventas", price: S.user ? P.priceFor(S.profile, S.pagoPrice) : null, openSheet, toast });
});

// ---------- tasa automática ----------
// ---------- cobro por WhatsApp ----------
export function cleanCobro(d) {
  const t = (v, n = 60) => String(v ?? "").trim().slice(0, n);
  const pm = d?.pm || {}, tr = d?.tr || {};
  return { pm: { banco: t(pm.banco), tel: t(pm.tel, 20), ci: t(pm.ci, 20) }, tr: { banco: t(tr.banco), cuenta: t(tr.cuenta, 30), titular: t(tr.titular), ci: t(tr.ci, 20) }, nota: t(d?.nota, 200) };
}
export const hasPm = (c) => !!(c && c.pm && (c.pm.tel || c.pm.banco || c.pm.ci));
export const hasTr = (c) => !!(c && c.tr && (c.tr.cuenta || c.tr.banco));
/** Saludo según la hora del teléfono: 5–11 buenos días, 12–18 buenas tardes, resto buenas noches. */
export function saludoPorHora(hora = new Date().getHours()) {
  const h = hora instanceof Date ? hora.getHours() : Number(hora);
  if (h >= 5 && h < 12) return "Buenos días";
  if (h >= 12 && h < 19) return "Buenas tardes";
  return "Buenas noches";
}
/** Plantilla predeterminada: reproduce el mensaje de siempre. El usuario puede cambiarla
 *  (ej. empezar con {saludo} en vez de Hola, o escribir su propio «Buenos días» fijo). */
export const MENSAJE_COBRO_DEFAULT = "Hola {nombre} 👋\n{deuda}\n\n{datos_pago}\n\n{cierre}";
export const cleanMensajeCobro = (v) => String(v ?? "").trim().slice(0, 1000);
export function cobroWaMessage({ name, balance, tasa = 0, tasaLabel = "la tasa", deuda = true, pm = false, tr = false, cobro = {}, plantilla = "", hora } = {}) {
  const f2 = (n) => n.toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const b = Math.round(Math.max(0, Number(balance) || 0) * 100) / 100;
  const c = cleanCobro(cobro);
  const datos = [];
  if (pm && hasPm(c)) { const L = ["📲 *Pago Móvil*"]; if (c.pm.banco) L.push(`Banco: ${c.pm.banco}`); if (c.pm.tel) L.push(`Teléfono: ${c.pm.tel}`); if (c.pm.ci) L.push(`Cédula: ${c.pm.ci}`); datos.push(L.join("\n")); }
  if (tr && hasTr(c)) { const L = ["🏦 *Transferencia*"]; if (c.tr.banco) L.push(`Banco: ${c.tr.banco}`); if (c.tr.cuenta) L.push(`Cuenta: ${c.tr.cuenta}`); if (c.tr.titular) L.push(`Titular: ${c.tr.titular}`); if (c.tr.ci) L.push(`Cédula: ${c.tr.ci}`); datos.push(L.join("\n")); }
  if ((pm || tr) && c.nota) datos.push(c.nota);
  const vars = {
    saludo: saludoPorHora(hora),
    nombre: String(name || "").trim(),
    monto: `$${f2(b)}`,
    monto_bs: tasa > 0 ? `Bs ${f2(b * tasa)}` : "",
    deuda: deuda && b > 0 ? `Te recuerdo que tienes pendiente *$${f2(b)}*` + (tasa > 0 ? ` (Bs ${f2(b * tasa)} a ${tasaLabel} de hoy)` : "") + "." : "",
    datos_pago: datos.join("\n\n"),
    cierre: (pm || tr) ? "Cuando pagues me mandas el comprobante por aquí. ¡Gracias! 🙏" : "Cuando puedas me avisas. ¡Gracias! 🙏",
  };
  const tpl = cleanMensajeCobro(plantilla) || MENSAJE_COBRO_DEFAULT;
  return tpl.replace(/\{(saludo|nombre|monto_bs|monto|deuda|datos_pago|cierre)\}/g, (_, k) => vars[k])
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export const RATE_SOURCES = {
  manual: { label: "Manual", short: "Tasa manual" },
  bcv_usd: { label: "Dólar BCV", short: "Dólar BCV", url: "https://ve.dolarapi.com/v1/dolares", fuente: "oficial" },
  bcv_eur: { label: "Euro BCV", short: "Tasa Euro BCV", url: "https://ve.dolarapi.com/v1/euros", fuente: "oficial" },
  paralelo: { label: "USDT / paralelo", short: "USDT / paralelo", url: "https://ve.dolarapi.com/v1/dolares", fuente: "paralelo" },
};
/** Saca el promedio de la fuente pedida de la respuesta de dolarapi. */
export function pickRate(json, sourceKey) {
  const src = RATE_SOURCES[sourceKey];
  if (!src || !src.url || !Array.isArray(json)) return null;
  const it = json.find((x) => x && x.fuente === src.fuente);
  const v = Number(it?.promedio);
  if (!(v > 0)) return null;
  return { tasa: Math.round(v * 10000) / 10000, fecha: it.fechaActualizacion || null };
}
export async function fetchRate(sourceKey, fetchImpl = fetch) {
  const src = RATE_SOURCES[sourceKey];
  if (!src || !src.url) return null;
  const res = await fetchImpl(src.url + "?t=" + Date.now(), { cache: "no-store" });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const r = pickRate(await res.json(), sourceKey);
  if (!r) throw new Error("sin datos");
  return r;
}
const dateShort = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return new Intl.DateTimeFormat("es-VE", { timeZone: TZ, day: "2-digit", month: "short" }).format(d).replace(/\.$/, "").replace(" ", "-");
};
const settingsRef = () => S.fb.F.doc(S.fb.db, "users", S.user.uid, "settings", "main");
let rateBusy = false, rateTimer = null;
async function refreshRate({ manualClick = false } = {}) {
  if (!S.user || !S.fb || S.rateSource === "manual" || rateBusy) return;
  rateBusy = true; S.rateLoading = true; if (manualClick) render();
  const key = S.rateSource;
  try {
    const r = await fetchRate(key);
    if (S.rateSource !== key) return;
    S.rateErr = false;
    const changed = Math.abs(r.tasa - S.tasa) > 0.00005 || r.fecha !== S.rateDate;
    S.tasa = r.tasa; S.rateDate = r.fecha;
    if (changed) {
      await S.fb.F.setDoc(settingsRef(), { tasa: r.tasa, rateSource: key, rateDate: r.fecha, rateFetchedAt: Date.now(), updatedAt: S.fb.F.serverTimestamp() }, { merge: true }).catch(() => {});
    }
    if (manualClick) toast("Tasa actualizada: " + bs(r.tasa));
  } catch (e) {
    S.rateErr = true;
    if (manualClick) toast("Sin conexión, usando la última tasa");
  } finally {
    rateBusy = false; S.rateLoading = false; scheduleRender();
  }
}
function startRateTimer() {
  clearInterval(rateTimer);
  rateTimer = setInterval(() => refreshRate(), 30 * 60 * 1000);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshRate(); });
window.addEventListener("online", () => refreshRate());
function rateLine() {
  const src = RATE_SOURCES[S.rateSource] || RATE_SOURCES.manual;
  if (!(S.tasa > 0)) return `${src.short}: <b>sin poner</b>`;
  let t = `${esc(src.short)} · <b>${bs(S.tasa)}</b>`;
  if (S.rateSource !== "manual") {
    if (S.rateLoading) t += " · actualizando…";
    else if (S.rateErr) t += " · sin conexión, usando la última tasa";
    else if (S.rateDate) t += ` · actualizada ${dateShort(S.rateDate)}`;
  }
  return t;
}

// ---------- instalar app ----------
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  S.deferredPrompt = e;
  document.querySelectorAll("[data-install]").forEach((b) => b.classList.remove("hidden"));
});
window.addEventListener("appinstalled", () => { S.deferredPrompt = null; toast("¡App instalada! 🌸"); render(); });
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
async function doInstall() {
  if (S.deferredPrompt) {
    S.deferredPrompt.prompt();
    await S.deferredPrompt.userChoice.catch(() => null);
    S.deferredPrompt = null;
    render();
  } else if (isIOS()) {
    alert("En iPhone: toca el botón Compartir (cuadrito con flecha) y luego «Agregar a pantalla de inicio».");
  } else {
    alert("Abre el menú de Chrome (⋮) y toca «Instalar app» o «Agregar a pantalla principal».");
  }
}
function installBtn(cls = "btn sec install") {
  if (isStandalone()) return "";
  const hide = !S.deferredPrompt && !isIOS() ? "" : "";
  return `<button class="${cls} ${hide}" data-install data-act="install">📲 Instalar app</button>`;
}

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
}

// ---------- 📊 uso de la app (cálculo APROXIMADO de lecturas/escrituras de Firestore) ----------
// El navegador no puede leer el uso real de Firebase: cada app cuenta lo suyo y lo guarda 1 vez cada ~5 min
// en <raíz>/{uid}/usage/{AAAA-MM-DD} con increment(). Si las reglas aún no lo permiten, se calla y sigue.
const U_TZ = "America/Caracas";
export const uDay = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: U_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const uShift = (key, n) => { const d = new Date(key + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const USAGE_LIMITS = { r: 50000, w: 20000 };
/** Envuelve el módulo de Firestore: cuenta documentos que llegan del servidor y operaciones de escritura. */
export function makeUsage(F, { app, root, uid, db, now = () => Date.now(), every = 300000 }) {
  const c = { r: 0, w: 0, m: 0, opens: 0 }, seen = new WeakSet();
  let off = false, busy = false, lastFlush = now(), timer = null;
  const pathCol = (ref) => { const p = String(ref?.path || "").split("/"); return p[0] === root ? p[2] || "" : ""; };
  const isMove = (ref) => { const k = pathCol(ref); return !!k && k !== "settings" && k !== "usage"; };
  const W = { ...F };
  const countSnap = (s, listener) => {
    if (!s || (s.metadata && s.metadata.fromCache)) return;
    if (Array.isArray(s.docs)) {
      const all = s.docs.length, ch = typeof s.docChanges === "function" ? s.docChanges().length : all;
      // primera respuesta del servidor de una escucha: el servidor cobra todos los documentos (mínimo 1)
      if (listener && !seen.has(listener)) { seen.add(listener); c.r += Math.max(1, all); }
      else c.r += listener ? ch : Math.max(1, all);
    } else c.r += 1;
  };
  W.onSnapshot = (ref, ...a) => {
    const i = a.findIndex((x) => typeof x === "function");
    if (i < 0) return F.onSnapshot(ref, ...a);
    const key = {}, next = a[i];
    a[i] = (s) => { try { countSnap(s, key); } catch {} return next(s); };
    return F.onSnapshot(ref, ...a);
  };
  for (const k of ["getDocs", "getDocsFromServer", "getDoc", "getDocFromServer"]) if (F[k]) W[k] = (...a) => F[k](...a).then((s) => { try { countSnap(s, null); } catch {} return s; });
  for (const k of ["setDoc", "updateDoc", "deleteDoc", "addDoc"]) if (F[k]) W[k] = (ref, ...a) => { c.w += 1; if (isMove(ref)) c.m += 1; return F[k](ref, ...a); };
  if (F.writeBatch) W.writeBatch = (...a) => {
    const b = F.writeBatch(...a); let n = 0, mv = false;
    const wrap = (k) => { const f = b[k].bind(b); b[k] = (ref, ...x) => { n += 1; if (isMove(ref)) mv = true; f(ref, ...x); return b; }; };
    ["set", "update", "delete"].forEach(wrap);
    const commit = b.commit.bind(b); b.commit = () => { c.w += n; if (mv) c.m += 1; return commit(); };
    return b;
  };
  const pending = () => c.r + c.w + c.opens > 0;
  function flush() {
    if (off || busy || !uid() || !pending()) return Promise.resolve(false);
    const take = { ...c }; c.r = c.w = c.m = c.opens = 0; busy = true; lastFlush = now();
    const t = now(), ref = F.doc(db(), root, uid(), "usage", uDay(t));
    // la propia escritura del contador cuenta +1 (y nada más)
    return F.setDoc(ref, { r: F.increment(take.r), w: F.increment(take.w + 1), m: F.increment(take.m), opens: F.increment(take.opens), last: t, app, date: uDay(t) }, { merge: true })
      .then(() => true)
      .catch((e) => { if (e && e.code === "permission-denied") off = true; else { c.r += take.r; c.w += take.w; c.m += take.m; c.opens += take.opens; } return false; })
      .finally(() => { busy = false; });
  }
  function start() {
    if (timer || typeof setInterval !== "function") return;
    timer = setInterval(() => { if (now() - lastFlush >= every) flush(); }, 60000); timer?.unref?.();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
  }
  function open() { c.opens += 1; lastFlush = now() - every + 30000; start(); } // la apertura se guarda a los ~30 s
  return { F: W, flush, open, counts: c, reset: () => { off = false; c.r = c.w = c.m = c.opens = 0; } };
}
/** Resumen por usuario a partir de sus documentos de uso (los del admin no ven los datos de los demás). */
export function usageSummary(users, byUid, now = Date.now()) {
  const today = uDay(now), d7 = uShift(today, -6), d30 = uShift(today, -29);
  const wd = new Date(today + "T12:00:00Z").getUTCDay(), monday = uShift(today, -((wd + 6) % 7));
  const rows = users.map((u) => {
    const docs = (byUid[u.id] || []).filter((d) => d.date >= d30);
    const act = (from) => docs.filter((d) => d.date >= from && (Number(d.opens) > 0 || Number(d.r) > 0 || Number(d.w) > 0)).length;
    const sum = (from, f, to = "9999") => docs.filter((d) => d.date >= from && d.date <= to).reduce((a, d) => a + (Number(d[f]) || 0), 0);
    const last = Math.max(0, ...docs.map((d) => Number(d.last) || 0));
    return { id: u.id, name: u.name || "", email: u.email || "", last, act7: act(d7), act30: act(d30), opens7: sum(d7, "opens"), moves: sum(monday, "m"),
      rHoy: sum(today, "r", today), wHoy: sum(today, "w", today), r7: sum(d7, "r"), w7: sum(d7, "w") };
  }).sort((a, b) => b.last - a.last);
  return { rows, today, d30 };
}
export function usageBar(used, limit) {
  const pct = limit > 0 ? (used / limit) * 100 : 0;
  return { used, limit, pct: Math.round(pct * 10) / 10, left: Math.max(0, limit - used), cls: pct >= 80 ? "red" : pct >= 50 ? "warn" : "ok" };
}
/** Carga (solo al abrir, no en vivo): por usuario, sus días de los últimos 30 (una consulta simple, sin índice compuesto);
 *  de la otra app del mismo proyecto, solo el documento de hoy de cada usuario. */
export async function loadUsage(F, db, { root, users, otherRoot = null, now = Date.now() }) {
  const today = uDay(now), d30 = uShift(today, -29), byUid = {};
  await Promise.all(users.map((u) => F.getDocs(F.query(F.collection(db, root, u.id, "usage"), F.where("date", ">=", d30)))
    .then((qs) => { byUid[u.id] = qs.docs.map((d) => ({ id: d.id, ...d.data() })); }).catch(() => { byUid[u.id] = []; })));
  let other = null;
  if (otherRoot) {
    other = { r: 0, w: 0, users: 0, ok: true };
    try {
      const qs = await F.getDocs(F.collection(db, otherRoot));
      await Promise.all(qs.docs.map((d) => F.getDoc(F.doc(db, otherRoot, d.id, "usage", today)).then((s) => {
        const x = s.exists() ? s.data() : null; if (x) { other.r += Number(x.r) || 0; other.w += Number(x.w) || 0; other.users += 1; }
      }).catch(() => {})));
    } catch { other.ok = false; }
  }
  return { byUid, other, at: now };
}
export function usageCardHtml(st, { appLabel, otherLabel = null, esc = (s) => String(s), when = (ms) => new Date(ms).toLocaleString("es-VE") }) {
  const n = (x) => Math.round(Number(x) || 0).toLocaleString("es-VE");
  const head = `<div class="card" id="uso-card"><h2>📊 Uso de la app</h2>`;
  const note = `<p class="note">Es un cálculo aproximado. La cifra exacta está en la consola de Firebase → Firestore → Uso. Se reinicia ~4:00 a. m. hora de Venezuela.</p>`;
  if (!st || st.loading) return `${head}<p class="note">Cuánto usa cada persona la app y cuánto queda del cupo gratis de Firebase de hoy.</p>
    <button class="btn sec" data-act="uso-load" ${st && st.loading ? "disabled" : ""}>${st && st.loading ? "⏳ Cargando…" : "📊 Ver uso de la app"}</button>${note}</div>`;
  const S2 = usageSummary(st.users, st.data.byUid, st.data.at);
  const mineR = S2.rows.reduce((a, r) => a + r.rHoy, 0), mineW = S2.rows.reduce((a, r) => a + r.wHoy, 0);
  const o = st.data.other, R = usageBar(mineR + (o ? o.r : 0), USAGE_LIMITS.r), Wb = usageBar(mineW + (o ? o.w : 0), USAGE_LIMITS.w);
  const bar = (t, b) => `<div class="uso-bar"><div class="s"><b>${t}</b>: ${n(b.used)} de ${n(b.limit)} (${String(b.pct).replace(".", ",")} %) · Queda gratis: <b>${n(b.left)}</b></div>
    <div style="height:10px;border-radius:99px;background:var(--surface-2);border:1px solid var(--border);overflow:hidden"><div style="height:100%;width:${Math.min(100, b.pct)}%;background:${b.cls === "red" ? "#dc2626" : b.cls === "warn" ? "#f59e0b" : "#16a34a"}"></div></div></div>`;
  return `${head}<h3 style="margin:6px 0">Hoy en este proyecto</h3>
    ${otherLabel ? `<p class="note">${esc(otherLabel)} comparten esta cuota${o && !o.ok ? " (no se pudo leer la otra app)" : ""}. ${esc(appLabel)}: ${n(mineR)} lecturas / ${n(mineW)} escrituras${o ? ` · la otra: ${n(o.r)} / ${n(o.w)}` : ""}.</p>` : ""}
    ${bar("Lecturas estimadas", R)}${bar("Escrituras estimadas", Wb)}
    <div class="list" style="margin-top:10px">${S2.rows.map((r) => `<div class="row uso-user" style="display:block"><div class="t">${esc(r.name || r.email || "(sin nombre)")}</div>
      <div class="s">Última vez: ${r.last ? esc(when(r.last)) : "sin datos todavía"} · Días activo: ${r.act7}/7 · ${r.act30}/30 · Aperturas (7 días): ${n(r.opens7)}</div>
      <div class="s">Movimientos anotados esta semana: ${n(r.moves)} · Hoy: ${n(r.rHoy)} lecturas / ${n(r.wHoy)} escrituras · 7 días: ${n(r.r7)} / ${n(r.w7)}</div></div>`).join("") || `<div class="empty">Sin usuarios.</div>`}</div>
    <div class="gap"></div><div style="display:flex;gap:8px"><button class="btn sec" style="flex:1" data-act="uso-load">🔄 Actualizar</button><button class="btn sec" style="flex:1" data-act="uso-close">✖️ Cerrar</button></div>${note}</div>`;
}
let USAGE = null;
let usoState = null;
function loadUsoAdmin() {
  if (!S.fb || usoState?.loading) return;
  const users = [...S.adminUsers];
  usoState = { loading: true }; scheduleRender();
  loadUsage(S.fb.F, S.fb.db, { root: "users", users, otherRoot: "p2pUsers" })
    .then((data) => { usoState = { users, data }; })
    .catch((e) => { console.warn("uso", e); usoState = null; toast("No se pudo leer el uso"); })
    .finally(scheduleRender);
}
const usoCard = () => usageCardHtml(usoState, { appLabel: "Ventas", otherLabel: "Cuentas P2P + Ventas", esc, when: whenFmt });

// ---------- arranque ----------
const configured = firebaseConfig && firebaseConfig.apiKey && !/PEGA_AQUI/.test(firebaseConfig.apiKey) && firebaseConfig.projectId && !/PEGA_AQUI/.test(firebaseConfig.projectId);

async function boot() {
  if (!configured) return renderNotConfigured();
  try {
    const [appMod, authMod, fsMod] = globalThis.__CV_FAKE_SDK || await Promise.all([
      import(`${SDK}/firebase-app.js`),
      import(`${SDK}/firebase-auth.js`),
      import(`${SDK}/firebase-firestore.js`),
    ]);
    const app = appMod.initializeApp(firebaseConfig);
    const auth = authMod.getAuth(app);
    auth.languageCode = "es";
    let db;
    try {
      db = fsMod.initializeFirestore(app, { localCache: fsMod.persistentLocalCache({ tabManager: fsMod.persistentMultipleTabManager() }) });
    } catch { db = fsMod.getFirestore(app); }
    USAGE = makeUsage(fsMod, { app: "ventas", root: "users", uid: () => S.user?.uid, db: () => S.fb.db });
    S.fb = { auth, db, A: authMod, F: USAGE.F };
    authMod.onAuthStateChanged(auth, onUser);
  } catch (e) {
    console.error(e);
    $app.innerHTML = `<div class="auth">${estiloFloat()}<div class="card center-msg"><div class="em">📶</div><h2>No se pudo cargar</h2><p class="note">Revisa tu conexión a internet y vuelve a abrir la app.</p><button class="btn" onclick="location.reload()">Reintentar</button></div></div>`;
  }
}

function stopListeners() {
  S.unsub.forEach((u) => { try { u(); } catch {} });
  S.unsub = [];
  if (S.adminUnsub) { try { S.adminUnsub(); } catch {} S.adminUnsub = null; }
}

async function onUser(user) {
  stopListeners();
  S.user = user; S.profile = null; S.isAdmin = false;
  S.data = { products: [], purchases: [], sales: [], customers: [], payments: [], expenses: [], consumos: [], capital: [] };
  if (!user) return renderAuth();
  const { db, F } = S.fb;
  const email = (user.email || "").toLowerCase();
  const isOwner = email === OWNER_EMAIL;
  const ref = F.doc(db, "users", user.uid);
  try {
    let snap = await F.getDoc(ref);
    if (!snap.exists()) {
      const name = S.pendingName || user.displayName || email.split("@")[0];
      await F.setDoc(ref, { email, name, status: isOwner ? "aprobado" : "pendiente", createdAt: F.serverTimestamp(), lastLoginAt: F.serverTimestamp() });
      snap = await F.getDoc(ref);
    } else {
      await F.updateDoc(ref, { lastLoginAt: F.serverTimestamp() }).catch(() => {});
    }
    S.profile = snap.data();
  } catch (e) {
    console.error(e);
    $app.innerHTML = `<div class="auth">${estiloFloat()}<div class="card center-msg"><div class="em">⚠️</div><h2>No se pudo leer tu cuenta</h2><p class="note">${esc(e.code || e.message)}<br>Si eres el dueño, revisa que pegaste las reglas de Firestore (INSTRUCCIONES.md).</p><button class="btn sec" data-act="logout">Salir</button></div></div>`;
    bindCommon();
    return;
  }
  // ¿es admin?
  if (isOwner) S.isAdmin = true;
  else {
    try { const a = await F.getDoc(F.doc(db, "config", "admins")); S.isAdmin = a.exists(); } catch { S.isAdmin = false; }
  }
  S.pago = P.cleanPago(null);
  S.unsub.push(F.onSnapshot(F.doc(db, "config", PAGO_DOC), (s) => { S.pago = P.cleanPago(s.data()); S.pagoPrice = Number(s.data()?.price) > 0 ? Number(s.data().price) : null; scheduleRender(); }, () => {}));
  // Escuchar cambios de mi perfil (si me aprueban o bloquean, se actualiza solo)
  S.unsub.push(F.onSnapshot(ref, (s) => {
    const before = S.profile?.status;
    S.profile = s.data() || S.profile;
    if (before !== S.profile?.status) { stopData(); startDataIfAllowed(); render(); } else scheduleRender();
  }, () => {}));
  startDataIfAllowed();
  render();
}

let dataUnsub = [];
function stopData() { dataUnsub.forEach((u) => { try { u(); } catch {} }); dataUnsub = []; clearInterval(rateTimer); }
function canUse() { return S.profile?.status === "aprobado" || (S.user?.email || "").toLowerCase() === OWNER_EMAIL; }
let rateInit = false;
function startDataIfAllowed() {
  stopData();
  if (!canUse()) return;
  const { db, F } = S.fb;
  if (USAGE && !S.usoOpened) { S.usoOpened = true; USAGE.open(); }
  const uid = S.user.uid;
  S.cutoff = windowStart(Date.now()); S.base = null; S.old = null;
  for (const col of ["products", "purchases", "sales", "customers", "payments", "expenses", "consumos", "capital"]) {
    const ref = GROW.includes(col) ? F.query(F.collection(db, "users", uid, col), F.where("at", ">=", S.cutoff)) : F.collection(db, "users", uid, col);
    dataUnsub.push(F.onSnapshot(ref, (qs) => {
      S.data[col] = qs.docs.map((d) => ({ id: d.id, ...d.data() }));
      scheduleRender();
    }, (e) => { console.error(col, e); toast("Sin permiso para leer datos: " + (e.code || "")); }));
  }
  dataUnsub.push(F.onSnapshot(F.doc(db, "users", uid, "settings", "main"), (s) => {
    const d = s.data() || {};
    const prevSrc = S.rateSource;
    S.tasa = Number(d.tasa) || 0;
    S.rateSource = RATE_SOURCES[d.rateSource] ? d.rateSource : "manual";
    S.rateDate = d.rateDate || null;
    S.cobro = cleanCobro(d.cobro);
    S.mensajeCobro = cleanMensajeCobro(d.mensajeCobro);
    S.manualTasa = Number(d.manualTasa) || (S.rateSource === "manual" ? S.tasa : 0);
    if (Object.prototype.hasOwnProperty.call(ESTILOS, d.estilo) && d.estilo !== estilo && !readOnly()) applyEstilo(d.estilo);
    if (d.base && typeof d.base === "object" && Number.isFinite(Number(d.base.asOf)) && (d.base.reset || !S.base || S.base.reset || Number(d.base.asOf) >= S.base.asOf)) S.base = { asOf: Number(d.base.asOf), prod: d.base.prod || {}, debts: d.base.debts || {}, reset: !!d.base.reset };
    ensureBase();
    if (S.rateSource !== "manual" && (!rateInit || prevSrc !== S.rateSource)) refreshRate();
    rateInit = true;
    scheduleRender();
  }, () => {}));
  rateInit = false;
  startRateTimer();
}
let rt = null;
function scheduleRender() { clearTimeout(rt); rt = setTimeout(render, 30); }

// ---------- pantallas ----------
function renderNotConfigured() {
  $app.innerHTML = `<div class="auth">${estiloFloat()}
    <div class="logo"><img src="icon-192.png" alt=""><h1>Cuentas de Ventas</h1></div>
    <div class="card"><h2>⚙️ Falta conectar Firebase</h2>
    <p class="note">Abre el archivo <b>firebase-config.js</b> y pega ahí los datos de tu app web de Firebase (apiKey, authDomain, projectId…). Los pasos están en <b>INSTRUCCIONES.md</b>.</p></div></div>`;
}

let authMode = "login";
function renderAuth(msg = "", ok = "") {
  $app.innerHTML = `<div class="auth">${estiloFloat()}
    <div class="logo"><img src="icon-192.png" alt=""><h1>Cuentas de Ventas</h1><p>Compras, ventas, fiados y ganancias ${ESTILOS[estilo].sub}</p></div>
    <div class="card">
      <div class="switch"><button data-mode="login" class="${authMode === "login" ? "on" : ""}">Entrar</button><button data-mode="signup" class="${authMode === "signup" ? "on" : ""}">Crear cuenta</button></div>
      ${authMode === "signup" ? `<label class="f" for="a-name">Tu nombre</label><input id="a-name" class="in" autocomplete="name" placeholder="Ej: María">` : ""}
      <label class="f" for="a-email">Correo</label><input id="a-email" class="in" type="email" autocomplete="email" inputmode="email" placeholder="tucorreo@gmail.com">
      <label class="f" for="a-pass">Clave</label><input id="a-pass" class="in" type="password" autocomplete="${authMode === "signup" ? "new-password" : "current-password"}" placeholder="Mínimo 6 caracteres">
      <div class="err" id="a-err">${esc(msg)}</div>${ok ? `<div class="okmsg">${esc(ok)}</div>` : ""}
      <div class="gap"></div>
      <button class="btn" id="a-go">${authMode === "signup" ? "Crear mi cuenta" : "Entrar"}</button>
      ${authMode === "login" ? `<div style="text-align:center;margin-top:8px"><button class="link" id="a-reset">¿Olvidaste tu clave?</button></div>` : `<p class="note" style="margin-top:10px">Al crear tu cuenta, el administrador debe aprobarte antes de que puedas usar la app.</p>`}
    </div>
    ${installBtn()}
    <button class="btn sec share-open" data-share>📤 Compartir la app</button>
  </div>`;
  $app.querySelectorAll("[data-mode]").forEach((b) => b.onclick = () => { authMode = b.dataset.mode; renderAuth(); });
  const { auth, A } = S.fb;
  const errText = (e) => ({
    "auth/invalid-email": "Ese correo no es válido.",
    "auth/missing-password": "Escribe tu clave.",
    "auth/weak-password": "La clave debe tener al menos 6 caracteres.",
    "auth/email-already-in-use": "Ese correo ya tiene cuenta. Toca «Entrar».",
    "auth/invalid-credential": "Correo o clave incorrectos.",
    "auth/wrong-password": "Correo o clave incorrectos.",
    "auth/user-not-found": "No hay cuenta con ese correo.",
    "auth/too-many-requests": "Demasiados intentos. Espera un rato.",
    "auth/network-request-failed": "Sin conexión a internet.",
    "auth/operation-not-allowed": "El dueño debe activar «Correo/contraseña» en Firebase Authentication.",
  }[e.code] || "Error: " + (e.code || e.message));
  document.getElementById("a-go").onclick = async () => {
    const email = document.getElementById("a-email").value.trim().toLowerCase();
    const pass = document.getElementById("a-pass").value;
    const btn = document.getElementById("a-go"); btn.disabled = true;
    try {
      if (authMode === "signup") {
        const name = (document.getElementById("a-name")?.value || "").trim();
        if (!name) throw { code: "x", message: "Escribe tu nombre." };
        S.pendingName = name;
        const cred = await A.createUserWithEmailAndPassword(auth, email, pass);
        try { await A.updateProfile(cred.user, { displayName: name }); } catch {}
      } else {
        await A.signInWithEmailAndPassword(auth, email, pass);
      }
    } catch (e) {
      btn.disabled = false;
      document.getElementById("a-err").textContent = e.code === "x" ? e.message : errText(e);
    }
  };
  const reset = document.getElementById("a-reset");
  if (reset) reset.onclick = async () => {
    const email = document.getElementById("a-email").value.trim();
    if (!email) { document.getElementById("a-err").textContent = "Escribe tu correo arriba y toca otra vez «¿Olvidaste tu clave?»."; return; }
    try { await A.sendPasswordResetEmail(auth, email); renderAuth("", "Te enviamos un correo para cambiar la clave (revisa también Spam)."); }
    catch (e) { document.getElementById("a-err").textContent = errText(e); }
  };
  bindCommon();
}

// ---------- suscripción (prueba / pagado) ----------
const isOwnerUser = () => (S.user?.email || "").toLowerCase() === OWNER_EMAIL;
const plan = () => P.planState(S.profile, Date.now(), isOwnerUser());
const readOnly = () => canUse() && !plan().active;
const dayOnly = (ms) => new Intl.DateTimeFormat("es-VE", { timeZone: TZ, day: "2-digit", month: "short", year: "numeric" }).format(new Date(ms));
const myPrice = () => P.priceFor(S.profile, S.pago?.price ?? 2);
const priceTxt = () => `$${fmt(myPrice(), 2)}/mes`;
function payInfoHtml() {
  const pg = S.pago || P.cleanPago(null);
  const msg = `Hola, ya pagué la suscripción de ${APP_NAME} (${priceTxt()}). Mi correo en la app: ${S.user?.email || ""}. Te mando el comprobante.`;
  const wa = P.waLink(pg.whatsapp, msg);
  return `<div class="pay-price">${esc(priceTxt())}</div>
    ${pg.methods.trim() ? `<div class="pay-methods">${esc(pg.methods)}</div>` : `<p class="note">Pídele los datos de pago al administrador.</p>`}
    ${wa ? `<a class="btn" href="${esc(wa)}" target="_blank" rel="noopener">✅ Ya pagué — mandar comprobante por WhatsApp</a>` : ""}
    <p class="note">Cuando el administrador confirme tu pago, la app se activa sola.</p>`;
}
function planBar() {
  const p = plan();
  if (p.kind === "owner" || !canUse()) return "";
  if (p.kind === "expired") return `<div class="card plan-exp"><div class="em">⏰</div>
    <h2>${p.wasPaid ? "Tu suscripción venció" : "Tu prueba terminó"}</h2>
    <p class="note">Tus datos siguen guardados: puedes verlos y bajar tu respaldo. Para seguir anotando, paga la suscripción:</p>
    ${payInfoHtml()}
    <button class="btn sec" data-act="export-json">⬇️ Bajar respaldo</button></div>`;
  if (p.kind === "trial") return `<button class="plan-bar" data-act="pago">🎁 Te queda${p.daysLeft === 1 ? "" : "n"} <b>${p.daysLeft} día${p.daysLeft === 1 ? "" : "s"}</b> de prueba gratis · Ver precio</button>`;
  if (p.kind === "paid" && p.daysLeft <= 3) return `<button class="plan-bar" data-act="pago">⏳ Tu suscripción vence en <b>${p.daysLeft} día${p.daysLeft === 1 ? "" : "s"}</b> · Renovar</button>`;
  return "";
}
function sheetPago() {
  const p = plan();
  const head = p.kind === "trial" ? `<p class="note">Prueba gratis hasta el <b>${esc(dayOnly(p.until))}</b>. Después cuesta:</p>`
    : p.kind === "paid" ? `<p class="note">Pagado hasta el <b>${esc(dayOnly(p.until))}</b>. Para renovar:</p>`
    : `<p class="note">${p.wasPaid ? "Tu suscripción venció" : "Tu prueba terminó"}. Puedes ver tus datos, pero para anotar necesitas pagar:</p>`;
  openSheet("💳 Suscripción", head + payInfoHtml() + `<button class="btn sec" data-close>Cerrar</button>`);
}
async function exportJson() {
  try { await loadOld(); } catch { return; }
  const D0 = D();
  const strip = (arr) => (arr || []).map((o) => { const c = { ...o }; for (const k of Object.keys(c)) { const v = c[k]; if (v && typeof v.toMillis === "function") c[k] = v.toMillis(); } return c; });
  const data = { app: "cuentas-de-ventas", version: 1, exportedAt: Date.now(), tasa: S.tasa, products: strip(D0.products), purchases: strip(D0.purchases), sales: strip(D0.sales), customers: strip(D0.customers), payments: strip(D0.payments), expenses: strip(D0.expenses), consumos: strip(D0.consumos), capital: strip(D0.capital) };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
  a.download = `cuentas-de-ventas-${dayKey(Date.now())}.json`;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
const WRITE_ACTS = new Set(["compra", "venta", "abono", "cliente", "borrar", "tasa", "gasto", "consumo", "capital", "datos-pago", "mensaje-cobro", "producto", "producto-restaurar"]);
function planPill(x) {
  if ((x.email || "").toLowerCase() === OWNER_EMAIL) return `<span class="tag g">Dueño · gratis</span>`;
  if ((x.status || "pendiente") !== "aprobado") return "";
  const p = P.planState(x, Date.now(), false);
  if (p.kind === "free") return `<span class="tag g">💝 Gratis siempre</span>`;
  if (p.kind === "paid") return `<span class="tag g">Pagado hasta ${esc(dayOnly(p.until))}</span>${pricePill(x)}`;
  if (p.kind === "trial") return `<span class="tag p">Prueba hasta ${esc(dayOnly(p.until))}</span>${pricePill(x)}`;
  return `<span class="tag r">Vencido${p.until ? " " + esc(dayOnly(p.until)) : ""}</span>${pricePill(x)}`;
}
// precio que paga cada usuario (especial o general)
function pricePill(x) {
  if ((x.email || "").toLowerCase() === OWNER_EMAIL || (x.status || "pendiente") !== "aprobado" || x.free === true) return "";
  const esp = P.cleanPrecio(x.precio);
  return esp != null ? ` <span class="tag p">💲 Precio: $${fmt(esp, 2)}/mes (especial)</span>`
    : ` <span class="price-gen">Precio general $${fmt(S.pago?.price ?? 2, 2)}/mes</span>`;
}
function planBtns(x) {
  if ((x.email || "").toLowerCase() === OWNER_EMAIL || (x.status || "pendiente") !== "aprobado") return "";
  return `<button class="btn green-b small" data-act="plan" data-id="${esc(x.id)}" data-m="1">+1 mes</button><button class="btn green-b small" data-act="plan" data-id="${esc(x.id)}" data-m="3">+3 meses</button><button class="btn sec small" data-act="plan-menos" data-id="${esc(x.id)}">−1 mes</button><button class="btn sec small" data-act="plan-fecha" data-id="${esc(x.id)}">📅 Fecha exacta</button><button class="btn red-b small" data-act="plan" data-id="${esc(x.id)}" data-m="0">Quitar</button><button class="btn sec small" data-act="plan" data-id="${esc(x.id)}" data-m="-1">${x.free === true ? "Quitar gratis" : "💝 Gratis siempre"}</button><button class="btn sec small" data-act="precio" data-id="${esc(x.id)}">💲 Precio especial</button>`;
}
function cobroCard() {
  const pg = S.pago || P.cleanPago(null);
  return `<div class="card"><h2>💳 Ajustes de cobro</h2>
    ${numField("pg-price", "Precio por mes (USD)", "2", String(pg.price).replace(".", ","))}
    <label class="f" for="pg-methods">Cómo te pagan (lo ve quien tiene que pagar)</label>
    <textarea id="pg-methods" class="in" rows="4" placeholder="Escribe aquí tus datos de pago">${esc(pg.methods)}</textarea>
    <label class="f" for="pg-wa">Tu WhatsApp para recibir comprobantes</label>
    <input id="pg-wa" class="in" type="tel" inputmode="tel" placeholder="Ej: 0414-0000000" value="${esc(pg.whatsapp)}">
    <div class="err" id="pg-err"></div>
    <button class="btn" id="pg-save">Guardar ajustes de cobro</button>
    <p class="note">Usuarios nuevos: ${P.TRIAL_DAYS} días gratis desde que los apruebas. Los que ya estaban: prueba hasta el ${esc(dayOnly(P.LEGACY_END_MS - 1))}. Tú (dueño) nunca pagas.</p></div>`;
}
async function savePago() {
  const err = document.getElementById("pg-err");
  const price = parseNum(val("pg-price"));
  if (!(price > 0)) { err.textContent = "Pon un precio válido."; return; }
  try {
    await S.fb.F.setDoc(S.fb.F.doc(S.fb.db, "config", PAGO_DOC), { price, methods: val("pg-methods").trim(), whatsapp: val("pg-wa").trim(), updatedAt: S.fb.F.serverTimestamp() });
    toast("Ajustes de cobro guardados ✅");
  } catch (e) { err.textContent = "No se pudo guardar: " + (e.code || e.message); }
}
function sheetPrecio(id) {
  const x = S.adminUsers.find((u) => u.id === id); if (!x) return;
  const esp = P.cleanPrecio(x.precio), gen = S.pago?.price ?? 2;
  openSheet("💲 Precio especial", `<p class="note">Para <b>${esc(x.name || x.email || "")}</b>. Precio general: <b>$${fmt(gen, 2)}/mes</b>${esp != null ? ` · ahora paga <b>$${fmt(esp, 2)}/mes</b> (especial)` : ""}.</p>
    ${numField("pp-val", "Precio por mes para este usuario (USD)", "Ej: 1,50", esp != null ? String(esp).replace(".", ",") : "")}
    <p class="note" id="pp-hint">Ese precio lo verá solo esta persona (en su prueba, al pagar y al compartir). Los demás siguen con el general.</p>
    <div class="err" id="pp-err"></div>
    <button class="btn" id="pp-save">Guardar</button>
    ${esp != null ? `<button class="btn sec" id="pp-del">Quitar (usar precio general)</button>` : ""}`);
  const inp = document.getElementById("pp-val"), hint = document.getElementById("pp-hint");
  const base = hint.textContent;
  inp.addEventListener("input", () => {
    const v = parseNum(val("pp-val"));
    hint.innerHTML = v === 0 ? "Con $0 mejor usa <b>💝 Gratis siempre</b>: así nunca le vence ni le sale pantalla de pago." : esc(base);
  });
  document.getElementById("pp-save").onclick = async () => {
    const err = document.getElementById("pp-err");
    const v = P.cleanPrecio(parseNum(val("pp-val")));
    if (v == null) { err.textContent = "Pon un precio válido (ej: 1,50)."; return; }
    try { await S.fb.F.updateDoc(S.fb.F.doc(S.fb.db, "users", id), { precio: v, planChangedAt: S.fb.F.serverTimestamp() }); closeSheet(); toast(`Precio especial $${fmt(v, 2)}/mes ✅`); }
    catch (e) { err.textContent = "No se pudo guardar: " + (e.code || e.message); }
  };
  const del = document.getElementById("pp-del");
  if (del) del.onclick = async () => {
    try { await S.fb.F.updateDoc(S.fb.F.doc(S.fb.db, "users", id), { precio: S.fb.F.deleteField(), planChangedAt: S.fb.F.serverTimestamp() }); closeSheet(); toast("Ahora usa el precio general ✅"); }
    catch (e) { document.getElementById("pp-err").textContent = "No se pudo: " + (e.code || e.message); }
  };
}
async function changePlan(id, months) {
  const x = S.adminUsers.find((u) => u.id === id); if (!x) return;
  const { F } = S.fb; const now = Date.now();
  let upd;
  if (months === -1) {
    const on = x.free !== true;
    if (!on && !confirm(`¿Quitarle el acceso gratis a ${x.name || x.email}? Pasará a prueba/pagado normal.`)) return;
    try { await F.updateDoc(F.doc(S.fb.db, "users", id), { free: on, planChangedAt: F.serverTimestamp() }); toast(on ? "💝 Gratis para siempre ✅" : "Gratis quitado"); }
    catch (e) { toast("No se pudo: " + (e.code || e.message)); }
    return;
  }
  if (months > 0) {
    const cur = P.planState(x, now, false);
    const base = cur.kind === "paid" ? cur.until : now;
    upd = { paidUntil: F.Timestamp.fromMillis(P.extendPaid(base, months, now)) };
  } else {
    if (!confirm(`¿Quitarle el acceso pagado/prueba a ${x.name || x.email}? Podrá ver sus datos pero no anotar.`)) return;
    upd = { paidUntil: F.Timestamp.fromMillis(now), trialEnds: F.Timestamp.fromMillis(now) };
  }
  try { await F.updateDoc(F.doc(S.fb.db, "users", id), { ...upd, planChangedAt: F.serverTimestamp() }); toast(months > 0 ? `+${months} mes${months > 1 ? "es" : ""} ✅` : "Acceso quitado"); }
  catch (e) { toast("No se pudo: " + (e.code || e.message)); }
}

// −1 mes: corregir si se puso un mes de más (baja 30 días de paidUntil).
async function menosMes(id) {
  const x = S.adminUsers.find((u) => u.id === id); if (!x) return;
  const cur = P.tsMs(x.paidUntil);
  if (!cur) { toast("No tiene mes pagado que bajar (está en prueba o gratis)"); return; }
  const nuevo = P.subtractMonth(cur), now = Date.now();
  const quien = x.name || x.email || "";
  const msg = nuevo <= now
    ? `¿Bajarle un mes a ${quien}? Quedaría vencido el ${dayOnly(nuevo)} y no podría anotar. ¿Seguro?`
    : `¿Bajarle un mes a ${quien}? Vencería el ${dayOnly(nuevo)} (antes ${dayOnly(cur)}).`;
  if (!confirm(msg)) return;
  const { F } = S.fb;
  try { await F.updateDoc(F.doc(S.fb.db, "users", id), { paidUntil: F.Timestamp.fromMillis(nuevo), planChangedAt: F.serverTimestamp() }); toast(`−1 mes ✅ Vence el ${dayOnly(nuevo)}${x.free === true ? " (sigue 💝 Gratis siempre)" : ""}`); }
  catch (e) { toast("No se pudo: " + (e.code || e.message)); }
}
// 📅 Fecha exacta: poner el vencimiento en la fecha que pagó, fin del día en Caracas.
function sheetFechaExacta(id) {
  const x = S.adminUsers.find((u) => u.id === id); if (!x) return;
  const cur = P.tsMs(x.paidUntil), st = P.planState(x, Date.now(), false);
  const actual = x.free === true ? "💝 Gratis siempre (esta fecha no le afecta mientras siga gratis)"
    : st.kind === "paid" ? `Pagado hasta el <b>${esc(dayOnly(st.until))}</b>`
    : st.kind === "trial" ? `En prueba gratis hasta el <b>${esc(dayOnly(st.until))}</b>`
    : "Vencido";
  openSheet("📅 Fecha exacta de vencimiento", `<p class="note">Para <b>${esc(x.name || x.email || "")}</b>. Ahora: ${actual}.</p>
    <label class="f" for="pf-fecha">Vence el día</label><input id="pf-fecha" class="in" type="date" value="${P.dateInputValue(cur && cur > Date.now() ? cur : Date.now() + 30 * P.DAY)}">
    <p class="note">Queda pagado hasta el final de ese día (hora de Venezuela). Sirve si pagó por una fecha o unos meses exactos.</p>
    <div class="err" id="pf-err"></div>
    <button class="btn" id="pf-save">Guardar fecha</button>
    <button class="btn sec" data-close>Cancelar</button>`);
  document.getElementById("pf-save").onclick = async () => {
    const err = document.getElementById("pf-err");
    const ms = P.exactDateEndMs(val("pf-fecha"));
    if (ms == null) { err.textContent = "Escoge una fecha válida."; return; }
    if (ms <= Date.now() && !confirm(`Esa fecha ya pasó: quedaría vencido el ${dayOnly(ms)}. ¿Seguro?`)) return;
    const { F } = S.fb;
    try { await F.updateDoc(F.doc(S.fb.db, "users", id), { paidUntil: F.Timestamp.fromMillis(ms), planChangedAt: F.serverTimestamp() }); closeSheet(); toast(`📅 Pagado hasta el ${dayOnly(ms)} ✅${x.free === true ? " (sigue 💝 Gratis siempre)" : ""}`); }
    catch (e) { err.textContent = "No se pudo guardar: " + (e.code || e.message); }
  };
}

function renderWaiting() {
  const st = S.profile?.status;
  const blocked = st === "bloqueado";
  const waAviso = blocked ? "" : P.avisoAprobacionLink(S.pago?.whatsapp, APP_NAME, S.user.email);
  $app.innerHTML = `<div class="auth">${estiloFloat()}<div class="logo"><img src="icon-192.png" alt=""><h1>Cuentas de Ventas</h1></div>
    <div class="card center-msg">
      <div class="em">${blocked ? "🚫" : "⏳"}</div>
      <h2>${blocked ? "Tu acceso está bloqueado" : "Esperando aprobación"}</h2>
      <p class="note">${blocked ? "El administrador te quitó el acceso. Habla con él si crees que es un error." : `Hola ${esc(S.profile?.name || "")}, tu cuenta (<b>${esc(S.user.email)}</b>) ya está creada. Cuando el administrador te apruebe, esta pantalla se abrirá sola.`}</p>
      ${S.isAdmin ? `<button class="btn" data-act="tab" data-tab="admin">Abrir panel de admin</button><div class="gap"></div>` : ""}
      ${waAviso ? `<a class="btn" href="${esc(waAviso)}" target="_blank" rel="noopener">💬 Avisar por WhatsApp para que me aprueben</a><div class="gap"></div>` : ""}
      <button class="btn sec" data-act="logout">Salir</button>
    </div>${installBtn()}<button class="btn sec share-open" data-share>📤 Compartir la app</button></div>`;
  bindCommon();
}

function render() {
  if (!S.fb) return;
  if (!S.user) return renderAuth();
  if (!S.profile) return;
  if (!canUse() && !(S.isAdmin && S.tab === "admin")) return renderWaiting();
  const calc = computeNow();
  const tabs = [
    ["inicio", "🏠", "Inicio"], ["inventario", "🥐", "Inventario"], ["fiados", "📒", "Fiados"], ["historial", "🧾", "Historial"],
    ...(S.isAdmin ? [["admin", "👑", "Admin"]] : []),
  ];
  let body = "";
  if (S.tab === "inicio") body = viewInicio(calc);
  else if (S.tab === "inventario") body = viewInventario(calc);
  else if (S.tab === "fiados") body = viewFiados(calc);
  else if (S.tab === "historial") body = viewHistorial(calc);
  else if (S.tab === "admin" && S.isAdmin) body = viewAdmin();
  $app.innerHTML = `<div class="wrap">
    <div class="topbar"><div class="brand"><img src="icon-192.png" alt="">Cuentas de Ventas</div>
      <div style="display:flex;align-items:center;gap:6px"><span class="who">${esc(S.profile?.name || S.user.email)}</span><button class="btn sec small share-top" data-share aria-label="Compartir la app">📤<span class="share-lbl"> Compartir</span></button>${estiloBtn()}<button class="btn sec small" data-act="logout">Salir</button></div></div>
    ${S.tab !== "admin" ? planBar() : ""}
    ${body}
  </div>
  <nav class="tabs">${tabs.map(([k, ic, l]) => `<button class="tab ${S.tab === k ? "on" : ""}" data-act="tab" data-tab="${k}"><span class="ic">${ic}</span>${l}</button>`).join("")}</nav>`;
  bindCommon();
  if (S.tab === "admin" && S.isAdmin) startAdmin(); else stopAdmin();
}

function viewInicio(calc) {
  const need = !S.old && periodStart(S.period) < S.cutoff;
  if (need) loadOld().catch(() => {});
  const t = totals(D(), calc, S.period);
  const per = { hoy: "Hoy", semana: "Esta semana", mes: "Este mes", todo: "Todo" };
  return `
  <div class="card hero">
    <div class="chips">${Object.entries(per).map(([k, l]) => `<button class="chip ${S.period === k ? "on" : ""}" data-act="period" data-p="${k}">${l}</button>`).join("")}</div>
    <div class="label">Ganancia · ${per[S.period]}</div>${need ? `<div class="sub">${S.oldLoading ? "⏳ Cargando días anteriores…" : "Sin internet: faltan días anteriores."}</div>` : ""}
    <div class="big">${t.ganancia >= 0 ? "+" : "−"}${usd(Math.abs(t.ganancia))}</div>
    <div class="sub">${S.tasa > 0 ? bs(t.ganancia * S.tasa) : "Pon la tasa para ver en Bs"}</div>
    <div class="hero-row"><span class="rate-line">${rateLine()}</span><span class="rate-btns">${S.rateSource !== "manual" ? `<button class="btn-ghost-w" data-act="rate-refresh" ${S.rateLoading ? "disabled" : ""}>↻ Actualizar</button>` : ""}<button class="btn-ghost-w" data-act="tasa">${S.tasa > 0 ? "Cambiar tasa" : "Poner tasa"}</button></span></div>
  </div>
  <div class="actions">
    <button class="act" data-act="compra"><span class="ic">🛒</span>Comprar</button>
    <button class="act sell" data-act="venta" data-type="contado"><span class="ic">💵</span>Vender</button>
    <button class="act fiar" data-act="venta" data-type="fiado"><span class="ic">📒</span>Fiar</button>
    <button class="act" data-act="abono"><span class="ic">💰</span>Abono</button>
  </div>
  <div class="stats">
    <div class="stat"><div class="k">Vendido</div><div class="v green">${usd(t.vendido)}</div><div class="v2">${bsOnly(t.vendido)}</div></div>
    <div class="stat"><div class="k">Gastado en compras</div><div class="v">${usd(t.gastado)}</div><div class="v2">${bsOnly(t.gastado)}</div></div>
    <div class="stat"><div class="k">Fiado en el período</div><div class="v red">${usd(t.fiado)}</div><div class="v2">${bsOnly(t.fiado)}</div></div>
    <div class="stat"><div class="k">Cobrado (abonos)</div><div class="v green">${usd(t.cobrado)}</div><div class="v2">${bsOnly(t.cobrado)}</div></div>
    <div class="stat"><div class="k">Te deben (total)</div><div class="v red">${usd(t.porCobrar)}</div><div class="v2">${bsOnly(t.porCobrar)}</div></div>
    <div class="stat"><div class="k">Mercancía en inventario</div><div class="v">${usd(t.inventario)}</div><div class="v2">${bsOnly(t.inventario)}</div></div>
  </div>
  ${cobrosCard(calc)}
  ${gananciaCard(t, per[S.period])}
  ${capitalCard()}
  <div class="card"><h3>Últimos movimientos</h3>${historyList(calc, 6)}</div>
  <div class="card"><h3>💾 Respaldo</h3><p class="note">Baja una copia de todo tu historial (compras, ventas, fiados, abonos y capital).</p><button class="btn sec" data-act="export-json">⬇️ Bajar respaldo</button></div>
  <div class="card"><h3>📤 Compartir la app</h3><p class="note">Pásale el enlace o el QR a quien venda fiado. Tú la apruebas desde el panel 👑.</p><button class="btn" data-share>📤 Compartir la app</button></div>
  ${installBtn()}`;
}

function cobrosCard(calc) {
  const L = cobrosList(calc.debts);
  if (!L.atrasados.length && !L.hoy.length && !L.proximos.length) return "";
  const row = (d) => `<div class="row ${d.info.cls === "atrasado" ? "fiado" : ""}"><div class="l tap" data-act="cliente-ver" data-id="${esc(d.id)}" style="cursor:pointer"><div class="t">${esc(d.name)}</div><div class="s ${d.info.cls === "atrasado" ? "red" : ""}">📅 ${esc(d.info.dia)} · ${esc(d.info.label)}</div></div>
    <div class="r"><div class="a red">${usd(d.balance)}</div>${S.tasa > 0 ? `<div class="s">${bs(d.balance * S.tasa)}</div>` : ""}</div><button class="btn small sec" data-act="cobro-wa" data-id="${esc(d.id)}" aria-label="Cobrar por WhatsApp">💬</button></div>`;
  const sec = (title, arr, cls = "") => arr.length ? `<h3 class="${cls}" style="margin:10px 0 6px">${title}</h3><div class="list">${arr.map(row).join("")}</div>` : "";
  return `<div class="card" id="cobros-card"><h2 style="margin:0">📅 Cobros</h2>
    ${sec(`⏰ Atrasados (${L.atrasados.length})`, L.atrasados, "red")}${sec(`Hoy te toca cobrar (${L.hoy.length})`, L.hoy)}${sec(`Próximos 7 días (${L.proximos.length})`, L.proximos)}
    ${L.luego.length ? `<p class="note">Más adelante: ${L.luego.length} persona${L.luego.length === 1 ? "" : "s"}.</p>` : ""}</div>`;
}

function gananciaProductoCard(calc) {
  // Lo cobrado se reparte desde lo fiado más viejo: si hubo fiado antes de la ventana
  // en vivo (o el período llega hasta allá), hace falta el historial completo.
  const fiadoViejo = !S.old && S.base?.debts && Object.values(S.base.debts).some((d) => (Number(d.f) || 0) > 0.004);
  const need = !S.old && (periodStart(S.gpPeriod) < S.cutoff || fiadoViejo);
  if (need) loadOld().catch(() => {});
  const { rows, totals: t } = gananciaPorProducto(D(), calc, S.gpPeriod);
  const per = { hoy: "Hoy", semana: "Esta semana", mes: "Este mes", todo: "Todo" };
  const signed = (n) => `${n >= 0 ? "+" : "−"}${usd(Math.abs(n))}`;
  const margen = (m) => (m == null ? "" : ` · margen ${fmt(m, 1)} %`);
  const row = (r) => `<div class="row"><div class="l"><div class="t">${esc(r.name)}</div>
      <div class="s">${qtyFmt(r.unidades)} vendidas · vendido ${usd(r.vendido)}${margen(r.margen)}</div>
      ${r.consumidas > 0 ? `<div class="s">🍽️ ${qtyFmt(r.consumidas)} consumo/merma · costo −${usd(r.costoConsumo)}</div>` : ""}
      <div class="s">ganancia cobrada ${usd(r.gananciaCobrada)} · por cobrar ${usd(r.porCobrar)}</div></div>
      <div class="r"><div class="a ${r.ganancia >= 0 ? "green" : "red"}">${signed(r.ganancia)}</div><div class="s">${S.tasa > 0 ? bs(r.ganancia * S.tasa) : ""}</div></div></div>`;
  return `<div class="card" id="gp-card"><h2>🏆 Ganancia por producto</h2>
    <div class="chips2">${Object.entries(per).map(([k, l]) => `<button class="chip2 ${S.gpPeriod === k ? "on" : ""}" data-act="gp-period" data-p="${k}">${l}</button>`).join("")}</div>
    ${need ? `<p class="note">${S.oldLoading ? "⏳ Cargando días anteriores…" : "Sin internet: puede faltar lo fiado de antes."}</p>` : ""}
    ${rows.length ? `<div class="list">${rows.map(row).join("")}
      <div class="row" style="border-top:2px solid var(--border)"><div class="l"><div class="t"><b>Total</b></div>
        <div class="s">${qtyFmt(t.unidades)} vendidas · vendido ${usd(t.vendido)}${margen(t.margen)}${t.consumidas > 0 ? ` · 🍽️ ${qtyFmt(t.consumidas)} consumo/merma −${usd(t.costoConsumo)}` : ""}</div>
        <div class="s">ganancia cobrada ${usd(t.gananciaCobrada)} · por cobrar ${usd(t.porCobrar)}</div></div>
        <div class="r"><div class="a ${t.ganancia >= 0 ? "green" : "red"}"><b>${signed(t.ganancia)}</b></div><div class="s">${S.tasa > 0 ? bs(t.ganancia * S.tasa) : ""}</div></div></div></div>`
      : `<div class="empty">Sin ventas en este período.</div>`}
    <p class="note">La ganancia vendida es lo que ganaste al vender; la cobrada es la parte que ya te pagaron. Lo fiado cuenta como cobrado cuando te abonan, empezando por lo más viejo. El consumo/merma resta solo el costo de lo que salió sin venderse.</p></div>`;
}

function viewInventario(calc) {
  const all = Object.values(calc.prod).sort((a, b) => a.name.localeCompare(b.name));
  const items = all.filter((p) => !p.oculto);
  const ocultos = all.filter((p) => p.oculto);
  return `<div class="card"><h2>🥐 Inventario</h2>
    ${items.length ? `<div class="list">${items.map((p) => `<div class="row tap" data-act="producto" data-id="${esc(p.id)}"><div class="l"><div class="t">${esc(p.name)}</div>
      <div class="s">Compraste ${qtyFmt(p.bought)} · vendiste ${qtyFmt(p.sold)}${p.consumed > 0 ? ` · 🍽️ consumo/merma ${qtyFmt(p.consumed)}` : ""} · costo prom. ${usd(p.qty > 0 ? p.cost / p.qty : 0)}</div></div>
      <div class="r"><div class="a">${qtyFmt(p.qty)} quedan</div><div class="s">${money(Math.max(0, p.cost))}</div></div></div>`).join("")}</div>`
      : `<div class="empty">Todavía no hay productos. Toca <b>Comprar</b> en Inicio para anotar tu primera compra.</div>`}
    ${items.length ? `<p class="note">Toca un producto para corregirlo o borrarlo si lo anotaste mal.</p>` : ""}
    ${ocultos.length ? `<h3>🙈 Productos ocultos (${ocultos.length})</h3><div class="list">${ocultos.map((p) => `<div class="row"><div class="l"><div class="t">${esc(p.name)}</div><div class="s">Oculto: no sale al vender ni al comprar, su historial sigue en tus cuentas</div></div><button class="btn sec small" data-act="producto-restaurar" data-id="${esc(p.id)}">Restaurar</button></div>`).join("")}</div>` : ""}
  </div>${gananciaProductoCard(calc)}<button class="btn" data-act="compra">🛒 Anotar compra</button><div class="gap"></div><button class="btn sec" data-act="consumo">🍽️ Consumo / merma</button>`;
}

function viewFiados(calc) {
  const list = Object.values(calc.debts).sort((a, b) => b.balance - a.balance);
  const total = list.reduce((a, d) => a + Math.max(0, d.balance), 0);
  return `<div class="card hero"><div class="label">Te deben en total</div><div class="big">${usd(total)}</div><div class="sub">${S.tasa > 0 ? bs(total * S.tasa) : ""}</div>${S.old || baseReady() ? "" : `<div class="sub">⏳ Sumando lo de semanas anteriores… (necesita internet)</div>`}</div>
  <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h2 style="margin:0">📒 Clientes</h2><button class="btn small" data-act="cliente">+ Persona</button></div>
  <button class="btn small sec" data-act="datos-pago" style="margin-bottom:10px">💳 Mis datos de pago ${hasPm(S.cobro) || hasTr(S.cobro) ? "✅" : "(para cobrar por WhatsApp)"}</button>
  <button class="btn small sec" data-act="mensaje-cobro" style="margin-bottom:10px">✏️ Mensaje de cobro ${S.mensajeCobro ? "✅" : "(predeterminado)"}</button>
  ${list.length ? `<div class="list">${list.map((d) => `<div class="row tap ${d.balance > 0.004 ? "fiado" : "sale"}" data-act="cliente-ver" data-id="${esc(d.id)}">
    <div class="l"><div class="t">${esc(d.name)}</div><div class="s">Fiado ${usd(d.fiado)} · pagó ${usd(d.paid)}</div></div>
    <div class="r">${d.balance > 0.004 ? `<div class="a red">Debe ${usd(d.balance)}</div><div class="s">${S.tasa > 0 ? bs(d.balance * S.tasa) : ""}</div>${promesaTag(d)}` : `<span class="tag g">Al día</span>`}</div></div>`).join("")}</div>`
    : `<div class="empty">Nadie te debe todavía. Cuando fíes, aparecerá aquí.</div>`}
  </div>`;
}

function opsSorted() {
  const d = D();
  return [
    ...d.purchases.map((x) => ({ k: "compra", x })),
    ...d.sales.map((x) => ({ k: x.type === "fiado" ? "fiado" : "venta", x })),
    ...d.payments.map((x) => ({ k: "abono", x })),
    ...(d.expenses || []).map((x) => ({ k: "gasto", x })),
    ...(d.consumos || []).map((x) => ({ k: "consumo", x })),
    ...(d.capital || []).map((x) => ({ k: "capital", x })),
  ].sort((a, b) => (b.x.at || 0) - (a.x.at || 0));
}
function opRow(o, calc, withDel) {
  const x = o.x;
  const del = withDel ? `<button class="del" data-act="borrar" data-k="${o.k}" data-id="${esc(x.id)}">borrar</button>` : "";
  if (o.k === "compra") {
    const tot = x.qty * x.unitCost;
    const bu = x.bulto ? `📦 ${qtyFmt(x.bulto.bultos)} ${x.bulto.bultos === 1 ? "bulto/gavera" : "bultos/gaveras"} × ${qtyFmt(x.bulto.porBulto)} · ` : "";
    return `<div class="row buy"><div class="l"><div class="t"><span class="tag p">COMPRA</span>${esc(x.productName)}</div><div class="s">${bu}${qtyFmt(x.qty)} × ${usd(x.unitCost)}${x.precioVenta > 0 ? ` · vender a ${usd(x.precioVenta)}` : ""} · ${whenFmt(x.at)} ${del}</div></div>
      <div class="r"><div class="a">−${usd(tot)}</div><div class="s">${bsRec(tot, x)}</div></div></div>`;
  }
  if (o.k === "gasto") {
    const ing = Number(x.amount) < 0;
    return `<div class="row ${ing ? "pay" : "buy"}"><div class="l"><div class="t"><span class="tag ${ing ? "g" : "r"}">${ing ? "INGRESO DE AJUSTE" : "GASTO"}</span>${esc(x.note || "De la ganancia")}</div><div class="s">${whenFmt(x.at)} ${del}</div></div>
      <div class="r"><div class="a ${ing ? "green" : "red"}">${ing ? "+" : "−"}${usd(Math.abs(x.amount))}</div><div class="s">${bsRec(Math.abs(x.amount), x)}</div></div></div>`;
  }
  if (o.k === "consumo") {
    const costoM = (calc.consumoInfo?.[x.id]?.cost) ?? x.qty * (Number(x.unitCost) || 0);
    const mot = { consumo: "CONSUMO", merma: "MERMA", regalo: "REGALO", danado: "DAÑADO" }[x.motivo] || "CONSUMO";
    return `<div class="row buy"><div class="l"><div class="t"><span class="tag r">🍽️ ${mot}</span>${esc(x.productName)}</div><div class="s">${qtyFmt(x.qty)} × costo ${usd(x.qty > 0 ? costoM / x.qty : 0)}${x.nota ? " · " + esc(x.nota) : ""} · ${whenFmt(x.at)} ${del}</div></div>
      <div class="r"><div class="a red">−${usd(costoM)}</div><div class="s">${bsRec(costoM, x)}</div></div></div>`;
  }
  if (o.k === "capital") {
    const propio = x.dueno === "propio";
    const cap = { aporte: [`💰 APORTE CAPITAL ${propio ? "PROPIO" : "PRESTADO"}`, "+", "green"], retiro_capital: [`💰 RETIRO CAPITAL ${propio ? "PROPIO" : "PRESTADO"}`, "−", "red"], retiro_ganancia: ["💰 RETIRO DE GANANCIA", "−", "green"], pago_capital: ["💰 PAGO DE CAPITAL CON GANANCIA", "−", "red"] }[x.tipo] || ["💰 CAPITAL", "", ""];
    return `<div class="row ${x.tipo === "aporte" ? "pay" : "buy"}"><div class="l"><div class="t"><span class="tag ${x.tipo === "aporte" ? "g" : "p"}">${cap[0]}</span></div><div class="s">${x.nota ? esc(x.nota) + " · " : ""}${whenFmt(x.at)} ${del}</div></div>
      <div class="r"><div class="a ${cap[2]}">${cap[1]}${usd(x.amount)}</div><div class="s">${bsRec(x.amount, x)}</div></div></div>`;
  }
  if (o.k === "abono") {
    return `<div class="row pay"><div class="l"><div class="t"><span class="tag v">ABONO</span>${esc(x.customerName)}</div><div class="s">${x.amountBs ? `Pagó ${bs(x.amountBs)} · ` : ""}${x.full ? "Pagó todo · " : ""}${whenFmt(x.at)} ${del}</div></div>
      <div class="r"><div class="a green">+${usd(x.amount)}</div><div class="s">${bsRec(x.amount, x)}</div></div></div>`;
  }
  const i = calc.saleInfo[x.id] || { total: x.qty * x.unitPrice, profit: 0 };
  const fi = o.k === "fiado";
  return `<div class="row ${fi ? "fiado" : "sale"}"><div class="l"><div class="t"><span class="tag ${fi ? "r" : "g"}">${fi ? "FIADO" : "VENTA"}</span>${esc(x.productName)}</div>
    <div class="s">${qtyFmt(x.qty)} × ${usd(x.unitPrice)}${fi ? " · a " + esc(x.customerName) : ""} · ${whenFmt(x.at)} ${del}</div></div>
    <div class="r"><div class="a">${usd(i.total)}</div><div class="s ${i.profit >= 0 ? "green" : "red"}">Ganancia ${i.profit >= 0 ? "+" : "−"}${usd(Math.abs(i.profit))}</div></div></div>`;
}
function historyList(calc, limit, withDel = false) {
  const ops = opsSorted().slice(0, limit || undefined);
  return ops.length ? `<div class="list">${ops.map((o) => opRow(o, calc, withDel)).join("")}</div>` : `<div class="empty">Aún no hay movimientos.</div>`;
}
function viewHistorial(calc) {
  return `<div class="card"><h2>🧾 Historial</h2><p class="note" style="margin-top:-4px">Si te equivocaste, toca «borrar» y anótalo de nuevo.</p>${historyList(calc, 0, true)}
    ${S.old ? "" : `<div class="gap"></div><button class="btn sec" data-act="hist-full" ${S.oldLoading ? "disabled" : ""}>${S.oldLoading ? "⏳ Cargando…" : "📜 Ver lo de semanas anteriores"}</button>`}</div>`;
}

// ---------- admin ----------
function viewAdmin() {
  const u = [...S.adminUsers].sort((a, b) => (tsToMs(b.createdAt) || 0) - (tsToMs(a.createdAt) || 0));
  const pend = u.filter((x) => x.status === "pendiente").length;
  const d = (v) => { const ms = tsToMs(v); return ms ? whenFmt(ms) : "—"; };
  return `<div class="card hero"><div class="label">Panel de administrador</div><div class="big">${u.length} usuario${u.length === 1 ? "" : "s"}</div><div class="sub">${pend} esperando aprobación</div></div>
  ${usoCard()}
  ${cobroCard()}
  <div class="card"><h2>👑 Quién entra a tu app</h2>
  ${u.length ? `<div class="list">${u.map((x) => {
    const me = x.id === S.user.uid;
    const st = x.status || "pendiente";
    let btns = "";
    if (!me) {
      if (st === "pendiente") btns = `<button class="btn green-b small" data-act="st" data-id="${esc(x.id)}" data-st="aprobado">Aprobar</button><button class="btn red-b small" data-act="st" data-id="${esc(x.id)}" data-st="bloqueado">Bloquear</button>`;
      else if (st === "aprobado") btns = `<button class="btn red-b small" data-act="st" data-id="${esc(x.id)}" data-st="bloqueado">Bloquear</button>`;
      else btns = `<button class="btn green-b small" data-act="st" data-id="${esc(x.id)}" data-st="aprobado">Volver a aprobar</button>`;
    } else if (st !== "aprobado") {
      btns = `<button class="btn green-b small" data-act="st" data-id="${esc(x.id)}" data-st="aprobado">Aprobarme</button>`;
    }
    return `<div class="row admin-user"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center">
      <div class="l"><div class="t">${esc(x.name || "(sin nombre)")} ${me ? '<span class="tag p">TÚ</span>' : ""}</div><div class="s" style="word-break:break-all">${esc(x.email || "")}</div></div>
      <span class="status-pill st-${esc(st)}">${esc(st)}</span></div>
      <div class="s">Registrado: ${d(x.createdAt)} · Último ingreso: ${d(x.lastLoginAt)}</div>
      ${planPill(x) ? `<div class="s">${planPill(x)}</div>` : ""}
      ${btns || planBtns(x) ? `<div class="btns">${btns}${planBtns(x)}</div>` : ""}</div>`;
  }).join("")}</div>` : `<div class="empty">Cargando usuarios…</div>`}
  <p class="note" style="margin-top:10px">Cada persona ve solo sus propias cuentas. Si bloqueas a alguien, no podrá abrir sus datos hasta que lo vuelvas a aprobar.</p></div>`;
}
function startAdmin() {
  if (S.adminUnsub) return;
  const { db, F } = S.fb;
  S.adminUnsub = F.onSnapshot(F.collection(db, "users"), (qs) => {
    S.adminUsers = qs.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (S.tab === "admin") scheduleRender();
  }, (e) => { console.error(e); toast("No se pudo leer la lista de usuarios: " + (e.code || "")); });
}
function stopAdmin() { if (S.adminUnsub) { try { S.adminUnsub(); } catch {} S.adminUnsub = null; } }

// ---------- formularios ----------
function numField(id, label, placeholder = "", value = "") {
  return `<label class="f" for="${id}">${label}</label><div class="numwrap"><input id="${id}" class="in" type="text" inputmode="decimal" autocomplete="off" placeholder="${esc(placeholder)}" value="${esc(value)}"><button type="button" class="comma" data-comma="${id}" aria-label="Poner coma">,</button></div>`;
}
function openSheet(title, inner) {
  $modal.innerHTML = `<div class="overlay" id="ov"><div class="sheet" role="dialog" aria-modal="true"><button class="x" data-close aria-label="Cerrar">✕</button><h2>${title}</h2>${inner}</div></div>`;
  const ov = document.getElementById("ov");
  ov.addEventListener("click", (e) => { if (e.target === ov || e.target.closest("[data-close]")) closeSheet(); });
  ov.querySelectorAll("[data-comma]").forEach((b) => {
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      const inp = document.getElementById(b.dataset.comma);
      const s = inp.selectionStart ?? inp.value.length, en = inp.selectionEnd ?? inp.value.length;
      inp.value = inp.value.slice(0, s) + "," + inp.value.slice(en);
      inp.focus();
      try { inp.setSelectionRange(s + 1, s + 1); } catch {}
      inp.dispatchEvent(new Event("input", { bubbles: true }));
    });
  });
  return ov;
}
function closeSheet() { $modal.innerHTML = ""; }
const val = (id) => document.getElementById(id)?.value ?? "";
const userCol = (col) => S.fb.F.collection(S.fb.db, "users", S.user.uid, col);
const custRef = (id) => S.fb.F.doc(S.fb.db, "users", S.user.uid, "customers", id);

// ----- 📦 calculadora por bulto/gavera + % de ganancia -----
const PCT_CHIPS = [10, 20, 25, 30, 50];
const pctGuardado = () => { try { const n = Number(localStorage.getItem("cv-pct-ganancia")); return n > 0 ? n : 20; } catch { return 20; } };
const guardarPct = (n) => { try { if (Number(n) > 0) localStorage.setItem("cv-pct-ganancia", String(Number(n))); } catch {} };
function bultoHtml(p) {
  const pct = pctGuardado();
  return `<div id="${p}-box">
    <div class="seg"><button type="button" class="p on" data-bmon="bs">Bolívares (Bs)</button><button type="button" class="p" data-bmon="usd">$ Dólares</button></div>
    <div class="two"><div>${numField(p + "-total", "¿Cuánto pagaste en total?", "Ej: 1.000")}</div><div>${numField(p + "-bultos", "¿Cuántos bultos/gaveras?", "Ej: 1", "1")}</div></div>
    ${numField(p + "-por", "¿Cuántas unidades trae cada uno?", "Ej: 24 frescos")}
    <label class="f">¿Cuánto % quieres ganarle? <span style="font-weight:400">(sobre lo que te costó)</span></label>
    <div class="chips2">${PCT_CHIPS.map((n) => `<button type="button" class="chip2 ${n === pct ? "on" : ""}" data-bpct="${n}">${n} %</button>`).join("")}</div>
    <div class="two"><div>${numField(p + "-pct", "Otro %", "Ej: 20", String(pct).replace(".", ","))}</div><div>${numField(p + "-precio", "…o precio de venta c/u", "Ej: 50")}</div></div>
    <p class="note">Ej: una gavera de 24 frescos en Bs 1.000 → cada fresco te sale en Bs 41,67. Con 20 % lo vendes en Bs 50 y ganas Bs 200 en la gavera.</p>
    <div class="preview" id="${p}-prev"></div>
  </div>`;
}
function wireBulto(p) {
  let moneda = "bs";
  const box = document.getElementById(p + "-box");
  const read = () => {
    const td = moneda === "bs";
    const pct = parseNum(val(p + "-pct")), precio = parseNum(val(p + "-precio"), { thousandsDot: td });
    return { moneda, total: parseNum(val(p + "-total"), { thousandsDot: td }), bultos: parseNum(val(p + "-bultos")),
      porBulto: parseNum(val(p + "-por")), pct: Number.isFinite(pct) && pct > -100 ? pct : null,
      precioVenta: precio > 0 ? precio : null, tasa: S.tasa };
  };
  const get = () => { const input = read(), r = bultoCalc(input); return r ? { ...r, input } : null; };
  const money = (n, m) => (m === "bs" ? bs(n) : usd(n));
  const prev = () => {
    const el = document.getElementById(p + "-prev"); if (!el) return;
    const r = get();
    if (!r) { el.innerHTML = "Escribe cuánto pagaste en total, cuántos bultos/gaveras son, cuántas unidades trae cada uno y el % (o el precio de venta)."; return; }
    const m = r.moneda;
    const both = (u, b) => [u != null ? `<b>${usd(u)}</b>` : "", b != null ? `<b>${bs(b)}</b>` : ""].filter(Boolean).join(" · ");
    const gU = r.precioUnidadUsd != null && r.costoUnidadUsd != null ? r.precioUnidadUsd - r.costoUnidadUsd : null;
    const gB = r.precioUnidadBs != null && r.costoUnidadBs != null ? r.precioUnidadBs - r.costoUnidadBs : null;
    const pctTxt = r.input.precioVenta ? ` (${fmt(r.pctEfectivo, 1)} % sobre el costo)`
      : Math.abs(r.pctEfectivo - r.input.pct) > 0.05 ? ` (con el redondeo te queda ${fmt(r.pctEfectivo, 1)} %)` : "";
    el.innerHTML = `Son <b>${qtyFmt(r.totalUnidades)} unidades</b>.<br>
      Costo por unidad: ${both(r.costoUnidadUsd, r.costoUnidadBs)}<br>
      💵 Véndela en: ${both(r.precioUnidadUsd, r.precioUnidadBs)} por unidad<br>
      Ganas <b class="${r.gananciaTotal >= 0 ? "green" : "red"}">${both(gU, gB)} por unidad · ${both(r.gananciaTotalUsd, r.gananciaTotalBs)} en total</b>${pctTxt}.<br>
      Venta total: ${both(r.totalVentaUsd, r.totalVentaBs)}${!(S.tasa > 0) ? `<br><span class="red">⚠️ Pon la tasa del día para verlo en ${m === "bs" ? "$ y poder guardarlo" : "bolívares"}.</span>` : ""}`;
  };
  box.querySelectorAll("[data-bmon]").forEach((b) => (b.onclick = () => { moneda = b.dataset.bmon; box.querySelectorAll("[data-bmon]").forEach((x) => x.classList.toggle("on", x === b)); prev(); }));
  box.querySelectorAll("[data-bpct]").forEach((b) => (b.onclick = () => {
    document.getElementById(p + "-pct").value = b.dataset.bpct; document.getElementById(p + "-precio").value = "";
    box.querySelectorAll("[data-bpct]").forEach((x) => x.classList.toggle("on", x === b)); prev();
  }));
  document.getElementById(p + "-pct").addEventListener("input", () => { if (val(p + "-pct").trim()) document.getElementById(p + "-precio").value = ""; });
  document.getElementById(p + "-precio").addEventListener("input", () => { if (val(p + "-precio").trim()) { document.getElementById(p + "-pct").value = ""; box.querySelectorAll("[data-bpct]").forEach((x) => x.classList.remove("on")); } });
  box.addEventListener("input", prev); prev();
  return { get, prev, moneda: () => moneda };
}

function productOptions(selId) {
  const ps = S.data.products.filter((p) => !p.oculto).sort((a, b) => a.name.localeCompare(b.name));
  return ps.map((p) => `<option value="${esc(p.id)}" ${p.id === selId ? "selected" : ""}>${esc(p.name)}</option>`).join("") + `<option value="__new">+ Producto nuevo…</option>`;
}
async function ensureProduct(selId, newName) {
  if (selId && selId !== "__new") return S.data.products.find((p) => p.id === selId);
  const name = newName.trim();
  if (!name) throw new Error("Escribe el nombre del producto.");
  const exist = S.data.products.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (exist) { if (exist.oculto) { exist.oculto = false; await S.fb.F.updateDoc(S.fb.F.doc(S.fb.db, "users", S.user.uid, "products", exist.id), { oculto: false }); } return exist; }
  const ref = await S.fb.F.addDoc(userCol("products"), { name, createdAt: S.fb.F.serverTimestamp() });
  return { id: ref.id, name };
}
function wireProductSelect() {
  const sel = document.getElementById("f-prod"), nw = document.getElementById("f-newwrap");
  const upd = () => nw.classList.toggle("hidden", sel.value !== "__new");
  sel.onchange = () => { upd(); document.getElementById("f-prod").dispatchEvent(new Event("input", { bubbles: true })); };
  upd();
}

function sheetTasa() {
  let sel = S.rateSource || "manual";
  const opts = Object.entries(RATE_SOURCES).map(([k, v]) => `<button class="chip-opt ${sel === k ? "on" : ""}" data-src="${k}">${esc(v.label)}</button>`).join("");
  openSheet("Tasa para pasar a Bs", `<p class="note">Elige qué tasa quieres usar. Las automáticas se actualizan solas cada día (al abrir la app y cada 30 min). Tus montos siguen en $; la tasa solo sirve para mostrarlos en Bs.</p>
    <div class="src-opts" id="f-src">${opts}</div>
    <div id="f-manualwrap">${numField("f-tasa", "Bs por cada $1", "Ej: 365,5", (S.manualTasa || (S.rateSource === "manual" ? S.tasa : 0)) ? fmt(S.manualTasa || S.tasa, 2) : "")}</div>
    <p class="note" id="f-srcnote"></p>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar</button>`);
  const wrap = document.getElementById("f-manualwrap"), note = document.getElementById("f-srcnote");
  const upd = () => {
    document.querySelectorAll("#f-src .chip-opt").forEach((b) => b.classList.toggle("on", b.dataset.src === sel));
    wrap.classList.toggle("hidden", sel !== "manual");
    note.textContent = sel === "manual" ? "Tú escribes la tasa y queda fija hasta que la cambies."
      : sel === "bcv_eur" ? "Usa la tasa oficial del Euro del BCV para pasar tus montos a Bs."
      : sel === "paralelo" ? "Usa el promedio del dólar paralelo / USDT del día."
      : "Usa la tasa oficial del dólar del BCV del día.";
  };
  document.querySelectorAll("#f-src .chip-opt").forEach((b) => (b.onclick = () => { sel = b.dataset.src; upd(); }));
  upd();
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"), ok = document.getElementById("f-ok");
    try {
      if (sel === "manual") {
        const t = parseNum(val("f-tasa"), { thousandsDot: true });
        if (!(t > 0)) return (err.textContent = "Escribe una tasa válida.");
        await S.fb.F.setDoc(settingsRef(), { tasa: t, manualTasa: t, rateSource: "manual", rateDate: null, updatedAt: S.fb.F.serverTimestamp() }, { merge: true });
        S.tasa = t; S.manualTasa = t; S.rateSource = "manual"; S.rateDate = null; S.rateErr = false;
        closeSheet(); toast("Tasa guardada"); render();
        return;
      }
      ok.disabled = true; ok.textContent = "Buscando tasa…";
      let r = null;
      try { r = await fetchRate(sel); } catch {}
      if (!r && !(S.tasa > 0)) { ok.disabled = false; ok.textContent = "Guardar"; return (err.textContent = "No se pudo traer la tasa (sin conexión). Intenta de nuevo o usa Manual."); }
      const upd2 = { rateSource: sel, updatedAt: S.fb.F.serverTimestamp() };
      if (S.rateSource === "manual" && S.tasa > 0) upd2.manualTasa = S.tasa;
      if (r) Object.assign(upd2, { tasa: r.tasa, rateDate: r.fecha, rateFetchedAt: Date.now() });
      await S.fb.F.setDoc(settingsRef(), upd2, { merge: true });
      if (upd2.manualTasa) S.manualTasa = upd2.manualTasa;
      S.rateSource = sel;
      if (r) { S.tasa = r.tasa; S.rateDate = r.fecha; S.rateErr = false; } else S.rateErr = true;
      closeSheet(); toast(r ? `${RATE_SOURCES[sel].label}: ${bs(r.tasa)}` : "Sin conexión, usando la última tasa"); render();
    } catch (e) { ok.disabled = false; ok.textContent = "Guardar"; err.textContent = "No se pudo guardar: " + (e.code || e.message); }
  };
}

function sheetCompra() {
  const hasP = S.data.products.length > 0;
  openSheet("🛒 Anotar compra", `
    <label class="f" for="f-prod">Producto</label><select id="f-prod" class="in">${hasP ? productOptions() : `<option value="__new">+ Producto nuevo…</option>`}</select>
    <div id="f-newwrap"><label class="f" for="f-new">Nombre del producto</label><input id="f-new" class="in" placeholder="Ej: Frescos"></div>
    <label class="f">¿Cómo compraste?</label>
    <div class="seg"><button type="button" class="p on" data-modo="unidad">Por unidad</button><button type="button" class="p" data-modo="bulto">📦 Por bulto/gavera</button></div>
    <div id="f-unidad">
      <div class="two"><div>${numField("f-qty", "Cantidad", "Ej: 20")}</div><div>${numField("f-cost", "Costo c/u ($)", "Ej: 1,10")}</div></div>
      <div class="two"><div>${numField("f-pct", "¿Cuánto % quieres ganarle? (opcional)", "Ej: 20")}</div><div>${numField("f-price", "Precio de venta c/u ($) (opcional)", "Ej: 1,32")}</div></div>
    </div>
    <div id="f-bulto" class="hidden">${bultoHtml("bu")}</div>
    <div class="preview" id="f-prev">Escribe cantidad y costo para ver el total.</div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar compra</button>`);
  wireProductSelect();
  const bu = wireBulto("bu");
  let modo = "unidad";
  const numIn = (n) => String(Math.round(n * 100) / 100).replace(".", ",");
  const prev = () => {
    const el = document.getElementById("f-prev");
    if (modo === "bulto") {
      const r = bu.get();
      el.innerHTML = r ? `Guardas <b>${qtyFmt(r.totalUnidades)} unidades</b> a <b>${usd(r.costoUnidadUsd ?? 0)}</b> c/u${r.precioUnidadUsd != null ? ` · precio de venta <b>${usd(r.precioUnidadUsd)}</b> c/u` : ""}.` : "Completa la calculadora de arriba 👆";
      return;
    }
    const q = parseNum(val("f-qty")), c = parseNum(val("f-cost")), pr = parseNum(val("f-price"));
    el.innerHTML = q > 0 && c >= 0 ? `Gastas: <b>${qtyFmt(q)} × ${usd(c)} = ${usd(q * c)}</b><br>En bolívares: <b>${bsOnly(q * c)}</b>${pr > 0 ? `<br>Si vendes todo a ${usd(pr)}: <b>${usd(q * pr)}</b> · ganancia <b class="${pr >= c ? "green" : "red"}">${usd(q * (pr - c))}</b>` : ""}` : "Escribe cantidad y costo para ver el total.";
  };
  document.querySelectorAll("[data-modo]").forEach((b) => (b.onclick = () => {
    modo = b.dataset.modo;
    document.querySelectorAll("[data-modo]").forEach((x) => x.classList.toggle("on", x === b));
    document.getElementById("f-unidad").classList.toggle("hidden", modo !== "unidad");
    document.getElementById("f-bulto").classList.toggle("hidden", modo !== "bulto");
    prev();
  }));
  // % de ganancia (por unidad) llena el precio de venta; después se puede editar a mano
  const pctFill = () => { const c = parseNum(val("f-cost")), pct = parseNum(val("f-pct")); if (c > 0 && Number.isFinite(pct) && pct > -100 && val("f-pct").trim()) document.getElementById("f-price").value = numIn(c * (1 + pct / 100)); };
  document.getElementById("f-pct").addEventListener("input", pctFill);
  document.getElementById("f-cost").addEventListener("input", pctFill);
  document.getElementById("ov").addEventListener("input", prev);
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"); err.textContent = "";
    let q, c, precioVenta = null, bulto = null;
    if (modo === "bulto") {
      const r = bu.get();
      if (!r) return (err.textContent = "Completa la calculadora: total, bultos, unidades por bulto y el % (o el precio).");
      if (r.moneda === "bs" && !(S.tasa > 0)) return (err.textContent = "Pon la tasa del día primero: la compra se guarda en $.");
      q = r.totalUnidades; c = Math.round(r.costoUnidadUsd * 1e6) / 1e6; precioVenta = Math.round(r.precioUnidadUsd * 1e6) / 1e6;
      bulto = { moneda: r.moneda, total: r.total, bultos: r.bultos, porBulto: r.porBulto, pct: r.input.pct };
      guardarPct(r.input.pct);
    } else {
      q = parseNum(val("f-qty")); c = parseNum(val("f-cost"));
      if (!(q > 0)) return (err.textContent = "Escribe la cantidad.");
      if (!(c >= 0) || Number.isNaN(c)) return (err.textContent = "Escribe el costo de cada uno.");
      const pr = parseNum(val("f-price")); if (pr > 0) precioVenta = pr;
      guardarPct(parseNum(val("f-pct")));
    }
    const btn = document.getElementById("f-ok"); btn.disabled = true;
    try {
      const p = await ensureProduct(val("f-prod"), val("f-new"));
      const docData = { productId: p.id, productName: p.name, qty: q, unitCost: c, tasa: S.tasa || null, at: Date.now(), createdAt: S.fb.F.serverTimestamp() };
      if (precioVenta > 0) docData.precioVenta = precioVenta;
      if (bulto) docData.bulto = bulto;
      await S.fb.F.addDoc(userCol("purchases"), docData);
      if (precioVenta > 0) await S.fb.F.setDoc(S.fb.F.doc(S.fb.db, "users", S.user.uid, "products", p.id), { precioVenta }, { merge: true });
      closeSheet(); toast(`Compra guardada: ${usd(q * c)}${precioVenta > 0 ? ` · vender a ${usd(precioVenta)} c/u` : ""}`);
    } catch (e) { btn.disabled = false; err.textContent = e.message || String(e); }
  };
}

function customerOptions(selId) {
  const cs = [...S.data.customers].sort((a, b) => a.name.localeCompare(b.name));
  return cs.map((c) => `<option value="${esc(c.id)}" ${c.id === selId ? "selected" : ""}>${esc(c.name)}</option>`).join("") + `<option value="__new">+ Persona nueva…</option>`;
}
async function ensureCustomer(selId, newName, phone = "") {
  if (selId && selId !== "__new") return S.data.customers.find((c) => c.id === selId);
  const name = newName.trim();
  if (!name) throw new Error("Escribe el nombre de la persona.");
  const exist = S.data.customers.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (exist) return exist;
  const ref = await S.fb.F.addDoc(userCol("customers"), { name, phone: String(phone || "").trim(), createdAt: S.fb.F.serverTimestamp() });
  return { id: ref.id, name };
}

function sheetVenta(type = "contado", custId) {
  if (!S.data.products.some((p) => !p.oculto)) { toast("Primero anota una compra para tener productos"); return sheetCompra(); }
  const calc = computeNow();
  openSheet(type === "fiado" ? "📒 Fiar" : "💵 Vender", `
    <div class="seg"><button data-ty="contado" class="g ${type === "contado" ? "on" : ""}">Contado</button><button data-ty="fiado" class="r ${type === "fiado" ? "on" : ""}">Fiado</button></div>
    <label class="f" for="f-prod">Producto</label><select id="f-prod" class="in">${productOptions(S.data.products.find((p) => !p.oculto)?.id)}</select>
    <div id="f-newwrap" class="hidden"><label class="f" for="f-new">Nombre del producto</label><input id="f-new" class="in"></div>
    <div id="f-stock" class="note" style="margin-top:4px"></div>
    <div class="two"><div>${numField("f-qty", "Cantidad", "Ej: 20")}</div><div>${numField("f-price", "Precio c/u ($)", "Ej: 2,50")}</div></div>
    <div id="f-custwrap" class="${type === "fiado" ? "" : "hidden"}">
      <label class="f" for="f-cust">¿A quién le fías?</label><select id="f-cust" class="in">${customerOptions(custId)}</select>
      <div id="f-cnewwrap"><label class="f" for="f-cnew">Nombre</label><input id="f-cnew" class="in" placeholder="Ej: Sra. Carmen">
        <label class="f" for="f-ctel">WhatsApp (opcional)</label><input id="f-ctel" class="in" type="tel" inputmode="tel" placeholder="0414-0000000"></div>
      ${promesaPicker("f-prom", "📅 ¿Cuándo te paga? (opcional)")}
    </div>
    <div class="preview" id="f-prev"></div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar</button>`);
  let ty = type;
  wireProductSelect();
  const cs = document.getElementById("f-cust"), cw = document.getElementById("f-cnewwrap");
  const updC = () => cw.classList.toggle("hidden", cs.value !== "__new");
  cs.onchange = updC; updC();
  wirePromesa("f-prom");
  document.querySelectorAll("[data-ty]").forEach((b) => b.onclick = () => {
    ty = b.dataset.ty;
    document.querySelectorAll("[data-ty]").forEach((x) => x.classList.toggle("on", x === b));
    document.getElementById("f-custwrap").classList.toggle("hidden", ty !== "fiado");
    document.querySelector(".sheet h2").textContent = ty === "fiado" ? "📒 Fiar" : "💵 Vender";
    prev();
  });
  const prev = () => {
    const pid = val("f-prod"); const p = calc.prod[pid];
    const avg = p && p.qty > 0 ? p.cost / p.qty : 0;
    document.getElementById("f-stock").textContent = p ? `Quedan ${qtyFmt(p.qty)} · costo promedio ${usd(avg)} c/u` : "";
    const q = parseNum(val("f-qty")), pr = parseNum(val("f-price"));
    if (!(q > 0 && pr >= 0)) { document.getElementById("f-prev").innerHTML = "Escribe cantidad y precio para ver la cuenta."; return; }
    const tot = q * pr, cost = q * avg, g = tot - cost;
    document.getElementById("f-prev").innerHTML = `${ty === "fiado" ? "Fías" : "Vendes"}: <b>${qtyFmt(q)} × ${usd(pr)} = ${usd(tot)}</b> · ${bsOnly(tot)}<br>Te costaron: <b>${usd(cost)}</b> · ${bsOnly(cost)}<br>Ganancia: <b class="${g >= 0 ? "green" : "red"}">${g >= 0 ? "+" : "−"}${usd(Math.abs(g))}</b> · ${bsOnly(g)}${p && q > p.qty + 1e-9 ? `<br><span class="red">Ojo: solo te quedan ${qtyFmt(p.qty)}.</span>` : ""}`;
  };
  const fillPrice = () => { const p = S.data.products.find((x) => x.id === val("f-prod")); if (p && p.precioVenta > 0) document.getElementById("f-price").value = String(p.precioVenta).replace(".", ","); };
  document.getElementById("f-prod").addEventListener("change", () => { fillPrice(); prev(); });
  fillPrice();
  document.getElementById("ov").addEventListener("input", prev);
  prev();
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"); err.textContent = "";
    const q = parseNum(val("f-qty")), pr = parseNum(val("f-price"));
    if (!(q > 0)) return (err.textContent = "Escribe la cantidad.");
    if (!(pr >= 0) || Number.isNaN(pr)) return (err.textContent = "Escribe el precio de cada uno.");
    const btn = document.getElementById("f-ok"); btn.disabled = true;
    try {
      const p = await ensureProduct(val("f-prod"), val("f-new"));
      const docData = { productId: p.id, productName: p.name, qty: q, unitPrice: pr, type: ty, tasa: S.tasa || null, at: Date.now(), createdAt: S.fb.F.serverTimestamp() };
      if (ty === "fiado") { const c = await ensureCustomer(val("f-cust"), val("f-cnew"), val("f-ctel")); docData.customerId = c.id; docData.customerName = c.name; }
      await S.fb.F.addDoc(userCol("sales"), docData);
      const pm = ty === "fiado" ? promesaVal("f-prom") : null;
      if (pm && docData.customerId) await S.fb.F.setDoc(custRef(docData.customerId), { promesa: pm }, { merge: true });
      closeSheet(); toast(ty === "fiado" ? `Fiado anotado: ${usd(q * pr)}` : `Venta guardada: ${usd(q * pr)}`);
    } catch (e) { btn.disabled = false; err.textContent = e.message || String(e); }
  };
}

function sheetAbono(custId) {
  const calc = computeNow();
  const deb = Object.values(calc.debts).filter((d) => d.balance > 0.004).sort((a, b) => a.name.localeCompare(b.name));
  if (!deb.length) { toast("Nadie te debe ahora mismo"); return; }
  const sel = custId && deb.find((d) => d.id === custId) ? custId : deb[0].id;
  openSheet("💰 Anotar abono", `
    <label class="f" for="f-cust">¿Quién pagó?</label><select id="f-cust" class="in">${deb.map((d) => `<option value="${esc(d.id)}" ${d.id === sel ? "selected" : ""}>${esc(d.name)} — debe ${usd(d.balance)}</option>`).join("")}</select>
    ${numField("f-amt", "Monto que pagó ($)", "Ej: 20")}
    ${numField("f-amtbs", "…o monto que pagó en Bs", S.tasa > 0 ? `Ej: ${fmt(20 * S.tasa, 0)} (tasa ${bs(S.tasa)})` : "Pon la tasa para usar Bs")}
    <div style="margin-top:8px"><button class="btn sec small" id="f-all">Pagó todo</button></div>
    <div class="preview" id="f-prev"></div>
    <div id="f-promwrap" class="hidden">${promesaPicker("a-prom", "📅 ¿Y el resto cuándo? (opcional)", calc.debts[sel]?.promesa || null)}</div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar abono</button>`);
  wirePromesa("a-prom");
  const setProm = () => { const v = calc.debts[val("f-cust")]?.promesa; document.getElementById("a-prom-date").value = v ? dayKey(v) : ""; document.getElementById("a-prom-date").dispatchEvent(new Event("change")); };
  const prev = () => {
    const d = calc.debts[val("f-cust")]; const ab = abonoCalc({ usdAmt: parseNum(val("f-amt")), bsAmt: parseNum(val("f-amtbs"), { thousandsDot: true }), tasa: S.tasa }); const a = ab ? ab.usd : NaN;
    const rest = d ? d.balance - (a > 0 ? a : 0) : 0;
    document.getElementById("f-promwrap").classList.toggle("hidden", !(a > 0 && rest > 0.004));
    document.getElementById("f-prev").innerHTML = d ? `Debe: <b>${usd(d.balance)}</b> · ${bsOnly(d.balance)}${a > 0 ? `<br>Abono: <b>${usd(a)}</b>${ab.bs ? ` (${bs(ab.bs)} a tasa ${bs(S.tasa)})` : ""}<br>Después del abono queda: <b class="${rest > 0.004 ? "red" : "green"}">${rest > 0.004 ? usd(rest) : "¡Al día! ✅"}</b>${rest > 0.004 ? " · " + bsOnly(rest) : ""}` : (parseNum(val("f-amtbs"), { thousandsDot: true }) > 0 && !(S.tasa > 0) ? `<br><span class="red">Pon la tasa para abonar en Bs.</span>` : "")}` : "";
  };
  document.getElementById("ov").addEventListener("input", prev);
  document.getElementById("f-cust").onchange = () => { setProm(); prev(); };
  document.getElementById("f-all").onclick = () => { const d = calc.debts[val("f-cust")]; document.getElementById("f-amt").value = fmt(d.balance); document.getElementById("f-amtbs").value = ""; prev(); };
  prev();
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"); err.textContent = "";
    const d = calc.debts[val("f-cust")]; const ab = abonoCalc({ usdAmt: parseNum(val("f-amt")), bsAmt: parseNum(val("f-amtbs"), { thousandsDot: true }), tasa: S.tasa }); const a = ab ? ab.usd : NaN;
    if (parseNum(val("f-amtbs"), { thousandsDot: true }) > 0 && !(parseNum(val("f-amt")) > 0) && !(S.tasa > 0)) return (err.textContent = "Pon la tasa para abonar en Bs.");
    if (!(a > 0)) return (err.textContent = "Escribe cuánto pagó, en $ o en Bs.");
    if (a > d.balance + 0.004) return (err.textContent = `Debe solo ${usd(d.balance)}.`);
    const btn = document.getElementById("f-ok"); btn.disabled = true;
    try {
      await S.fb.F.addDoc(userCol("payments"), { customerId: d.id, customerName: d.name, amount: r2(a), ...(ab.bs ? { amountBs: ab.bs } : {}), full: Math.abs(a - d.balance) < 0.005, tasa: S.tasa || null, at: Date.now(), createdAt: S.fb.F.serverTimestamp() });
      // fecha prometida: pagó todo → se quita; abono parcial → la nueva fecha (o se quita si la dejó vacía)
      const full = d.balance - a <= 0.004, pm = full ? null : promesaVal("a-prom");
      if (S.data.customers.some((c) => c.id === d.id) && (pm || d.promesa)) await S.fb.F.setDoc(custRef(d.id), pm ? { promesa: pm } : { promesa: S.fb.F.deleteField(), promesaNota: S.fb.F.deleteField() }, { merge: true });
      closeSheet(); toast(Math.abs(a - d.balance) < 0.005 ? `${d.name} quedó al día ✅` : `Abono guardado: ${usd(a)}${ab.bs ? ` (${bs(ab.bs)})` : ""}`);
    } catch (e) { btn.disabled = false; err.textContent = e.message || String(e); }
  };
}

function gananciaCard(t, perLabel) {
  const q = t.queda;
  return `<div class="card"><h3>💸 Ganancia que te queda · ${perLabel}</h3>
    <div class="list">
      <div class="row"><div class="l"><div class="t">Ganancia</div></div><div class="r"><div class="a ${t.ganancia >= 0 ? "green" : "red"}">${t.ganancia >= 0 ? "+" : "−"}${usd(Math.abs(t.ganancia))}</div></div></div>
      ${t.consumos > 0.004 ? `<div class="row"><div class="l"><div class="t">🍽️ Consumo / merma (costo)</div></div><div class="r"><div class="a red">−${usd(t.consumos)}</div></div></div>` : ""}
      <div class="row"><div class="l"><div class="t">Gastado de la ganancia</div></div><div class="r"><div class="a red">−${usd(t.gastos)}</div></div></div>
      <div class="row"><div class="l"><div class="t"><b>Te queda de ganancia</b></div></div><div class="r"><div class="a ${q >= 0 ? "green" : "red"}"><b>${q >= 0 ? "" : "−"}${usd(Math.abs(q))}</b></div><div class="s">${bsOnly(q)}</div></div></div>
    </div>
    ${q < -0.004 ? `<p class="note red">Ojo: gastaste más de lo que ganaste. Estás tocando la plata de la mercancía.</p>` : ""}
    ${t.porCobrar > 0.004 ? `<p class="note">Todavía te deben ${usd(t.porCobrar)} de fiado. Parte de tu ganancia está ahí, así que no la gastes antes de cobrarla.</p>` : ""}
    <button class="btn sec" data-act="gasto">💸 Gasté de la ganancia</button><div class="gap"></div><button class="btn sec" data-act="consumo">🍽️ Consumo / merma</button></div>`;
}

function sheetGasto() {
  const t = totals(D(), computeNow(), "todo");
  openSheet("💸 Gasté de la ganancia", `<p class="note">Anota la plata que sacaste de la ganancia para ti o la casa. Se resta de lo que te queda.</p>
    ${numField("f-gusd", "Monto en $", "Ej: 5")}
    ${numField("f-gbs", "…o monto en Bs", "Ej: 2.000")}
    <label class="f" for="f-gnote">¿En qué? (opcional)</label><input id="f-gnote" class="in" placeholder="Ej: comida, pasaje">
    <div class="preview" id="f-prev"></div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar gasto</button>`);
  const amt = () => { const u = parseNum(val("f-gusd")); if (u > 0) return u; const b = parseNum(val("f-gbs"), { thousandsDot: true }); return b > 0 && S.tasa > 0 ? b / S.tasa : NaN; };
  const prev = () => {
    const a = amt(); const rest = t.queda - (a > 0 ? a : 0);
    document.getElementById("f-prev").innerHTML = `Te queda de ganancia (todo): <b>${usd(t.queda)}</b>${a > 0 ? `<br>Gastas: <b>${usd(a)}</b> · ${bsOnly(a)}<br>Te quedará: <b class="${rest >= 0 ? "green" : "red"}">${rest >= 0 ? "" : "−"}${usd(Math.abs(rest))}</b>` : ""}${!(parseNum(val("f-gusd")) > 0) && parseNum(val("f-gbs"), { thousandsDot: true }) > 0 && !(S.tasa > 0) ? `<br><span class="red">Pon la tasa para usar Bs.</span>` : ""}`;
  };
  document.getElementById("ov").addEventListener("input", prev); prev();
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"); err.textContent = "";
    const a = amt(); if (!(a > 0)) return (err.textContent = "Escribe cuánto gastaste.");
    const btn = document.getElementById("f-ok"); btn.disabled = true;
    try {
      await S.fb.F.addDoc(userCol("expenses"), { amount: r2(a), note: val("f-gnote").trim().slice(0, 80), tasa: S.tasa || null, at: Date.now(), createdAt: S.fb.F.serverTimestamp() });
      closeSheet(); toast(`Gasto guardado: ${usd(a)}`);
    } catch (e) { btn.disabled = false; err.textContent = e.message || String(e); }
  };
}



// 🗑️ Borrar producto anotado mal. Si tiene movimientos NO se borra de raíz:
// se oculta (oculto:true) para no dañar ganancia, historial ni el cuadre de capital.
function productoTieneMovimientos(id, calcP) {
  const d = D();
  if ((calcP?.bought || 0) > 0 || (calcP?.sold || 0) > 0 || (calcP?.consumed || 0) > 0) return true;
  return [...(d.purchases || []), ...(d.sales || []), ...(d.consumos || [])].some((x) => x.productId === id);
}
function sheetProducto(id) {
  const calc = computeNow();
  const p = calc.prod[id] || S.data.products.find((x) => x.id === id);
  if (!p) return;
  const conMov = productoTieneMovimientos(id, p);
  openSheet("🥐 Producto", `
    <label class="f" for="pr-name">Nombre</label><input id="pr-name" class="in" value="${esc(p.name)}" maxlength="60">
    ${numField("pr-precio", "Precio de venta en $ (opcional)", "Ej: 2,50", p.precioVenta > 0 ? String(p.precioVenta).replace(".", ",") : "")}
    <p class="note">Compraste ${qtyFmt(p.bought || 0)} · vendiste ${qtyFmt(p.sold || 0)}${p.consumed > 0 ? ` · 🍽️ consumo/merma ${qtyFmt(p.consumed)}` : ""} · quedan ${qtyFmt(p.qty || 0)}</p>
    <div class="err" id="pr-err"></div>
    <button class="btn" id="pr-save">Guardar</button>
    <button class="btn red-b" id="pr-del">🗑️ Borrar producto</button>
    <button class="btn sec" data-close>Cancelar</button>`);
  document.getElementById("pr-save").onclick = async () => {
    const err = document.getElementById("pr-err");
    const name = val("pr-name").trim();
    if (!name) { err.textContent = "Escribe el nombre."; return; }
    const precioVenta = parseNum(val("pr-precio")) || 0;
    try {
      await S.fb.F.setDoc(S.fb.F.doc(S.fb.db, "users", S.user.uid, "products", id), { name, precioVenta }, { merge: true });
      closeSheet(); toast("Producto guardado ✅");
    } catch (e) { err.textContent = "No se pudo guardar: " + (e.code || e.message); }
  };
  document.getElementById("pr-del").onclick = async () => {
    const ref = S.fb.F.doc(S.fb.db, "users", S.user.uid, "products", id);
    try {
      if (conMov) {
        if (!confirm(`«${p.name}» tiene movimientos, así que no se borra de raíz: se oculta para no dañar tus cuentas. Dejará de salir en inventario, al vender y al comprar, pero su historial y ganancia quedan. Lo puedes restaurar en Inventario. ¿Ocultarlo?`)) return;
        await S.fb.F.setDoc(ref, { oculto: true }, { merge: true });
        closeSheet(); toast("🙈 Producto oculto. Tus cuentas no cambian");
      } else {
        if (!confirm(`¿Borrar «${p.name}»? No tiene movimientos, se borra completo.`)) return;
        await S.fb.F.deleteDoc(ref);
        closeSheet(); toast("🗑️ Producto borrado");
      }
    } catch (e) { document.getElementById("pr-err").textContent = "No se pudo: " + (e.code || e.message); }
  };
}
async function restaurarProducto(id) {
  try { await S.fb.F.setDoc(S.fb.F.doc(S.fb.db, "users", S.user.uid, "products", id), { oculto: false }, { merge: true }); toast("Producto restaurado ✅"); }
  catch (e) { toast("No se pudo restaurar: " + (e.code || e.message)); }
}

// 🍽️ Consumo / merma: sale del inventario sin venderse (se lo comieron, se dañó, se regaló).
// Se pierde solo el costo promedio; no suma venta, ni cobrado, ni deuda.
const MOTIVOS = [["consumo", "🍽️ Consumo"], ["merma", "📉 Merma"], ["regalo", "🎁 Regalo"], ["danado", "💥 Dañado"]];
function sheetConsumo() {
  const calc = computeNow();
  const items = Object.values(calc.prod).filter((p) => !p.oculto && p.qty > 1e-9).sort((a, b) => a.name.localeCompare(b.name));
  if (!items.length) { toast("No tienes mercancía en inventario"); return; }
  openSheet("🍽️ Consumo / merma", `<p class="note">Para lo que salió del inventario sin venderse: se lo comieron, se dañó, se venció o lo regalaste. Se descuenta solo el <b>costo</b>, no el precio de venta, y no suma venta ni deuda.</p>
    <label class="f" for="f-prod">Producto</label><select id="f-prod" class="in">${items.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} — quedan ${qtyFmt(p.qty)}</option>`).join("")}</select>
    <div id="f-stock" class="note" style="margin-top:4px"></div>
    ${numField("f-qty", "Cantidad", "Ej: 1", "1")}
    <label class="f">Motivo</label>
    <div class="chips2" id="f-motivos">${MOTIVOS.map(([k, l], i) => `<button type="button" class="chip2 ${i === 0 ? "on" : ""}" data-motivo="${k}">${l}</button>`).join("")}</div>
    <label class="f" for="f-nota">Nota (opcional)</label><input id="f-nota" class="in" maxlength="80" placeholder="Ej: se la comió mi novia">
    <div class="preview" id="f-prev"></div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar consumo</button>`);
  let motivo = "consumo";
  document.querySelectorAll("#f-motivos [data-motivo]").forEach((b) => (b.onclick = () => {
    motivo = b.dataset.motivo;
    document.querySelectorAll("#f-motivos [data-motivo]").forEach((x) => x.classList.toggle("on", x === b));
  }));
  const prev = () => {
    const p = calc.prod[val("f-prod")]; if (!p) return;
    const avg = p.qty > 0 ? p.cost / p.qty : 0;
    document.getElementById("f-stock").textContent = `Quedan ${qtyFmt(p.qty)} · costo promedio ${usd(avg)} c/u`;
    const q = parseNum(val("f-qty"));
    document.getElementById("f-prev").innerHTML = q > 0
      ? `Salen <b>${qtyFmt(q)} ${esc(p.name)}</b> del inventario.<br>Se descuenta el costo: <b class="red">−${usd(q * avg)}</b> · ${bsOnly(q * avg)}<br>Te quedarán: <b>${qtyFmt(Math.max(0, p.qty - q))}</b>${q > p.qty + 1e-9 ? `<br><span class="red">Ojo: solo te quedan ${qtyFmt(p.qty)}.</span>` : ""}`
      : "Escribe la cantidad para ver la cuenta.";
  };
  document.getElementById("ov").addEventListener("input", prev);
  document.getElementById("f-prod").addEventListener("change", prev);
  prev();
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"); err.textContent = "";
    const p = calc.prod[val("f-prod")]; const q = parseNum(val("f-qty"));
    if (!p) return (err.textContent = "Escoge el producto.");
    if (!(q > 0)) return (err.textContent = "Escribe la cantidad.");
    if (q > p.qty + 1e-9) return (err.textContent = `Solo te quedan ${qtyFmt(p.qty)} de ${p.name}.`);
    const avg = p.qty > 0 ? p.cost / p.qty : 0;
    const btn = document.getElementById("f-ok"); btn.disabled = true;
    try {
      await S.fb.F.addDoc(userCol("consumos"), { productId: p.id, productName: p.name, qty: q, motivo, nota: val("f-nota").trim().slice(0, 80), unitCost: Math.round(avg * 1e6) / 1e6, tasa: S.tasa || null, at: Date.now(), createdAt: S.fb.F.serverTimestamp() });
      closeSheet(); toast(`🍽️ Consumo guardado: −${usd(q * avg)} de costo`);
    } catch (e) { btn.disabled = false; err.textContent = e.message || String(e); }
  };
}

// 💰 Capital y liquidación: separar el capital de trabajo de la ganancia.
// Ej: te prestaron $22 de capital. La ganancia cobrada (menos gastos y retiros ya
// hechos) es lo que se puede pasar a otra cuenta sin tocar el capital, que sigue
// trabajando entre efectivo, inventario y fiados por cobrar.
const capitalNetoDe = (movs) => (movs || []).reduce((a, m) => a + (m.tipo === "aporte" ? Number(m.amount) || 0 : m.tipo === "retiro_capital" ? -(Number(m.amount) || 0) : 0), 0);
const capitalSplitDe = (movs) => { let prestado = 0, propio = 0; for (const m of movs || []) { const a = Number(m.amount) || 0;
  if (m.tipo === "aporte") { if (m.dueno === "propio") propio += a; else prestado += a; }
  else if (m.tipo === "retiro_capital") { if (m.dueno === "propio") propio -= a; else prestado -= a; }
  else if (m.tipo === "pago_capital") { prestado -= a; propio += a; } } return { prestado, propio }; };
function capitalCard() {
  const movs = S.data.capital || [];
  if (!movs.length) return `<div class="card"><h3>💰 Capital y liquidación</h3>
    <p class="note">Si empezaste con un capital (ej: te prestaron $22 para comprar mercancía), anótalo aquí. La app separa ese capital de tu ganancia y te dice cuánto puedes retirar sin descapitalizarte.</p>
    <button class="btn" data-act="capital" data-tipo="aporte">💰 Anotar capital inicial</button><div class="gap"></div>
    <button class="btn sec" data-act="capital-ver">Ver liquidación</button></div>`;
  const neto = capitalNetoDe(movs);
  const split = capitalSplitDe(movs);
  const disp = S.old ? liquidacion(D(), computeNow()).disponibleEfectivo : null;
  return `<div class="card"><h3>💰 Capital y liquidación</h3>
    <div class="list">
      <div class="row"><div class="l"><div class="t">Capital de trabajo</div></div><div class="r"><div class="a">${usd(neto)}</div><div class="s">${bsOnly(neto)}</div></div></div>
      <div class="row"><div class="l"><div class="t">Capital prestado</div></div><div class="r"><div class="a">${usd(split.prestado)}</div><div class="s">${bsOnly(split.prestado)}</div></div></div>
      <div class="row"><div class="l"><div class="t">Capital propio</div></div><div class="r"><div class="a green">${usd(split.propio)}</div><div class="s">${bsOnly(split.propio)}</div></div></div>
      ${disp != null ? `<div class="row"><div class="l"><div class="t">Disponible para retirar de ganancia</div></div><div class="r"><div class="a green">${usd(disp)}</div><div class="s">${bsOnly(disp)}</div></div></div>` : ""}
    </div>
    <button class="btn" data-act="capital-ver">💰 Ver liquidación</button></div>`;
}
function sheetCapital() {
  openSheet("💰 Capital y liquidación", `<div id="cap-body"><div class="empty">⏳ Cargando todo el historial…</div></div>`);
  const draw = (warn) => {
    const body = document.getElementById("cap-body"); if (!body) return;
    const L = liquidacion(D(), computeNow());
    const row = (t, v, cls = "", bold = false) => `<div class="row"><div class="l"><div class="t">${bold ? `<b>${t}</b>` : t}</div></div><div class="r"><div class="a ${cls}">${bold ? `<b>${v}</b>` : v}</div></div></div>`;
    const signed = (n) => `${n >= 0 ? "" : "−"}${usd(Math.abs(n))}`;
    body.innerHTML = `
    ${warn ? `<p class="note red">⚠️ Sin internet: puede faltar historial viejo, los números pueden estar incompletos.</p>` : ""}
    ${!(S.data.capital || []).length ? `<p class="note">Todavía no anotaste capital. Si empezaste con plata prestada o tuya para comprar mercancía, anótala como aporte para que el cuadre sea exacto.</p>` : ""}
    <div class="list">
      ${row("Capital aportado", usd(L.aportado))}
      ${L.retiradoCapital > 0.004 ? row("Retiros de capital", "−" + usd(L.retiradoCapital), "red") : ""}
      ${row("Capital prestado", signed(L.capitalPrestado), L.capitalPrestado > 0.004 ? "red" : "")}
      ${row("Capital propio", signed(L.capitalPropio), "green")}
      ${row("Capital total de trabajo", signed(L.capitalNeto), "", true)}
      ${row("Mercancía en inventario (a costo)", usd(L.inventario))}
      ${row("Por cobrar (fiado)", usd(L.porCobrar), L.porCobrar > 0.004 ? "red" : "")}
      ${row("Efectivo que debería haber", signed(L.efectivo), L.efectivo < -0.004 ? "red" : "")}
      ${row("Total que deberías tener", signed(L.total), "", true)}
    </div>
    <div class="list" style="margin-top:8px">
      ${row("Ganancia vendida (incluye fiado)", signed(L.gananciaVendida), L.gananciaVendida >= 0 ? "green" : "red")}
      ${row("Ganancia ya cobrada", signed(L.gananciaCobrada), L.gananciaCobrada >= 0 ? "green" : "red")}
      ${L.consumos > 0.004 ? row("🍽️ Consumo / merma (ya restado arriba)", "−" + usd(L.consumos), "red") : ""}
      ${row("Gastos de la ganancia", "−" + usd(L.gastos), "red")}
      ${L.retirosGanancia > 0.004 ? row("Retiros de ganancia ya hechos", "−" + usd(L.retirosGanancia), "red") : ""}
      ${L.pagosCapital > 0.004 ? row("Pagos de capital con ganancia", "−" + usd(L.pagosCapital), "red") : ""}
    </div>
    <div class="preview" style="margin-top:10px">💸 <b>Disponible para pasarle: ${usd(L.disponibleEfectivo)}</b>${S.tasa > 0 ? ` · ${bs(L.disponibleEfectivo * S.tasa)}` : ""}<br>
    Es la ganancia ya cobrada, menos gastos, retiros y pagos de capital anteriores. El capital (${usd(L.capitalNeto)}: ${usd(L.capitalPrestado)} prestado y ${usd(L.capitalPropio)} propio) queda trabajando entre efectivo, inventario y fiados.
    ${L.faltaEfectivo > 0.004 ? `<br><span class="red">Ojo: la ganancia disponible es ${usd(L.disponible)}, pero en efectivo solo debería haber ${usd(Math.max(0, L.efectivo))}. El resto está en mercancía o fiado por cobrar.</span>` : ""}
    ${L.efectivo < -0.004 ? `<br><span class="red">Ojo: el efectivo sale negativo. Revisa si falta anotar un aporte de capital o si gastaste de más.</span>` : ""}</div>
    <p class="note">${L.cuadra ? "✅ Cuadra: efectivo + inventario + por cobrar = capital + ganancia vendida − gastos − retiros − pagos de capital." : `⚠️ No cuadra por ${usd(Math.abs(L.diferencia))}. Puede ser mercancía vendida sin stock, un abono de más o un movimiento borrado. Revisa el historial.`}</p>
    <button class="btn" id="cap-cuadre">🧮 Cuadrar con lo que hay</button><div class="gap"></div>
    <button class="btn sec" data-cap-tipo="retiro_ganancia">💸 Anotar retiro de ganancia</button><div class="gap"></div>
    <button class="btn sec" data-cap-tipo="pago_capital">🤝 Pagar capital con ganancia</button><div class="gap"></div>
    <div class="two"><button class="btn sec" data-cap-tipo="aporte">➕ Aporte de capital</button><button class="btn sec" data-cap-tipo="retiro_capital">➖ Retiro de capital</button></div>
    <div class="gap"></div><button class="btn sec" data-close>Cerrar</button>`;
    body.querySelectorAll("[data-cap-tipo]").forEach((b) => (b.onclick = () => { if (readOnly()) return sheetPago(); sheetCapitalMov(b.dataset.capTipo); }));
    const bc = document.getElementById("cap-cuadre"); if (bc) bc.onclick = () => { if (readOnly()) return sheetPago(); sheetCuadre(); };
  };
  loadOld().then(() => draw(false)).catch(() => draw(true));
}

function sheetCuadre() {
  openSheet("🧮 Cuadrar con lo que hay", `<p class="note">Escribe lo que hay de verdad. La app compara contra el efectivo que debería haber y te muestra la diferencia. <b>Nunca ajusta solo:</b> tú confirmas.</p>
    ${numField("f-qcbs", "Saldo en cuenta (Bs)", "Ej: 18.789,88")}
    ${numField("f-qcusd", "…o saldo en cuenta ($)", "Ej: 19,80")}
    ${numField("f-qefusd", "Efectivo físico ($)", "Ej: 0")}
    ${numField("f-qefbs", "…o efectivo físico (Bs)", "Ej: 0")}
    <div class="preview" id="f-prev"></div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok" disabled>Anotar ajuste</button>
    <div class="gap"></div><button class="btn sec" id="f-back">← Volver a la liquidación</button>`);
  document.getElementById("f-back").onclick = () => sheetCapital();
  const num = (id, bsF) => { const v = parseNum(val(id), bsF ? { thousandsDot: true } : {}); return v > 0 ? v : 0; };
  const hay = () => {
    let h = num("f-qcusd") + num("f-qefusd");
    const bsTot = num("f-qcbs", true) + num("f-qefbs", true);
    if (bsTot > 0) { if (!(S.tasa > 0)) return NaN; h += bsTot / S.tasa; }
    return h;
  };
  const prev = () => {
    const el = document.getElementById("f-prev"); if (!el) return;
    const L = liquidacion(D(), computeNow()), h = hay(), btn = document.getElementById("f-ok");
    if (Number.isNaN(h)) { el.innerHTML = `<span class="red">Pon la tasa para usar Bs.</span>`; btn.disabled = true; return; }
    const c = cuadreCaja(L.efectivo, h, L.capitalNeto);
    el.innerHTML = `Efectivo que debería haber: <b>${usd(c.esperado)}</b><br>Hay de verdad: <b>${usd(c.hay)}</b>${S.tasa > 0 ? ` · ${bs(c.hay * S.tasa)}` : ""}<br>` +
      (c.tipo === "cuadra" ? `<b class="green">✅ Cuadra, no hace falta ajuste.</b>`
        : c.tipo === "falta" ? `<b class="red">Faltan ${usd(Math.abs(c.diferencia))}</b> — se anotaría como gasto «Ajuste de cuadre, gasto no recordado».`
        : `<b class="green">Sobran ${usd(c.diferencia)}</b> — se anotaría como ingreso «Ajuste de cuadre».`) +
      (c.grande ? `<br><span class="red">⚠️ Es una diferencia grande${L.capitalNeto > 0 ? ", casi todo el capital" : ""}. Revisa si falta anotar una compra o un gasto antes de ajustar.</span>` : "");
    btn.disabled = c.tipo === "cuadra";
    btn.textContent = c.tipo === "cuadra" ? "Anotar ajuste" : `Anotar ajuste de ${usd(Math.abs(c.diferencia))}`;
  };
  document.getElementById("ov").addEventListener("input", prev); prev();
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"); err.textContent = "";
    const L = liquidacion(D(), computeNow()), h = hay();
    if (Number.isNaN(h)) return (err.textContent = "Pon la tasa para usar Bs.");
    const c = cuadreCaja(L.efectivo, h, L.capitalNeto);
    if (c.tipo === "cuadra") return (err.textContent = "Ya cuadra, no hace falta ajuste.");
    if (c.grande && !confirm(`La diferencia es grande: ${usd(Math.abs(c.diferencia))}. ¿Seguro que quieres anotar el ajuste?`)) return;
    const btn = document.getElementById("f-ok"); btn.disabled = true;
    try {
      await S.fb.F.addDoc(userCol("expenses"), { amount: r2(c.ajuste),
        note: c.tipo === "falta" ? "Ajuste de cuadre, gasto no recordado" : "Ajuste de cuadre",
        tasa: S.tasa || null, at: Date.now(), createdAt: S.fb.F.serverTimestamp() });
      toast(`🧮 Ajuste anotado: ${usd(Math.abs(c.diferencia))}`); sheetCapital();
    } catch (e) { btn.disabled = false; err.textContent = e.message || String(e); }
  };
}
const CAP_TITULOS = { aporte: "➕ Aporte de capital", retiro_capital: "➖ Retiro de capital", retiro_ganancia: "💸 Retiro de ganancia", pago_capital: "🤝 Pagar capital con ganancia" };
function sheetCapitalMov(tipo = "aporte") {
  const notas = {
    aporte: "Plata que entra al negocio para trabajar: el capital inicial (ej: los $22 prestados) o un aporte extra. No es ganancia. Di si es prestado (de otra persona) o propio (tuyo).",
    retiro_capital: "Plata del capital que sacas del negocio (ej: devolver parte de lo prestado). Baja tu capital de trabajo. Di si sale del capital prestado o del propio.",
    retiro_ganancia: "Ganancia que ya cobraste y pasas a tu cuenta o te llevas. No toca el capital.",
    pago_capital: "Usas ganancia ya cobrada para pagar parte del capital prestado. Ej: te prestaron $22 y pagas $10 con la ganancia: te quedan debiendo $12 y esos $10 pasan a ser capital propio. El capital total no cambia y la plata sale en efectivo para quien te prestó.",
  };
  const duenoSel = (tipo === "aporte" || tipo === "retiro_capital")
    ? `<label class="f" for="f-cdueno">¿De quién es este capital?</label><select id="f-cdueno" class="in">
        <option value="prestado">Prestado (de otra persona)</option>
        <option value="propio">Propio (tuyo)</option></select>` : "";
  openSheet(CAP_TITULOS[tipo] || CAP_TITULOS.aporte, `<p class="note">${notas[tipo] || notas.aporte}</p>
    ${duenoSel}
    ${numField("f-cusd", "Monto en $", "Ej: 22")}
    ${numField("f-cbs", "…o monto en Bs", "Ej: 8.800")}
    <label class="f" for="f-cfecha">Fecha</label><input id="f-cfecha" class="in" type="date" value="${dayKey(Date.now())}">
    <label class="f" for="f-cnota">Nota (opcional)</label><input id="f-cnota" class="in" maxlength="80" placeholder="${tipo === "aporte" ? "Ej: capital que me prestaron" : tipo === "pago_capital" ? "Ej: le pagué parte del capital" : "Ej: se lo pasé a su cuenta"}">
    <div class="preview" id="f-prev"></div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar</button>
    <div class="gap"></div><button class="btn sec" id="f-back">← Volver a la liquidación</button>`);
  document.getElementById("f-back").onclick = () => sheetCapital();
  if ((tipo === "retiro_ganancia" || tipo === "pago_capital") && !S.old) loadOld().then(() => prev()).catch(() => prev());
  const dueno = () => (document.getElementById("f-cdueno")?.value === "propio" ? "propio" : "prestado");
  const amt = () => { const u = parseNum(val("f-cusd")); if (u > 0) return u; const b = parseNum(val("f-cbs"), { thousandsDot: true }); return b > 0 && S.tasa > 0 ? b / S.tasa : NaN; };
  const prev = () => {
    const el = document.getElementById("f-prev"); if (!el) return;
    const a = amt(), L = liquidacion(D(), computeNow());
    let extra = "";
    if (tipo === "aporte") extra = `<br>Capital ${dueno()}: <b>${usd(dueno() === "propio" ? L.capitalPropio : L.capitalPrestado)}</b>${a > 0 ? ` → quedará en <b>${usd((dueno() === "propio" ? L.capitalPropio : L.capitalPrestado) + a)}</b>` : ""}. Capital total: <b>${usd(L.capitalNeto + (a > 0 ? a : 0))}</b>.`;
    else if (tipo === "retiro_capital") extra = `<br>Capital ${dueno()}: <b>${usd(dueno() === "propio" ? L.capitalPropio : L.capitalPrestado)}</b>${a > 0 ? ` → quedará en <b>${usd((dueno() === "propio" ? L.capitalPropio : L.capitalPrestado) - a)}</b>` : ""}.`;
    else if (tipo === "pago_capital") extra = S.old || !S.oldLoading
      ? `<br>Capital prestado: <b>${usd(L.capitalPrestado)}</b>${a > 0 ? ` → quedará en <b>${usd(L.capitalPrestado - a)}</b>` : ""}. Capital propio: <b>${usd(L.capitalPropio)}</b>${a > 0 ? ` → quedará en <b>${usd(L.capitalPropio + a)}</b>` : ""}.<br>Disponible de ganancia: <b class="green">${usd(L.disponibleEfectivo)}</b>${a > 0 ? ` · después del pago quedará <b>${usd(L.disponibleEfectivo - a)}</b>` : ""}.`
      : `<br>⏳ Cargando historial para calcular lo disponible…`;
    else extra = S.old || !S.oldLoading
      ? `<br>Disponible para retirar: <b class="green">${usd(L.disponibleEfectivo)}</b>${a > 0 ? ` · después de este retiro quedará <b>${usd(L.disponibleEfectivo - a)}</b>` : ""}.`
      : `<br>⏳ Cargando historial para calcular lo disponible…`;
    el.innerHTML = `${a > 0 ? `Monto: <b>${usd(a)}</b> · ${bsOnly(a)}` : "Escribe el monto."}${extra}${!(parseNum(val("f-cusd")) > 0) && parseNum(val("f-cbs"), { thousandsDot: true }) > 0 && !(S.tasa > 0) ? `<br><span class="red">Pon la tasa para usar Bs.</span>` : ""}`;
  };
  document.getElementById("ov").addEventListener("input", prev);
  document.getElementById("ov").addEventListener("change", prev); prev();
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"); err.textContent = "";
    const a = amt(); if (!(a > 0)) return (err.textContent = "Escribe el monto.");
    const fv = val("f-cfecha");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fv)) return (err.textContent = "Pon la fecha.");
    if (fv > dayKey(Date.now())) return (err.textContent = "La fecha no puede ser futura.");
    const L = liquidacion(D(), computeNow());
    if (tipo === "retiro_capital") {
      const saldo = dueno() === "propio" ? L.capitalPropio : L.capitalPrestado;
      if (a > saldo + 0.004)
        return (err.textContent = saldo > 0.004 ? `Tu capital ${dueno()} es ${usd(saldo)}. No puedes retirar más que eso.` : `No tienes capital ${dueno()} anotado. Primero anota el aporte.`);
    }
    if (tipo === "retiro_ganancia" || tipo === "pago_capital") {
      if (!S.old && S.oldLoading) return (err.textContent = "Espera que cargue el historial…");
      if (tipo === "pago_capital" && a > L.capitalPrestado + 0.004)
        return (err.textContent = L.capitalPrestado > 0.004 ? `El capital prestado es ${usd(L.capitalPrestado)}. No puedes pagar más que eso.` : "No tienes capital prestado anotado para pagar.");
      if (a > L.disponibleEfectivo + 0.004)
        return (err.textContent = L.disponibleEfectivo > 0.004 ? (tipo === "pago_capital" ? `Lo disponible de ganancia es ${usd(L.disponibleEfectivo)}. Más que eso tocaría el capital.` : `Lo disponible para retirar es ${usd(L.disponibleEfectivo)}. Más que eso tocaría el capital.`) : (tipo === "pago_capital" ? "Todavía no hay ganancia cobrada disponible para pagar capital." : "Todavía no hay ganancia cobrada disponible para retirar."));
    }
    const btn = document.getElementById("f-ok"); btn.disabled = true;
    try {
      const at = fv === dayKey(Date.now()) ? Date.now() : keyMs(fv) + 12 * 3600e3;
      const mov = { tipo, amount: r2(a), nota: val("f-cnota").trim().slice(0, 80), tasa: S.tasa || null, at, createdAt: S.fb.F.serverTimestamp() };
      if (tipo === "aporte" || tipo === "retiro_capital") mov.dueno = dueno();
      await S.fb.F.addDoc(userCol("capital"), mov);
      toast(tipo === "aporte" ? `💰 Capital ${dueno()} anotado: ${usd(a)}` : tipo === "retiro_ganancia" ? `💸 Retiro de ganancia: ${usd(a)}` : tipo === "pago_capital" ? `🤝 Pago de capital con ganancia: ${usd(a)}` : `Retiro de capital ${dueno()}: ${usd(a)}`);
      sheetCapital();
    } catch (e) { btn.disabled = false; err.textContent = e.message || String(e); }
  };
}

function sheetCliente() {
  openSheet("+ Persona", `<label class="f" for="f-cnew">Nombre</label><input id="f-cnew" class="in" placeholder="Ej: Sra. Carmen">
    <label class="f" for="f-tel">WhatsApp (opcional)</label><input id="f-tel" class="in" type="tel" inputmode="tel" placeholder="0414-0000000">
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar</button>`);
  document.getElementById("f-ok").onclick = async () => {
    const name = val("f-cnew").trim(); if (!name) return (document.getElementById("f-err").textContent = "Escribe el nombre.");
    try { await S.fb.F.addDoc(userCol("customers"), { name, phone: val("f-tel").trim(), createdAt: S.fb.F.serverTimestamp() }); closeSheet(); toast("Persona guardada"); }
    catch (e) { document.getElementById("f-err").textContent = e.code || e.message; }
  };
}

function sheetClienteVer(id) {
  const calc = computeNow(); const d = calc.debts[id]; if (!d) return;
  const ops = opsSorted().filter((o) => (o.k === "fiado" && o.x.customerId === id) || (o.k === "abono" && o.x.customerId === id));
  const c = S.data.customers.find((x) => x.id === id);
  openSheet(esc(d.name), `<p class="note">${c?.phone ? `💬 WhatsApp: ${esc(c.phone)}` : "Sin WhatsApp guardado"} · <a href="#" id="c-edit">✏️ Editar</a></p>
    <div class="stats" style="margin-top:8px"><div class="stat"><div class="k">Debe</div><div class="v ${d.balance > 0.004 ? "red" : "green"}">${usd(Math.max(0, d.balance))}</div><div class="v2">${bsOnly(Math.max(0, d.balance))}</div></div>
    <div class="stat"><div class="k">Pagó en total</div><div class="v green">${usd(d.paid)}</div><div class="v2">de ${usd(d.fiado)} fiado</div></div></div>
    ${d.balance > 0.004 ? (() => { const i = promesaInfo(c?.promesa); return `<p class="note" id="c-promline" style="margin:8px 0">${i ? `📅 Prometió pagar: <b class="${i.cls === "atrasado" ? "red" : ""}">${esc(i.dia)}</b> (${esc(i.label)})${c?.promesaNota ? " · " + esc(c.promesaNota) : ""} <button class="link" id="c-prom">Cambiar</button><button class="link" id="c-promx">Quitar</button>` : `Sin fecha de pago <button class="link" id="c-prom">📅 Poner fecha</button>`}</p>`; })() : ""}
    <div class="two"><button class="btn red-b" id="c-fiar">📒 Fiarle</button><button class="btn green-b" id="c-abono" ${d.balance > 0.004 ? "" : "disabled"}>💰 Abono</button></div>
    ${d.balance > 0.004 ? `<div class="gap"></div><button class="btn sec" id="c-wa">💬 Cobrar por WhatsApp</button>` : ""}
    <div class="gap"></div><button class="btn sec" id="c-estado">🧾 Estado de cuenta</button>
    <div class="gap"></div>${ops.length ? `<div class="list">${ops.map((o) => opRow(o, calc, false)).join("")}</div>` : `<div class="empty">Sin movimientos.</div>`}
    ${!S.old && S.base?.debts?.[id] ? `<div class="gap"></div><button class="btn sec" id="c-old">📜 Ver movimientos anteriores</button>` : ""}`);
  const co = document.getElementById("c-old"); if (co) co.onclick = async () => { co.disabled = true; co.textContent = "⏳ Cargando…"; try { await loadOld(); sheetClienteVer(id); } catch { co.disabled = false; co.textContent = "📜 Ver movimientos anteriores"; } };
  document.getElementById("c-fiar").onclick = () => sheetVenta("fiado", id);
  document.getElementById("c-abono").onclick = () => sheetAbono(id);
  document.getElementById("c-edit").onclick = (e) => { e.preventDefault(); if (readOnly()) return sheetPago(); sheetClienteEdit(id); };
  const cw = document.getElementById("c-wa"); if (cw) cw.onclick = () => sheetCobrarWa(id);
  const cp = document.getElementById("c-prom"); if (cp) cp.onclick = () => { if (readOnly()) return sheetPago(); sheetPromesa(id); };
  const cx = document.getElementById("c-promx"); if (cx) cx.onclick = async () => { if (readOnly()) return sheetPago(); try { await S.fb.F.setDoc(custRef(id), { promesa: S.fb.F.deleteField(), promesaNota: S.fb.F.deleteField() }, { merge: true }); toast("Fecha quitada"); sheetClienteVer(id); } catch (e) { toast("No se pudo: " + (e.code || e.message)); } };
  document.getElementById("c-estado").onclick = () => estadoVentas(id);
}

function sheetPromesa(id) {
  const c = S.data.customers.find((x) => x.id === id); if (!c) return;
  openSheet(`📅 ¿Cuándo te paga ${esc(c.name)}?`, `${promesaPicker("p-prom", "Fecha en que prometió pagar", c.promesa || null)}
    <label class="f" for="p-nota">Nota (opcional)</label><input id="p-nota" class="in" maxlength="60" placeholder="Ej: cuando cobre la quincena" value="${esc(c.promesaNota || "")}">
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar</button>`);
  wirePromesa("p-prom");
  document.getElementById("f-ok").onclick = async () => {
    if (readOnly()) return sheetPago();
    const pm = promesaVal("p-prom"), nota = val("p-nota").trim().slice(0, 60), F = S.fb.F;
    try { await F.setDoc(custRef(id), pm ? { promesa: pm, promesaNota: nota ? nota : F.deleteField() } : { promesa: F.deleteField(), promesaNota: F.deleteField() }, { merge: true }); toast(pm ? `📅 Te paga el ${diaCorto(pm)}` : "Fecha quitada"); sheetClienteVer(id); }
    catch (e) { document.getElementById("f-err").textContent = e.code || e.message; }
  };
}

/** Historial completo de UNA persona (solo sus documentos: customerId ==, sin índice), para el estado de cuenta. */
S.custOld = {};
async function loadCustOld(id) {
  if (S.old || S.custOld[id]) return;
  const { F } = S.fb, q = (c) => F.getDocs(F.query(userCol(c), F.where("customerId", "==", id)));
  const [qs, qp] = await Promise.all([q("sales"), q("payments")]);
  const map = (qq) => qq.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => (x.at || 0) < S.cutoff);
  S.custOld[id] = { sales: map(qs), payments: map(qp) };
}
export function ventasMovs(id, data, old = null) {
  const seen = new Set(), out = [];
  const add = (x, m) => { if (seen.has(x.id)) return; seen.add(x.id); out.push(m); };
  for (const x of [...(old?.sales || []), ...data.sales]) if (x.type === "fiado" && x.customerId === id) add(x, { at: x.at, t: "fiado", usd: x.qty * x.unitPrice, txt: `${qtyFmt(x.qty)} ${x.productName || "Producto"}` });
  for (const x of [...(old?.payments || []), ...data.payments]) if (x.customerId === id) add(x, { at: x.at, t: "abono", usd: x.amount, txt: x.full ? "Abono (pagó todo)" : "Abono" });
  return out;
}
function estadoVentas(id) {
  const d0 = computeNow().debts[id]; if (!d0) return;
  const c = S.data.customers.find((x) => x.id === id) || {};
  sheetEstadoCuenta({ id, app: APP_NAME, accent: "#be185d", negocio: S.profile?.name || "", cliente: d0.name, phone: c.phone, promesa: c.promesa || null,
    load: () => loadCustOld(id), movs: () => ventasMovs(id, D(), S.custOld[id]), debe: () => computeNow().debts[id]?.balance ?? d0.balance });
}

function sheetClienteEdit(id) {
  const c = S.data.customers.find((x) => x.id === id); const name = c?.name || computeNow().debts[id]?.name || "";
  openSheet("✏️ Editar persona", `<label class="f" for="f-ename">Nombre</label><input id="f-ename" class="in" value="${esc(name)}">
    <label class="f" for="f-etel">WhatsApp (opcional)</label><input id="f-etel" class="in" type="tel" inputmode="tel" placeholder="0414-0000000" value="${esc(c?.phone || "")}">
    <p class="note">Con el WhatsApp guardado, «Cobrar por WhatsApp» abre directo el chat de esta persona.</p>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar</button>`);
  document.getElementById("f-ok").onclick = async () => {
    const n = val("f-ename").trim(); if (!n) return (document.getElementById("f-err").textContent = "Escribe el nombre.");
    try { await S.fb.F.setDoc(S.fb.F.doc(S.fb.db, "users", S.user.uid, "customers", id), { name: n, phone: val("f-etel").trim() }, { merge: true }); toast("Guardado ✅"); sheetClienteVer(id); }
    catch (e) { document.getElementById("f-err").textContent = e.code || e.message; }
  };
}

function sheetDatosPago(back) {
  const c = S.cobro || cleanCobro({});
  const inp = (id, label, v, ph = "", tel = false) => `<label class="f" for="${id}">${label}</label><input id="${id}" class="in" ${tel ? 'type="tel" inputmode="tel"' : ""} placeholder="${ph}" value="${esc(v)}">`;
  openSheet("💳 Mis datos de pago", `<p class="note">Se guardan una sola vez y se mandan por WhatsApp cuando cobras un fiado. Llena solo lo que uses.</p>
    <h3 style="margin:12px 0 4px">📲 Pago Móvil</h3>${inp("dp-pmb", "Banco", c.pm.banco, "Ej: Banco de Venezuela (0102)")}${inp("dp-pmt", "Teléfono", c.pm.tel, "0414-0000000", true)}${inp("dp-pmc", "Cédula", c.pm.ci, "V-12345678")}
    <h3 style="margin:14px 0 4px">🏦 Transferencia</h3>${inp("dp-trb", "Banco", c.tr.banco, "Ej: Bancaribe")}${inp("dp-trn", "Número de cuenta", c.tr.cuenta, "0114…", true)}${inp("dp-trt", "Titular", c.tr.titular, "Nombre del titular")}${inp("dp-trc", "Cédula", c.tr.ci, "V-12345678")}
    <label class="f" for="dp-nota">Nota (opcional)</label><input id="dp-nota" class="in" placeholder="Ej: También acepto efectivo $" value="${esc(c.nota)}">
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar</button>`);
  document.getElementById("f-ok").onclick = async () => {
    const cobro = cleanCobro({ pm: { banco: val("dp-pmb"), tel: val("dp-pmt"), ci: val("dp-pmc") }, tr: { banco: val("dp-trb"), cuenta: val("dp-trn"), titular: val("dp-trt"), ci: val("dp-trc") }, nota: val("dp-nota") });
    try { await S.fb.F.setDoc(settingsRef(), { cobro, updatedAt: S.fb.F.serverTimestamp() }, { merge: true }); S.cobro = cobro; toast("Datos de pago guardados ✅"); if (back) back(); else closeSheet(); }
    catch (e) { document.getElementById("f-err").textContent = e.code || e.message; }
  };
}

const MENSAJE_VARS = [["saludo", "Buenos días / tardes / noches según la hora"], ["nombre", "Nombre del cliente"], ["monto", "Lo que debe en $"], ["monto_bs", "Lo que debe en Bs"], ["deuda", "Frase completa de la deuda"], ["datos_pago", "Tus datos de Pago Móvil / transferencia"], ["cierre", "Frase final de gracias"]];
function sheetMensajeCobro(back) {
  const co = S.cobro || cleanCobro({});
  const ejemplo = hasPm(co) || hasTr(co) ? co : { pm: { banco: "Banco de Venezuela (0102)", tel: "0414-0000000", ci: "V-12345678" }, tr: {}, nota: "" };
  openSheet("✏️ Mensaje de cobro", `<p class="note">Este texto queda guardado y se usa cada vez que tocas «Cobrar por WhatsApp». Escribe lo que quieras: si pones <b>{saludo}</b> saluda solo según la hora, o escribe tu propio «Buenos días» fijo.</p>
    <label class="f" for="mc-text">Tu mensaje predeterminado</label>
    <textarea id="mc-text" class="in" rows="7">${esc(S.mensajeCobro || MENSAJE_COBRO_DEFAULT)}</textarea>
    <p class="note" style="margin:8px 0 2px">Toca para insertar en el texto:</p>
    <div class="chips2">${MENSAJE_VARS.map(([k, d]) => `<button type="button" class="chip2" data-mc-var="${k}" title="${esc(d)}">{${k}}</button>`).join("")}</div>
    <p class="note">${MENSAJE_VARS.map(([k, d]) => `<b>{${k}}</b> ${esc(d)}`).join(" · ")}</p>
    <label class="f">Vista previa (cliente de ejemplo)</label>
    <div id="mc-preview" class="note" style="white-space:pre-wrap;border:1px solid var(--border);border-radius:10px;padding:10px"></div>
    <div class="err" id="f-err"></div>
    <button class="btn" id="mc-ok">Guardar mensaje</button><div class="gap"></div>
    <button class="btn sec" id="mc-reset">↩️ Restablecer el mensaje predeterminado</button>`);
  const ta = document.getElementById("mc-text"), prev = document.getElementById("mc-preview");
  const draw = () => { prev.textContent = cobroWaMessage({ name: "Carmen", balance: 10, tasa: S.tasa > 0 ? S.tasa : 400, tasaLabel: S.rateSource === "manual" ? "la tasa" : RATE_SOURCES[S.rateSource].short, deuda: true, pm: true, tr: hasTr(ejemplo), cobro: ejemplo, plantilla: ta.value }); };
  ta.addEventListener("input", draw); draw();
  document.querySelectorAll("[data-mc-var]").forEach((btn) => btn.onclick = () => {
    const ins = `{${btn.dataset.mcVar}}`, a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, a) + ins + ta.value.slice(b); ta.focus();
    try { ta.setSelectionRange(a + ins.length, a + ins.length); } catch {}
    draw();
  });
  const save = async (texto, msg) => {
    try { await S.fb.F.setDoc(settingsRef(), { mensajeCobro: texto, updatedAt: S.fb.F.serverTimestamp() }, { merge: true }); S.mensajeCobro = texto; toast(msg); if (back) back(); else closeSheet(); }
    catch (e) { document.getElementById("f-err").textContent = e.code || e.message; }
  };
  document.getElementById("mc-ok").onclick = () => {
    const t = cleanMensajeCobro(ta.value);
    if (!t) return (document.getElementById("f-err").textContent = "Escribe el mensaje o toca «Restablecer».");
    save(t === MENSAJE_COBRO_DEFAULT ? "" : t, "Mensaje de cobro guardado ✅");
  };
  document.getElementById("mc-reset").onclick = () => { ta.value = MENSAJE_COBRO_DEFAULT; draw(); save("", "Mensaje predeterminado restablecido ↩️"); };
}

function sheetCobrarWa(id) {
  const d = computeNow().debts[id]; if (!d) return;
  const c = S.data.customers.find((x) => x.id === id) || {};
  const co = S.cobro || cleanCobro({}), pmOk = hasPm(co), trOk = hasTr(co);
  const chk = (id2, label, on, dis) => `<label style="display:flex;gap:8px;align-items:center;margin:6px 0;${dis ? "opacity:.5" : ""}"><input type="checkbox" id="${id2}" ${on && !dis ? "checked" : ""} ${dis ? "disabled" : ""}> ${label}</label>`;
  openSheet(`💬 Cobrar a ${esc(d.name)}`, `<p class="note">Debe <b>${usd(Math.max(0, d.balance))}</b>${S.tasa > 0 ? " · " + bs(d.balance * S.tasa) : ""}</p>
    ${chk("w-deuda", "Incluir lo que debe", true, false)}
    ${chk("w-pm", "Mis datos de Pago Móvil" + (pmOk ? "" : " (no guardados)"), true, !pmOk)}
    ${chk("w-tr", "Mis datos de transferencia" + (trOk ? "" : " (no guardados)"), false, !trOk)}
    <button class="btn small sec" id="w-datos">💳 ${pmOk || trOk ? "Cambiar" : "Agregar"} mis datos de pago</button>
    <button class="btn small sec" id="w-mensaje">✏️ Editar mi mensaje predeterminado</button>
    <label class="f" for="w-msg">Mensaje (lo puedes cambiar)</label><textarea id="w-msg" class="in" rows="8"></textarea>
    ${c.phone ? `<p class="note">Se abre el chat de ${esc(c.phone)}.</p>` : `<p class="note">Esta persona no tiene WhatsApp guardado: WhatsApp te dejará elegir el contacto. <a href="#" id="w-addtel">Agregar su WhatsApp</a></p>`}
    <div class="err" id="f-err"></div><button class="btn" id="w-send">💬 Mandar por WhatsApp</button>`);
  const msgEl = document.getElementById("w-msg");
  const build = () => { msgEl.value = cobroWaMessage({ name: d.name, balance: d.balance, tasa: S.tasa, tasaLabel: S.rateSource === "manual" ? "la tasa" : RATE_SOURCES[S.rateSource].short, deuda: document.getElementById("w-deuda").checked, pm: document.getElementById("w-pm").checked, tr: document.getElementById("w-tr").checked, cobro: co, plantilla: S.mensajeCobro }); };
  ["w-deuda", "w-pm", "w-tr"].forEach((k) => document.getElementById(k).onchange = build); build();
  document.getElementById("w-datos").onclick = () => { if (readOnly()) return sheetPago(); sheetDatosPago(() => sheetCobrarWa(id)); };
  document.getElementById("w-mensaje").onclick = () => { if (readOnly()) return sheetPago(); sheetMensajeCobro(() => sheetCobrarWa(id)); };
  const at = document.getElementById("w-addtel"); if (at) at.onclick = (e) => { e.preventDefault(); if (readOnly()) return sheetPago(); sheetClienteEdit(id); };
  document.getElementById("w-send").onclick = () => {
    const text = msgEl.value.trim(); if (!text) return (document.getElementById("f-err").textContent = "Escribe el mensaje.");
    const url = P.waLink(c.phone, text) || "https://wa.me/?text=" + encodeURIComponent(text);
    window.open(url, "_blank", "noopener");
  };
}

// ---------- 📅 «¿Cuándo te paga?» (selector de fecha) ----------
const PQ = [["hoy", "Hoy"], ["manana", "Mañana"], ["viernes", "Viernes"], ["15", "El 15"], ["fin", "Fin de mes"]];
function promesaPicker(pre, label, cur = null) {
  return `<div class="promesa-box" id="${pre}-box"><label class="f" for="${pre}-date">${label}</label>
    <div class="chips2">${PQ.map(([k, l]) => `<button type="button" class="chip2" data-pq="${k}">${l}</button>`).join("")}<button type="button" class="chip2" data-pq="">Sin fecha</button></div>
    <input id="${pre}-date" class="in" type="date" value="${cur ? dayKey(cur) : ""}"><div class="note" id="${pre}-lbl"></div></div>`;
}
const promesaVal = (pre) => { const v = document.getElementById(pre + "-date")?.value || ""; return /^\d{4}-\d{2}-\d{2}$/.test(v) ? keyMs(v) : null; };
function wirePromesa(pre) {
  const box = document.getElementById(pre + "-box"), inp = document.getElementById(pre + "-date"), lbl = document.getElementById(pre + "-lbl");
  if (!box || !inp) return;
  const upd = () => { const v = promesaVal(pre); lbl.textContent = v ? `📅 Te paga el ${diaCorto(v)}` : "Sin fecha (puedes ponerla después)"; box.querySelectorAll("[data-pq]").forEach((b) => b.classList.toggle("on", v ? (b.dataset.pq && keyMs(dayKey(promesaQuick(b.dataset.pq))) === v) : b.dataset.pq === "")); };
  box.querySelectorAll("[data-pq]").forEach((b) => (b.onclick = (e) => { e.preventDefault(); inp.value = b.dataset.pq ? dayKey(promesaQuick(b.dataset.pq)) : ""; upd(); }));
  inp.addEventListener("change", upd); inp.addEventListener("input", upd); upd();
}
function promesaTag(d) {
  if (!(d.balance > 0.004)) return "";
  const i = promesaInfo(d.promesa); if (!i) return "";
  return i.cls === "atrasado" ? `<span class="tag r">Atrasado</span>` : i.cls === "hoy" ? `<span class="tag v">Hoy</span>` : `<span class="tag p">📅 ${esc(i.dia)}</span>`;
}

// ---------- 🧾 imagen del estado de cuenta (canvas, fondo claro, sin librerías) ----------
const dlBlob = (blob, name) => { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
const nowFmt = () => new Intl.DateTimeFormat("es-VE", { timeZone: TZ, day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date());
const m2 = (n) => "$" + fmt(Math.abs(n));
function estadoCanvas({ app, negocio = "", cliente, est, tasa = 0, promesa = null, all = false, accent = "#0f766e" }) {
  const W = 1080, pad = 60, rowH = 58;
  const f = (w, s) => `${w} ${s}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const nRows = Math.max(1, est.rows.length);
  const H = pad + 250 + 60 + nRows * rowH + 40 + 330 + (promesa ? 50 : 0) + 90;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  let g = null; try { g = cv.getContext("2d"); } catch {} if (!g) { cv.noDraw = true; return cv; }
  g.fillStyle = "#f1f5f9"; g.fillRect(0, 0, W, H);
  g.fillStyle = "#ffffff"; g.fillRect(24, 24, W - 48, H - 48);
  g.fillStyle = accent; g.fillRect(24, 24, W - 48, 14);
  g.textBaseline = "top";
  const fit = (t, maxW) => { let s = String(t); if (g.measureText(s).width <= maxW) return s; while (s.length > 2 && g.measureText(s + "…").width > maxW) s = s.slice(0, -1); return s + "…"; };
  const txt = (t, x, y, font, color, align = "left", maxW = W - 2 * pad) => { g.font = font; g.fillStyle = color; g.textAlign = align; g.fillText(fit(t, maxW), x, y); g.textAlign = "left"; };
  let y = pad + 10;
  txt(negocio && negocio !== app ? `${negocio} · ${app}` : app, pad, y, f(700, 30), accent); y += 50;
  txt("Estado de cuenta", pad, y, f(800, 52), "#0f172a"); y += 70;
  txt(cliente, pad, y, f(700, 40), "#334155"); y += 56;
  txt(all ? "Todo el historial" : est.desde ? `Desde ${diaLargo(est.desde)}${est.ciclo ? " (desde que quedó en cero)" : ""}` : "Sin movimientos", pad, y, f(500, 28), "#64748b"); y += 64;
  // encabezado de tabla
  const cF = pad, cC = pad + 160, cM = W - pad - 250, cS = W - pad;
  g.fillStyle = "#f8fafc"; g.fillRect(pad - 10, y - 10, W - 2 * pad + 20, 50);
  txt("Fecha", cF, y, f(700, 26), "#475569"); txt("Concepto", cC, y, f(700, 26), "#475569"); txt("Monto", cM, y, f(700, 26), "#475569", "right"); txt("Saldo", cS, y, f(700, 26), "#475569", "right");
  y += 60;
  if (!est.rows.length) { txt("No hay movimientos en este período.", cF, y + 10, f(500, 28), "#64748b"); y += rowH; }
  est.rows.forEach((r, i) => {
    if (i % 2) { g.fillStyle = "#f8fafc"; g.fillRect(pad - 10, y - 12, W - 2 * pad + 20, rowH); }
    txt(r.at ? diaLargo(r.at).replace(/ \d{4}$/, "") : "—", cF, y, f(500, 26), "#475569", "left", 150);
    txt(r.t === "abono" ? r.txt : r.t === "fiado" ? r.txt : r.txt, cC, y, f(500, 26), "#0f172a", "left", cM - cC - 150);
    const sign = r.t === "abono" ? "−" : "+";
    txt(sign + m2(r.usd), cM, y, f(700, 26), r.t === "abono" ? "#15803d" : "#b91c1c", "right");
    txt(m2(r.saldo), cS, y, f(600, 26), "#0f172a", "right");
    y += rowH;
  });
  y += 20; g.strokeStyle = "#cbd5e1"; g.lineWidth = 2; g.beginPath(); g.moveTo(pad, y); g.lineTo(W - pad, y); g.stroke(); y += 26;
  if (est.anterior) { txt("Saldo anterior", pad, y, f(500, 30), "#475569"); txt(m2(est.anterior), W - pad, y, f(700, 30), "#0f172a", "right"); y += 46; }
  txt("Total fiado", pad, y, f(500, 30), "#475569"); txt(m2(est.totalFiado), W - pad, y, f(700, 30), "#b91c1c", "right"); y += 46;
  txt("Total abonado", pad, y, f(500, 30), "#475569"); txt(m2(est.totalAbonado), W - pad, y, f(700, 30), "#15803d", "right"); y += 60;
  txt(est.alDia ? "ESTÁ AL DÍA ✅" : "DEBE AHORA", pad, y + 14, f(800, 38), est.alDia ? "#15803d" : "#0f172a");
  if (!est.alDia) txt(m2(est.debe), W - pad, y, f(800, 72), "#b91c1c", "right");
  y += 86;
  if (!est.alDia && tasa > 0) { txt(`Bs ${fmt(est.debe * tasa)} a la tasa de hoy (Bs ${fmt(tasa)} por $)`, W - pad, y, f(600, 28), "#475569", "right"); y += 46; }
  if (promesa && !est.alDia) { txt(`📅 Fecha acordada de pago: ${diaLargo(promesa)}`, pad, y, f(600, 30), accent); y += 50; }
  txt(`Generado el ${nowFmt()} · Hecho con ${app}`, pad, H - pad - 20, f(500, 22), "#94a3b8");
  return cv;
}
/** Hoja con el estado de cuenta: carga el historial completo del cliente antes de dibujar. */
function sheetEstadoCuenta({ id, app, accent, negocio, cliente, phone, load, movs, debe, promesa }) {
  let all = false, est = null;
  openSheet(`🧾 Estado de cuenta`, `<p class="note"><b>${esc(cliente)}</b></p>
    <label class="chk" style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" id="ec-all"> Ver todo el historial</label>
    <div id="ec-body"><div class="empty">⏳ Cargando todo el historial de ${esc(cliente)}…</div></div>
    <div class="err" id="ec-err"></div>
    <button class="btn" id="ec-wa" disabled>💬 Mandar por WhatsApp</button><div class="gap"></div>
    <div class="two"><button class="btn sec" id="ec-dl" disabled>⬇️ Guardar imagen</button><button class="btn sec" id="ec-sh" disabled>📤 Compartir</button></div>`);
  const fname = () => `estado-cuenta-${String(cliente).toLowerCase().replace(/[^a-z0-9áéíóúñ]+/gi, "-").replace(/^-|-$/g, "") || "cliente"}-${dayKey(Date.now())}.png`;
  const canvas = () => estadoCanvas({ app, negocio, cliente, est, tasa: S.tasa, promesa, all, accent });
  const png = () => new Promise((ok, ko) => { const cv = canvas(); if (cv.noDraw || !cv.toBlob) return ko(new Error("sin imagen")); try { cv.toBlob((b) => (b ? ok(b) : ko(new Error("sin imagen"))), "image/png"); } catch (e) { ko(e); } });
  const shortText = () => est.alDia ? `Hola ${cliente}, te paso tu estado de cuenta. ¡Estás al día! 🙏` : `Hola ${cliente}, te paso tu estado de cuenta. Debes ${m2(est.debe)}${S.tasa > 0 ? ` (Bs ${fmt(est.debe * S.tasa)})` : ""}. ¡Gracias! 🙏`;
  const draw = () => {
    const body = document.getElementById("ec-body"); if (!body) return;
    est = estadoCuenta(movs(), { all, debe: debe() });
    let prev = ""; try { const cv = canvas(); const u = !cv.noDraw && cv.toDataURL ? cv.toDataURL("image/png") : ""; if (u && u.startsWith("data:image/png")) prev = `<img src="${u}" alt="Estado de cuenta" style="width:100%;border-radius:12px;border:1px solid var(--border);margin:8px 0">`; } catch {}
    body.innerHTML = `${prev}<div class="list" id="ec-sum">
      <div class="row"><div class="l"><div class="t">${est.rows.length} movimiento${est.rows.length === 1 ? "" : "s"}</div><div class="s">${all ? "Todo el historial" : est.desde ? "Desde " + esc(diaLargo(est.desde)) : "Sin movimientos"}</div></div></div>
      <div class="row"><div class="l"><div class="t">Total fiado</div></div><div class="r"><div class="a red">${m2(est.totalFiado)}</div></div></div>
      <div class="row"><div class="l"><div class="t">Total abonado</div></div><div class="r"><div class="a green">${m2(est.totalAbonado)}</div></div></div>
      <div class="row"><div class="l"><div class="t"><b>${est.alDia ? "Está al día" : "DEBE AHORA"}</b></div></div><div class="r"><div class="a ${est.alDia ? "green" : "red"}">${est.alDia ? "✅" : m2(est.debe)}</div>${!est.alDia && S.tasa > 0 ? `<div class="s">Bs ${fmt(est.debe * S.tasa)}</div>` : ""}</div></div></div>`;
    ["ec-wa", "ec-dl", "ec-sh"].forEach((k) => { const b = document.getElementById(k); if (b) b.disabled = false; });
  };
  document.getElementById("ec-all").onchange = (e) => { all = e.target.checked; if (est) draw(); };
  const err = (m) => { const e = document.getElementById("ec-err"); if (e) e.textContent = m; };
  Promise.resolve().then(load).catch(() => err("No se pudo cargar todo el historial (¿sin internet?). Se muestra lo que hay en el teléfono.")).finally(draw);
  document.getElementById("ec-dl").onclick = async () => { try { dlBlob(await png(), fname()); toast("Imagen guardada"); } catch { err("Este teléfono no pudo crear la imagen."); } };
  const shareFile = async (text) => { const b = await png(); const fl = new File([b], fname(), { type: "image/png" }); if (navigator.canShare && navigator.canShare({ files: [fl] })) { await navigator.share({ files: [fl], text }); return true; } return b; };
  document.getElementById("ec-wa").onclick = async () => {
    const text = shortText();
    try { const r = await shareFile(text); if (r === true) return; dlBlob(r, fname()); toast("Imagen guardada: adjúntala en el chat"); }
    catch (e) { if (e && e.name === "AbortError") return; }
    window.open(P.waLink(phone, text) || "https://wa.me/?text=" + encodeURIComponent(text), "_blank", "noopener");
  };
  document.getElementById("ec-sh").onclick = async () => {
    const text = shortText();
    try { const r = await shareFile(text); if (r === true) return; if (navigator.share) { await navigator.share({ text }); return; } dlBlob(r, fname()); toast("Imagen guardada"); }
    catch (e) { if (e && e.name === "AbortError") return; err("No se pudo compartir; usa «Guardar imagen»."); }
  };
}

// ---------- eventos ----------
function bindCommon() {
  document.querySelectorAll("[data-act]").forEach((el) => {
    el.onclick = async () => {
      const a = el.dataset.act;
      if (WRITE_ACTS.has(a) && readOnly()) { sheetPago(); return; }
      if (a === "logout") { stopListeners(); stopData(); S.tab = "inicio"; await S.fb.A.signOut(S.fb.auth); }
      else if (a === "install") doInstall();
      else if (a === "tab") { S.tab = el.dataset.tab; render(); window.scrollTo(0, 0); }
      else if (a === "period") { S.period = el.dataset.p; render(); }
      else if (a === "gp-period") { S.gpPeriod = el.dataset.p; render(); }
      else if (a === "hist-full") { loadOld().catch(() => {}); }
      else if (a === "tasa") sheetTasa();
      else if (a === "rate-refresh") refreshRate({ manualClick: true });
      else if (a === "compra") sheetCompra();
      else if (a === "venta") sheetVenta(el.dataset.type);
      else if (a === "abono") sheetAbono();
      else if (a === "gasto") sheetGasto();
      else if (a === "consumo") sheetConsumo();
      else if (a === "producto") sheetProducto(el.dataset.id);
      else if (a === "producto-restaurar") restaurarProducto(el.dataset.id);
      else if (a === "capital-ver") sheetCapital();
      else if (a === "capital") sheetCapitalMov(el.dataset.tipo || "aporte");
      else if (a === "cliente") sheetCliente();
      else if (a === "datos-pago") sheetDatosPago();
      else if (a === "mensaje-cobro") sheetMensajeCobro();
      else if (a === "cliente-ver") sheetClienteVer(el.dataset.id);
      else if (a === "cobro-wa") sheetCobrarWa(el.dataset.id);
      else if (a === "pago") sheetPago();
      else if (a === "export-json") exportJson();
      else if (a === "plan") changePlan(el.dataset.id, Number(el.dataset.m));
      else if (a === "precio") sheetPrecio(el.dataset.id);
      else if (a === "plan-menos") menosMes(el.dataset.id);
      else if (a === "plan-fecha") sheetFechaExacta(el.dataset.id);
      else if (a === "borrar") {
        const col = { compra: "purchases", venta: "sales", fiado: "sales", abono: "payments", gasto: "expenses", consumo: "consumos", capital: "capital" }[el.dataset.k];
        if (!confirm("¿Borrar este movimiento? Las cuentas se recalculan.")) return;
        const x = (D()[col] || []).find((o) => o.id === el.dataset.id);
        try {
          await S.fb.F.deleteDoc(S.fb.F.doc(S.fb.db, "users", S.user.uid, col, el.dataset.id));
          if (S.old && S.old[col]) S.old[col] = S.old[col].filter((o) => o.id !== el.dataset.id);
          // movimiento viejo de una colección GROW: ya estaba dentro de la base → se recalcula desde cero (una sola vez)
          if (x && GROW.includes(col) && S.base && (x.at || 0) < S.base.asOf) { S.base = { ...S.base, reset: true }; S.fb.F.setDoc(settingsRef(), { base: { reset: true } }, { merge: true }).catch(() => {}); ensureBase(); }
          toast("Borrado");
        }
        catch (e) { toast("No se pudo borrar: " + (e.code || "")); }
      } else if (a === "uso-load") loadUsoAdmin();
      else if (a === "uso-close") { usoState = null; scheduleRender(); }
      else if (a === "st") {
        const st = el.dataset.st;
        if (st === "bloqueado" && !confirm("¿Bloquear a esta persona? No podrá usar la app hasta que la vuelvas a aprobar.")) return;
        const F = S.fb.F, tgt = S.adminUsers.find((u) => u.id === el.dataset.id) || {};
        const upd = { status: st, statusChangedAt: F.serverTimestamp() };
        // al aprobar por primera vez: arranca la prueba gratis
        if (st === "aprobado" && tgt.trialEnds == null && tgt.paidUntil == null && (tgt.email || "").toLowerCase() !== OWNER_EMAIL) { upd.trialEnds = F.Timestamp.fromMillis(P.newTrialEnd()); upd.approvedAt = F.serverTimestamp(); }
        try { await F.updateDoc(F.doc(S.fb.db, "users", el.dataset.id), upd); toast(st === "aprobado" ? "Aprobado ✅" : "Bloqueado 🚫"); }
        catch (e) { toast("No se pudo cambiar: " + (e.code || "")); }
      }
    };
  });
  if (!S.deferredPrompt && !isIOS()) {
    // Android sin el aviso todavía: el botón igual explica cómo instalar desde el menú.
  }  const pgs = document.getElementById("pg-save"); if (pgs) pgs.onclick = savePago;
  document.querySelectorAll("#app [data-comma]").forEach((b) => {
    b.onclick = () => { const inp = document.getElementById(b.dataset.comma); if (!inp) return; const st = inp.selectionStart ?? inp.value.length, en = inp.selectionEnd ?? inp.value.length; inp.value = inp.value.slice(0, st) + "," + inp.value.slice(en); inp.focus(); try { inp.setSelectionRange(st + 1, st + 1); } catch {} };
  });
}

export const __test = { S, render, loadOld, ensureBase, D, usage: () => USAGE };
boot();
