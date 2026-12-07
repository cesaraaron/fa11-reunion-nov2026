/*
 * Autocompletar de producto: mejora progresiva sobre un <input> normal.
 *
 * Un solo componente para todos los buscadores de producto de la app. Se
 * activa con `data-autocompletar-producto` y se configura con `data-*`:
 *
 *   <input name="q" data-autocompletar-producto>
 *
 *   <input name="producto" data-autocompletar-producto
 *          data-valor="id">                      <!-- escribe el código -->
 *
 *   <input name="agregar" data-autocompletar-producto
 *          data-fuente="/api/productos/autocompletar"
 *          data-destino="/f2/2168029?suc=11"
 *          data-requiere-existencia>             <!-- F2/F3: no vender en cero -->
 *
 * Atributos:
 *
 *   data-fuente              endpoint (por defecto /api/productos/autocompletar)
 *   data-modo                prefijo (por defecto) | contiene
 *   data-valor               nombre (por defecto) | barcode | id
 *   data-campo               selector del oculto que recibe el id
 *                            (por defecto [data-autocompletar-prd])
 *   data-destino             a dónde navega al elegir; admite {prd}, {barcode}
 *                            y {nombre}. Sin marcadores se le añade
 *                            `agregar=<barcode|nombre>`, como antes.
 *   data-enviar              selector del botón con el que se envía el
 *                            formulario (F3: /f3/buscar)
 *   data-limite              20
 *   data-minimo              2 letras
 *   data-bodega              filtro de distribución (Lista de productos)
 *   data-requiere-existencia no deja elegir un producto agotado
 *
 * Tres reglas que no se negocian:
 *
 * 1. **Sin JavaScript no cambia nada.** El <input> es el de siempre, con su
 *    `name`, su formulario y su botón «Buscar»; este archivo sólo lo envuelve.
 *    Si el montaje falla, se deja exactamente como estaba.
 * 2. **Enter sigue siendo Enter.** El formulario se envía como hoy (escáner de
 *    código de barras incluido) salvo que haya una sugerencia resaltada: para
 *    elegir hay que bajar con ↓ o hacer clic. Así el flujo del lector no se
 *    toca.
 * 3. **Sólo productos activos.** La petición lleva `solo_activos=1`; el filtro
 *    de verdad lo hace el servidor (`p.activo = 1`), no el navegador.
 *
 * Cada tecla cancela la petición anterior (`AbortController`) y espera 175 ms
 * antes de consultar: escribir rápido no encola consultas ni pinta respuestas
 * viejas. El servidor busca a demanda; no se precarga el catálogo (ver
 * docs/features/autocompletar-producto.md).
 */
(function () {
  "use strict";

  var RETARDO = 175;         // ms de espera tras la última tecla
  var LIMITE = 20;           // sugerencias pedidas
  var MINIMO = 2;            // letras para consultar

  var secuencia = 0;
  var abierta = null;        // la instancia con el panel desplegado

  // ------------------------------------------------------------------ utils
  function numero(valor, defecto) {
    var n = parseInt(valor, 10);
    return isNaN(n) ? defecto : n;
  }

  function texto(valor) {
    return String(valor === null || valor === undefined ? "" : valor).trim();
  }

  function miles(n) {
    return Number(n).toLocaleString("es-MX");
  }

  // -------------------------------------------------------------- instancia
  function Auto(input) {
    this.input = input;
    this.numero = ++secuencia;
    this.panelId = "auto-panel-" + this.numero;
    this.listaId = "auto-lista-" + this.numero;
    this.fuente = texto(input.getAttribute("data-fuente")) ||
      "/api/productos/autocompletar";
    this.destino = texto(input.getAttribute("data-destino"));
    this.valor = texto(input.getAttribute("data-valor")) || "nombre";
    this.campo = texto(input.getAttribute("data-campo")) ||
      "[data-autocompletar-prd]";
    this.enviar = texto(input.getAttribute("data-enviar"));
    this.bodega = texto(input.getAttribute("data-bodega"));
    this.limite = numero(input.getAttribute("data-limite"), LIMITE);
    this.minimo = numero(input.getAttribute("data-minimo"), MINIMO);
    this.requiereExistencia =
      input.hasAttribute("data-requiere-existencia");
    this.modo = texto(input.getAttribute("data-modo")) || "prefijo";
    if (this.modo !== "contiene") this.modo = "prefijo";
    this.etiqueta = this.etiquetaDe(input) || "producto";
    this.items = [];
    this.total = null;
    this.hayMas = false;
    this.activo = -1;
    this.consulta = "";
    this.clave = "";
    this.temporizador = null;
    this.controlador = null;
    this.construir();
    this.enganchar();
  }

  Auto.prototype.etiquetaDe = function (input) {
    var propia = texto(input.getAttribute("aria-label"));
    if (propia) return propia;
    var label = input.closest("label");
    if (!label) return "";
    // Sólo el texto propio del <label>: no arrastrar el contenido del panel.
    var textoPropio = "";
    for (var nodo = label.firstChild; nodo; nodo = nodo.nextSibling) {
      if (nodo.nodeType === 3) textoPropio += nodo.nodeValue;
    }
    return textoPropio.replace(/\s+/g, " ").trim().replace(/:\s*$/, "");
  };

  // --------------------------------------------------------------- montaje
  Auto.prototype.construir = function () {
    var input = this.input;

    var contenedor = document.createElement("div");
    contenedor.className = "auto";

    var panel = document.createElement("div");
    panel.className = "auto-panel";
    panel.id = this.panelId;
    panel.hidden = true;

    var lista = document.createElement("ul");
    lista.className = "auto-lista";
    lista.id = this.listaId;
    lista.setAttribute("role", "listbox");
    lista.setAttribute("aria-label", this.etiqueta);

    var sin = document.createElement("p");
    sin.className = "auto-sin";
    sin.hidden = true;

    // Modo de búsqueda: al inicio (como el resto de la app) o en cualquier
    // parte. Es un botón con aria-pressed, dentro del panel y alcanzable con
    // Tab; al pulsarlo se repite la consulta sin esperar.
    var modo = document.createElement("button");
    modo.type = "button";
    modo.className = "auto-modo";
    modo.setAttribute("aria-pressed", this.modo === "contiene" ? "true" : "false");
    modo.textContent = this.textoModo();

    // Anuncia el número de resultados a quien no ve el panel.
    var estado = document.createElement("p");
    estado.className = "auto-estado sr-only";
    estado.setAttribute("role", "status");
    estado.setAttribute("aria-live", "polite");

    panel.appendChild(lista);
    panel.appendChild(sin);
    panel.appendChild(modo);
    panel.appendChild(estado);

    // El <input> se mueve dentro del contenedor: conserva `name`, `value`,
    // `id`, el formulario y todos sus atributos.
    input.parentNode.insertBefore(contenedor, input);
    contenedor.appendChild(input);
    contenedor.appendChild(panel);

    // Contrato de combobox (ARIA 1.2): el foco se queda en el <input> y la
    // opción resaltada se señala con `aria-activedescendant`.
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-haspopup", "listbox");
    input.setAttribute("aria-controls", this.listaId);
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");

    this.contenedor = contenedor;
    this.panel = panel;
    this.lista = lista;
    this.sin = sin;
    this.modoBoton = modo;
    this.estado = estado;
  };

  Auto.prototype.textoModo = function () {
    return this.modo === "contiene"
      ? "Coincidir: en cualquier parte"
      : "Coincidir: solo al inicio";
  };

  Auto.prototype.enganchar = function () {
    var self = this;
    var input = this.input;

    input.addEventListener("input", function () {
      self.programar(input.value);
    });

    input.addEventListener("keydown", function (eventoTecla) {
      if (eventoTecla.isComposing) return;
      var tecla = eventoTecla.key;
      var desplegado = !self.panel.hidden;

      if (tecla === "ArrowDown") {
        eventoTecla.preventDefault();
        if (desplegado && self.items.length) self.mover(1);
        else self.programar(input.value, 0);
        return;
      }
      if (tecla === "ArrowUp") {
        if (!desplegado) return;
        eventoTecla.preventDefault();
        self.mover(-1);
        return;
      }
      if (tecla === "Enter") {
        // Sin sugerencia resaltada el formulario se envía como siempre: así
        // el lector de códigos sigue funcionando sin tocar nada.
        if (desplegado && self.activo >= 0 && self.items[self.activo]) {
          eventoTecla.preventDefault();
          self.elegir(self.items[self.activo]);
        }
        return;
      }
      if (tecla === "Escape") {
        if (!desplegado) return;
        eventoTecla.preventDefault();
        eventoTecla.stopPropagation();
        self.cerrar();
        return;
      }
      if (tecla === "Tab") {
        self.cerrar();
        return;
      }
      if (desplegado && self.activo >= 0 && (tecla === "Home" || tecla === "End")) {
        eventoTecla.preventDefault();
        self.irA(tecla === "Home" ? 0 : self.items.length - 1);
      }
    });

    // Pulsar una sugerencia no debe sacarle el foco al <input> (y dentro de
    // un <label> el clic no debe reenviarse al campo).
    this.lista.addEventListener("mousedown", function (eventoRaton) {
      eventoRaton.preventDefault();
    });

    this.lista.addEventListener("click", function (eventoClick) {
      var fila = eventoClick.target.closest("[data-indice]");
      if (!fila) return;
      eventoClick.preventDefault();
      var indice = parseInt(fila.getAttribute("data-indice"), 10);
      self.elegir(self.items[indice]);
    });

    this.modoBoton.addEventListener("click", function (eventoClick) {
      eventoClick.preventDefault();
      self.modo = self.modo === "contiene" ? "prefijo" : "contiene";
      self.modoBoton.textContent = self.textoModo();
      self.modoBoton.setAttribute(
        "aria-pressed", self.modo === "contiene" ? "true" : "false"
      );
      self.estado.textContent = self.textoModo();
      // Repetir ya, sin esperar el debounce, y devolver el foco al campo para
      // que ↑/↓/Enter sigan funcionando.
      self.programar(input.value, 0);
      input.focus();
    });

    // Si el foco se va a otro control del mismo panel (el botón de modo), el
    // panel no se cierra: el clic todavía no ha ocurrido.
    input.addEventListener("blur", function (eventoFoco) {
      if (self.contenedor.contains(eventoFoco.relatedTarget)) return;
      self.cerrar();
    });
  };

  // ------------------------------------------------------------- consultar
  Auto.prototype.cancelar = function () {
    if (this.temporizador) {
      window.clearTimeout(this.temporizador);
      this.temporizador = null;
    }
    if (this.controlador) {
      this.controlador.abort();
      this.controlador = null;
    }
  };

  Auto.prototype.claveDe = function (consulta) {
    return [
      this.modo, this.bodega, consulta, this.limite, this.requiereExistencia
    ].join("|");
  };

  Auto.prototype.programar = function (valor, retardo) {
    var self = this;
    var consulta = texto(valor);
    this.cancelar();
    // Se anota ya, no cuando arranca la consulta: así una respuesta en vuelo
    // de la tecla anterior no alcanza a pintarse mientras se escribe.
    this.consulta = consulta.length >= this.minimo ? consulta : "";
    if (consulta.length < this.minimo) {
      this.items = [];
      this.total = null;
      this.hayMas = false;
      this.clave = "";
      this.cerrar();
      return;
    }
    // Misma consulta y mismos resultados: reabrir sin otra petición (por
    // ejemplo, ↓ después de Esc). El stock vivo se refresca al teclear.
    if (this.clave === this.claveDe(consulta) && this.items.length) {
      this.pintar();
      this.abrir();
      return;
    }
    this.temporizador = window.setTimeout(function () {
      self.consultar(consulta);
    }, retardo === undefined ? RETARDO : retardo);
  };

  Auto.prototype.consultar = function (consulta) {
    var self = this;
    var modo = this.modo;
    this.consulta = consulta;
    this.controlador = typeof AbortController === "function"
      ? new AbortController()
      : null;
    var opciones = { headers: { Accept: "application/json" } };
    if (this.controlador) opciones.signal = this.controlador.signal;

    var url = this.fuente +
      (this.fuente.indexOf("?") === -1 ? "?" : "&") +
      "q=" + encodeURIComponent(consulta) +
      "&modo=" + encodeURIComponent(modo) +
      "&limit=" + this.limite +
      "&solo_activos=1";
    if (this.bodega !== "") {
      url += "&bodega=" + encodeURIComponent(this.bodega);
    }

    fetch(url, opciones)
      .then(function (respuesta) {
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        return respuesta.json();
      })
      .then(function (datos) {
        // Una respuesta que llega tarde (otra tecla u otro modo) no pisa lo
        // que ya se escribió.
        if (self.consulta !== consulta || self.modo !== modo) return;
        self.items = datos && Array.isArray(datos.items) ? datos.items : [];
        self.total = datos && typeof datos.total === "number"
          ? datos.total
          : null;
        self.hayMas = Boolean(
          datos && (datos.hay_mas ||
            (typeof datos.total === "number" && datos.total > self.items.length))
        );
        self.clave = self.claveDe(consulta);
        self.activo = -1;
        self.sin.textContent = "Ningún producto activo coincide.";
        self.pintar();
        if (self.contenedor.contains(document.activeElement)) self.abrir();
      })
      .catch(function (error) {
        if (error && error.name === "AbortError") return;
        if (self.consulta !== consulta || self.modo !== modo) return;
        self.items = [];
        self.total = null;
        self.hayMas = false;
        self.clave = "";
        self.activo = -1;
        self.sin.textContent = "No se pudo buscar; use el botón Buscar.";
        self.pintar();
        if (self.contenedor.contains(document.activeElement)) self.abrir();
      });
  };

  // ----------------------------------------------------------------- pintar
  Auto.prototype.pintar = function () {
    var fragmento = document.createDocumentFragment();
    this.lista.innerHTML = "";
    this.sin.hidden = this.items.length > 0;
    this.lista.hidden = this.items.length === 0;

    for (var i = 0; i < this.items.length; i += 1) {
      var item = this.items[i];
      var existencia = Number(item.existencia || 0);
      var agotado = this.requiereExistencia && existencia <= 0;

      var fila = document.createElement("li");
      fila.className = "auto-opcion";
      fila.id = this.listaId + "-" + i;
      fila.setAttribute("role", "option");
      fila.setAttribute("data-indice", String(i));
      fila.setAttribute("aria-selected", "false");
      if (agotado) {
        // F2/F3 solo pueden vender lotes con existencia: se muestra, pero no
        // se elige. En las pantallas de consulta sí se puede elegir.
        fila.classList.add("auto-agotado");
        fila.setAttribute("aria-disabled", "true");
      } else if (existencia <= 0) {
        fila.classList.add("auto-cero");
      }

      var nombre = document.createElement("span");
      nombre.className = "auto-nombre";
      nombre.textContent = texto(item.nombre) || "(sin nombre)";

      var barcode = document.createElement("span");
      barcode.className = "auto-barcode";
      barcode.textContent = texto(item.barcode) || "sin código";

      var saldo = document.createElement("span");
      saldo.className = "auto-existencia";
      saldo.textContent = existencia > 0
        ? miles(existencia) + " en existencia"
        : "sin existencia";

      fila.appendChild(nombre);
      fila.appendChild(barcode);
      fila.appendChild(saldo);
      fragmento.appendChild(fila);
    }

    if (this.hayMas) {
      var mas = document.createElement("li");
      mas.className = "auto-mas";
      mas.setAttribute("role", "presentation");
      mas.textContent = this.items.length + " sugerencias; escriba más para afinar";
      fragmento.appendChild(mas);
    } else if (this.total !== null && this.total > this.items.length) {
      var resto = document.createElement("li");
      resto.className = "auto-mas";
      resto.setAttribute("role", "presentation");
      resto.textContent = miles(this.total) + " coincidencias; escriba más";
      fragmento.appendChild(resto);
    }

    this.lista.appendChild(fragmento);
    this.input.removeAttribute("aria-activedescendant");
    this.anunciar();
  };

  Auto.prototype.anunciar = function () {
    var total = this.items.length;
    var modo = this.modo === "contiene" ? ", en cualquier parte" : "";
    if (!total) {
      this.estado.textContent = "Sin resultados" + modo;
    } else if (this.hayMas) {
      this.estado.textContent = "Mostrando " + total +
        " productos activos" + modo + "; escriba más";
    } else {
      this.estado.textContent = total +
        (total === 1 ? " producto activo" : " productos activos") + modo;
    }
  };

  // --------------------------------------------------------------- abrir/cerrar
  Auto.prototype.abrir = function () {
    if (abierta && abierta !== this) abierta.cerrar();
    abierta = this;
    this.panel.hidden = false;
    this.input.setAttribute("aria-expanded", "true");
    this.posicionar();
  };

  // El campo puede vivir al final de una página larga: si no cabe debajo, el
  // panel se abre hacia arriba y nunca se queda cortado por el borde.
  Auto.prototype.posicionar = function () {
    if (this.panel.hidden) return;
    var margen = 12;
    var minimo = 150;
    var caja = this.input.getBoundingClientRect();

    this.panel.classList.remove("auto-arriba");
    this.lista.style.maxHeight = "";
    var alto = Math.min(this.panel.offsetHeight, 320);
    var abajo = window.innerHeight - caja.bottom - margen;
    var arriba = caja.top - margen;
    var haciaArriba = abajo < Math.min(alto, minimo) && arriba > abajo;

    this.panel.classList.toggle("auto-arriba", haciaArriba);
    var disponible = haciaArriba ? arriba : abajo;
    // El botón de modo ocupa su renglón: se descuenta del alto de la lista.
    this.lista.style.maxHeight =
      Math.max(96, Math.min(288, disponible - 48)) + "px";
  };

  Auto.prototype.cerrar = function () {
    this.cancelar();
    if (abierta === this) abierta = null;
    this.panel.hidden = true;
    this.input.setAttribute("aria-expanded", "false");
    this.input.removeAttribute("aria-activedescendant");
    this.activo = -1;
  };

  // --------------------------------------------------------------- resaltar
  Auto.prototype.mover = function (paso) {
    if (!this.items.length) return;
    var destino = this.activo + paso;
    if (destino < 0) destino = this.items.length - 1;
    if (destino >= this.items.length) destino = 0;
    this.irA(destino);
  };

  Auto.prototype.irA = function (indice) {
    if (!this.items.length) return;
    this.activo = Math.max(0, Math.min(indice, this.items.length - 1));
    var filas = this.lista.querySelectorAll("[data-indice]");
    for (var i = 0; i < filas.length; i += 1) {
      var esActiva = i === this.activo;
      filas[i].classList.toggle("auto-activo", esActiva);
      filas[i].setAttribute("aria-selected", esActiva ? "true" : "false");
    }
    this.input.setAttribute(
      "aria-activedescendant",
      this.listaId + "-" + this.activo
    );
    this.desplazar();
    this.anunciar();
  };

  Auto.prototype.desplazar = function () {
    if (this.activo < 0) return;
    var fila = this.lista.querySelector('[data-indice="' + this.activo + '"]');
    if (!fila) return;
    fila.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  // ----------------------------------------------------------------- elegir
  Auto.prototype.valorVisible = function (item) {
    if (this.valor === "id") return String(item.id);
    if (this.valor === "barcode") {
      return texto(item.barcode) || texto(item.nombre);
    }
    return texto(item.nombre);
  };

  Auto.prototype.elegir = function (item) {
    if (!item) return;
    if (this.requiereExistencia && Number(item.existencia || 0) <= 0) {
      // No se puede agregar sin existencia; el aviso va al lector de pantalla.
      this.estado.textContent = texto(item.nombre) + " no tiene existencia";
      return;
    }

    var input = this.input;
    var nombre = texto(item.nombre);
    input.value = this.valorVisible(item);

    // Campo oculto opcional para pantallas que envían `prd`: aquí no existe
    // y no hace falta, pero el componente lo rellena si está.
    var oculto = input.form ? input.form.querySelector(this.campo) : null;
    if (oculto) oculto.value = String(item.id);

    this.cancelar();
    this.cerrar();
    this.estado.textContent = nombre + " seleccionado";

    if (this.destino) {
      var url = this.destino;
      if (/\{(prd|barcode|nombre)\}/.test(url)) {
        url = url
          .replace(/\{prd\}/g, encodeURIComponent(String(item.id)))
          .replace(/\{barcode\}/g, encodeURIComponent(
            texto(item.barcode) || nombre))
          .replace(/\{nombre\}/g, encodeURIComponent(nombre));
      } else {
        // Compatibilidad con F2: `?agregar=<código de barra>`.
        var clave = texto(item.barcode) || nombre;
        url += (url.indexOf("?") === -1 ? "?" : "&") +
          "agregar=" + encodeURIComponent(clave);
      }
      window.location.assign(url);
      return;
    }

    if (input.form) {
      var boton = this.enviar ? document.querySelector(this.enviar) : null;
      if (typeof input.form.requestSubmit === "function") {
        // Con botón, el navegador respeta su formaction/formmethod (F3).
        if (boton) input.form.requestSubmit(boton);
        else input.form.requestSubmit();
      } else {
        input.form.submit();
      }
    }
  };

  // --------------------------------------------------------------- montaje
  function montar(input) {
    if (!input || input.tagName !== "INPUT") return;
    if (input.__autocompletarFA) return;
    try {
      input.__autocompletarFA = new Auto(input);
    } catch (error) {
      // Nunca dejar el campo peor que como estaba: si el montaje falla, se
      // devuelve el <input> a su sitio y se quitan los atributos ARIA.
      var contenedor = input.parentNode;
      if (contenedor && contenedor.classList.contains("auto")) {
        contenedor.parentNode.insertBefore(input, contenedor);
        contenedor.remove();
      }
      input.removeAttribute("role");
      input.removeAttribute("aria-expanded");
      input.removeAttribute("aria-haspopup");
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-autocomplete");
      delete input.__autocompletarFA;
    }
  }

  function montarTodo(raiz) {
    var base = raiz && raiz.querySelectorAll ? raiz : document;
    if (base.matches && base.matches("input[data-autocompletar-producto]")) {
      montar(base);
    }
    Array.prototype.forEach.call(
      base.querySelectorAll("input[data-autocompletar-producto]"),
      montar
    );
  }

  // Un solo juego de escuchas para toda la página.
  document.addEventListener("mousedown", function (eventoRaton) {
    if (!abierta) return;
    if (abierta.contenedor.contains(eventoRaton.target)) return;
    abierta.cerrar();
  }, true);

  document.addEventListener("keydown", function (eventoTecla) {
    if (eventoTecla.key === "Escape" && abierta) abierta.cerrar();
  });

  function reposicionar() {
    if (abierta) abierta.posicionar();
  }

  window.addEventListener("resize", reposicionar);
  window.addEventListener("scroll", reposicionar, true);

  // htmx: si un trozo trae el campo, se mejora también.
  function trasHtmx(raiz) {
    if (abierta && !document.documentElement.contains(abierta.input)) {
      abierta.cerrar();
    }
    montarTodo(raiz);
  }

  document.addEventListener("htmx:afterSwap", function (eventoHtmx) {
    trasHtmx(eventoHtmx.target);
  });
  document.addEventListener("htmx:afterSettle", function (eventoHtmx) {
    trasHtmx(eventoHtmx.target);
  });
  document.addEventListener("htmx:load", function (eventoHtmx) {
    trasHtmx(eventoHtmx.target);
  });

  window.AutocompletarProductoFA = { montar: montar, montarTodo: montarTodo };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      montarTodo();
    });
  } else {
    montarTodo();
  }
})();
