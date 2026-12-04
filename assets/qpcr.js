/* OD3 Lab qPCR tools. Plate analysis of an instrument export, plus a manual 2^-ddCt calculator. */
(function () {
  "use strict";

  // ---------- shared helpers ----------
  function $(id) { return document.getElementById(id); }
  function num(v) {
    if (v == null) return NaN;
    if (typeof v === "number") return isFinite(v) ? v : NaN;
    var s = String(v).trim();
    if (!s) return NaN;
    if (/^(undetermined|undet|n\/?a|nan|-|no ct|no cq)$/i.test(s)) return NaN;
    var n = parseFloat(s.replace(",", "."));
    return isFinite(n) ? n : NaN;
  }
  function fmt(x, n) { return isFinite(x) ? x.toFixed(n) : ""; }
  function sig(x) {
    if (!isFinite(x)) return "";
    var a = Math.abs(x);
    if (a === 0) return "0";
    if (a >= 1000 || a < 0.001) return x.toExponential(2);
    return x.toPrecision(4).replace(/\.?0+$/, "");
  }
  function mean(a) { return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : NaN; }
  function sd(a) {
    if (a.length < 2) return NaN;
    var m = mean(a);
    return Math.sqrt(a.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / (a.length - 1));
  }
  function natcmp(a, b) {
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  // ---------- plate analysis ----------
  var HK_RE = /^(gapdh|actb|act-?b|b-?actin|beta-?actin|18s|rna18s|rn18s|rplp0|rpl13a|hprt1?|b2m|tbp|ppia|ubc|sdha|ywhaz|tubb|ef1a|eef1a1?)$/i;
  var CAL_RE = /^(control|ctrl|ctl|mock|untreated|uninfected|uninf|vehicle|veh|naive|sham|baseline|normal|wild-?type|wt|negative control|neg control|unstimulated|unstim|parental|dmso|pbs|scrambled|scramble|scr|no|none|0h|t0|d0|day 0)$/i;
  var NTC_RE = /(no[\s_\-]*cdna|no[\s_\-]*template|^ntc$|^nac$|^water$|^blank$|^h2o$|no[\s_\-]*rt)/i;

  var plate = null; // {rows:[{sample,target,ct}], samples:[], targets:[], undet:n, skipped:n}

  function findTable(aoa) {
    for (var i = 0; i < aoa.length; i++) {
      var r = (aoa[i] || []).map(function (v) { return String(v == null ? "" : v).trim().toLowerCase(); });
      var si = -1, ti = -1, ci = -1;
      for (var j = 0; j < r.length; j++) {
        var h = r[j];
        if (si < 0 && (h === "sample name" || h === "sample" || h === "sample id")) si = j;
        if (ti < 0 && (h === "target name" || h === "target" || h === "detector name" || h === "detector" || h === "gene" || h === "gene name" || h === "assay")) ti = j;
        if (ci < 0 && (h === "ct" || h === "cq" || h === "crt" || h === "c_t" || h === "ct value" || h === "cq value" || h === "cp" || h === "ct (drn)")) ci = j;
      }
      if (si >= 0 && ti >= 0 && ci >= 0) return { row: i, si: si, ti: ti, ci: ci };
    }
    return null;
  }

  function readWorkbook(wb) {
    var names = wb.SheetNames.slice();
    names.sort(function (a, b) {
      var ra = /result/i.test(a) ? 0 : 1, rb = /result/i.test(b) ? 0 : 1;
      return ra - rb;
    });
    for (var k = 0; k < names.length; k++) {
      var ws = wb.Sheets[names[k]];
      if (!ws) continue;
      var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
      var hit = findTable(aoa);
      if (!hit) continue;
      var rows = [], undet = 0, skipped = 0;
      for (var i = hit.row + 1; i < aoa.length; i++) {
        var r = aoa[i] || [];
        var s = r[hit.si], t = r[hit.ti], c = r[hit.ci];
        if (s == null || String(s).trim() === "") continue;
        if (t == null || String(t).trim() === "") continue;
        var ct = num(c);
        if (!isFinite(ct)) {
          if (c != null && String(c).trim() !== "") undet++; else skipped++;
          continue;
        }
        rows.push({ sample: String(s).trim(), target: String(t).trim(), ct: ct });
      }
      if (rows.length) {
        return { rows: rows, sheet: names[k], undet: undet, skipped: skipped };
      }
    }
    return null;
  }

  function buildPlate(parsed) {
    var samples = [], targets = [], seenS = {}, seenT = {};
    parsed.rows.forEach(function (r) {
      if (!seenS[r.sample]) { seenS[r.sample] = 1; samples.push(r.sample); }
      if (!seenT[r.target]) { seenT[r.target] = 1; targets.push(r.target); }
    });
    samples.sort(natcmp); targets.sort(natcmp);
    parsed.samples = samples; parsed.targets = targets;
    return parsed;
  }

  function pickDefaults() {
    var hk = plate.targets.filter(function (t) { return HK_RE.test(t); })[0] || plate.targets[0];
    var cands = plate.samples.filter(function (s) { return !NTC_RE.test(s); });
    var cal = cands.filter(function (s) { return CAL_RE.test(s); })[0];
    if (!cal) cal = cands.filter(function (s) { return /control|ctrl|mock|untreat|uninfect|vehicle/i.test(s); })[0];
    if (!cal) cal = cands[0] || plate.samples[0];
    return { hk: hk, cal: cal };
  }

  function sel(id, items, chosen) {
    var e = $(id);
    e.innerHTML = items.map(function (x) {
      return '<option value="' + esc(x) + '"' + (x === chosen ? " selected" : "") + ">" + esc(x) + "</option>";
    }).join("");
  }

  function sampleChips() {
    var box = $("qp-samples");
    box.innerHTML = plate.samples.map(function (s, i) {
      var off = NTC_RE.test(s);
      return '<label class="chip"><input type="checkbox" data-s="' + esc(s) + '"' + (off ? "" : " checked") + "> " + esc(s) + "</label>";
    }).join("");
    box.addEventListener("change", compute);
  }

  function activeSamples() {
    var on = [];
    [].forEach.call($("qp-samples").querySelectorAll("input[type=checkbox]"), function (c) {
      if (c.checked) on.push(c.getAttribute("data-s"));
    });
    return on;
  }

  var result = null;

  function compute() {
    if (!plate) return;
    var hk = $("qp-hk").value, cal = $("qp-cal").value, sdmode = $("qp-sdmode").value;
    var samples = activeSamples();
    if (samples.indexOf(cal) < 0 && samples.length) {
      // calibrator must be included
      [].forEach.call($("qp-samples").querySelectorAll("input[type=checkbox]"), function (c) {
        if (c.getAttribute("data-s") === cal) c.checked = true;
      });
      samples = activeSamples();
    }
    var targets = plate.targets.slice().sort(function (a, b) {
      if (a === hk) return -1; if (b === hk) return 1; return natcmp(a, b);
    });

    var byTS = {};
    plate.rows.forEach(function (r) {
      var k = r.target + "\u0000" + r.sample;
      (byTS[k] = byTS[k] || []).push(r.ct);
    });
    function cell(t, s) { return byTS[t + "\u0000" + s] || []; }

    var M = {}, SD = {}, N = {};
    targets.forEach(function (t) {
      M[t] = {}; SD[t] = {}; N[t] = {};
      samples.forEach(function (s) {
        var v = cell(t, s);
        M[t][s] = v.length ? mean(v) : NaN;
        SD[t][s] = sd(v);
        N[t][s] = v.length;
      });
    });

    var D = {}, DS = {}, P = {}, PS = {}, NZ = {}, NS = {};
    targets.forEach(function (t) {
      D[t] = {}; DS[t] = {}; P[t] = {}; PS[t] = {};
      samples.forEach(function (s) {
        D[t][s] = M[t][s] - M[hk][s];
        DS[t][s] = sdmode === "prop"
          ? Math.sqrt(SD[t][s] * SD[t][s] + SD[hk][s] * SD[hk][s])
          : SD[t][s] - SD[hk][s];
        P[t][s] = Math.pow(2, -D[t][s]);
        PS[t][s] = Math.pow(2, -DS[t][s]);
      });
    });
    targets.forEach(function (t) {
      NZ[t] = {}; NS[t] = {};
      samples.forEach(function (s) {
        NZ[t][s] = P[t][s] / P[t][cal];
        NS[t][s] = PS[t][s] / PS[t][cal];
      });
    });

    result = { hk: hk, cal: cal, samples: samples, targets: targets, M: M, SD: SD, N: N, D: D, DS: DS, P: P, PS: PS, NZ: NZ, NS: NS, sdmode: sdmode };
    render();
  }

  function matrix(title, hint, mv, sv, fm) {
    var r = result, h = '<h3 class="mx-h">' + esc(title) + "</h3>";
    if (hint) h += '<p class="mx-hint">' + hint + "</p>";
    h += '<div class="scroll-x"><table class="mx"><thead><tr><th rowspan="2" class="stick">Target</th>';
    r.samples.forEach(function (s) {
      h += '<th colspan="2"' + (s === r.cal ? ' class="cal"' : "") + ">" + esc(s) + (s === r.cal ? " <span class='tag'>calibrator</span>" : "") + "</th>";
    });
    h += "</tr><tr>";
    r.samples.forEach(function () { h += "<th>Mean</th><th>SD</th>"; });
    h += "</tr></thead><tbody>";
    r.targets.forEach(function (t) {
      h += "<tr><th class='stick'>" + esc(t) + (t === r.hk ? " <span class='tag'>reference</span>" : "") + "</th>";
      r.samples.forEach(function (s) {
        h += "<td>" + fm(mv[t][s]) + "</td><td class='muted-cell'>" + fm(sv[t][s]) + "</td>";
      });
      h += "</tr>";
    });
    return h + "</tbody></table></div>";
  }

  function render() {
    var r = result, f2 = function (x) { return fmt(x, 3); }, fs = sig;
    var html = "";
    html += matrix("Mean Ct values", "Mean and standard deviation of the technical replicates for each sample and target.", r.M, r.SD, f2);
    html += matrix("ΔCt", "Target Ct minus " + esc(r.hk) + " Ct, within each sample.", r.D, r.DS, f2);
    html += matrix("2^(-ΔCt)", "Expression relative to " + esc(r.hk) + ".", r.P, r.PS, fs);
    html += matrix("Normalized 2^(-ΔCt)", "Each value divided by the " + esc(r.cal) + " column. This is the fold change.", r.NZ, r.NS, fs);
    $("qp-out").innerHTML = html;

    var reps = [], low = [];
    r.targets.forEach(function (t) {
      r.samples.forEach(function (s) {
        var n = r.N[t][s];
        if (n === 0) low.push(t + " / " + s);
        else if (n === 1) reps.push(t + " / " + s);
      });
    });
    var w = [];
    if (low.length) w.push("No usable Ct for " + low.length + " combination" + (low.length === 1 ? "" : "s") + ": " + low.slice(0, 6).join(", ") + (low.length > 6 ? " and more" : "") + ".");
    if (reps.length) w.push(reps.length + " combination" + (reps.length === 1 ? " has" : "s have") + " a single replicate, so SD is blank.");
    $("qp-warn").innerHTML = w.length ? w.map(function (x) { return "<div>" + esc(x) + "</div>"; }).join("") : "";
    $("qp-warn").style.display = w.length ? "block" : "none";
    $("qp-results").style.display = "block";
  }

  // ---------- workbook output, same layout as the lab template ----------
  function sheetFor(mv, sv) {
    var r = result, aoa = [];
    var h1 = ["Sample Name"], h2 = [null];
    r.samples.forEach(function (s) { h1.push(s, null); h2.push("Mean", "SD"); });
    aoa.push(h1, h2, ["Target Name"]);
    r.targets.forEach(function (t) {
      var row = [t];
      r.samples.forEach(function (s) {
        row.push(isFinite(mv[t][s]) ? mv[t][s] : null, isFinite(sv[t][s]) ? sv[t][s] : null);
      });
      aoa.push(row);
    });
    var ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!merges"] = r.samples.map(function (_, i) {
      return { s: { r: 0, c: 1 + i * 2 }, e: { r: 0, c: 2 + i * 2 } };
    });
    return ws;
  }

  function downloadXlsx() {
    if (!result) return;
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheetFor(result.M, result.SD), "Mean values");
    XLSX.utils.book_append_sheet(wb, sheetFor(result.D, result.DS), "Delta CT");
    XLSX.utils.book_append_sheet(wb, sheetFor(result.P, result.PS), "2^(-delta_ct)");
    XLSX.utils.book_append_sheet(wb, sheetFor(result.NZ, result.NS), "Normalized 2^(-delta_ct)");
    XLSX.writeFile(wb, "qPCR_analysis.xlsx");
  }

  function downloadTidy() {
    if (!result) return;
    var r = result, lines = ["Target,Sample,n,Mean Ct,SD Ct,dCt,SD dCt,2^-dCt,Normalized 2^-dCt"];
    function q(v) { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
    r.targets.forEach(function (t) {
      r.samples.forEach(function (s) {
        lines.push([q(t), q(s), r.N[t][s], fmt(r.M[t][s], 4), fmt(r.SD[t][s], 4), fmt(r.D[t][s], 4), fmt(r.DS[t][s], 4),
          isFinite(r.P[t][s]) ? r.P[t][s] : "", isFinite(r.NZ[t][s]) ? r.NZ[t][s] : ""].join(","));
      });
    });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    a.download = "qPCR_analysis.csv"; a.click();
  }

  // ---------- file intake ----------
  function note(msg, warn) {
    var n = $("qp-note");
    n.innerHTML = msg || "";
    n.style.display = msg ? "block" : "none";
    n.className = "calc-msg" + (warn ? " warn" : "");
  }

  function handleFile(file) {
    if (!file) return;
    note("Reading " + esc(file.name) + " …");
    var fr = new FileReader();
    fr.onerror = function () { note("Could not read that file.", true); };
    fr.onload = function (e) {
      var wb;
      try {
        wb = XLSX.read(new Uint8Array(e.target.result), { type: "array", cellDates: false, cellStyles: false });
      } catch (err) {
        note("That file could not be opened as a spreadsheet. Export the run as Excel or CSV and try again.", true);
        return;
      }
      var parsed = readWorkbook(wb);
      if (!parsed) {
        note("Could not find a results table in that file. The tool looks for a sheet with Sample Name, Target Name and Ct columns, which is what QuantStudio, StepOne and 7500 exports contain.", true);
        return;
      }
      plate = buildPlate(parsed);
      var d = pickDefaults();
      sel("qp-hk", plate.targets, d.hk);
      sel("qp-cal", plate.samples, d.cal);
      sampleChips();
      var m = "Read " + plate.rows.length + " wells from the " + esc(plate.sheet) + " sheet: " +
        plate.samples.length + " samples and " + plate.targets.length + " targets.";
      if (plate.undet) m += " " + plate.undet + " well" + (plate.undet === 1 ? " was" : "s were") + " Undetermined and left out of the means.";
      note(m, false);
      $("qp-controls").style.display = "block";
      compute();
    };
    fr.readAsArrayBuffer(file);
  }

  function initPlate() {
    var drop = $("qp-drop"), input = $("qp-file");
    if (!drop) return;
    drop.addEventListener("click", function () { input.click(); });
    drop.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
    input.addEventListener("change", function () { handleFile(input.files[0]); });
    ["dragenter", "dragover"].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("over"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("over"); });
    });
    drop.addEventListener("drop", function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
    });
    $("qp-hk").addEventListener("change", compute);
    $("qp-cal").addEventListener("change", compute);
    $("qp-sdmode").addEventListener("change", compute);
    $("qp-xlsx").addEventListener("click", downloadXlsx);
    $("qp-csv").addEventListener("click", downloadTidy);
    $("qp-demo").addEventListener("click", function () {
      var rows = [], S = ["CONTROL", "BAC", "BAC+1", "BAC+2", "BAC+NEW", "BAC+DSP"], T = ["GAPDH", "IL6", "IL8"];
      var base = { GAPDH: 19, IL6: 29.4, IL8: 27.3 }, shift = { CONTROL: 0, BAC: -4.4, "BAC+1": -5.4, "BAC+2": -2.5, "BAC+NEW": -2.8, "BAC+DSP": -2.7 };
      S.forEach(function (s) {
        T.forEach(function (t) {
          for (var k = 0; k < 3; k++) {
            var v = base[t] + (t === "GAPDH" ? 0 : shift[s]) + (k - 1) * 0.4;
            rows.push({ sample: s, target: t, ct: Math.round(v * 1000) / 1000 });
          }
        });
      });
      plate = buildPlate({ rows: rows, sheet: "example", undet: 0, skipped: 0 });
      var d = pickDefaults();
      sel("qp-hk", plate.targets, d.hk); sel("qp-cal", plate.samples, d.cal); sampleChips();
      note("Loaded an example plate: 6 samples, 3 targets, 3 replicates each.", false);
      $("qp-controls").style.display = "block"; compute();
    });
  }

  // ---------- manual 2^-ddCt calculator ----------
  function initManual() {
    var tb = $("rows");
    if (!tb) return;
    var mnote = $("parsenote");
    var CONTROL_RE = /(^|[^a-z])(control|ctrl|ctl|con|mock|uninfected|uninf|untreated|untx|vehicle|veh|naive|sham|baseline|normal|wildtype|wild type|wt|negative|neg|nc|unstimulated|unstim|parental|dmso|pbs|scrambled|scramble|scr|empty|ev|t0|d0|day 0|0h|0 h|0hr)([^a-z]|$)/i;
    function isCtrl(s) { return CONTROL_RE.test(String(s == null ? "" : s)); }
    function setCt(inp, v) { var n = num(v); inp.value = isFinite(n) ? String(n) : ""; }
    function row(d) {
      d = d || {};
      var tr = document.createElement("tr");
      tr.innerHTML = '<td><input placeholder="Sample"></td>' +
        '<td><select><option value="control">Control</option><option value="treated">Treated</option></select></td>' +
        '<td><input type="number" step="0.01"></td><td><input type="number" step="0.01"></td>' +
        '<td class="res"></td><td class="res"></td><td class="res"></td>' +
        '<td><button class="x" title="Remove">&times;</button></td>';
      var i = tr.querySelectorAll("input");
      i[0].value = d.s == null ? "" : d.s; setCt(i[1], d.t); setCt(i[2], d.r);
      tr.querySelector("select").value = d.g || "treated";
      tb.appendChild(tr); return tr;
    }
    function data() {
      return [].map.call(tb.rows, function (tr) {
        var i = tr.querySelectorAll("input");
        return { tr: tr, s: i[0].value, g: tr.querySelector("select").value, t: num(i[1].value), r: num(i[2].value) };
      });
    }
    function calc() {
      var d = data();
      d.forEach(function (x) { x.dct = x.t - x.r; });
      var filled = d.filter(function (x) { return isFinite(x.dct); });
      var c = d.filter(function (x) { return x.g === "control" && isFinite(x.dct); });
      var cm = c.length ? c.reduce(function (a, x) { return a + x.dct; }, 0) / c.length : NaN;
      d.forEach(function (x) {
        x.ddct = x.dct - cm; x.fc = Math.pow(2, -x.ddct);
        var td = x.tr.querySelectorAll(".res");
        td[0].textContent = fmt(x.dct, 2);
        td[1].textContent = isFinite(x.ddct) ? fmt(x.ddct, 2) : (isFinite(x.dct) ? "—" : "");
        td[2].textContent = isFinite(x.fc) ? fmt(x.fc, 3) : (isFinite(x.dct) ? "—" : "");
      });
      function stats(g) {
        var v = d.filter(function (x) { return x.g === g && isFinite(x.fc); }).map(function (x) { return x.fc; });
        if (!v.length) return null;
        var m = mean(v), s = v.length > 1 ? sd(v) : 0;
        return { m: m, sem: s / Math.sqrt(v.length), n: v.length };
      }
      var s = $("summary"), ct = stats("control"), tt = stats("treated"), html = "";
      if (!filled.length) html = '<div class="calc-msg">Enter a target Ct and a reference Ct for at least one sample.</div>';
      else if (!c.length) html = '<div class="calc-msg warn"><b>No control samples.</b> ΔΔCt and fold change need a baseline. Set the Group of your uninfected or untreated samples to Control.</div>';
      else {
        html = (ct ? '<div><span class="muted">Control mean fold change</span><b>' + fmt(ct.m, 3) + '</b><span class="muted">SEM ' + fmt(ct.sem, 3) + ", n = " + ct.n + "</span></div>" : "") +
          (tt ? '<div><span class="muted">Treated mean fold change</span><b>' + fmt(tt.m, 3) + '</b><span class="muted">SEM ' + fmt(tt.sem, 3) + ", n = " + tt.n + "</span></div>" : "") +
          '<div><span class="muted">Control mean ΔCt</span><b>' + fmt(cm, 2) + '</b><span class="muted">from ' + c.length + " control " + (c.length === 1 ? "sample" : "samples") + "</span></div>";
        if (!d.some(function (x) { return x.g === "treated"; })) html += '<div class="calc-msg">All samples are set to Control. Set your infected or treated samples to Treated to compare them.</div>';
        else if (!tt) html += '<div class="calc-msg">No treated sample has both Ct values filled in yet.</div>';
      }
      s.innerHTML = html;
      return d;
    }
    function splitLine(l) {
      if (l.indexOf("\t") >= 0) return l.split("\t").map(function (x) { return x.trim(); });
      var out = [], cur = "", q = false;
      for (var i = 0; i < l.length; i++) {
        var ch = l.charAt(i);
        if (ch === '"') { if (q && l.charAt(i + 1) === '"') { cur += '"'; i++; } else q = !q; }
        else if (ch === "," && !q) { out.push(cur); cur = ""; }
        else cur += ch;
      }
      out.push(cur); return out.map(function (x) { return x.trim(); });
    }
    function parsePaste(text) {
      var lines = String(text).replace(/\r/g, "").split("\n"), rows = [], notes = [];
      lines.forEach(function (l) { if (l.trim() !== "") rows.push(splitLine(l)); });
      if (!rows.length) return { rows: [], notes: ["Nothing to read."] };
      if (rows.length > 1 && !rows[0].some(function (c) { return isFinite(num(c)); })) { rows.shift(); notes.push("skipped a header row"); }
      var out = [], short = 0;
      rows.forEach(function (c) {
        var ni = []; c.forEach(function (v, i) { if (v !== "" && isFinite(num(v))) ni.push(i); });
        var t = null, r = null, gi = -1;
        if (ni.length >= 2) { t = ni[ni.length - 2]; r = ni[ni.length - 1]; }
        var stop = (t == null ? c.length : t);
        for (var i = 1; i < stop; i++) { if (c[i] !== "" && !isFinite(num(c[i]))) gi = i; }
        if (ni.length < 2) short++;
        out.push({ s: c[0] == null ? "" : c[0], t: t != null ? c[t] : "", r: r != null ? c[r] : "", g: isCtrl(gi >= 0 ? c[gi] : c[0]) ? "control" : "treated" });
      });
      if (short) notes.push(short + " " + (short === 1 ? "row was" : "rows were") + " missing two Ct numbers and left blank");
      return { rows: out, notes: notes };
    }
    function showNote(txt, warn) {
      if (!mnote) return;
      mnote.textContent = txt || ""; mnote.style.display = txt ? "block" : "none";
      mnote.className = "calc-msg" + (warn ? " warn" : "");
    }
    tb.addEventListener("input", calc); tb.addEventListener("change", calc);
    tb.addEventListener("click", function (e) { if (e.target.classList.contains("x")) { e.target.closest("tr").remove(); calc(); } });
    function fresh() { tb.innerHTML = ""; row({ g: "control" }); row({ g: "control" }); row(); row(); }
    $("add").onclick = function () { row(); calc(); };
    $("clear").onclick = function () { fresh(); showNote(""); calc(); };
    $("example").onclick = function () {
      tb.innerHTML = "";
      [["Mock 1", "control", 24.1, 18.0], ["Mock 2", "control", 24.4, 18.2], ["Mock 3", "control", 23.9, 17.9],
      ["Infected 1", "treated", 21.2, 18.1], ["Infected 2", "treated", 21.6, 18.3], ["Infected 3", "treated", 21.0, 17.8]]
        .forEach(function (a) { row({ s: a[0], g: a[1], t: a[2], r: a[3] }); });
      showNote(""); calc();
    };
    $("paste").onclick = function () { var b = $("pastebox"); b.style.display = b.style.display === "none" ? "block" : "none"; };
    $("pastego").onclick = function () {
      var t = $("pastetxt").value;
      if (!t.trim()) { showNote("Paste some rows first.", true); return; }
      var p = parsePaste(t);
      if (!p.rows.length) { showNote("Could not read any rows from that.", true); return; }
      $("pastebox").style.display = "none";
      tb.innerHTML = ""; p.rows.forEach(function (x) { row(x); });
      var nc = p.rows.filter(function (x) { return x.g === "control"; }).length;
      var msg = "Read " + p.rows.length + " " + (p.rows.length === 1 ? "row" : "rows") + ", " + nc + " control and " + (p.rows.length - nc) + " treated.";
      if (p.notes.length) msg += " Also " + p.notes.join(" and ") + ".";
      var warn = false;
      if (!nc) { msg += " No row looked like a control, so all were set to Treated. Change the Group dropdown on your baseline rows."; warn = true; }
      showNote(msg, warn); calc();
    };
    $("csv").onclick = function () {
      var d = calc();
      function q(v) { v = (v == null ? "" : String(v)); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
      var csv = "Sample,Group,Target Ct,Reference Ct,dCt,ddCt,Fold change\n" +
        d.map(function (x) { return [q(x.s), q(x.g), fmt(x.t, 2), fmt(x.r, 2), fmt(x.dct, 3), fmt(x.ddct, 3), fmt(x.fc, 4)].join(","); }).join("\n");
      var a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      a.download = "ddct_results.csv"; a.click();
    };
    fresh(); calc();
  }

  // ---------- tabs ----------
  function initTabs() {
    var tabs = document.querySelectorAll(".qtab");
    [].forEach.call(tabs, function (b) {
      b.addEventListener("click", function () {
        [].forEach.call(tabs, function (x) { x.classList.toggle("on", x === b); });
        ["qp-panel", "manual-panel"].forEach(function (id) {
          $(id).style.display = (id === b.getAttribute("data-panel")) ? "block" : "none";
        });
      });
    });
  }

  initTabs(); initPlate(); initManual();
})();
