/* Ordena una tabla a mano al pulsar la cabecera.
 *
 * Uso: `<table data-ordenar>` y `<th data-tipo="num|texto">`. La flecha se
 * pinta en un `<span class="orden-flecha">` dentro de la cabecera. Se ordena
 * solo el `tbody` (el `tfoot` con los totales se queda quieto) y no se toca el
 * servidor: la tabla ya viene completa.
 */
(function () {
  "use strict";

  function numerico(texto) {
    // "3,260,563" -> 3260563; "1.9%" -> 1.9; "—" -> null.
    const limpio = texto.replace(/[^\d.,-]/g, "").replace(/,/g, "");
    if (!limpio || limpio === "-" || limpio === ".") return null;
    const numero = Number.parseFloat(limpio);
    return Number.isFinite(numero) ? numero : null;
  }

  function valor(celda, tipo) {
    const texto = (celda ? celda.textContent : "").trim();
    return tipo === "num" ? numerico(texto) : texto.toLocaleLowerCase("es");
  }

  function comparar(a, b, tipo) {
    if (tipo === "num") {
      if (a === null && b === null) return 0;
      if (a === null) return 1; // los vacíos van al final del ascendente
      if (b === null) return -1;
      return a - b;
    }
    return String(a).localeCompare(String(b), "es", { numeric: true });
  }

  function ordenar(tabla, indice, tipo, direccion) {
    const cuerpo = tabla.tBodies[0];
    if (!cuerpo) return;
    const filas = Array.from(cuerpo.rows).filter(
      (fila) => fila.cells.length > indice
    );
    filas.sort((filaA, filaB) => {
      const a = valor(filaA.cells[indice], tipo);
      const b = valor(filaB.cells[indice], tipo);
      if (tipo === "num" && (a === null || b === null)) {
        if (a === null && b === null) return 0;
        return a === null ? 1 : -1; // los vacíos van al final siempre
      }
      const orden = comparar(a, b, tipo);
      return direccion === "asc" ? orden : -orden;
    });
    filas.forEach((fila) => cuerpo.appendChild(fila));
  }

  document.addEventListener("click", function (evento) {
    const cabecera = evento.target.closest("th[data-tipo]");
    if (!cabecera) return;
    const tabla = cabecera.closest("table[data-ordenar]");
    if (!tabla) return;

    const fila = cabecera.parentElement;
    const indice = Array.from(fila.children).indexOf(cabecera);
    const direccion = cabecera.dataset.dir === "asc" ? "desc" : "asc";

    for (const celda of fila.children) {
      delete celda.dataset.dir;
      const flecha = celda.querySelector(".orden-flecha");
      if (flecha) flecha.textContent = "";
    }
    cabecera.dataset.dir = direccion;
    const flecha = cabecera.querySelector(".orden-flecha");
    if (flecha) flecha.textContent = direccion === "asc" ? " \u25B2" : " \u25BC";

    ordenar(tabla, indice, cabecera.dataset.tipo || "texto", direccion);
  });
})();
