(function () {
  // Mientras el correo se sincroniza en segundo plano, la pantalla se recarga
  // sola hasta que el estado deje de decir «sincronizando».
  var aviso = document.querySelector("[data-recargar]");
  if (aviso) {
    var segundos = parseInt(aviso.getAttribute("data-recargar"), 10) || 15;
    window.setTimeout(function () { window.location.reload(); }, segundos * 1000);
  }
})();
/* Transacciones contables: pestañas sin servidor, modal y filtros.

   - Las siete pestañas ya vienen renderizadas; el clic solo muestra el panel
     y actualiza la URL (sin preguntar al servidor).
   - Editar/agregar abre el <dialog> del módulo; doble clic en la fila también.
   - La subcuenta se llena según la cuenta: CxP → proveedores, CxC → clientes
     del mes, cajas/bancos → CON_SCT (normalmente vacío).
   - En Gastos, la subcategoría se filtra por la categoría. */
(function () {
  "use strict";

  var botones = Array.prototype.slice.call(document.querySelectorAll("[data-tab]"));
  var panes = Array.prototype.slice.call(document.querySelectorAll("[data-pane]"));

  function activar(clave) {
    panes.forEach(function (p) { p.hidden = p.dataset.pane !== clave; });
    botones.forEach(function (b) {
      var on = b.dataset.tab === clave;
      b.classList.toggle("tab-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    Array.prototype.forEach.call(
      document.querySelectorAll("[data-tab-global]"),
      function (input) { input.value = clave; }
    );
    var url = new URL(window.location.href);
    url.searchParams.set("tab", clave);
    history.replaceState(null, "", url.toString());
  }

  botones.forEach(function (boton) {
    boton.addEventListener("click", function () { activar(boton.dataset.tab); });
  });

  var datos = {};
  var nodoDatos = document.getElementById("subcuentas-datos");
  if (nodoDatos) {
    try { datos = JSON.parse(nodoDatos.textContent || "{}"); } catch (e) { datos = {}; }
  }

  function opcionCuenta(form, cuentaKey) {
    var select = form.elements[cuentaKey];
    if (!select) return null;
    return select.options[select.selectedIndex] || null;
  }

  function listaSubcuentas(form, cuentaKey) {
    var opcion = opcionCuenta(form, cuentaKey);
    var categoria = opcion ? opcion.dataset.categoria : "";
    var cuenta = opcion ? opcion.value : "";
    if (categoria === "1") return datos.proveedores || [];
    if (categoria === "2") return datos.clientes || [];
    return (datos.contables || {})[cuenta] || [];
  }

  function nombreSubcuenta(cuenta, sub) {
    return (datos.nombres || {})[cuenta + ":" + sub] || ("#" + sub);
  }

  function poblarSubcuenta(form, sub, cuentaKey, valor) {
    if (!sub || !cuentaKey) return;
    var cuenta = form.elements[cuentaKey] ? form.elements[cuentaKey].value : "";
    var lista = listaSubcuentas(form, cuentaKey);
    var actual = valor === undefined ? sub.value : valor;
    var hay = false;
    sub.innerHTML = '<option value="">—</option>';
    lista.forEach(function (o) {
      var esActual = String(o.id) === String(actual);
      if (esActual) hay = true;
      var opcion = document.createElement("option");
      opcion.value = o.id;
      opcion.textContent = o.nombre;
      if (esActual) opcion.selected = true;
      sub.appendChild(opcion);
    });
    if (actual && !hay) {
      var extra = document.createElement("option");
      extra.value = actual;
      extra.textContent = nombreSubcuenta(cuenta, actual);
      extra.selected = true;
      sub.appendChild(extra);
    }
    var buscable = sub.__buscableFA;
    if (buscable) {
      buscable.firma = "";
      buscable.refrescar();
    }
  }

  function sincronizarSubcuentas(form, datosFila) {
    Array.prototype.forEach.call(
      form.querySelectorAll("select[data-subcuenta]"),
      function (sub) {
        var clave = sub.name.replace(/^f_/, "");
        var valor = datosFila ? datosFila[clave] : undefined;
        poblarSubcuenta(form, sub, sub.dataset.cuentaDe, valor);
      }
    );
  }

  function filtrarSubcategorias(form, categoria) {
    var sub = form.elements["f_subcategoria"];
    if (!sub) return;
    Array.prototype.forEach.call(sub.options, function (opcion) {
      if (!opcion.value) return;
      opcion.hidden = Boolean(categoria) && opcion.dataset.categoria !== categoria;
    });
    var actual = sub.options[sub.selectedIndex];
    if (actual && actual.hidden) sub.value = "";
    var buscable = sub.__buscableFA;
    if (buscable) {
      buscable.firma = "";
      buscable.refrescar();
    }
  }

  panes.forEach(function (pane) {
    var dialog = pane.querySelector("dialog");
    if (!dialog) return;
    var form = dialog.querySelector(".mov-form");
    if (!form) return;
    var titulo = dialog.querySelector(".mov-titulo");
    var anular = dialog.querySelector(".mov-anular");
    var fechaDefecto = dialog.dataset.fecha || "";
    var camposTipo = {};
    var permitidas = {};
    try { camposTipo = JSON.parse(form.dataset.camposTipo || "{}"); } catch (e) { camposTipo = {}; }
    try { permitidas = JSON.parse(form.dataset.permitidas || "{}"); } catch (e) { permitidas = {}; }

    // Cada tipo enseña sus campos y sus cuentas, como el formulario nativo.
    function aplicarTipo(limpiar) {
      var selectTipo = form.elements["tipo"];
      var tipo = selectTipo ? selectTipo.value : "";
      var visibles = camposTipo[tipo];
      if (visibles) {
        Array.prototype.forEach.call(
          form.querySelectorAll("[data-campo]"),
          function (bloque) {
            var dentro = visibles.indexOf(bloque.dataset.campo) !== -1;
            bloque.hidden = !dentro;
            Array.prototype.forEach.call(
              bloque.querySelectorAll("input, select"),
              function (control) { control.disabled = !dentro; }
            );
          }
        );
      }
      var reglas = permitidas[tipo] || null;
      Array.prototype.forEach.call(
        form.querySelectorAll("select[data-rol]"),
        function (select) {
          var lista = reglas ? reglas[select.dataset.rol] : null;
          var actual = select.options[select.selectedIndex];
          Array.prototype.forEach.call(select.options, function (opcion) {
            if (!opcion.value) { opcion.hidden = false; return; }
            var vale = !lista || lista.indexOf(Number(opcion.value)) !== -1;
            opcion.hidden = !vale && !opcion.selected;
          });
          if (limpiar && actual && actual.hidden) select.value = "";
          var buscable = select.__buscableFA;
          if (buscable) { buscable.firma = ""; buscable.refrescar(); }
        }
      );
    }

    var selectTipo = form.elements["tipo"];
    if (selectTipo) {
      selectTipo.addEventListener("change", function () { aplicarTipo(true); });
    }

    var categoria = form.elements["f_categoria"];
    if (categoria) {
      categoria.addEventListener("change", function () {
        filtrarSubcategorias(form, categoria.value);
      });
    }
    Array.prototype.forEach.call(
      form.querySelectorAll("select[data-subcuenta]"),
      function (sub) {
        var cuenta = form.elements[sub.dataset.cuentaDe];
        if (cuenta) {
          cuenta.addEventListener("change", function () {
            poblarSubcuenta(form, sub, sub.dataset.cuentaDe, "");
          });
        }
      }
    );

    function abrir(datosFila, id, tipo, movId) {
      form.reset();
      form.elements["id"].value = id || "";
      form.elements["mov_id"].value = movId || "";
      if (form.elements["tipo"] && tipo) form.elements["tipo"].value = tipo;
      Object.keys(datosFila || {}).forEach(function (clave) {
        var campo = form.elements["f_" + clave];
        if (campo) campo.value = datosFila[clave] === null ? "" : datosFila[clave];
      });
      if (!id && form.elements["f_fecha"]) {
        form.elements["f_fecha"].value = fechaDefecto;
      }
      sincronizarSubcuentas(form, datosFila || {});
      if (categoria) filtrarSubcategorias(form, categoria.value);
      aplicarTipo(false);
      if (anular) anular.disabled = !id;
      if (titulo) {
        titulo.textContent = id ? "Editar movimiento" : "Agregar movimiento";
      }
      dialog.showModal();
    }

    Array.prototype.forEach.call(pane.querySelectorAll("[data-mov]"), function (boton) {
      boton.addEventListener("click", function () {
        var datosFila = {};
        try { datosFila = JSON.parse(boton.dataset.mov || "{}"); } catch (e) { datosFila = {}; }
        abrir(datosFila, boton.dataset.id, boton.dataset.tipoMov, boton.dataset.movId);
      });
    });

    Array.prototype.forEach.call(pane.querySelectorAll("tr[data-id]"), function (fila) {
      fila.addEventListener("dblclick", function (evento) {
        if (evento.target.closest("button, a, form")) return;
        var datosFila = {};
        try { datosFila = JSON.parse(fila.dataset.fila || "{}"); } catch (e) { datosFila = {}; }
        abrir(datosFila, fila.dataset.id, fila.dataset.tipoMov, fila.dataset.movId);
      });
    });

    var nuevo = pane.querySelector(".mov-nuevo");
    if (nuevo) {
      nuevo.addEventListener("click", function () {
        abrir({}, "", nuevo.dataset.tipoMov, "");
      });
    }

    var cerrar = dialog.querySelector(".mov-cerrar");
    if (cerrar) cerrar.addEventListener("click", function () { dialog.close(); });
  });

  // Resumen «cierre vs. nuestros movimientos»: un modal por pestaña.
  Array.prototype.forEach.call(
    document.querySelectorAll(".mov-dif"),
    function (boton) {
      boton.addEventListener("click", function () {
        var dialog = document.getElementById(boton.dataset.dif);
        if (dialog) dialog.showModal();
      });
    }
  );

  // Auxiliares CxC/CxP: el botón «Abrir» de la tabla trae el detalle al modal.
  document.addEventListener("click", function (evento) {
    var boton = evento.target.closest(".aux-abrir");
    if (!boton) return;
    var dialogo = document.getElementById("aux-modal");
    var cuerpo = dialogo ? dialogo.querySelector(".aux-modal-cuerpo") : null;
    if (!cuerpo) return;
    cuerpo.innerHTML = '<p class="hint">Cargando…</p>';
    dialogo.showModal();
    fetch(boton.dataset.url, { headers: { "HX-Request": "true" } })
      .then(function (respuesta) { return respuesta.text(); })
      .then(function (html) {
        cuerpo.innerHTML = html;
        if (window.htmx) window.htmx.process(cuerpo);
      })
      .catch(function () {
        cuerpo.innerHTML = '<p class="error">No se pudo abrir el auxiliar.</p>';
      });
  });
  Array.prototype.forEach.call(
    document.querySelectorAll(".dif-cerrar"),
    function (boton) {
      boton.addEventListener("click", function () {
        var dialog = boton.closest("dialog");
        if (dialog) dialog.close();
      });
    }
  );
})();
