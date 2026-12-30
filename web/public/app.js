import { TEXT } from "/text.js";

const $ = (id) => document.getElementById(id);
let lang = navigator.language.startsWith("pt") ? "pt" : "en";
let t = TEXT[lang];
let pool = null;    // configuração lida
let candidate = null;  // { token, price } de quem ainda não está no pool
let report = null;  // { data, bytes, hash, record }

/** Texto de um erro da API, na língua atual. */
function errorText(e) {
  const text = t.errors[e?.code] ?? t.errors.internal;
  if (typeof text === "string") return text;
  return text({ ...e, amount: number(e.amount), cap: number(e.cap) });
}

/** Cria um elemento. Texto vindo da rede entra sempre como texto, nunca como HTML. */
function el(tag, props = {}, ...children) {
  const { data, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  Object.assign(node.dataset, data);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

const locale = () => (lang === "pt" ? "pt-BR" : "en-US");
const number = (v) => Number(v).toLocaleString(locale(), { maximumFractionDigits: 0 });
const usd = (v) => `US$ ${number(v)}`;
const price = (v) => `US$ ${Number(v).toLocaleString(locale(), { maximumFractionDigits: 7 })}`;
const percent = (v) => Number(v).toLocaleString(locale(), { style: "percent", maximumFractionDigits: 1 });

function status(text, error = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", error);
}

async function request(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error(t.offline);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));  // um proxy pode responder com HTML
    throw new Error(errorText(body.error));
  }
  return response;
}

/** Trava os botões e mostra o andamento enquanto `work` roda. */
async function busy(message, work) {
  const buttons = document.querySelectorAll("main button");
  buttons.forEach((b) => { b.disabled = true; });
  status(message);
  try {
    await work();
    status("");
  } catch (e) {
    status(e.message, true);
    $("status").scrollIntoView({ block: "nearest" });
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

/** Lê o pool; `added` é o token que a pessoa quer testar antes de listar. */
const loadPool = (url, added = null) => busy(t.reading, async () => {
  pool = await (await request(url)).json();
  candidate = added;
  report = null;
  $("pool").value = pool.pool;
  $("network").value = pool.network;
  renderAssets();
  renderReport();
});

function table(head, rows) {
  return el("div", { className: "scroll" }, el("table", {},
    el("thead", {}, el("tr", {}, ...head.map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, ...rows)));
}

function renderAssets() {
  const box = $("assets");
  box.hidden = !pool;
  if (!pool) return;
  const factorOf = (r) => r.config.c_factor / 1e7;
  const testable = pool.reserves.filter((r) => r.candidate || r.powers && (r.powers.authRequired || r.powers.authRevocable || r.powers.clawbackEnabled || r.poolBalance?.clawback));
  // Começa pelo token que a pessoa acrescentou ou pelo caso mais grave: confiscável e já aceito como garantia.
  const first = testable.find((r) => r.candidate) ?? [...testable].sort((a, b) =>
    (Number(b.poolBalance?.clawback ?? false) - Number(a.poolBalance?.clawback ?? false)) || factorOf(b) - factorOf(a))[0];

  const clawback = (r) => {
    const now = r.poolBalance ? r.poolBalance.clawback : r.powers.clawbackEnabled;
    return now ? t.yes : r.powers.clawbackEnabled ? t.onlyNew : t.no;
  };
  const rows = pool.reserves.map((r) => el("tr", {},
    el("td", {}, testable.includes(r)
      ? el("label", {}, el("input", { type: "radio", name: "asset", value: r.asset, checked: r === first }), r.code)
      : r.code),
    el("td", {}, r.candidate ? t.notInPool : factorOf(r) ? percent(factorOf(r)) : t.no),
    el("td", {}, r.powers ? (r.powers.authRevocable ? t.yes : t.no) : t.noIssuer),
    el("td", {}, r.powers ? clawback(r) : t.noIssuer),
    el("td", {}, r.powers ? (r.powers.authRequired ? t.yes : t.no) : t.noIssuer)));

  box.replaceChildren(
    el("h2", {}, t.assetsTitle(pool.name)),
    el("p", { className: "note" }, first ? t.assetsHelp : t.noAsset),
    table([t.colAsset, t.colFactor, t.colFreeze, t.colClawback, t.colApproval], rows));
  box.append(candidateForm());
  if (!first) return;

  const factor = el("input", { id: "factor", type: "number", min: 1, max: 100, step: "any", required: true });
  const debt = el("select", { id: "debt" });
  const size = el("input", { id: "size", type: "number", min: 100, max: 1e9, step: 1, value: 100000, required: true });
  const pick = () => {
    const r = pool.reserves.find((x) => x.asset === box.querySelector("[name=asset]:checked").value);
    // Sem fator no pool, sugere 75%: é o caso de quem avalia listar o token.
    factor.value = factorOf(r) ? +(factorOf(r) * 100).toFixed(5) : 75;
    const options = pool.reserves.filter((x) => x !== r && x.config.l_factor > 0);
    debt.replaceChildren(...options.map((x) => el("option", { value: x.asset, selected: x.code === "USDC" }, x.code)));
  };
  box.querySelectorAll("[name=asset]").forEach((i) => i.addEventListener("change", pick));
  pick();
  const form = el("form", { className: "options" },
    el("label", {}, t.factorLabel, factor), el("label", {}, t.debtLabel, debt), el("label", {}, t.sizeLabel, size),
    el("button", { type: "submit" }, t.run));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    simulate(box.querySelector("[name=asset]:checked").value, debt.value, Number(size.value), Number(factor.value) / 100);
  });
  box.append(form);
}

function candidateForm() {
  const token = el("input", { required: true, pattern: "\\s*[A-Za-z0-9]{1,12}:G[A-Z2-7]{55}\\s*", spellcheck: false, autocomplete: "off", placeholder: "CODE:G…", value: candidate?.token ?? "" });
  const price = el("input", { type: "number", min: 0.0000001, max: 999999999, step: "any", required: true, value: candidate?.price ?? "" });
  const form = el("form", { className: "options" },
    el("label", {}, t.candidateLabel, token), el("label", {}, t.priceLabel, price),
    el("button", { type: "submit", className: "quiet" }, t.addCandidate));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const added = { token: token.value.trim(), price: price.value };
    loadPool(`/api/pool?${new URLSearchParams({ network: pool.network, pool: pool.pool, candidate: added.token, price: added.price })}`, added);
  });
  return el("details", { open: Boolean(candidate) || !pool.reserves.some((r) => r.powers) },
    el("summary", {}, t.candidateTitle), el("p", { className: "note" }, t.candidateHelp), form);
}

const simulate = (asset, debt, sizeUsd, cFactor) => busy(t.simulating, async () => {
  const options = {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ network: pool.network, pool: pool.pool, asset, debt, sizeUsd, cFactor, ...(candidate && { candidate: candidate.token, price: candidate.price }) }),
  };
  const response = await request("/api/simulate", options);
  const bytes = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  report = {
    bytes, data: JSON.parse(new TextDecoder().decode(bytes)), record: null,
    hash: [...digest].map((b) => b.toString(16).padStart(2, "0")).join(""),
  };
  renderReport();
  $("report").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  const current = report;
  if (Math.max(...report.data.scenarios.map(loss)) > 0) {
    request("/api/cap", options).then((r) => r.json(), () => null).then((cap) => {
      current.cap = cap;
      if (report === current) $("cap").replaceChildren(...capText(cap));
    });
  }
  request(`/api/record?hash=${report.hash}`).then((r) => r.json(), () => ({ failed: true })).then((record) => {
    current.record = record;
    if (report === current) $("record").textContent = recordText(record);
  });
});

function recordText(r) {
  if (!r) return "";
  if (r.failed) return t.recordFailed;
  if (!r.available) return t.recordUnavailable;
  if (!r.record) return t.recordMissing;
  return t.recordFound(new Date(r.record.timestamp * 1000).toLocaleString(locale()), r.registry);
}

function capText(cap) {
  if (!cap) return [];
  const { kind, sizeUsd, tokens, worstLossUsd } = cap.suggestion;
  if (kind === "not_needed") return [];
  const { collateral, cFactor } = report.data.test;
  const values = {
    asset: collateral, size: usd(sizeUsd), tokens: number(tokens), loss: usd(worstLossUsd),
    backstop: usd(cap.backstopAvailableUsd), factor: percent(cFactor),
  };
  return [el("h3", {}, t.capTitle), el("p", {}, t.caps[kind](values)), kind === "no_safe_size" ? "" : el("p", { className: "note" }, t.capNote)];
}

const loss = (s) => (s.outcome ? Number(s.outcome.carefulLiquidator.badDebtUsd) : 0);

function failureText(name, buyer) {
  const error = name === "liquidator_cannot_exit" ? buyer.withdrawError : null;
  return error ? `${t.failures[name]} ${t.refusals[error.match(/#\d+/)?.[0]] ?? error}` : t.failures[name];
}

function renderScenario(s) {
  const title = el("h3", {}, t.events[s.event]);
  if (!s.applies) {
    return el("li", {}, title, el("span", { className: "badge" }, t.skipped), el("p", {}, t.skips[s.reason]));
  }
  const o = s.outcome;
  const failed = o.failures.length > 0;
  const buyer = o.carefulLiquidator;
  const rows = [
    ["gap", number(o.books.gap)],
    ["extra", o.extraBorrow.accepted ? number(o.extraBorrow.amount) : t.no],
    ["debt", number(buyer.debt)], ["paid", number(buyer.paid)], ["wait", number(buyer.filledAfterLedgers)],
    ["naive", number(o.trustingLiquidator.profitUsd)],
    ["holder", t.of(number(buyer.collateralHolder.withdrawn), number(buyer.collateralHolder.owed))],
  ].map(([key, value]) => el("tr", {}, el("td", {}, t.rows[key]), el("td", { className: "num" }, value)));
  return el("li", {}, title,
    el("span", { className: `badge ${failed ? "fail" : "pass"}` }, failed ? t.fail : t.pass),
    el("p", {}, loss(s) > 0 ? t.lossText(usd(loss(s))) : failed ? "" : t.controlOk),
    el("details", {}, el("summary", {}, t.numbers),
      failed ? el("ul", {}, ...o.failures.map((f) => el("li", {}, failureText(f, buyer)))) : null,
      el("div", { className: "scroll" }, el("table", {}, el("tbody", {}, ...rows)))));
}

function renderReport() {
  const box = $("report");
  box.hidden = !report;
  if (!report) return;
  const { subject, test, scenarios, limits } = report.data;
  const worst = Math.max(...scenarios.map(loss));
  const threats = scenarios.filter((s) => s.event !== "control");
  const verdict = worst > 0 ? t.verdictBad(test.collateral, usd(worst))
    : threats.some((s) => s.applies) ? t.verdictOk(test.collateral) : t.verdictNone(test.collateral);
  const adjustment = (a) => t.adjustments[a.kind](
    a.kind === "collateral_factor" ? { ...a, pool: percent(a.pool), test: percent(a.test) }
      : a.kind === "token_not_in_pool" ? { ...a, price: price(a.priceUsd) } : a);
  const save = el("button", { type: "button", className: "quiet" }, t.download);
  save.addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([report.bytes], { type: "application/json" }));
    el("a", { href: url, download: `simulado-${test.collateral}-${report.hash.slice(0, 8)}.json` }).click();
    URL.revokeObjectURL(url);
  });
  box.replaceChildren(...[
    el("h2", {}, verdict),
    el("p", {}, `${t.setup(usd(test.borrowerCollateralUsd), percent(test.cFactor))} ${t.backstop(usd(subject.backstopUsd))}${worst > Number(subject.backstopUsd) ? ` ${t.notCovered}` : ""}`),
    subject.sameContract ? null : el("p", { className: "error" }, t.differentContract),
    el("ul", { className: "scenarios" }, ...scenarios.map(renderScenario)),
    el("div", { id: "cap" }, ...capText(report.cap)),
    test.adjustments.length ? el("details", { open: true }, el("summary", {}, t.adjustmentsTitle),
      el("ul", {}, ...test.adjustments.map((a) => el("li", {}, adjustment(a))))) : null,
    el("details", {}, el("summary", {}, t.limitsTitle), el("ul", {}, ...limits.map((l) => el("li", {}, t.limits[l])))),
    el("h3", {}, t.proofTitle),
    el("p", { className: "note" }, t.proof),
    el("p", {}, el("code", {}, report.hash)),
    el("p", { id: "record", className: "note" }, recordText(report.record)),
    save,
  ].filter(Boolean));
}

function renderLanguage() {
  t = TEXT[lang];
  document.documentElement.lang = lang === "pt" ? "pt-BR" : "en";
  document.title = t.name;
  document.querySelectorAll("[data-t]").forEach((n) => { n.textContent = t[n.dataset.t]; });
  $("lang").textContent = t.otherLanguage;
  status("");
  renderAssets();
  renderReport();
}

$("lang").addEventListener("click", () => { lang = lang === "pt" ? "en" : "pt"; renderLanguage(); });
$("read").addEventListener("submit", (e) => {
  e.preventDefault();
  loadPool(`/api/pool?${new URLSearchParams({ network: $("network").value, pool: $("pool").value.trim() })}`);
});
$("example").addEventListener("click", () => loadPool("/api/example"));
renderLanguage();
