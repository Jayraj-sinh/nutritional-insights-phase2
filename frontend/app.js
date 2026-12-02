const API = window.APP_CONFIG.API_BASE;
const PAGE_SIZE = window.APP_CONFIG.PAGE_SIZE || 10;
const COLORS = ["#2563eb", "#16a34a", "#f59e0b", "#dc2626", "#9333ea", "#0891b2", "#db2777"];

const state = { diet: "all", page: 1, totalPages: 1, view: "recipes", charts: {}, dietColors: {} };
const $ = (id) => document.getElementById(id);
$("apiBase").textContent = API;

async function callApi(path, params = {}) {
  const url = new URL(`${API}/${path}`);
  Object.entries(params).forEach(([k, v]) => v !== undefined && v !== null && url.searchParams.set(k, v));
  const t0 = performance.now();
  const res = await fetch(url);
  const body = await res.json();
  const roundTrip = Math.round(performance.now() - t0);
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  updateMeta(body.metadata, roundTrip, body.record_count ?? body.total_records);
  return body;
}

function updateMeta(meta, roundTrip, records) {
  if (!meta) return;
  $("metaExec").textContent = `${meta.execution_time_ms} ms`;
  $("metaExec").title = `Browser round-trip: ${roundTrip} ms`;
  if (records !== undefined) $("metaRecords").textContent = Number(records).toLocaleString();
  $("metaSource").textContent = meta.data_source;
  $("metaUpdated").textContent = new Date(meta.generated_at).toLocaleString();
  $("metaStatus").textContent = `OK · round-trip ${roundTrip} ms${meta.loaded_from_blob_this_call ? " · fresh blob read" : " · cached"}`;
  $("metaStatus").classList.remove("error");
}

function showError(err) {
  $("metaStatus").textContent = `Error: ${err.message}`;
  $("metaStatus").classList.add("error");
  $("results").innerHTML = `<p class="error">Could not reach the Azure Function: ${err.message}</p>`;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const colorFor = (diet) => state.dietColors[diet] || "#6b7280";

/* ---------- charts ---------- */
function drawChart(id, config) {
  if (state.charts[id]) state.charts[id].destroy();
  state.charts[id] = new Chart($(id), config);
}

function renderCharts(d) {
  drawChart("barChart", {
    type: "bar",
    data: {
      labels: d.bar_chart.labels.map(cap),
      datasets: [
        { label: "Protein (g)", data: d.bar_chart.protein, backgroundColor: "#2563eb" },
        { label: "Carbs (g)", data: d.bar_chart.carbs, backgroundColor: "#16a34a" },
        { label: "Fat (g)", data: d.bar_chart.fat, backgroundColor: "#f59e0b" },
      ],
    },
    options: { maintainAspectRatio: false, plugins: { legend: { labels: { boxWidth: 12 } } } },
  });

  const byDiet = {};
  d.scatter_plot.forEach((p) => (byDiet[p.diet] ||= []).push({ x: p.protein, y: p.carbs }));
  // a few extreme recipes squash the plot; zoom the axes to the 98th percentile
  const p98 = (vals) => { const s = [...vals].sort((a, b) => a - b); return Math.ceil(s[Math.floor(s.length * 0.98)] || 0); };
  const xMax = p98(d.scatter_plot.map((p) => p.protein));
  const yMax = p98(d.scatter_plot.map((p) => p.carbs));
  drawChart("scatterChart", {
    type: "scatter",
    data: {
      datasets: Object.entries(byDiet).map(([diet, pts]) => ({
        label: cap(diet), data: pts, backgroundColor: colorFor(diet) + "99", pointRadius: 3,
      })),
    },
    options: {
      maintainAspectRatio: false,
      plugins: { legend: { labels: { boxWidth: 10 } } },
      scales: {
        x: { min: 0, max: xMax || undefined, title: { display: true, text: "Protein (g)" } },
        y: { min: 0, max: yMax || undefined, title: { display: true, text: "Carbs (g) – axes cut at 98th percentile" } },
      },
    },
  });

  drawChart("pieChart", {
    type: "pie",
    data: {
      labels: d.pie_chart.labels.map(cap),
      datasets: [{ data: d.pie_chart.values, backgroundColor: d.pie_chart.labels.map(colorFor) }],
    },
    options: { maintainAspectRatio: false, plugins: { legend: { position: "right", labels: { boxWidth: 12 } } } },
  });

  renderHeatmap(d.heatmap);
}

function renderHeatmap({ labels, matrix }) {
  const color = (v) => {
    const a = Math.min(Math.abs(v), 1);
    return v >= 0 ? `rgba(37,99,235,${0.12 + a * 0.88})` : `rgba(220,38,38,${0.12 + a * 0.88})`;
  };
  let html = `<div></div>${labels.map((l) => `<div class="hm-label">${l}</div>`).join("")}`;
  matrix.forEach((row, i) => {
    html += `<div class="hm-label">${labels[i]}</div>`;
    row.forEach((v) => {
      html += `<div class="hm-cell" style="background:${color(v)};color:${Math.abs(v) > 0.5 ? "#fff" : "#111"}" title="r = ${v}">${v.toFixed(2)}</div>`;
    });
  });
  html += `<div class="hm-legend"><span>−1 (negative)</span><span>Pearson r</span><span>+1 (positive)</span></div>`;
  $("heatmap").innerHTML = html;
}

/* ---------- data loaders ---------- */
async function loadInsights(refresh = false) {
  const d = await callApi("insights", { diet: state.diet, refresh: refresh ? "true" : undefined });
  if (!Object.keys(state.dietColors).length) {
    d.diet_types.forEach((t, i) => (state.dietColors[t] = COLORS[i % COLORS.length]));
    populateDietOptions(d.diet_types);
  }
  renderCharts(d);
  return d;
}

function populateDietOptions(types) {
  $("dietSelect").innerHTML =
    `<option value="all">All Diet Types</option>` + types.map((t) => `<option value="${t}">${cap(t)}</option>`).join("");
  $("dietList").innerHTML = types.map((t) => `<option value="${cap(t)}">`).join("");
}

async function loadRecipes() {
  state.view = "recipes";
  const d = await callApi("recipes", { diet: state.diet, page: state.page, page_size: PAGE_SIZE });
  state.totalPages = d.total_pages;
  state.page = d.page;
  const rows = d.recipes
    .map((r) => `<tr><td>${r.Recipe_name}</td><td>${cap(r.Diet_type)}</td><td>${r.Cuisine_type ? cap(r.Cuisine_type) : "–"}</td><td>${r.Protein}</td><td>${r.Carbs}</td><td>${r.Fat}</td></tr>`)
    .join("");
  $("results").innerHTML = `
    <p class="muted">Recipes ${state.diet === "all" ? "(all diets)" : "– " + cap(state.diet)} · page ${d.page} of ${d.total_pages} · ${d.total_records.toLocaleString()} total</p>
    <table><thead><tr><th>Recipe</th><th>Diet</th><th>Cuisine</th><th>Protein (g)</th><th>Carbs (g)</th><th>Fat (g)</th></tr></thead><tbody>${rows}</tbody></table>`;
  renderPagination();
}

async function showInsightsSummary() {
  state.view = "insights";
  const d = await loadInsights();
  const rows = d.bar_chart.labels
    .map((l, i) => `<tr><td>${cap(l)}</td><td>${d.bar_chart.protein[i]}</td><td>${d.bar_chart.carbs[i]}</td><td>${d.bar_chart.fat[i]}</td><td>${d.pie_chart.values[d.pie_chart.labels.indexOf(l)] ?? "–"}</td></tr>`)
    .join("");
  const top = d.top_protein_recipes.map((r) => `<li><b>${cap(r.Diet_type)}:</b> ${r.Recipe_name} (${r.Protein.toFixed(1)} g protein)</li>`).join("");
  $("results").innerHTML = `
    <p class="muted">Average macronutrients by diet type (g per recipe)</p>
    <table><thead><tr><th>Diet</th><th>Protein</th><th>Carbs</th><th>Fat</th><th>Recipes</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="muted" style="margin-top:14px">Highest-protein recipe per diet</p><ul>${top}</ul>`;
  $("pagination").innerHTML = "";
}

async function showClusters() {
  state.view = "clusters";
  const d = await callApi("clusters", { diet: state.diet, k: 3 });
  const cards = d.clusters
    .map((c) => `<div class="cluster"><h4>Cluster ${c.cluster}: ${c.label}</h4>
      <div>${c.size.toLocaleString()} recipes</div>
      <div class="muted">Centroid – P ${c.centroid.protein} g · C ${c.centroid.carbs} g · F ${c.centroid.fat} g</div>
      <div class="muted">${Object.entries(c.diet_mix).map(([k, v]) => `${cap(k)} ${v}`).join(" · ")}</div></div>`)
    .join("");
  $("results").innerHTML = `<p class="muted">K-means (k = ${d.k}) on standardised protein/carbs/fat</p><div class="cluster-grid">${cards}</div>`;
  $("pagination").innerHTML = "";
}

/* ---------- pagination ---------- */
function renderPagination() {
  const { page, totalPages } = state;
  const btn = (label, target, opts = {}) =>
    `<button data-page="${target}" class="${opts.active ? "active" : ""}" ${opts.disabled ? "disabled" : ""}>${label}</button>`;
  const start = Math.max(1, Math.min(page - 2, totalPages - 4));
  const end = Math.min(totalPages, start + 4);
  let html = btn("Previous", page - 1, { disabled: page <= 1 });
  for (let p = start; p <= end; p++) html += btn(p, p, { active: p === page });
  html += btn("Next", page + 1, { disabled: page >= totalPages });
  $("pagination").innerHTML = html;
}

$("pagination").addEventListener("click", (e) => {
  const p = Number(e.target.dataset.page);
  if (!p) return;
  state.page = p;
  run(loadRecipes);
});

/* ---------- controls ---------- */
async function run(fn, button) {
  if (button) button.disabled = true;
  try { await fn(); } catch (err) { showError(err); } finally { if (button) button.disabled = false; }
}

function setDiet(diet) {
  state.diet = diet;
  state.page = 1;
  $("dietSelect").value = diet;
  run(async () => {
    await loadInsights();
    if (state.view === "clusters") await showClusters();
    else if (state.view === "insights") await showInsightsSummary();
    else await loadRecipes();
  });
}

$("dietSelect").addEventListener("change", (e) => { $("searchDiet").value = ""; setDiet(e.target.value); });
$("searchDiet").addEventListener("change", (e) => {
  const q = e.target.value.trim().toLowerCase();
  const match = Object.keys(state.dietColors).find((t) => t.startsWith(q));
  setDiet(q === "" ? "all" : match || q);
});
$("refreshBtn").addEventListener("click", (e) => run(() => loadInsights(true), e.currentTarget));
$("btnInsights").addEventListener("click", (e) => run(showInsightsSummary, e.currentTarget));
$("btnRecipes").addEventListener("click", (e) => { state.page = 1; run(loadRecipes, e.currentTarget); });
$("btnClusters").addEventListener("click", (e) => run(showClusters, e.currentTarget));

// initial load
run(async () => { await loadInsights(); await loadRecipes(); });
