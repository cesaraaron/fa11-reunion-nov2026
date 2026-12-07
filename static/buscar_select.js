/*
 * Select buscable: mejora progresiva sobre un <select> nativo.
 *
 * Un <select> de 2.000 opciones (principio activo) no se puede usar con el
 * teclado ni con el ratón. Este archivo lo deja intacto —mismo `name`, mismas
 * opciones, mismo envío del formulario— y dibuja encima un disparador con la
 * pinta del control y un panel con caja de búsqueda.
 *
 * Se activa con `data-buscable` en el propio select:
 *
 *   <label>Principio activo
 *     <select name="pa" data-buscable>…</select>
 *   </label>
 *
 * Sin JavaScript no se toca nada: el select nativo sigue ahí y se usa como
 * siempre. La clase que lo oculta la pone este archivo, nunca el CSS.
 *
 * Al elegir, el valor se escribe en el select nativo y se disparan `input` y
 * `change` con burbuja, que es lo que esperan `tabla.js`, htmx y Alpine.
 *
 * Teclado: se escribe para filtrar; ↑/↓ mueven, Enter elige, Esc cierra y
 * **Tab elige la opción resaltada y pasa al control siguiente** (o al anterior
 * con Shift), igual que Enter pero sin quedarse en el campo. Con el panel
 * abierto y sin coincidencias, Tab sólo cierra y avanza.
 */
(function () {
  "use strict";

  var MAXIMO = 200;          // opciones pintadas por vez
  var MARGEN = 8;

  var secuencia = 0;
  var abierto = null;        // la instancia con el panel desplegado

  // ------------------------------------------------------------------ utils
  function normalizar(texto) {
    return String(texto === null || texto === undefined ? "" : texto)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  function textoDe(opcion) {
    return (opcion.textContent || "").replace(/\s+/g, " ").trim();
  }

  function etiquetaDe(select) {
    var propia = (select.getAttribute("aria-label") || "").trim();
    if (propia) return propia;
    var label = select.closest("label");
    if (!label) return "";
    // Sólo el texto propio del <label>: `textContent` arrastraría las 2.000
    // opciones y el nombre accesible sería inútil.
    var texto = "";
    for (var nodo = label.firstChild; nodo; nodo = nodo.nextSibling) {
      if (nodo.nodeType === 3) texto += nodo.nodeValue;
    }
    return texto.replace(/\s+/g, " ").trim().replace(/:\s*$/, "");
  }

  function evento(nombre) {
    return new Event(nombre, { bubbles: true, composed: true });
  }

  // -------------------------------------------------------------- instancia
  function Buscable(select) {
    this.select = select;
    this.numero = ++secuencia;
    this.panelId = "buscable-panel-" + this.numero;
    this.listaId = "buscable-lista-" + this.numero;
    this.entradaId = "buscable-buscar-" + this.numero;
    this.etiqueta = etiquetaDe(select) || select.name || "opción";
    this.opciones = [];
    this.coincidencias = [];
    this.activo = -1;
    this.firma = "";
    this.construir();
    this.refrescar();
    this.enganchar();
  }

  // --------------------------------------------------------------- montaje
  Buscable.prototype.construir = function () {
    var select = this.select;

    var contenedor = document.createElement("div");
    contenedor.className = "buscable";

    var disparador = document.createElement("div");
    disparador.className = "select select-sm buscable-disparador";
    disparador.setAttribute("role", "button");
    disparador.setAttribute("tabindex", "0");
    disparador.setAttribute("aria-haspopup", "listbox");
    disparador.setAttribute("aria-expanded", "false");
    disparador.setAttribute("aria-controls", this.listaId);

    var valor = document.createElement("span");
    valor.className = "buscable-valor";
    valor.setAttribute("aria-hidden", "true");
    disparador.appendChild(valor);

    // El ancho mínimo del nativo (p. ej. `min-w-56` en faltantes) tiene que
    // sobrevivir al ocultarlo, o la columna se encoge.
    var minimo = parseFloat(window.getComputedStyle(select).minWidth);
    if (minimo > 0) contenedor.style.minWidth = minimo + "px";

    select.parentNode.insertBefore(contenedor, select);
    contenedor.appendChild(disparador);
    contenedor.appendChild(select);

    // El nativo deja de verse y de recibir foco, pero sigue en el formulario:
    // `display:none` no excluye un control del envío (sólo `disabled`).
    select.classList.add("buscable-nativo");
    select.setAttribute("tabindex", "-1");
    select.setAttribute("aria-hidden", "true");
    select.hidden = true;
    // En línea para ganarle al `display:inline-flex` que da `select`.
    select.style.display = "none";

    this.contenedor = contenedor;
    this.disparador = disparador;
    this.valor = valor;
    this.panel = null;
    this.entrada = null;
    this.lista = null;
    this.sin = null;
    this.estado = null;
  };

  // El panel se crea la primera vez que se abre. En la tabla de faltantes hay
  // cientos de selects por página y no tiene sentido dejar cientos de paneles
  // ocultos colgando del <body>.
  Buscable.prototype.asegurarPanel = function () {
    if (this.panel) return;
    var self = this;

    var panel = document.createElement("div");
    panel.className = "buscable-panel";
    panel.id = this.panelId;
    panel.hidden = true;
    panel.__buscableFA = this;

    var entrada = document.createElement("input");
    entrada.type = "search";
    entrada.id = this.entradaId;
    entrada.className = "buscable-buscar";
    entrada.setAttribute("role", "combobox");
    entrada.setAttribute("aria-expanded", "false");
    entrada.setAttribute("aria-controls", this.listaId);
    entrada.setAttribute("aria-autocomplete", "list");
    entrada.setAttribute("aria-label", "Buscar en " + this.etiqueta);
    entrada.setAttribute("autocomplete", "off");
    entrada.setAttribute("autocapitalize", "off");
    entrada.setAttribute("spellcheck", "false");
    entrada.placeholder = "Buscar…";

    var lista = document.createElement("ul");
    lista.className = "buscable-lista";
    lista.id = this.listaId;
    lista.setAttribute("role", "listbox");
    lista.setAttribute("aria-label", this.etiqueta);

    var sin = document.createElement("p");
    sin.className = "buscable-sin";
    sin.hidden = true;
    sin.textContent = "Sin resultados";

    var estado = document.createElement("p");
    estado.className = "buscable-estado sr-only";
    estado.setAttribute("role", "status");
    estado.setAttribute("aria-live", "polite");

    panel.appendChild(entrada);
    panel.appendChild(sin);
    panel.appendChild(lista);
    panel.appendChild(estado);
    // Dentro de un <dialog> el panel tiene que colgar del diálogo: un panel
    // pegado al <body> queda detrás de la capa superior del modal.
    var anfitrion = self.select.closest("dialog") || document.body;
    anfitrion.appendChild(panel);
    if (anfitrion.tagName === "DIALOG") {
      anfitrion.addEventListener("close", function () {
        if (abierto && abierto.panel && anfitrion.contains(abierto.panel)) {
          abierto.cerrar(false);
        }
      });
    }

    entrada.addEventListener("input", function () {
      self.filtrar(entrada.value);
    });

    entrada.addEventListener("keydown", function (eventoTecla) {
      var tecla = eventoTecla.key;
      if (tecla === "ArrowDown") {
        eventoTecla.preventDefault();
        self.mover(1);
      } else if (tecla === "ArrowUp") {
        eventoTecla.preventDefault();
        self.mover(-1);
      } else if (tecla === "Home") {
        eventoTecla.preventDefault();
        self.irA(0);
      } else if (tecla === "End") {
        eventoTecla.preventDefault();
        self.irA(self.visibles() - 1);
      } else if (tecla === "Enter") {
        eventoTecla.preventDefault();
        self.elegir(self.coincidencias[self.activo]);
      } else if (tecla === "Escape") {
        eventoTecla.preventDefault();
        eventoTecla.stopPropagation();
        self.cerrar(true);
      } else if (tecla === "Tab") {
        // Tab se comporta como Enter: si hay una opción resaltada, se elige y
        // el foco sigue su camino natural (siguiente/anterior control). Así el
        // dedo no tiene que soltar el teclado: buscar, Tab, cantidad, Tab…
        eventoTecla.preventDefault();
        var resaltada = self.coincidencias[self.activo];
        if (resaltada && !resaltada.deshabilitada) {
          // `elegir` cierra el panel y devuelve el foco al disparador.
          self.elegir(resaltada);
        } else {
          self.cerrar(true);
        }
        self.avanzarFoco(eventoTecla.shiftKey);
      }
    });

    // Conservar el foco en la caja de búsqueda al pulsar una opción.
    lista.addEventListener("mousedown", function (eventoRaton) {
      eventoRaton.preventDefault();
    });

    lista.addEventListener("click", function (eventoClick) {
      var fila = eventoClick.target.closest("[data-indice]");
      if (!fila) return;
      var indice = parseInt(fila.getAttribute("data-indice"), 10);
      self.elegir(self.coincidencias[indice]);
    });

    this.panel = panel;
    this.entrada = entrada;
    this.lista = lista;
    this.sin = sin;
    this.estado = estado;
  };

  Buscable.prototype.enganchar = function () {
    var self = this;

    this.disparador.addEventListener("click", function (eventoClick) {
      // Un <label> que envuelve al select reenviaría el clic al nativo.
      eventoClick.preventDefault();
      eventoClick.stopPropagation();
      if (abierto === self) self.cerrar(true);
      else self.abrir();
    });

    this.disparador.addEventListener("keydown", function (eventoTecla) {
      var tecla = eventoTecla.key;
      if (tecla === "Enter" || tecla === " " ||
          tecla === "ArrowDown" || tecla === "ArrowUp") {
        eventoTecla.preventDefault();
        if (abierto === self) {
          self.cerrar(true);
        } else {
          self.abrir();
          if (tecla === "ArrowUp") self.mover(-1);
        }
        return;
      }
      // Escribir con el disparador enfocado abre y busca de una vez.
      if (tecla.length === 1 && !eventoTecla.ctrlKey && !eventoTecla.metaKey &&
          !eventoTecla.altKey) {
        eventoTecla.preventDefault();
        self.abrir();
        self.entrada.value = tecla;
        self.filtrar(tecla);
      }
    });

    // Si otro código cambia el select, el disparador se entera.
    this.select.addEventListener("change", function () {
      self.refrescar();
    });

    if (this.select.form) {
      this.select.form.addEventListener("reset", function () {
        window.setTimeout(function () {
          self.refrescar();
        }, 0);
      });
    }
  };

  // --------------------------------------------------------------- opciones
  Buscable.prototype.refrescar = function () {
    this.actualizarValor();
  };

  Buscable.prototype.prepararOpciones = function () {
    var opciones = Array.prototype.slice.call(this.select.options);
    // La firma incluye ocultas/deshabilitadas: al filtrar el select (categoría
    // → subcategoría) el panel tiene que recalcularse aunque no cambie el
    // número de opciones.
    var firma = opciones.length + "|" +
      opciones.map(function (o) {
        return (o.hidden ? "h" : "") + (o.disabled ? "d" : "");
      }).join("") + "|" +
      (opciones[0] ? textoDe(opciones[0]) : "") +
      "|" + (opciones[opciones.length - 1] ? textoDe(opciones[opciones.length - 1]) : "");
    if (firma !== this.firma) {
      this.firma = firma;
      this.opciones = this.preparar(opciones);
    }
  };

  Buscable.prototype.preparar = function (opciones) {
    var vacias = [];
    var resto = [];
    for (var i = 0; i < opciones.length; i += 1) {
      var opcion = opciones[i];
      if (opcion.hidden) continue;
      var texto = textoDe(opcion);
      var valor = opcion.value;
      var item = {
        indice: i,
        valor: valor,
        texto: texto || valor,
        vacia: valor === "" || texto === "",
        deshabilitada: opcion.disabled,
        // El valor también se busca: un código de laboratorio o de cuenta
        // sirve para llegar a la opción.
        aguja: normalizar(texto + " " + valor)
      };
      (item.vacia ? vacias : resto).push(item);
    }
    // Las opciones vacías (Todos / —) primero, como en el select nativo.
    return vacias.concat(resto);
  };

  Buscable.prototype.actualizarValor = function () {
    var select = this.select;
    var opcion = select.options[select.selectedIndex];
    var texto = opcion ? textoDe(opcion) : "";
    if (!texto && opcion) texto = opcion.value;
    if (!texto && select.options.length) texto = textoDe(select.options[0]);
    this.valor.textContent = texto || "—";
    // Si el nativo traía un `title` de ayuda (F2: «Quién la elimina»), se
    // conserva en vez de reemplazarlo por el valor.
    this.disparador.title =
      this.select.getAttribute("title") || texto || "";
    this.disparador.setAttribute(
      "aria-label",
      this.etiqueta + (texto ? ": " + texto : "")
    );
  };

  // --------------------------------------------------------------- abrir/cerrar
  Buscable.prototype.abrir = function () {
    if (abierto && abierto !== this) abierto.cerrar(false);
    this.refrescar();
    this.prepararOpciones();
    this.asegurarPanel();
    abierto = this;
    this.entrada.value = "";
    this.filtrar("");

    this.panel.hidden = false;
    this.disparador.setAttribute("aria-expanded", "true");
    this.entrada.setAttribute("aria-expanded", "true");
    this.posicionar();
    this.entrada.focus();
    this.desplazarActivo();
  };

  Buscable.prototype.cerrar = function (devolverFoco) {
    if (!this.panel || this.panel.hidden) {
      if (abierto === this) abierto = null;
      return;
    }
    this.panel.hidden = true;
    this.panel.style.top = "";
    this.panel.style.left = "";
    this.panel.style.width = "";
    this.disparador.setAttribute("aria-expanded", "false");
    this.entrada.setAttribute("aria-expanded", "false");
    this.entrada.removeAttribute("aria-activedescendant");
    if (abierto === this) abierto = null;
    if (devolverFoco) this.disparador.focus();
  };

  Buscable.prototype.posicionar = function () {
    if (!abierto || abierto !== this || !this.panel || this.panel.hidden) return;
    var caja = this.disparador.getBoundingClientRect();
    // Si el control se fue de la pantalla (scroll de la tabla), no se queda
    // un panel flotando en el borde.
    if (caja.bottom < 0 || caja.top > window.innerHeight) {
      this.cerrar(false);
      return;
    }
    var ancho = Math.max(caja.width, 300);
    ancho = Math.min(ancho, window.innerWidth - MARGEN * 2);
    this.panel.style.width = ancho + "px";
    // Medir con el panel ya visible: su alto depende de las coincidencias.
    this.panel.style.top = "0px";
    this.panel.style.left = "0px";
    var alto = this.panel.offsetHeight;
    var abajo = window.innerHeight - caja.bottom - MARGEN;
    var arriba = caja.top - MARGEN;
    var haciaArriba = alto > abajo && arriba > abajo;
    var izquierda = Math.min(
      Math.max(MARGEN, caja.left),
      Math.max(MARGEN, window.innerWidth - ancho - MARGEN)
    );
    this.panel.style.left = Math.round(izquierda) + "px";
    this.panel.style.top = Math.round(
      haciaArriba ? Math.max(MARGEN, caja.top - alto - 4) : caja.bottom + 4
    ) + "px";
  };

  // --------------------------------------------------------------- filtrado
  Buscable.prototype.visibles = function () {
    return Math.min(this.coincidencias.length, MAXIMO);
  };

  Buscable.prototype.filtrar = function (consulta) {
    var busca = normalizar(consulta);
    var coincidencias = [];
    for (var i = 0; i < this.opciones.length; i += 1) {
      var item = this.opciones[i];
      if (!busca || item.aguja.indexOf(busca) !== -1) coincidencias.push(item);
    }
    this.coincidencias = coincidencias;

    // Con la caja vacía se resalta el valor actual; al escribir, el primero.
    this.activo = -1;
    if (coincidencias.length) {
      if (!busca) {
        var actual = this.select.selectedIndex;
        for (var j = 0; j < coincidencias.length; j += 1) {
          if (coincidencias[j].indice === actual) {
            this.activo = j;
            break;
          }
        }
      }
      if (this.activo < 0) this.activo = 0;
    }
    this.pintar();
    this.desplazarActivo();
  };

  Buscable.prototype.pintar = function () {
    var total = this.coincidencias.length;
    var visibles = this.visibles();
    var fragmento = document.createDocumentFragment();

    this.lista.innerHTML = "";
    this.sin.hidden = total > 0;
    this.lista.hidden = total === 0;

    for (var i = 0; i < visibles; i += 1) {
      var item = this.coincidencias[i];
      var fila = document.createElement("li");
      fila.className = "buscable-opcion";
      fila.id = this.listaId + "-" + i;
      fila.setAttribute("role", "option");
      fila.setAttribute("data-indice", String(i));
      fila.setAttribute("aria-selected", String(item.indice === this.select.selectedIndex));
      if (item.deshabilitada) fila.setAttribute("aria-disabled", "true");
      fila.textContent = item.texto;
      if (i === this.activo) fila.classList.add("buscable-activo");
      fragmento.appendChild(fila);
    }

    if (total > visibles) {
      var mas = document.createElement("li");
      mas.className = "buscable-mas";
      mas.setAttribute("role", "presentation");
      mas.textContent = (total - visibles).toLocaleString("en-US") + " más…";
      fragmento.appendChild(mas);
    }

    this.lista.appendChild(fragmento);

    if (total === 0) {
      this.estado.textContent = "Sin resultados";
    } else if (total > visibles) {
      this.estado.textContent = "Mostrando " + visibles + " de " + total;
    } else {
      this.estado.textContent = total + (total === 1 ? " resultado" : " resultados");
    }

    if (this.activo >= 0 && this.activo < visibles) {
      this.entrada.setAttribute(
        "aria-activedescendant",
        this.listaId + "-" + this.activo
      );
    } else {
      this.entrada.removeAttribute("aria-activedescendant");
    }
  };

  Buscable.prototype.mover = function (paso) {
    var visibles = this.visibles();
    if (!visibles) return;
    var destino = this.activo < 0 ? 0 : this.activo + paso;
    if (destino < 0) destino = visibles - 1;
    if (destino >= visibles) destino = 0;
    this.irA(destino);
  };

  Buscable.prototype.irA = function (indice) {
    var visibles = this.visibles();
    if (!visibles) return;
    this.activo = Math.max(0, Math.min(indice, visibles - 1));
    var filas = this.lista.querySelectorAll("[data-indice]");
    for (var i = 0; i < filas.length; i += 1) {
      filas[i].classList.toggle("buscable-activo", i === this.activo);
    }
    this.entrada.setAttribute(
      "aria-activedescendant",
      this.listaId + "-" + this.activo
    );
    this.desplazarActivo();
  };

  Buscable.prototype.desplazarActivo = function () {
    if (this.activo < 0) return;
    var fila = this.lista.querySelector('[data-indice="' + this.activo + '"]');
    if (!fila) return;
    // `nearest` no arrastra la página cuando el panel ya está a la vista.
    fila.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  // Tab tiene que seguir el orden de la página, no el del panel (que vive al
  // final del <body> para no quedar recortado por la tabla).
  Buscable.prototype.avanzarFoco = function (atras) {
    var focos = document.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
      'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    var orden = Array.prototype.filter.call(focos, function (elemento) {
      if (elemento.disabled || elemento.tabIndex === -1) return false;
      if (elemento.closest(".buscable-panel")) return false;
      return elemento.offsetParent !== null || elemento === document.activeElement;
    });
    var posicion = orden.indexOf(this.disparador);
    if (posicion === -1) return;
    var destino = orden[posicion + (atras ? -1 : 1)];
    if (destino) destino.focus();
  };

  // --------------------------------------------------------------- elegir
  Buscable.prototype.elegir = function (item) {
    if (!item || item.deshabilitada) return;
    var select = this.select;
    var cambio = select.selectedIndex !== item.indice;
    select.selectedIndex = item.indice;
    this.actualizarValor();
    this.cerrar(true);
    if (cambio) {
      // Mismo contrato que un select nativo: primero `input`, luego `change`.
      select.dispatchEvent(evento("input"));
      select.dispatchEvent(evento("change"));
    }
  };

  // --------------------------------------------------------------- montaje
  function montar(select) {
    if (!select || select.tagName !== "SELECT") return;
    if (select.multiple || select.disabled) return;
    if (select.__buscableFA) return;
    try {
      select.__buscableFA = new Buscable(select);
    } catch (error) {
      // Si algo falla, se deja el select nativo exactamente como estaba:
      // nunca debe quedar oculto por una mejora que no llegó a montarse.
      var contenedor = select.parentNode;
      if (contenedor && contenedor.classList.contains("buscable")) {
        contenedor.parentNode.insertBefore(select, contenedor);
        contenedor.remove();
      }
      select.style.display = "";
      select.hidden = false;
      select.removeAttribute("aria-hidden");
      select.removeAttribute("tabindex");
      select.classList.remove("buscable-nativo");
      delete select.__buscableFA;
    }
  }

  function montarTodo(raiz) {
    var base = raiz && raiz.querySelectorAll ? raiz : document;
    if (base.matches && base.matches("select[data-buscable]")) montar(base);
    Array.prototype.forEach.call(
      base.querySelectorAll("select[data-buscable]"),
      montar
    );
  }

  function cerrarHuerfano() {
    if (abierto && !document.documentElement.contains(abierto.select)) {
      abierto.cerrar(false);
    }
  }

  // htmx sustituye la tabla de faltantes entera: los paneles de los selects
  // que ya no están en el documento se van con ellos.
  function limpiarPaneles() {
    Array.prototype.forEach.call(
      document.querySelectorAll(".buscable-panel"),
      function (panel) {
        var dueno = panel.__buscableFA;
        if (!dueno || !document.documentElement.contains(dueno.select)) {
          panel.remove();
        }
      }
    );
  }

  // Un solo juego de escuchas para toda la página.
  document.addEventListener("mousedown", function (eventoRaton) {
    if (!abierto || !abierto.panel) return;
    if (abierto.panel.contains(eventoRaton.target)) return;
    if (abierto.disparador.contains(eventoRaton.target)) return;
    abierto.cerrar(false);
  }, true);

  document.addEventListener("keydown", function (eventoTecla) {
    if (eventoTecla.key === "Escape" && abierto) {
      eventoTecla.preventDefault();
      abierto.cerrar(true);
    }
  });

  function reposicionar(eventoPagina) {
    if (!abierto || !abierto.panel) return;
    if (eventoPagina && eventoPagina.target &&
        abierto.panel.contains(eventoPagina.target)) return;
    abierto.posicionar();
  }

  window.addEventListener("resize", reposicionar);
  window.addEventListener("scroll", reposicionar, true);

  // htmx reemplaza tablas enteras (faltantes): hay que mejorarlas otra vez y
  // cerrar el panel si su select desapareció del documento.
  function trasHtmx(raiz) {
    cerrarHuerfano();
    limpiarPaneles();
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

  window.BuscarSelectFA = { montar: montar, montarTodo: montarTodo };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      montarTodo();
    });
  } else {
    montarTodo();
  }
})();
