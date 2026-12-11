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
function inPeriod(ms, period) {
  if (period === "todo") return true;
  const now = Date.now();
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
export function compute({ products = [], purchases = [], sales = [], customers = [], payments = [] }, base = null) {
  const prod = {};
  const asOf = base ? Number(base.asOf) || 0 : -Infinity;
  if (base) {
    for (const [id, b] of Object.entries(base.prod || {})) prod[id] = { id, name: b.n || "Producto", qty: Number(b.qty) || 0, cost: Number(b.cost) || 0, bought: Number(b.bought) || 0, sold: Number(b.sold) || 0 };
    const after = (x) => !((x.at || 0) < asOf);
    purchases = purchases.filter(after); sales = sales.filter(after); payments = payments.filter(after);
  }
  for (const p of products) prod[p.id] = { ...p, qty: 0, cost: 0, bought: 0, sold: 0, ...(prod[p.id] ? { qty: prod[p.id].qty, cost: prod[p.id].cost, bought: prod[p.id].bought, sold: prod[p.id].sold } : {}) };
  const events = [
    ...purchases.map((x) => ({ t: "c", x })),
    ...sales.map((x) => ({ t: "v", x })),
  ].sort((a, b) => (a.x.at || 0) - (b.x.at || 0) || (a.t === "c" ? -1 : 1));
  const saleInfo = {};
  for (const e of events) {
    const p = prod[e.x.productId] || (prod[e.x.productId] = { id: e.x.productId, name: e.x.productName || "Producto", qty: 0, cost: 0, bought: 0, sold: 0 });
    if (e.t === "c") {
      p.qty += e.x.qty;
      p.cost += e.x.qty * e.x.unitCost;
      p.bought += e.x.qty;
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
  return { prod, saleInfo, debts };
}

/** Pasa a la base todo lo que hay entre base.asOf y newAsOf (los documentos ya vienen filtrados por fecha). */
export function rollBase(base, { purchases = [], sales = [], payments = [] }, newAsOf) {
  const c = compute({ products: [], purchases, sales, customers: [], payments }, base && !base.reset ? base : null);
  const r6 = (n) => Math.round((Number(n) || 0) * 1e6) / 1e6;
  const prod = {}, debts = {};
  for (const [id, p] of Object.entries(c.prod)) prod[id] = { qty: r6(p.qty), cost: r6(p.cost), bought: r6(p.bought), sold: r6(p.sold), n: p.name || "Producto" };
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
  const porCobrar = Object.values(calc.debts).reduce((a, d) => a + Math.max(0, d.balance), 0);
  const inventario = Object.values(calc.prod).reduce((a, p) => a + Math.max(0, p.cost), 0);
  const ganancia = vendido - costo;
  return { vendido, contado, fiado, costo, ganancia, gastado, cobrado, porCobrar, inventario, gastos, queda: ganancia - gastos };
}

// ---------- estado ----------
const S = {
  fb: null, user: null, profile: null, isAdmin: false,
  data: { products: [], purchases: [], sales: [], customers: [], payments: [], expenses: [] },
  cobro: cleanCobro({}), tasa: 0, rateSource: "manual", rateDate: null, manualTasa: 0, rateErr: false, rateLoading: false, period: "hoy", tab: "inicio", unsub: [], adminUsers: [], adminUnsub: null,
  deferredPrompt: null,
  cutoff: 0, base: null, old: null, oldLoading: false,
};
// Lo que crece todos los días se escucha solo desde el lunes/ayer; lo viejo se carga una vez cuando hace falta.
const GROW = ["purchases", "sales", "payments"];
const baseReady = () => !!(S.base && !S.base.reset && S.base.asOf >= S.cutoff);
/** Datos para las cuentas: si ya se cargó todo el historial, todo junto; si no, lo reciente + la base. */
function D() {
  if (!S.old) return S.data;
  const m = (c) => [...S.old[c].filter((x) => !((x.at || 0) >= S.cutoff)), ...S.data[c]];
  return { ...S.data, purchases: m("purchases"), sales: m("sales"), payments: m("payments") };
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
    const [purchases, sales, payments] = await Promise.all(GROW.map(q));
    if (S.user?.uid !== uid) return;
    const nb = rollBase(start, { purchases, sales, payments }, to);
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
export function cobroWaMessage({ name, balance, tasa = 0, tasaLabel = "la tasa", deuda = true, pm = false, tr = false, cobro = {} }) {
  const f2 = (n) => n.toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const b = Math.round(Math.max(0, Number(balance) || 0) * 100) / 100;
  const L = [`Hola ${String(name || "").trim()} 👋`];
  if (deuda && b > 0) L.push(`Te recuerdo que tienes pendiente *$${f2(b)}*` + (tasa > 0 ? ` (Bs ${f2(b * tasa)} a ${tasaLabel} de hoy)` : "") + ".");
  const c = cleanCobro(cobro);
  if (pm && hasPm(c)) { L.push("", "📲 *Pago Móvil*"); if (c.pm.banco) L.push(`Banco: ${c.pm.banco}`); if (c.pm.tel) L.push(`Teléfono: ${c.pm.tel}`); if (c.pm.ci) L.push(`Cédula: ${c.pm.ci}`); }
  if (tr && hasTr(c)) { L.push("", "🏦 *Transferencia*"); if (c.tr.banco) L.push(`Banco: ${c.tr.banco}`); if (c.tr.cuenta) L.push(`Cuenta: ${c.tr.cuenta}`); if (c.tr.titular) L.push(`Titular: ${c.tr.titular}`); if (c.tr.ci) L.push(`Cédula: ${c.tr.ci}`); }
  if ((pm || tr) && c.nota) L.push("", c.nota);
  L.push("", (pm || tr) ? "Cuando pagues me mandas el comprobante por aquí. ¡Gracias! 🙏" : "Cuando puedas me avisas. ¡Gracias! 🙏");
  return L.join("\n");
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
    S.fb = { auth, db, A: authMod, F: fsMod };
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
  S.data = { products: [], purchases: [], sales: [], customers: [], payments: [], expenses: [] };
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
  const uid = S.user.uid;
  S.cutoff = windowStart(Date.now()); S.base = null; S.old = null;
  for (const col of ["products", "purchases", "sales", "customers", "payments", "expenses"]) {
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
  const data = { app: "cuentas-de-ventas", version: 1, exportedAt: Date.now(), tasa: S.tasa, products: strip(D0.products), purchases: strip(D0.purchases), sales: strip(D0.sales), customers: strip(D0.customers), payments: strip(D0.payments), expenses: strip(D0.expenses) };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
  a.download = `cuentas-de-ventas-${dayKey(Date.now())}.json`;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
const WRITE_ACTS = new Set(["compra", "venta", "abono", "cliente", "borrar", "tasa", "gasto", "datos-pago"]);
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
  return `<button class="btn green-b small" data-act="plan" data-id="${esc(x.id)}" data-m="1">+1 mes</button><button class="btn green-b small" data-act="plan" data-id="${esc(x.id)}" data-m="3">+3 meses</button><button class="btn red-b small" data-act="plan" data-id="${esc(x.id)}" data-m="0">Quitar</button><button class="btn sec small" data-act="plan" data-id="${esc(x.id)}" data-m="-1">${x.free === true ? "Quitar gratis" : "💝 Gratis siempre"}</button><button class="btn sec small" data-act="precio" data-id="${esc(x.id)}">💲 Precio especial</button>`;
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

function renderWaiting() {
  const st = S.profile?.status;
  const blocked = st === "bloqueado";
  $app.innerHTML = `<div class="auth">${estiloFloat()}<div class="logo"><img src="icon-192.png" alt=""><h1>Cuentas de Ventas</h1></div>
    <div class="card center-msg">
      <div class="em">${blocked ? "🚫" : "⏳"}</div>
      <h2>${blocked ? "Tu acceso está bloqueado" : "Esperando aprobación"}</h2>
      <p class="note">${blocked ? "El administrador te quitó el acceso. Habla con él si crees que es un error." : `Hola ${esc(S.profile?.name || "")}, tu cuenta (<b>${esc(S.user.email)}</b>) ya está creada. Cuando el administrador te apruebe, esta pantalla se abrirá sola.`}</p>
      ${S.isAdmin ? `<button class="btn" data-act="tab" data-tab="admin">Abrir panel de admin</button><div class="gap"></div>` : ""}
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
  ${gananciaCard(t, per[S.period])}
  <div class="card"><h3>Últimos movimientos</h3>${historyList(calc, 6)}</div>
  <div class="card"><h3>📤 Compartir la app</h3><p class="note">Pásale el enlace o el QR a quien venda fiado. Tú la apruebas desde el panel 👑.</p><button class="btn" data-share>📤 Compartir la app</button></div>
  ${installBtn()}`;
}

function viewInventario(calc) {
  const items = Object.values(calc.prod).sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="card"><h2>🥐 Inventario</h2>
    ${items.length ? `<div class="list">${items.map((p) => `<div class="row"><div class="l"><div class="t">${esc(p.name)}</div>
      <div class="s">Compraste ${qtyFmt(p.bought)} · vendiste ${qtyFmt(p.sold)} · costo prom. ${usd(p.qty > 0 ? p.cost / p.qty : 0)}</div></div>
      <div class="r"><div class="a">${qtyFmt(p.qty)} quedan</div><div class="s">${money(Math.max(0, p.cost))}</div></div></div>`).join("")}</div>`
      : `<div class="empty">Todavía no hay productos. Toca <b>Comprar</b> en Inicio para anotar tu primera compra.</div>`}
  </div><button class="btn" data-act="compra">🛒 Anotar compra</button>`;
}

function viewFiados(calc) {
  const list = Object.values(calc.debts).sort((a, b) => b.balance - a.balance);
  const total = list.reduce((a, d) => a + Math.max(0, d.balance), 0);
  return `<div class="card hero"><div class="label">Te deben en total</div><div class="big">${usd(total)}</div><div class="sub">${S.tasa > 0 ? bs(total * S.tasa) : ""}</div>${S.old || baseReady() ? "" : `<div class="sub">⏳ Sumando lo de semanas anteriores… (necesita internet)</div>`}</div>
  <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h2 style="margin:0">📒 Clientes</h2><button class="btn small" data-act="cliente">+ Persona</button></div>
  <button class="btn small sec" data-act="datos-pago" style="margin-bottom:10px">💳 Mis datos de pago ${hasPm(S.cobro) || hasTr(S.cobro) ? "✅" : "(para cobrar por WhatsApp)"}</button>
  ${list.length ? `<div class="list">${list.map((d) => `<div class="row tap ${d.balance > 0.004 ? "fiado" : "sale"}" data-act="cliente-ver" data-id="${esc(d.id)}">
    <div class="l"><div class="t">${esc(d.name)}</div><div class="s">Fiado ${usd(d.fiado)} · pagó ${usd(d.paid)}</div></div>
    <div class="r">${d.balance > 0.004 ? `<div class="a red">Debe ${usd(d.balance)}</div><div class="s">${S.tasa > 0 ? bs(d.balance * S.tasa) : ""}</div>` : `<span class="tag g">Al día</span>`}</div></div>`).join("")}</div>`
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
  ].sort((a, b) => (b.x.at || 0) - (a.x.at || 0));
}
function opRow(o, calc, withDel) {
  const x = o.x;
  const del = withDel ? `<button class="del" data-act="borrar" data-k="${o.k}" data-id="${esc(x.id)}">borrar</button>` : "";
  if (o.k === "compra") {
    const tot = x.qty * x.unitCost;
    return `<div class="row buy"><div class="l"><div class="t"><span class="tag p">COMPRA</span>${esc(x.productName)}</div><div class="s">${qtyFmt(x.qty)} × ${usd(x.unitCost)} · ${whenFmt(x.at)} ${del}</div></div>
      <div class="r"><div class="a">−${usd(tot)}</div><div class="s">${bsRec(tot, x)}</div></div></div>`;
  }
  if (o.k === "gasto") {
    return `<div class="row buy"><div class="l"><div class="t"><span class="tag r">GASTO</span>${esc(x.note || "De la ganancia")}</div><div class="s">${whenFmt(x.at)} ${del}</div></div>
      <div class="r"><div class="a red">−${usd(x.amount)}</div><div class="s">${bsRec(x.amount, x)}</div></div></div>`;
  }
  if (o.k === "abono") {
    return `<div class="row pay"><div class="l"><div class="t"><span class="tag v">ABONO</span>${esc(x.customerName)}</div><div class="s">${x.full ? "Pagó todo · " : ""}${whenFmt(x.at)} ${del}</div></div>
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

function productOptions(selId) {
  const ps = [...S.data.products].sort((a, b) => a.name.localeCompare(b.name));
  return ps.map((p) => `<option value="${esc(p.id)}" ${p.id === selId ? "selected" : ""}>${esc(p.name)}</option>`).join("") + `<option value="__new">+ Producto nuevo…</option>`;
}
async function ensureProduct(selId, newName) {
  if (selId && selId !== "__new") return S.data.products.find((p) => p.id === selId);
  const name = newName.trim();
  if (!name) throw new Error("Escribe el nombre del producto.");
  const exist = S.data.products.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (exist) return exist;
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
    <div id="f-newwrap"><label class="f" for="f-new">Nombre del producto</label><input id="f-new" class="in" placeholder="Ej: Palmeritas"></div>
    <div class="two"><div>${numField("f-qty", "Cantidad", "Ej: 20")}</div><div>${numField("f-cost", "Costo c/u ($)", "Ej: 1,10")}</div></div>
    <div class="preview" id="f-prev">Escribe cantidad y costo para ver el total.</div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar compra</button>`);
  wireProductSelect();
  const prev = () => {
    const q = parseNum(val("f-qty")), c = parseNum(val("f-cost"));
    document.getElementById("f-prev").innerHTML = q > 0 && c >= 0 ? `Gastas: <b>${qtyFmt(q)} × ${usd(c)} = ${usd(q * c)}</b><br>En bolívares: <b>${bsOnly(q * c)}</b>` : "Escribe cantidad y costo para ver el total.";
  };
  document.getElementById("ov").addEventListener("input", prev);
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"); err.textContent = "";
    const q = parseNum(val("f-qty")), c = parseNum(val("f-cost"));
    if (!(q > 0)) return (err.textContent = "Escribe la cantidad.");
    if (!(c >= 0) || Number.isNaN(c)) return (err.textContent = "Escribe el costo de cada uno.");
    const btn = document.getElementById("f-ok"); btn.disabled = true;
    try {
      const p = await ensureProduct(val("f-prod"), val("f-new"));
      await S.fb.F.addDoc(userCol("purchases"), { productId: p.id, productName: p.name, qty: q, unitCost: c, tasa: S.tasa || null, at: Date.now(), createdAt: S.fb.F.serverTimestamp() });
      closeSheet(); toast(`Compra guardada: ${usd(q * c)}`);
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
  if (!S.data.products.length) { toast("Primero anota una compra para tener productos"); return sheetCompra(); }
  const calc = computeNow();
  openSheet(type === "fiado" ? "📒 Fiar" : "💵 Vender", `
    <div class="seg"><button data-ty="contado" class="g ${type === "contado" ? "on" : ""}">Contado</button><button data-ty="fiado" class="r ${type === "fiado" ? "on" : ""}">Fiado</button></div>
    <label class="f" for="f-prod">Producto</label><select id="f-prod" class="in">${productOptions(S.data.products[0]?.id)}</select>
    <div id="f-newwrap" class="hidden"><label class="f" for="f-new">Nombre del producto</label><input id="f-new" class="in"></div>
    <div id="f-stock" class="note" style="margin-top:4px"></div>
    <div class="two"><div>${numField("f-qty", "Cantidad", "Ej: 20")}</div><div>${numField("f-price", "Precio c/u ($)", "Ej: 2,50")}</div></div>
    <div id="f-custwrap" class="${type === "fiado" ? "" : "hidden"}">
      <label class="f" for="f-cust">¿A quién le fías?</label><select id="f-cust" class="in">${customerOptions(custId)}</select>
      <div id="f-cnewwrap"><label class="f" for="f-cnew">Nombre</label><input id="f-cnew" class="in" placeholder="Ej: Sra. Carmen">
        <label class="f" for="f-ctel">WhatsApp (opcional)</label><input id="f-ctel" class="in" type="tel" inputmode="tel" placeholder="0414-0000000"></div>
    </div>
    <div class="preview" id="f-prev"></div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar</button>`);
  let ty = type;
  wireProductSelect();
  const cs = document.getElementById("f-cust"), cw = document.getElementById("f-cnewwrap");
  const updC = () => cw.classList.toggle("hidden", cs.value !== "__new");
  cs.onchange = updC; updC();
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
    <div style="margin-top:8px"><button class="btn sec small" id="f-all">Pagó todo</button></div>
    <div class="preview" id="f-prev"></div>
    <div class="err" id="f-err"></div><button class="btn" id="f-ok">Guardar abono</button>`);
  const prev = () => {
    const d = calc.debts[val("f-cust")]; const a = parseNum(val("f-amt"));
    const rest = d ? d.balance - (a > 0 ? a : 0) : 0;
    document.getElementById("f-prev").innerHTML = d ? `Debe: <b>${usd(d.balance)}</b> · ${bsOnly(d.balance)}${a > 0 ? `<br>Después del abono queda: <b class="${rest > 0.004 ? "red" : "green"}">${rest > 0.004 ? usd(rest) : "¡Al día! ✅"}</b>${rest > 0.004 ? " · " + bsOnly(rest) : ""}` : ""}` : "";
  };
  document.getElementById("ov").addEventListener("input", prev);
  document.getElementById("f-cust").onchange = prev;
  document.getElementById("f-all").onclick = () => { const d = calc.debts[val("f-cust")]; document.getElementById("f-amt").value = fmt(d.balance); prev(); };
  prev();
  document.getElementById("f-ok").onclick = async () => {
    const err = document.getElementById("f-err"); err.textContent = "";
    const d = calc.debts[val("f-cust")]; const a = parseNum(val("f-amt"));
    if (!(a > 0)) return (err.textContent = "Escribe cuánto pagó.");
    if (a > d.balance + 0.004) return (err.textContent = `Debe solo ${usd(d.balance)}.`);
    const btn = document.getElementById("f-ok"); btn.disabled = true;
    try {
      await S.fb.F.addDoc(userCol("payments"), { customerId: d.id, customerName: d.name, amount: r2(a), full: Math.abs(a - d.balance) < 0.005, tasa: S.tasa || null, at: Date.now(), createdAt: S.fb.F.serverTimestamp() });
      closeSheet(); toast(Math.abs(a - d.balance) < 0.005 ? `${d.name} quedó al día ✅` : `Abono guardado: ${usd(a)}`);
    } catch (e) { btn.disabled = false; err.textContent = e.message || String(e); }
  };
}

function gananciaCard(t, perLabel) {
  const q = t.queda;
  return `<div class="card"><h3>💸 Ganancia que te queda · ${perLabel}</h3>
    <div class="list">
      <div class="row"><div class="l"><div class="t">Ganancia</div></div><div class="r"><div class="a ${t.ganancia >= 0 ? "green" : "red"}">${t.ganancia >= 0 ? "+" : "−"}${usd(Math.abs(t.ganancia))}</div></div></div>
      <div class="row"><div class="l"><div class="t">Gastado de la ganancia</div></div><div class="r"><div class="a red">−${usd(t.gastos)}</div></div></div>
      <div class="row"><div class="l"><div class="t"><b>Te queda de ganancia</b></div></div><div class="r"><div class="a ${q >= 0 ? "green" : "red"}"><b>${q >= 0 ? "" : "−"}${usd(Math.abs(q))}</b></div><div class="s">${bsOnly(q)}</div></div></div>
    </div>
    ${q < -0.004 ? `<p class="note red">Ojo: gastaste más de lo que ganaste. Estás tocando la plata de la mercancía.</p>` : ""}
    ${t.porCobrar > 0.004 ? `<p class="note">Todavía te deben ${usd(t.porCobrar)} de fiado. Parte de tu ganancia está ahí, así que no la gastes antes de cobrarla.</p>` : ""}
    <button class="btn sec" data-act="gasto">💸 Gasté de la ganancia</button></div>`;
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
    <div class="two"><button class="btn red-b" id="c-fiar">📒 Fiarle</button><button class="btn green-b" id="c-abono" ${d.balance > 0.004 ? "" : "disabled"}>💰 Abono</button></div>
    ${d.balance > 0.004 ? `<div class="gap"></div><button class="btn sec" id="c-wa">💬 Cobrar por WhatsApp</button>` : ""}
    <div class="gap"></div>${ops.length ? `<div class="list">${ops.map((o) => opRow(o, calc, false)).join("")}</div>` : `<div class="empty">Sin movimientos.</div>`}
    ${!S.old && S.base?.debts?.[id] ? `<div class="gap"></div><button class="btn sec" id="c-old">📜 Ver movimientos anteriores</button>` : ""}`);
  const co = document.getElementById("c-old"); if (co) co.onclick = async () => { co.disabled = true; co.textContent = "⏳ Cargando…"; try { await loadOld(); sheetClienteVer(id); } catch { co.disabled = false; co.textContent = "📜 Ver movimientos anteriores"; } };
  document.getElementById("c-fiar").onclick = () => sheetVenta("fiado", id);
  document.getElementById("c-abono").onclick = () => sheetAbono(id);
  document.getElementById("c-edit").onclick = (e) => { e.preventDefault(); if (readOnly()) return sheetPago(); sheetClienteEdit(id); };
  const cw = document.getElementById("c-wa"); if (cw) cw.onclick = () => sheetCobrarWa(id);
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
    <label class="f" for="w-msg">Mensaje (lo puedes cambiar)</label><textarea id="w-msg" class="in" rows="8"></textarea>
    ${c.phone ? `<p class="note">Se abre el chat de ${esc(c.phone)}.</p>` : `<p class="note">Esta persona no tiene WhatsApp guardado: WhatsApp te dejará elegir el contacto. <a href="#" id="w-addtel">Agregar su WhatsApp</a></p>`}
    <div class="err" id="f-err"></div><button class="btn" id="w-send">💬 Mandar por WhatsApp</button>`);
  const msgEl = document.getElementById("w-msg");
  const build = () => { msgEl.value = cobroWaMessage({ name: d.name, balance: d.balance, tasa: S.tasa, tasaLabel: S.rateSource === "manual" ? "la tasa" : RATE_SOURCES[S.rateSource].short, deuda: document.getElementById("w-deuda").checked, pm: document.getElementById("w-pm").checked, tr: document.getElementById("w-tr").checked, cobro: co }); };
  ["w-deuda", "w-pm", "w-tr"].forEach((k) => document.getElementById(k).onchange = build); build();
  document.getElementById("w-datos").onclick = () => { if (readOnly()) return sheetPago(); sheetDatosPago(() => sheetCobrarWa(id)); };
  const at = document.getElementById("w-addtel"); if (at) at.onclick = (e) => { e.preventDefault(); if (readOnly()) return sheetPago(); sheetClienteEdit(id); };
  document.getElementById("w-send").onclick = () => {
    const text = msgEl.value.trim(); if (!text) return (document.getElementById("f-err").textContent = "Escribe el mensaje.");
    const url = P.waLink(c.phone, text) || "https://wa.me/?text=" + encodeURIComponent(text);
    window.open(url, "_blank", "noopener");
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
      else if (a === "hist-full") { loadOld().catch(() => {}); }
      else if (a === "tasa") sheetTasa();
      else if (a === "rate-refresh") refreshRate({ manualClick: true });
      else if (a === "compra") sheetCompra();
      else if (a === "venta") sheetVenta(el.dataset.type);
      else if (a === "abono") sheetAbono();
      else if (a === "gasto") sheetGasto();
      else if (a === "cliente") sheetCliente();
      else if (a === "datos-pago") sheetDatosPago();
      else if (a === "cliente-ver") sheetClienteVer(el.dataset.id);
      else if (a === "pago") sheetPago();
      else if (a === "export-json") exportJson();
      else if (a === "plan") changePlan(el.dataset.id, Number(el.dataset.m));
      else if (a === "precio") sheetPrecio(el.dataset.id);
      else if (a === "borrar") {
        const col = { compra: "purchases", venta: "sales", fiado: "sales", abono: "payments", gasto: "expenses" }[el.dataset.k];
        if (!confirm("¿Borrar este movimiento? Las cuentas se recalculan.")) return;
        const x = (D()[col] || []).find((o) => o.id === el.dataset.id);
        try {
          await S.fb.F.deleteDoc(S.fb.F.doc(S.fb.db, "users", S.user.uid, col, el.dataset.id));
          if (S.old) S.old[col] = S.old[col].filter((o) => o.id !== el.dataset.id);
          // movimiento viejo: ya estaba dentro de la base → se recalcula desde cero (una sola vez)
          if (x && S.base && (x.at || 0) < S.base.asOf) { S.base = { ...S.base, reset: true }; S.fb.F.setDoc(settingsRef(), { base: { reset: true } }, { merge: true }).catch(() => {}); ensureBase(); }
          toast("Borrado");
        }
        catch (e) { toast("No se pudo borrar: " + (e.code || "")); }
      } else if (a === "st") {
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

export const __test = { S, render, loadOld, ensureBase, D };
boot();
