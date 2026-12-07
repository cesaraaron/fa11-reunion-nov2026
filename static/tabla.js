/*
 * Tabla virtual reutilizable (sin dependencias, sin CDN).
 *
 * El servidor manda como máximo una página de filas y celdas ya formateadas
 * como texto. Este componente sólo pinta una ventana fija de filas y traduce
 * la posición del scroll en un offset: la barra de desplazamiento es una
 * ilusión respaldada por un total acotado.
 *
 * Se monta sobre:
 *
 *   <div data-tabla data-vista="productos" data-fuente="/api/tabla/productos"
 *        data-alto="70vh" data-fila-alto="32" data-total="123">
 *     <form data-filtros>…</form>
 *     <div data-columnas></div>
 *     <p data-estado aria-live="polite"></p>
 *     <div data-marco>…tabla estática…</div>
 *   </div>
 *
 * Sin JavaScript, el HTML estático del servidor sigue mostrando la primera
 * página; este archivo sólo la reemplaza cuando corre.
 */
(function () {
  "use strict";

  var OVERSCAN = 8;
  var TAMANO = 100;
  var MAX_PAGINAS = 10;
  var ALTO_FILA = 44;
  var ESPERA_FILTRO = 300;

  // ------------------------------------------------------------------ utils
  function leerJson(clave, porDefecto) {
    try {
      var crudo = window.localStorage.getItem(clave);
      if (!crudo) return porDefecto;
      var valor = JSON.parse(crudo);
      return valor === null || valor === undefined ? porDefecto : valor;
    } catch (error) {
      return porDefecto;
    }
  }

  function guardarJson(clave, valor) {
    try {
      window.localStorage.setItem(clave, JSON.stringify(valor));
    } catch (error) {
      /* localStorage lleno o deshabilitado: seguimos sin persistir */
    }
  }

  function numero(valor) {
    return Number(valor || 0).toLocaleString("en-US");
  }

  function leerColumnas(marco) {
    var celdas = marco.querySelectorAll("thead th[data-clave]");
    return Array.prototype.map.call(celdas, function (th, indice) {
      var tipo = th.getAttribute("data-tipo") || "texto";
      return {
        indice: indice,
        clave: th.getAttribute("data-clave"),
        etiqueta: th.getAttribute("data-etiqueta") || (th.textContent || "").trim(),
        tipo: tipo,
        ancho: parseInt(th.getAttribute("data-ancho") || "", 10) || 140,
        alinear: th.getAttribute("data-alinear") || "left",
        ordenable: th.getAttribute("data-ordenable") !== "0",
        total: th.getAttribute("data-total") === "1",
        // Sólo el marcado que el servidor construyó a propósito se inyecta.
        html: th.getAttribute("data-html") === "1" ||
          tipo === "badge" || tipo === "enlace"
      };
    });
  }

  // ------------------------------------------------------------------ tabla
  function Tabla(raiz) {
    this.raiz = raiz;
    this.vista = raiz.getAttribute("data-vista") || "tabla";
    this.fuente = raiz.getAttribute("data-fuente") || "/api/tabla/" + encodeURIComponent(this.vista);
    this.alto = raiz.getAttribute("data-alto") || "70vh";
    this.filaAlto = parseInt(raiz.getAttribute("data-fila-alto") || "", 10) || ALTO_FILA;
    this.vacio = raiz.getAttribute("data-vacio") || "Sin resultados";
    this.filaEnlace = raiz.hasAttribute("data-fila-enlace");
    var tituloPagina = document.querySelector("h1, h2");
    this.etiqueta = raiz.getAttribute("data-etiqueta") ||
      (tituloPagina ? tituloPagina.textContent.trim() : "") ||
      "Tabla de datos";

    this.marco = raiz.querySelector("[data-marco]");
    this.form = raiz.querySelector("[data-filtros]") || document.querySelector("form[data-filtros]");
    this.estado = raiz.querySelector("[data-estado]");
    this.zonaColumnas = raiz.querySelector("[data-columnas]");
    if (!this.marco) return;

    this.marco.setAttribute("role", "region");
    if (!this.marco.hasAttribute("tabindex")) {
      this.marco.setAttribute("tabindex", "0");
    }
    if (!this.marco.hasAttribute("aria-label")) {
      this.marco.setAttribute("aria-label", this.etiqueta);
    }

    this.columnas = leerColumnas(this.marco);
    if (!this.columnas.length) return;

    this.total = parseInt(raiz.getAttribute("data-total") || "0", 10) || 0;
    this.totalExacto = raiz.getAttribute("data-total-exacto") !== "0";
    this.anchos = leerJson("tabla:" + this.vista + ":anchos", {});
    var visibles = leerJson("tabla:" + this.vista + ":visibles", null);
    this.visibles = Array.isArray(visibles) && visibles.length ? visibles : null;

    this.paginas = new Map();
    this.seleccion = new Map();
    this.seleccionTodo = false;
    this.excluidas = new Map();
    this.pedidas = new Set();
    this.control = null;
    this.cargando = false;
    this.tabla = null;
    this.cuerpo = null;
    this.pie = null;
    this.cols = {};
    this.orden = "";
    this.dir = "asc";
    this.totales = null;
    this.desde = 0;
    this.hasta = 0;

    this.marco.style.height = this.alto;
    this.marco.style.setProperty("--tabla-fila-alto", this.filaAlto + "px");

    // Barra de totales fuera del área que se desplaza. Un `tfoot` con
    // `position: sticky` no se queda pegado en Chrome (comprobado), así que el
    // pie se dibuja fuera del marco y se actualiza con cada página.
    this.pieBarra = document.createElement("div");
    this.pieBarra.className = "tabla-pie";
    this.pieBarra.hidden = true;
    this.marco.parentNode.insertBefore(this.pieBarra, this.marco.nextSibling);

    this.crearBarra();
    this.crearError();
    this.crearMenu();
    this.enganchar();
    this.cargar([0]);
  }

  // ---------------------------------------------------------------- helpers
  Tabla.prototype.columna = function (clave) {
    for (var i = 0; i < this.columnas.length; i += 1) {
      if (this.columnas[i].clave === clave) return this.columnas[i];
    }
    return null;
  };

  Tabla.prototype.esVisible = function (clave) {
    if (!this.visibles) return true;
    return this.visibles.indexOf(clave) !== -1;
  };

  Tabla.prototype.columnasVisibles = function () {
    var self = this;
    var visibles = this.columnas.filter(function (columna) {
      return self.esVisible(columna.clave);
    });
    return visibles.length ? visibles : this.columnas;
  };

  Tabla.prototype.clavePagina = function (offset) {
    return this.orden + "|" + this.dir + "|" + offset;
  };

  Tabla.prototype.url = function (ruta, offset, limite) {
    var url = new URL(ruta, window.location.origin);
    if (this.orden) {
      url.searchParams.set("orden", this.orden);
      url.searchParams.set("dir", this.dir);
    }
    if (offset !== null && offset !== undefined) {
      url.searchParams.set("offset", String(offset));
      url.searchParams.set("limit", String(limite || TAMANO));
    }
    if (this.form) {
      new FormData(this.form).forEach(function (valor, clave) {
        if (valor === null || valor === "" || valor === undefined) return;
        url.searchParams.append(clave, valor);
      });
    }
    return url.toString();
  };

  Tabla.prototype.urlExportacion = function () {
    return this.url(this.fuente.replace(/\/$/, "") + "/export.csv", null);
  };

  Tabla.prototype.urlExportacionXlsx = function () {
    return this.url(this.fuente.replace(/\/$/, "") + "/export.xlsx", null);
  };

  Tabla.prototype.ventana = function () {
    var alto = this.marco.clientHeight || 0;
    var scroll = this.marco.scrollTop || 0;
    var desde = Math.max(0, Math.floor(scroll / this.filaAlto) - OVERSCAN);
    var hasta = Math.min(
      this.total,
      Math.ceil((scroll + alto) / this.filaAlto) + OVERSCAN
    );
    if (hasta <= desde) hasta = Math.min(this.total, desde + 1);
    return { desde: desde, hasta: hasta };
  };

  Tabla.prototype.paginasDeVentana = function (ventana) {
    var offsets = [];
    if (!this.total) return offsets;
    var primera = Math.floor(ventana.desde / TAMANO) * TAMANO;
    var ultima = Math.floor(Math.max(ventana.desde, ventana.hasta - 1) / TAMANO) * TAMANO;
    for (var offset = primera; offset <= ultima; offset += TAMANO) {
      offsets.push(offset);
    }
    return offsets;
  };

  Tabla.prototype.filaEn = function (indice) {
    var offset = Math.floor(indice / TAMANO) * TAMANO;
    var pagina = this.paginas.get(this.clavePagina(offset));
    if (!pagina) return null;
    return pagina.filas[indice - offset] || null;
  };

  Tabla.prototype.claveEn = function (indice) {
    var offset = Math.floor(indice / TAMANO) * TAMANO;
    var pagina = this.paginas.get(this.clavePagina(offset));
    if (!pagina) return "";
    return pagina.claves[indice - offset] || "";
  };

  // -------------------------------------------------------------- peticiones
  Tabla.prototype.cargar = function (offsets) {
    var self = this;
    var faltan = offsets.filter(function (offset) {
      return !self.paginas.has(self.clavePagina(offset));
    });
    if (!faltan.length) {
      this.pintar();
      return;
    }

    if (this.control) this.control.abort();
    var control = new AbortController();
    this.control = control;
    this.cargando = true;
    this.pedidas = new Set(faltan);
    this.marco.setAttribute("aria-busy", "true");

    var pedidos = faltan.map(function (offset) {
      return fetch(self.url(self.fuente, offset), {
        signal: control.signal,
        headers: { "Accept": "application/json" }
      }).then(function (respuesta) {
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        return respuesta.json();
      }).then(function (datos) {
        return { offset: offset, datos: datos };
      });
    });

    // Pinta ya la ventana con filas vacías: el marco responde al scroll antes
    // de que llegue la consulta, en vez de dejar el área en blanco.
    this.pintar();

    Promise.all(pedidos).then(function (resultados) {
      if (control.signal.aborted) return;
      self.control = null;
      self.cargando = false;
      self.pedidas = new Set();
      self.marco.removeAttribute("aria-busy");
      self.ocultarError();

      var primero = resultados[0];
      if (primero) {
        self.orden = primero.datos.orden || "";
        self.dir = primero.datos.dir || "asc";
        self.total = Number(primero.datos.total) || 0;
        self.totalExacto = primero.datos.total_exacto !== false;
        self.totales = primero.datos.totales || null;
      }
      resultados.forEach(function (resultado) {
        self.paginas.set(
          self.clavePagina(resultado.offset),
          {
            filas: resultado.datos.filas || [],
            claves: resultado.datos.claves || []
          }
        );
      });
      self.recortarCache();
      self.actualizarFlechas();
      self.actualizarExportar();
      self.pintar();
      self.actualizarSeleccion();
    }).catch(function (error) {
      if (control.signal.aborted || (error && error.name === "AbortError")) return;
      self.control = null;
      self.cargando = false;
      self.pedidas = new Set();
      self.marco.removeAttribute("aria-busy");
      self.mostrarError();
    });
  };

  Tabla.prototype.recortarCache = function () {
    if (this.paginas.size <= MAX_PAGINAS) return;
    var enPantalla = new Set(this.paginasDeVentana(this.ventana()));
    var claves = Array.from(this.paginas.keys());
    for (var i = 0; i < claves.length && this.paginas.size > MAX_PAGINAS; i += 1) {
      var offset = parseInt(claves[i].split("|")[2], 10);
      if (!enPantalla.has(offset)) this.paginas.delete(claves[i]);
    }
  };

  // ----------------------------------------------------------------- pintado
  Tabla.prototype.pintar = function () {
    if (!this.marco) return;

    if (this.total <= 0) {
      this.pintarVacia();
      return;
    }

    // Reconstruir la tabla vacía puede recortar el scroll a 0; se guarda la
    // posición deseada y se restaura cuando el contenido ya tiene su altura.
    var scroll = this._scrollPendiente !== undefined
      ? this._scrollPendiente
      : (this.marco.scrollTop || 0);
    if (!this.tabla) this.construir();

    var alto = this.marco.clientHeight || 0;
    var desde = Math.max(0, Math.floor(scroll / this.filaAlto) - OVERSCAN);
    var hasta = Math.min(
      this.total,
      Math.ceil((scroll + alto) / this.filaAlto) + OVERSCAN
    );
    if (hasta <= desde) hasta = Math.min(this.total, desde + 1);
    this.desde = desde;
    this.hasta = hasta;

    var visibles = this.columnasVisibles();
    var cuantas = visibles.length + 1;
    var fragmento = document.createDocumentFragment();

    if (desde > 0) {
      fragmento.appendChild(this.espaciador(desde * this.filaAlto, cuantas));
    }
    for (var indice = desde; indice < hasta; indice += 1) {
      var fila = this.filaEn(indice);
      fragmento.appendChild(
        fila ? this.crearFila(fila, indice, visibles) : this.filaVacia(cuantas)
      );
    }
    var resto = this.total - hasta;
    if (resto > 0) {
      fragmento.appendChild(this.espaciador(resto * this.filaAlto, cuantas));
    }

    this.cuerpo.innerHTML = "";
    this.cuerpo.appendChild(fragmento);
    this._scrollPendiente = undefined;
    if (this.marco.scrollTop !== scroll) this.marco.scrollTop = scroll;

    this.tabla.setAttribute("aria-rowcount", String(this.total + 1));
    this.actualizarPie();
    this.actualizarEstado();
  };

  Tabla.prototype.pintarVacia = function () {
    this.marco.innerHTML = "";
    this.marco.scrollTop = 0;
    this._scrollPendiente = undefined;
    var mensaje = document.createElement("p");
    mensaje.className = "tabla-vacia";
    mensaje.textContent = this.vacio;
    this.marco.appendChild(mensaje);
    this.tabla = null;
    this.cuerpo = null;
    this.pie = null;
    this.desde = 0;
    this.hasta = 0;
    this.checkTodos = null;
    this.seleccionTodo = false;
    this.excluidas.clear();
    this.actualizarEstado();
  };

  Tabla.prototype.espaciador = function (alto, columnas) {
    var fila = document.createElement("tr");
    fila.className = "tabla-espaciador";
    fila.setAttribute("aria-hidden", "true");
    var celda = document.createElement("td");
    celda.colSpan = columnas;
    celda.style.height = Math.max(0, Math.round(alto)) + "px";
    fila.appendChild(celda);
    return fila;
  };

  Tabla.prototype.filaVacia = function (columnas) {
    var fila = document.createElement("tr");
    fila.className = "tabla-cargando";
    for (var i = 0; i < columnas; i += 1) {
      fila.appendChild(document.createElement("td"));
    }
    return fila;
  };

  Tabla.prototype.crearFila = function (celdas, indice, visibles) {
    var self = this;
    var fila = document.createElement("tr");
    fila.setAttribute("aria-rowindex", String(indice + 2));
    var clave = this.claveEn(indice) || "";
    if (clave) fila.setAttribute("data-clave", clave);
    if (clave && this.estaMarcada(clave)) {
      fila.setAttribute("data-seleccionada", "1");
    }
    // Solo las columnas html traen marcado del servidor; el texto del usuario
    // (comentarios, nombres) nunca se interpreta como enlace. Se guarda para
    // "Abrir" del menú y para el doble clic de las vistas que lo habilitan.
    for (var i = 0; i < celdas.length; i += 1) {
      var columnaHtml = this.columnas[i];
      if (!columnaHtml || !columnaHtml.html) continue;
      var enlace = /<a\s[^>]*href="([^"]+)"/i.exec(String(celdas[i] || ""));
      if (enlace) {
        fila.dataset.href = enlace[1];
        break;
      }
    }

    var celdaSeleccion = document.createElement("td");
    celdaSeleccion.className = "tabla-seleccion";
    if (clave) {
      var check = document.createElement("input");
      check.type = "checkbox";
      check.className = "tabla-check";
      check.checked = this.estaMarcada(clave);
      check.setAttribute("aria-label", "Seleccionar fila");
      check.addEventListener("click", function (evento) {
        evento.stopPropagation();
      });
      check.addEventListener("dblclick", function (evento) {
        evento.stopPropagation();
      });
      check.addEventListener("change", function () {
        if (self.seleccionTodo) {
          if (check.checked) {
            self.excluidas.delete(clave);
          } else {
            self.excluidas.set(clave, celdas.slice());
          }
        } else if (check.checked) {
          self.seleccion.set(clave, celdas.slice());
        } else {
          self.seleccion.delete(clave);
        }
        self.actualizarSeleccion();
      });
      celdaSeleccion.appendChild(check);
    }
    fila.appendChild(celdaSeleccion);

    visibles.forEach(function (columna) {
      var celda = document.createElement("td");
      if (columna.alinear === "right") celda.className = "num";
      if (columna.alinear === "center") celda.className = "centro";
      var valor = celdas[columna.indice];
      if (valor === null || valor === undefined) valor = "";
      if (columna.html) {
        // Marcado construido por el servidor (badge/enlace), nunca del usuario.
        celda.innerHTML = String(valor);
      } else {
        celda.textContent = String(valor);
      }
      fila.appendChild(celda);
    });
    return fila;
  };

  Tabla.prototype.construir = function () {
    var self = this;
    var visibles = this.columnasVisibles();
    this._scrollPendiente = this.marco.scrollTop;
    this.marco.innerHTML = "";
    this.cols = {};

    var tabla = document.createElement("table");
    tabla.setAttribute("role", "grid");
    tabla.setAttribute("aria-rowcount", String(this.total + 1));

    var caption = document.createElement("caption");
    caption.className = "solo-lectores";
    caption.textContent = this.etiqueta;
    tabla.appendChild(caption);

    var grupo = document.createElement("colgroup");
    var colSeleccion = document.createElement("col");
    colSeleccion.style.width = "30px";
    grupo.appendChild(colSeleccion);
    visibles.forEach(function (columna) {
      var columnaHtml = document.createElement("col");
      var ancho = self.anchos[columna.clave] || columna.ancho;
      columnaHtml.style.width = ancho + "px";
      self.cols[columna.clave] = columnaHtml;
      grupo.appendChild(columnaHtml);
    });
    tabla.appendChild(grupo);

    var cabecera = document.createElement("thead");
    var fila = document.createElement("tr");

    var thSeleccion = document.createElement("th");
    thSeleccion.setAttribute("scope", "col");
    thSeleccion.className = "tabla-seleccion";
    var checkTodos = document.createElement("input");
    checkTodos.type = "checkbox";
    checkTodos.className = "tabla-check tabla-check-todos";
    checkTodos.setAttribute("aria-label", "Seleccionar todas las filas cargadas");
    checkTodos.title = "Seleccionar todas las filas cargadas para copiar";
    checkTodos.addEventListener("click", function (evento) {
      evento.stopPropagation();
    });
    checkTodos.addEventListener("change", function () {
      self.seleccionarTodo();
    });
    thSeleccion.appendChild(checkTodos);
    fila.appendChild(thSeleccion);
    this.checkTodos = checkTodos;

    visibles.forEach(function (columna) {
      var th = document.createElement("th");
      th.setAttribute("scope", "col");
      th.setAttribute("data-clave", columna.clave);
      if (columna.alinear === "right") th.className = "num";

      var boton = document.createElement("button");
      boton.type = "button";
      boton.className = "tabla-orden";
      boton.setAttribute("data-clave", columna.clave);
      if (columna.ordenable) {
        boton.setAttribute("aria-description", "Ordenable");
      }
      boton.appendChild(document.createTextNode(columna.etiqueta));
      var flecha = document.createElement("span");
      flecha.className = "tabla-flecha";
      flecha.setAttribute("aria-hidden", "true");
      boton.appendChild(flecha);
      if (columna.ordenable) {
        boton.addEventListener("click", function () {
          self.ordenar(columna.clave);
        });
      } else {
        boton.disabled = true;
      }
      th.appendChild(boton);

      var asa = document.createElement("span");
      asa.className = "tabla-redimensionar";
      asa.setAttribute("data-clave", columna.clave);
      asa.addEventListener("pointerdown", function (evento) {
        self.empezarRedimension(evento);
      });
      asa.addEventListener("dblclick", function (evento) {
        self.reiniciarAncho(evento);
      });
      th.appendChild(asa);

      fila.appendChild(th);
    });
    cabecera.appendChild(fila);
    tabla.appendChild(cabecera);

    var cuerpo = document.createElement("tbody");
    tabla.appendChild(cuerpo);

    var pie = document.createElement("div");
    pie.className = "tabla-pie";
    pie.hidden = true;

    this.tabla = tabla;
    this.cuerpo = cuerpo;
    this.pie = null;
    this.marco.appendChild(tabla);
  };

  Tabla.prototype.cantidadSeleccionada = function () {
    if (this.seleccionTodo) {
      return Math.max(0, this.total - this.excluidas.size);
    }
    return this.seleccion.size;
  };

  Tabla.prototype.estaMarcada = function (clave) {
    if (!clave) return false;
    if (this.seleccionTodo) return !this.excluidas.has(clave);
    return this.seleccion.has(clave);
  };

  Tabla.prototype.alinearPie = function () {
    // La tabla es `w-full` con `table-layout: fixed`: las anchuras del
    // `<colgroup>` se reparten el ancho disponible, así que no valen para
    // colocar el pie. Se copian las anchuras **ya pintadas** de cada `<th>`,
    // el borde izquierdo de la tabla y su ancho; así cada total cae justo
    // debajo de su columna, también con el scroll horizontal y al
    // redimensionar una columna.
    if (!this.pieFila || !this.tabla) return;
    var cabeceras = this.tabla.querySelectorAll("thead th");
    var anchos = [];
    for (var i = 0; i < cabeceras.length; i += 1) {
      anchos.push(cabeceras[i].getBoundingClientRect().width + "px");
    }
    this.pieFila.style.gridTemplateColumns = anchos.join(" ");
    this.pieFila.style.marginLeft = "0px";
    var tabla = this.tabla.getBoundingClientRect();
    this.pieFila.style.width = tabla.width + "px";
    var pie = this.pieFila.getBoundingClientRect();
    this.pieFila.style.marginLeft = (tabla.left - pie.left) + "px";
  };

  Tabla.prototype.actualizarPie = function () {
    if (!this.pieBarra) return;
    this.pieBarra.innerHTML = "";
    var self = this;
    var tieneTotales = this.totales && this.totales.length;
    var cuantas = this.cantidadSeleccionada();
    var haySeleccion = cuantas > 0;
    if (!tieneTotales && !haySeleccion) {
      this.pieBarra.hidden = true;
      return;
    }
    this.pieFila = null;
    if (tieneTotales) {
      // Una fila de rejilla con las mismas anchuras que las columnas: el pie
      // cae debajo de su columna, no como una lista de pares suelta.
      var fila = document.createElement("div");
      fila.className = "tabla-pie-fila";
      var anchos = ["30px"];
      fila.appendChild(document.createElement("span"));
      var primera = true;
      this.columnasVisibles().forEach(function (columna) {
        anchos.push((self.anchos[columna.clave] || columna.ancho) + "px");
        var valor = self.totales[columna.indice];
        var vacio = valor === null || valor === undefined || String(valor) === "";
        var celda = document.createElement("span");
        celda.className = "tabla-pie-celda" +
          (columna.alinear === "right" ? " num" : "");
        if (vacio && primera) {
          celda.textContent = "Prom. / Σ";
          celda.className = "tabla-pie-celda tabla-pie-etiqueta";
        } else if (!vacio) {
          celda.textContent = String(valor);
        }
        primera = false;
        fila.appendChild(celda);
      });
      fila.style.gridTemplateColumns = anchos.join(" ");
      this.pieBarra.appendChild(fila);
      this.pieFila = fila;
      this.alinearPie();
    }
    if (haySeleccion) {
      var resumen = document.createElement("span");
      resumen.className = "tabla-pie-sel";
      resumen.textContent = cuantas + " seleccionada" +
        (cuantas === 1 ? "" : "s") +
        (this.seleccionTodo ? " (todas las del filtro)" : "") + " ";
      var limpiar = document.createElement("button");
      limpiar.type = "button";
      limpiar.className = "tabla-pie-limpiar";
      limpiar.textContent = "Limpiar";
      limpiar.addEventListener("click", function () {
        self.limpiarSeleccion();
      });
      resumen.appendChild(limpiar);
      this.pieBarra.appendChild(resumen);

      this.columnasVisibles().forEach(function (columna) {
        if (!columna.total) return;
        var suma = 0;
        var hay = false;
        if (self.seleccionTodo) {
          if (!self.totales) return;
          var base = Number(
            String(self.totales[columna.indice] || "").replace(/,/g, "")
          );
          if (!Number.isFinite(base)) return;
          suma = base;
          hay = true;
          self.excluidas.forEach(function (celdas) {
            var descuento = Number(
              String(celdas[columna.indice] || "").replace(/,/g, "")
            );
            if (Number.isFinite(descuento)) suma -= descuento;
          });
        } else {
          self.seleccion.forEach(function (celdas) {
            var valor = Number(
              String(celdas[columna.indice] || "").replace(/,/g, "")
            );
            if (Number.isFinite(valor)) {
              suma += valor;
              hay = true;
            }
          });
        }
        if (!hay) return;
        var par = document.createElement("span");
        par.className = "tabla-pie-par";
        var etiqueta = document.createElement("span");
        etiqueta.className = "tabla-pie-etiqueta";
        etiqueta.textContent = "Sel. " + columna.etiqueta;
        var numero = document.createElement("strong");
        numero.className = "tabular-nums";
        numero.textContent = columna.tipo === "moneda"
          ? suma.toLocaleString("en-US", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2
            })
          : suma.toLocaleString("en-US");
        par.appendChild(etiqueta);
        par.appendChild(document.createTextNode(" "));
        par.appendChild(numero);
        self.pieBarra.appendChild(par);
      });
    }
    this.pieBarra.hidden = this.pieBarra.childNodes.length === 0;
  };

  Tabla.prototype.clavesCargadas = function () {
    var claves = [];
    this.paginas.forEach(function (pagina) {
      (pagina.claves || []).forEach(function (clave) {
        if (clave) claves.push(clave);
      });
    });
    return claves;
  };

  Tabla.prototype.filaPorClave = function (clave) {
    var encontrada = null;
    this.paginas.forEach(function (pagina) {
      var indice = (pagina.claves || []).indexOf(clave);
      if (indice !== -1 && pagina.filas[indice]) {
        encontrada = pagina.filas[indice];
      }
    });
    return encontrada;
  };

  Tabla.prototype.seleccionarTodo = function () {
    if (this.seleccionTodo && this.excluidas.size === 0) {
      this.seleccionTodo = false;
      this.excluidas.clear();
      this.seleccion.clear();
    } else {
      this.seleccionTodo = true;
      this.excluidas.clear();
      this.seleccion.clear();
    }
    this.actualizarSeleccion();
  };

  Tabla.prototype.limpiarSeleccion = function () {
    this.seleccionTodo = false;
    this.excluidas.clear();
    this.seleccion.clear();
    this.actualizarSeleccion();
  };

  Tabla.prototype.actualizarSeleccion = function () {
    var self = this;
    var cuantas = this.cantidadSeleccionada();
    if (this.checkTodos) {
      if (this.seleccionTodo) {
        this.checkTodos.checked = this.total > 0 && this.excluidas.size === 0;
        this.checkTodos.indeterminate = this.excluidas.size > 0;
      } else {
        var claves = this.clavesCargadas();
        var marcadas = claves.filter(function (clave) {
          return self.seleccion.has(clave);
        }).length;
        this.checkTodos.checked = claves.length > 0 && marcadas === claves.length;
        this.checkTodos.indeterminate = marcadas > 0 && marcadas < claves.length;
      }
    }
    if (this.copiarBoton) {
      this.copiarBoton.disabled = cuantas === 0;
      this.copiarBoton.textContent = cuantas ? "Copiar (" + cuantas + ")" : "Copiar";
    }
    if (this.accionesBoton) {
      this.accionesBoton.disabled = !(this.cuerpo &&
        this.cuerpo.querySelector("tr[data-clave]"));
    }
    if (this.cuerpo) {
      var filas = this.cuerpo.querySelectorAll("tr[data-clave]");
      Array.prototype.forEach.call(filas, function (fila) {
        var clave = fila.getAttribute("data-clave");
        var marcada = self.estaMarcada(clave);
        fila.setAttribute("data-seleccionada", marcada ? "1" : "0");
        var check = fila.querySelector(".tabla-check");
        if (check) check.checked = !!marcada;
      });
    }
    this.actualizarPie();
  };

  // ----------------------------------------------------- copiar / menú
  Tabla.prototype.crearMenu = function () {
    var self = this;
    this.menu = document.createElement("div");
    this.menu.className = "tabla-menu";
    this.menu.setAttribute("role", "menu");
    this.menu.hidden = true;
    document.body.appendChild(this.menu);

    this.menu.addEventListener("keydown", function (evento) {
      var items = Array.prototype.slice.call(
        self.menu.querySelectorAll(".tabla-menu-item")
      );
      if (!items.length) return;
      var actual = items.indexOf(document.activeElement);
      if (evento.key === "Escape") {
        evento.preventDefault();
        self.cerrarMenu();
        self.marco.focus();
      } else if (evento.key === "ArrowDown") {
        evento.preventDefault();
        items[(actual + 1) % items.length].focus();
      } else if (evento.key === "ArrowUp") {
        evento.preventDefault();
        items[(actual - 1 + items.length) % items.length].focus();
      } else if (evento.key === "Home") {
        evento.preventDefault();
        items[0].focus();
      } else if (evento.key === "End") {
        evento.preventDefault();
        items[items.length - 1].focus();
      }
    });

    document.addEventListener("mousedown", function (evento) {
      if (self.menu && !self.menu.hidden && !self.menu.contains(evento.target)) {
        self.cerrarMenu();
      }
    });
    document.addEventListener("keydown", function (evento) {
      if (evento.key === "Escape" && self.menu && !self.menu.hidden) {
        self.cerrarMenu();
        self.marco.focus();
      }
    });
    window.addEventListener("scroll", function () {
      self.cerrarMenu();
    }, true);
  };

  Tabla.prototype.cerrarMenu = function () {
    if (this.menu) this.menu.hidden = true;
  };

  Tabla.prototype.abrirMenu = function (x, y, fila) {
    if (!this.menu) return;
    var self = this;
    this.menu.innerHTML = "";

    function accion(texto, fn) {
      var boton = document.createElement("button");
      boton.type = "button";
      boton.className = "tabla-menu-item";
      boton.setAttribute("role", "menuitem");
      boton.textContent = texto;
      boton.addEventListener("click", function () {
        self.cerrarMenu();
        fn();
      });
      self.menu.appendChild(boton);
    }

    function enlace(texto, href) {
      var a = document.createElement("a");
      a.className = "tabla-menu-item";
      a.setAttribute("role", "menuitem");
      a.href = href;
      a.download = "";
      a.textContent = texto;
      a.addEventListener("click", function () {
        self.cerrarMenu();
      });
      self.menu.appendChild(a);
    }

    if (fila) {
      accion("Copiar fila", function () {
        self.copiarFila(fila);
      });
    }
    var cuantas = this.cantidadSeleccionada();
    if (cuantas > 1) {
      accion("Copiar seleccionadas (" + cuantas + ")", function () {
        self.copiarSeleccion();
      });
    }
    var href = fila ? fila.getAttribute("data-href") : "";
    if (href) {
      accion("Abrir", function () {
        window.location.assign(href);
      });
    }
    var separador = document.createElement("div");
    separador.className = "tabla-menu-sep";
    separador.setAttribute("role", "separator");
    this.menu.appendChild(separador);
    enlace("Descargar CSV", this.urlExportacion());
    enlace("Descargar Excel", this.urlExportacionXlsx());

    this.menu.hidden = false;
    var rect = this.menu.getBoundingClientRect();
    var izquierda = Math.max(
      8, Math.min(x, window.innerWidth - rect.width - 8)
    );
    var arriba = Math.max(
      8, Math.min(y, window.innerHeight - rect.height - 8)
    );
    this.menu.style.left = izquierda + "px";
    this.menu.style.top = arriba + "px";
    var primero = this.menu.querySelector(".tabla-menu-item");
    if (primero) primero.focus();
  };

  Tabla.prototype.avisar = function (texto) {
    if (!this.aviso) {
      this.aviso = document.createElement("span");
      this.aviso.className = "tabla-aviso";
      this.aviso.setAttribute("role", "status");
      var barra = this.raiz.querySelector(".tabla-barra") || this.raiz;
      barra.appendChild(this.aviso);
    }
    this.aviso.textContent = texto;
    this.aviso.hidden = false;
    var self = this;
    clearTimeout(this._avisoTimer);
    this._avisoTimer = setTimeout(function () {
      self.aviso.hidden = true;
    }, 2200);
  };

  Tabla.prototype.copiarFilas = function (filas) {
    if (!filas || !filas.length) return;
    var self = this;
    var visibles = this.columnasVisibles();
    var lineas = [visibles.map(function (columna) {
      return columna.etiqueta;
    }).join("\t")];
    filas.forEach(function (celdas) {
      lineas.push(visibles.map(function (columna) {
        return String(celdas[columna.indice] == null ? "" : celdas[columna.indice])
          .replace(/[\t\r\n]+/g, " ")
          .trim();
      }).join("\t"));
    });
    var texto = lineas.join("\n");
    var listo = function () {
      self.avisar(filas.length + " fila" + (filas.length === 1 ? "" : "s") +
        " copiada" + (filas.length === 1 ? "" : "s"));
    };
    var respaldo = function () {
      var area = document.createElement("textarea");
      area.value = texto;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.left = "-9999px";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
        listo();
      } catch (error) {
        self.avisar("No se pudo copiar");
      }
      document.body.removeChild(area);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(texto).then(listo).catch(respaldo);
    } else {
      respaldo();
    }
  };

  Tabla.prototype.copiarFila = function (fila) {
    var visibles = this.columnasVisibles();
    var celdasVisibles = Array.prototype.filter.call(
      fila.querySelectorAll("td"),
      function (celda) {
        return !celda.classList.contains("tabla-seleccion");
      }
    );
    var celdas = [];
    visibles.forEach(function (columna, indice) {
      celdas[columna.indice] = celdasVisibles[indice]
        ? celdasVisibles[indice].innerText
        : "";
    });
    this.copiarFilas([celdas]);
  };

  Tabla.prototype.traerTodas = function () {
    var self = this;
    var limite = 500;
    var filas = [];

    function paso(offset) {
      return fetch(self.url(self.fuente, offset, limite), {
        headers: { "Accept": "application/json" }
      }).then(function (respuesta) {
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        return respuesta.json();
      }).then(function (datos) {
        var pagina = datos.filas || [];
        var claves = datos.claves || [];
        for (var i = 0; i < pagina.length; i += 1) {
          var clave = claves[i] || "";
          if (!self.excluidas.has(clave)) filas.push(pagina[i]);
        }
        var total = Number(datos.total) || 0;
        if (pagina.length < limite || offset + pagina.length >= total) {
          return filas;
        }
        return paso(offset + limite);
      });
    }

    return paso(0);
  };

  Tabla.prototype.copiarSeleccion = function () {
    var self = this;
    var cuantas = this.cantidadSeleccionada();
    if (!cuantas) return;
    if (!this.seleccionTodo) {
      this.copiarFilas(Array.from(this.seleccion.values()));
      return;
    }
    if (this.total > 50000) {
      this.avisar(
        "Son " + numero(this.total) +
        " filas; use Exportar CSV o Excel para ese volumen"
      );
      return;
    }
    this.avisar("Preparando " + numero(cuantas) + " filas…");
    this.traerTodas().then(function (filas) {
      self.copiarFilas(filas);
    }).catch(function () {
      self.avisar("No se pudo preparar la copia");
    });
  };

  Tabla.prototype.actualizarEstado = function () {
    if (!this.estado) return;
    if (!this.total) {
      this.estado.textContent = "0 resultados";
      return;
    }
    if (!this.totalExacto) {
      this.estado.textContent = "primeros " + numero(this.total) +
        " (filtre para ver más)";
      return;
    }
    var desde = Math.min(this.total, this.desde + 1);
    var hasta = Math.min(this.total, Math.max(this.desde + 1, this.hasta));
    this.estado.textContent = numero(desde) + "–" + numero(hasta) +
      " de " + numero(this.total);
  };

  Tabla.prototype.actualizarFlechas = function () {
    if (!this.tabla || !this.tabla.tHead) return;
    var self = this;
    var celdas = this.tabla.tHead.rows[0].cells;
    Array.prototype.forEach.call(celdas, function (th) {
      var clave = th.getAttribute("data-clave");
      var flecha = th.querySelector(".tabla-flecha");
      var activa = clave === self.orden;
      if (flecha) {
        flecha.textContent = activa ? (self.dir === "asc" ? "▲" : "▼") : "";
      }
      if (activa) {
        th.setAttribute(
          "aria-sort", self.dir === "asc" ? "ascending" : "descending"
        );
      } else {
        th.removeAttribute("aria-sort");
      }
    });
  };

  // ------------------------------------------------------------ interacción
  Tabla.prototype.ordenar = function (clave) {
    if (this.orden === clave) {
      this.dir = this.dir === "asc" ? "desc" : "asc";
    } else {
      this.orden = clave;
      this.dir = "asc";
    }
    this.paginas.clear();
    this.marco.scrollTop = 0;
    this.actualizarFlechas();
    this.actualizarExportar();
    this.cargar([0]);
  };

  Tabla.prototype.reiniciar = function () {
    this.paginas.clear();
    this.seleccion.clear();
    this.seleccionTodo = false;
    this.excluidas.clear();
    this.marco.scrollTop = 0;
    this.actualizarExportar();
    this.cargar([0]);
  };

  Tabla.prototype.alDesplazar = function () {
    var self = this;
    if (!this.total) {
      this.pintar();
      return;
    }
    var faltan = this.paginasDeVentana(this.ventana()).filter(function (offset) {
      return !self.paginas.has(self.clavePagina(offset));
    });
    if (!faltan.length) {
      this.pintar();
      return;
    }
    if (this.cargando && faltan.every(function (offset) {
      return self.pedidas.has(offset);
    })) {
      this.pintar();
      return;
    }
    this.cargar(faltan);
  };

  Tabla.prototype.actualizarExportar = function () {
    if (this.exportar) this.exportar.href = this.urlExportacion();
  };

  Tabla.prototype.empezarRedimension = function (evento) {
    var clave = evento.currentTarget.getAttribute("data-clave");
    var columna = this.columna(clave);
    var col = this.cols[clave];
    if (!columna || !col) return;

    evento.preventDefault();
    var self = this;
    var inicioX = evento.clientX;
    var anchoInicial = parseFloat(col.style.width) || columna.ancho;
    var ancho = anchoInicial;

    function mover(movimiento) {
      ancho = Math.max(60, Math.round(anchoInicial + movimiento.clientX - inicioX));
      col.style.width = ancho + "px";
    }

    function soltar() {
      document.removeEventListener("pointermove", mover);
      document.removeEventListener("pointerup", soltar);
      document.removeEventListener("pointercancel", soltar);
      self.anchos[clave] = ancho;
      guardarJson("tabla:" + self.vista + ":anchos", self.anchos);
    }

    document.addEventListener("pointermove", mover);
    document.addEventListener("pointerup", soltar);
    document.addEventListener("pointercancel", soltar);
  };

  Tabla.prototype.reiniciarAncho = function (evento) {
    var clave = evento.currentTarget.getAttribute("data-clave");
    var columna = this.columna(clave);
    delete this.anchos[clave];
    guardarJson("tabla:" + this.vista + ":anchos", this.anchos);
    if (columna && this.cols[clave]) {
      this.cols[clave].style.width = columna.ancho + "px";
    }
  };

  Tabla.prototype.crearBarra = function () {
    if (!this.zonaColumnas) return;
    var self = this;

    var copiar = document.createElement("button");
    copiar.type = "button";
    copiar.className = "btn btn-sm btn-outline";
    copiar.textContent = "Copiar";
    copiar.disabled = true;
    copiar.title =
      "Seleccione filas con las casillas de la izquierda y copie las celdas visibles";
    copiar.addEventListener("click", function () {
      self.copiarSeleccion();
    });
    this.copiarBoton = copiar;

    var acciones = document.createElement("button");
    acciones.type = "button";
    acciones.className = "btn btn-sm btn-outline";
    acciones.textContent = "Acciones";
    acciones.title = "Copiar, abrir o descargar la fila seleccionada";
    acciones.addEventListener("click", function () {
      var fila = self.cuerpo && (
        self.cuerpo.querySelector('tr[data-seleccionada="1"]') ||
        self.cuerpo.querySelector("tr[data-clave]")
      );
      if (!fila) return;
      var rect = fila.getBoundingClientRect();
      self.abrirMenu(rect.left + 24, rect.bottom, fila);
    });
    this.accionesBoton = acciones;

    var exportar = document.createElement("a");
    exportar.className = "btn btn-sm btn-outline";
    exportar.textContent = "Exportar";
    exportar.setAttribute("download", "");
    exportar.href = this.urlExportacion();
    this.exportar = exportar;

    var caja = document.createElement("div");
    caja.className = "tabla-columnas";

    var boton = document.createElement("button");
    boton.type = "button";
    boton.className = "btn btn-sm btn-outline";
    boton.textContent = "Columnas";
    boton.setAttribute("aria-expanded", "false");

    var panel = document.createElement("div");
    panel.className = "tabla-columnas-panel";
    panel.hidden = true;

    this.columnas.forEach(function (columna) {
      var etiqueta = document.createElement("label");
      var casilla = document.createElement("input");
      casilla.type = "checkbox";
      casilla.checked = self.esVisible(columna.clave);
      casilla.addEventListener("change", function () {
        self.alternarColumna(columna.clave, casilla.checked);
        casilla.checked = self.esVisible(columna.clave);
      });
      etiqueta.appendChild(casilla);
      etiqueta.appendChild(document.createTextNode(" " + columna.etiqueta));
      panel.appendChild(etiqueta);
    });

    boton.addEventListener("click", function (evento) {
      evento.stopPropagation();
      panel.hidden = !panel.hidden;
      boton.setAttribute("aria-expanded", panel.hidden ? "false" : "true");
    });
    // Marcar una casilla no debe cerrar el panel.
    panel.addEventListener("click", function (evento) {
      evento.stopPropagation();
    });
    document.addEventListener("click", function () {
      panel.hidden = true;
      boton.setAttribute("aria-expanded", "false");
    });
    document.addEventListener("keydown", function (evento) {
      if (evento.key === "Escape") {
        panel.hidden = true;
        boton.setAttribute("aria-expanded", "false");
      }
    });

    caja.appendChild(boton);
    caja.appendChild(panel);
    this.zonaColumnas.appendChild(copiar);
    this.zonaColumnas.appendChild(acciones);
    this.zonaColumnas.appendChild(exportar);
    this.zonaColumnas.appendChild(caja);
  };

  Tabla.prototype.alternarColumna = function (clave, marcada) {
    var actuales = this.columnasVisibles().map(function (columna) {
      return columna.clave;
    });
    var nuevas = actuales.filter(function (otra) {
      return otra !== clave;
    });
    if (marcada) nuevas.push(clave);
    // Nunca dejar la tabla sin columnas.
    if (!nuevas.length) return;
    var self = this;
    this.visibles = this.columnas.filter(function (columna) {
      return nuevas.indexOf(columna.clave) !== -1;
    }).map(function (columna) {
      return columna.clave;
    });
    guardarJson("tabla:" + this.vista + ":visibles", this.visibles);
    this.tabla = null;
    this.pintar();
  };

  Tabla.prototype.crearError = function () {
    var self = this;
    var caja = document.createElement("div");
    caja.className = "tabla-error";
    caja.hidden = true;

    var texto = document.createElement("span");
    texto.textContent = "No se pudo cargar.";

    var boton = document.createElement("button");
    boton.type = "button";
    boton.className = "btn btn-sm btn-outline";
    boton.textContent = "Reintentar";
    boton.addEventListener("click", function () {
      self.reintentar();
    });

    caja.appendChild(texto);
    caja.appendChild(boton);
    this.raiz.insertBefore(caja, this.marco);
    this.errorCaja = caja;
  };

  Tabla.prototype.mostrarError = function () {
    if (this.errorCaja) this.errorCaja.hidden = false;
  };

  Tabla.prototype.ocultarError = function () {
    if (this.errorCaja) this.errorCaja.hidden = true;
  };

  Tabla.prototype.reintentar = function () {
    this.ocultarError();
    if (!this.paginas.size) {
      this.cargar([0]);
      return;
    }
    this.alDesplazar();
  };

  Tabla.prototype.enganchar = function () {
    var self = this;

    // El pie se pega a la geometría de la tabla: mismo borde izquierdo, mismo
    // ancho y, por tanto, las mismas columnas. Se recalcula al desplazar y al
    // cambiar el tamaño porque el marco se mueve y la barra de scroll cambia.
    this.marco.addEventListener("scroll", function () {
      self.alinearPie();
    });
    window.addEventListener("resize", function () {
      self.alinearPie();
    });

    this.marco.addEventListener("dblclick", function (evento) {
      if (!self.filaEnlace) return;
      var objetivo = evento.target;
      if (!objetivo || !objetivo.closest) return;
      var fila = objetivo.closest("tr[data-href]");
      if (!fila) return;
      // No se mira la selección: el navegador ya seleccionó la palabra del
      // doble clic y eso no debe impedir abrir la fila.
      window.location.assign(fila.getAttribute("data-href"));
    });

    this.marco.addEventListener("mousedown", function (evento) {
      if (evento.button !== 0) return;
      var objetivo = evento.target;
      if (objetivo && objetivo.closest &&
          objetivo.closest("input, button, a")) {
        return;
      }
      self.marco.focus();
    });

    this.marco.addEventListener("contextmenu", function (evento) {
      var objetivo = evento.target;
      if (!objetivo || !objetivo.closest) return;
      var fila = objetivo.closest("tr[data-clave]");
      if (!fila) return;
      evento.preventDefault();
      self.abrirMenu(evento.clientX, evento.clientY, fila);
    });

    this.marco.addEventListener("keydown", function (evento) {
      var objetivo = evento.target || {};
      if ((evento.ctrlKey || evento.metaKey) &&
          evento.key.toLowerCase() === "c") {
        if (objetivo.tagName === "INPUT" || objetivo.tagName === "TEXTAREA" ||
            objetivo.isContentEditable) {
          return;
        }
        if (!self.cantidadSeleccionada()) return;
        var seleccion = window.getSelection && window.getSelection();
        if (seleccion && seleccion.toString()) return;
        evento.preventDefault();
        self.copiarSeleccion();
        return;
      }
      if (evento.key === "ContextMenu" ||
          (evento.shiftKey && evento.key === "F10")) {
        evento.preventDefault();
        var fila = self.cuerpo && (
          self.cuerpo.querySelector('tr[data-clave][data-seleccionada="1"]') ||
          self.cuerpo.querySelector("tr[data-clave]")
        );
        if (!fila) return;
        var rect = fila.getBoundingClientRect();
        self.abrirMenu(rect.left + 24, rect.top + 10, fila);
      }
    });

    var pendiente = false;
    this.marco.addEventListener("scroll", function () {
      if (pendiente) return;
      pendiente = true;
      window.requestAnimationFrame(function () {
        pendiente = false;
        self.alDesplazar();
      });
    });

    var alRedimensionar = function () {
      self.alDesplazar();
    };
    window.addEventListener("resize", alRedimensionar);
    if (typeof window.ResizeObserver !== "undefined") {
      new window.ResizeObserver(alRedimensionar).observe(this.marco);
    }

    if (!this.form) return;
    var temporizador = null;
    var programar = function (inmediato) {
      if (temporizador) window.clearTimeout(temporizador);
      temporizador = window.setTimeout(function () {
        self.reiniciar();
      }, inmediato ? 0 : ESPERA_FILTRO);
    };

    this.form.addEventListener("input", function (evento) {
      var objetivo = evento.target || {};
      var inmediato = objetivo.type === "checkbox" ||
        objetivo.type === "radio" ||
        objetivo.tagName === "SELECT";
      programar(inmediato);
    });
    this.form.addEventListener("submit", function (evento) {
      evento.preventDefault();
      if (temporizador) window.clearTimeout(temporizador);
      self.reiniciar();
    });
  };

  // ------------------------------------------------------------------ montaje
  function montar(raiz) {
    if (!raiz) return null;
    if (raiz.__tablaFA) return raiz.__tablaFA;
    var tabla = new Tabla(raiz);
    raiz.__tablaFA = tabla;
    return tabla;
  }

  function montarTodo() {
    Array.prototype.forEach.call(
      document.querySelectorAll("[data-tabla]"),
      function (raiz) {
        montar(raiz);
      }
    );
  }

  window.TablaFA = { montar: montar, montarTodo: montarTodo };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", montarTodo);
  } else {
    montarTodo();
  }
})();
