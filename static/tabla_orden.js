/* Orden de tablas en el navegador: clic en la cabecera, sin recargar.

   Se activa con `data-ordenable` en la `<table>` y `data-columna`/`data-tipo`
   en cada `<th>`. `data-tipo` es `texto`, `numero` o `fecha`. El segundo clic
   invierte el sentido y el desempate conserva el orden original. */
(function () {
  "use strict";

  function numero(texto) {
    var limpio = (texto || "").replace(/[^0-9,.\-]/g, "");
    // La app formatea con coma de miles y punto decimal: 1,234.56
    var n = parseFloat(limpio.replace(/,/g, ""));
    return isNaN(n) ? 0 : n;
  }

  function valor(celda, tipo) {
    var texto = (celda.textContent || "").trim();
    if (tipo === "numero") return numero(texto);
    if (tipo === "fecha") return texto;  // ISO (YYYY-MM-DD) ordena solo
    return texto.toLowerCase();
  }

  function ordenar(table, th, indice) {
    var tbody = table.tBodies[0];
    if (!tbody) return;
    var tipo = th.dataset.tipo || "texto";
    var ascendente = th.dataset.dir !== "asc";
    var filas = Array.prototype.map.call(tbody.rows, function (tr, i) {
      return { tr: tr, i: i, v: valor(tr.cells[indice], tipo) };
    });
    filas.sort(function (a, b) {
      var cmp;
      if (tipo === "texto") {
        cmp = String(a.v).localeCompare(String(b.v), "es");
      } else {
        cmp = a.v > b.v ? 1 : a.v < b.v ? -1 : 0;
      }
      return (ascendente ? cmp : -cmp) || a.i - b.i;
    });
    filas.forEach(function (f) { tbody.appendChild(f.tr); });

    Array.prototype.forEach.call(table.tHead.rows[0].cells, function (h) {
      if (!h.hasAttribute("data-columna")) return;
      delete h.dataset.dir;
      var f = h.querySelector(".flecha");
      if (f) f.textContent = "↕";
    });
    th.dataset.dir = ascendente ? "asc" : "desc";
    var flecha = th.querySelector(".flecha");
    if (flecha) flecha.textContent = ascendente ? "↑" : "↓";
  }

  document.querySelectorAll("table[data-ordenable]").forEach(function (table) {
    if (!table.tHead || !table.tBodies[0]) return;
    Array.prototype.forEach.call(table.tHead.rows[0].cells, function (th, i) {
      if (!th.hasAttribute("data-columna")) return;
      th.addEventListener("click", function () { ordenar(table, th, i); });
    });
  });
})();
