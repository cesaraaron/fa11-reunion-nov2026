/*
 * Menú de la cabecera: estado `aria-expanded` y cierre con Esc.
 *
 * Abrir no necesita JavaScript (lo hacen :hover y :focus-within en el CSS),
 * así que la navegación con teclado funciona igual si este archivo no carga.
 * Aquí solo se refleja el estado en `aria-expanded` y se devuelve el foco al
 * nivel de arriba cuando se pulsa Esc.
 */
(function () {
  "use strict";

  function disparador(item) {
    return item.querySelector(":scope > [aria-haspopup='true']");
  }

  function marcar(item, abierto) {
    var boton = disparador(item);
    if (boton) boton.setAttribute("aria-expanded", abierto ? "true" : "false");
  }

  function contieneFoco(item) {
    return item.contains(document.activeElement);
  }

  function observar(item) {
    item.addEventListener("mouseenter", function () {
      marcar(item, true);
    });
    item.addEventListener("focusin", function () {
      marcar(item, true);
    });
    item.addEventListener("mouseleave", function () {
      if (!contieneFoco(item)) marcar(item, false);
    });
    // `relatedTarget` es quien recibe el foco: más fiable que mirar
    // `activeElement`, que durante `focusout` todavía puede ser el anterior.
    item.addEventListener("focusout", function (evento) {
      if (!evento.relatedTarget || !item.contains(evento.relatedTarget)) {
        marcar(item, false);
      }
    });
  }

  document.querySelectorAll(".nav-item").forEach(observar);

  document.addEventListener("keydown", function (evento) {
    if (evento.key !== "Escape") return;

    var abiertos = Array.prototype.filter.call(
      document.querySelectorAll(".nav-item"),
      contieneFoco
    );
    if (!abiertos.length) return;

    evento.preventDefault();
    var item = abiertos[abiertos.length - 1];
    var arriba = item.parentElement && item.parentElement.closest(".nav-item");

    marcar(item, false);
    if (!arriba) {
      // Cerrar del todo: con el foco fuera, el CSS de :focus-within suelta el
      // panel. (Sin él, el propio foco volvería a abrirlo.)
      if (document.activeElement) document.activeElement.blur();
      return;
    }
    var destino = disparador(arriba);
    if (destino) destino.focus();
  });
})();
