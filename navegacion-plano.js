/* ============================================================
   navegacion-plano.js — componente de navegación interior reutilizable.

   Requiere cargar antes:  grafo-core.js
   Estilos:                navegacion-plano.css

   Uso:
     const nav = new NavegacionPlano(document.getElementById("navPlano"), {
       planoUrl: "datos/plano.svg",
       grafoUrl: "datos/grafo-data.js",   // .js (sirve con doble clic) o .json (requiere servidor)
       // grafoData: {...}                 // alternativa: pasar el objeto ya cargado
     });
     nav.init();

   Métodos:  init() · resize() · reset() · resetZoom() · seleccionar(origenId, destinoId) · destroy()
   ============================================================ */
(function (global) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const WALK_SPEED = 1.2; // m/s
  const ZOOM_MIN = 1, ZOOM_MAX = 6;

  const svgEl = (tag, attrs) => {
    const e = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  };
  const etiqueta = n => (n.name || "").replace(/_/g, " ");

  function cargarScriptDatos(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = () => (global.GRAFO_DATA ? resolve(global.GRAFO_DATA)
                                          : reject(new Error("el archivo no define GRAFO_DATA")));
      s.onerror = () => reject(new Error("no se pudo cargar " + src));
      document.head.appendChild(s);
    });
  }

  const TEMPLATE = `
<div class="np">
  <aside class="np-side">
    <div class="np-status" data-np="status">cargando…</div>
    <p class="np-help" data-np="hint">Elegí un origen tocando un punto del plano o desde la lista, y después un destino.</p>

    <label class="np-pick"><span class="np-dot np-origin"></span>Origen
      <select data-np="origen"></select>
    </label>
    <label class="np-pick"><span class="np-dot np-dest"></span>Destino
      <select data-np="destino"></select>
    </label>

    <div class="np-row">
      <button type="button" class="np-btn" data-np="reset">Reiniciar</button>
      <button type="button" class="np-btn" data-np="replay" hidden>Repetir recorrido</button>
    </div>

    <label class="np-toggle"><input type="checkbox" data-np="toggle"> Mostrar el grafo (así piensa el A*)</label>

    <div class="np-summary" data-np="summary"></div>

    <div data-np="instr" hidden>
      <h2 class="np-h">Cómo llegar</h2>
      <ol class="np-steps" data-np="steps"></ol>
    </div>

    <div class="np-legend">
      <div><span class="np-dot np-origin"></span>Punto de partida</div>
      <div><span class="np-dot np-dest"></span>Destino</div>
      <div><span class="np-swatch"></span>Ruta calculada (A*)</div>
    </div>
  </aside>

  <div class="np-stagewrap" data-np="wrap">
    <div class="np-stage" data-np="stage">
      <div class="np-zoom" data-np="zoom">
        <img class="np-img" data-np="img" alt="Plano del edificio" draggable="false">
        <svg class="np-overlay" data-np="overlay" xmlns="http://www.w3.org/2000/svg">
          <g data-np="edges"></g>
          <g data-np="nodes"></g>
          <g data-np="path"></g>
          <g data-np="markers"></g>
        </svg>
      </div>
      <div class="np-zoombtns">
        <button type="button" class="np-zbtn" data-np="zin" aria-label="Acercar" title="Acercar">+</button>
        <button type="button" class="np-zbtn" data-np="zout" aria-label="Alejar" title="Alejar">&minus;</button>
        <button type="button" class="np-zbtn" data-np="zreset" aria-label="Restablecer zoom" title="Restablecer zoom">100%</button>
      </div>
    </div>
  </div>
</div>`;

  class NavegacionPlano {
    constructor(host, opciones) {
      if (!global.GrafoCore) throw new Error("Falta cargar grafo-core.js antes de navegacion-plano.js");
      if (!host) throw new Error("NavegacionPlano: contenedor no encontrado");
      this.host = host;
      this.opt = Object.assign(
        { planoUrl: "datos/plano.svg", grafoUrl: "datos/grafo-data.js", grafoData: null },
        opciones || {});

      this.grafo = null;
      this.byId = {};
      this.origin = null;
      this.destination = null;
      this.lastRoute = null;
      this.ratio = 10 / 7;
      this._token = 0;        // invalida animaciones viejas cuando cambia la selección
      this._timers = [];
      this._raf = 0;
      this._iniciado = false;
      this.zoom = 1;          // 1 = plano completo
      this.tx = 0;            // desplazamiento del plano (px)
      this.ty = 0;
      this._redibujo = 0;

      this._build();
    }

    /* ---------- construcción del DOM y eventos ---------- */
    _build() {
      this.host.innerHTML = TEMPLATE;
      this.root = this.host.firstElementChild;
      const q = n => this.root.querySelector('[data-np="' + n + '"]');
      this.el = {
        status: q("status"), hint: q("hint"), origen: q("origen"), destino: q("destino"),
        reset: q("reset"), replay: q("replay"), toggle: q("toggle"), summary: q("summary"),
        instr: q("instr"), steps: q("steps"), wrap: q("wrap"), stage: q("stage"),
        img: q("img"), overlay: q("overlay"), zoom: q("zoom"),
        zin: q("zin"), zout: q("zout"), zreset: q("zreset"),
        edges: q("edges"), nodes: q("nodes"), path: q("path"), markers: q("markers"),
      };

      this.el.origen.addEventListener("change", () => {
        this.origin = this.el.origen.value || null;
        if (this.destination === this.origin) this.destination = null;
        this.el.destino.value = this.destination || "";
        this._render();
      });
      this.el.destino.addEventListener("change", () => {
        const v = this.el.destino.value;
        if (v && v === this.origin) {
          this.el.hint.textContent = "El destino no puede ser igual al origen.";
          this.el.destino.value = this.destination || "";
          return;
        }
        this.destination = v || null;
        this._render();
      });
      this.el.reset.addEventListener("click", () => this.reset());
      this.el.replay.addEventListener("click", () => {
        if (this.lastRoute) this._animarRuta(this.lastRoute, this._token);
      });
      this.el.toggle.addEventListener("change", () => this._render());

      this.el.zin.addEventListener("click", () => this._zoomBoton(1.5));
      this.el.zout.addEventListener("click", () => this._zoomBoton(1 / 1.5));
      this.el.zreset.addEventListener("click", () => this.resetZoom());
      this._initGestos();
      this._aplicarTransform();

      this._onResize = () => this.resize();
      window.addEventListener("resize", this._onResize);
      if (window.ResizeObserver) {
        this._ro = new ResizeObserver(this._onResize);
        this._ro.observe(this.el.wrap);
      }
    }

    /* ---------- API pública ---------- */
    init() {
      if (this._iniciado) { this.resize(); return Promise.resolve(); }
      this._iniciado = true;
      this._mostrarPlano();
      this.resize();
      return this._cargarGrafo();
    }

    // Recalcula el tamaño del plano. Llamar cuando el contenedor pasa a ser visible.
    resize() {
      const wrap = this.el.wrap;
      const cs = getComputedStyle(wrap);
      const w = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const h = wrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      if (w <= 0 || h <= 0) return; // oculto: se recalcula cuando se muestre
      const sw = Math.min(w, h * this.ratio);
      this.el.stage.style.width = sw + "px";
      this.el.stage.style.height = (sw / this.ratio) + "px";
      this._aplicarTransform();
    }

    reset() {
      this.origin = null; this.destination = null;
      this.el.origen.value = ""; this.el.destino.value = "";
      this._render();
    }

    seleccionar(origenId, destinoId) {
      if (!this.grafo) return;
      const ok = id => id && this.byId[id] && this.byId[id].type === "poi";
      this.origin = ok(origenId) ? origenId : null;
      this.destination = ok(destinoId) && destinoId !== this.origin ? destinoId : null;
      this.el.origen.value = this.origin || "";
      this.el.destino.value = this.destination || "";
      this._render();
    }

    destroy() {
      this._cancelarAnimaciones();
      cancelAnimationFrame(this._redibujo);
      window.removeEventListener("resize", this._onResize);
      if (this._ro) this._ro.disconnect();
      this.host.innerHTML = "";
    }

    /* ---------- zoom y desplazamiento ---------- */
    _limitarPan() {
      const w = this.el.stage.clientWidth, h = this.el.stage.clientHeight;
      this.tx = Math.min(0, Math.max(w - w * this.zoom, this.tx));
      this.ty = Math.min(0, Math.max(h - h * this.zoom, this.ty));
    }

    _aplicarTransform() {
      this._limitarPan();
      this.el.zoom.style.transform = "translate(" + this.tx + "px," + this.ty + "px) scale(" + this.zoom + ")";
      this.el.zin.disabled = this.zoom >= ZOOM_MAX - 0.001;
      this.el.zout.disabled = this.zoom <= ZOOM_MIN + 0.001;
      this.el.zreset.textContent = Math.round(this.zoom * 100) + "%";
      this.el.stage.classList.toggle("np-zoomed", this.zoom > ZOOM_MIN + 0.001);
    }

    // Zoom manteniendo fijo el punto (cx, cy), en px respecto del escenario.
    _zoomEn(cx, cy, nuevo) {
      nuevo = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, nuevo));
      if (Math.abs(nuevo - this.zoom) < 0.0001) return;
      const r = nuevo / this.zoom;
      this.tx = cx - (cx - this.tx) * r;
      this.ty = cy - (cy - this.ty) * r;
      this.zoom = nuevo;
      this._aplicarTransform();
      this._programarRedibujo();
    }

    _zoomBoton(factor) {
      this._zoomEn(this.el.stage.clientWidth / 2, this.el.stage.clientHeight / 2, this.zoom * factor);
    }

    resetZoom() {
      this.zoom = 1; this.tx = 0; this.ty = 0;
      this._aplicarTransform();
      this._programarRedibujo();
    }

    // Los puntos, etiquetas y la ruta se redibujan para conservar su tamaño en pantalla al hacer zoom.
    _programarRedibujo() {
      if (this._redibujo) return;
      this._redibujo = requestAnimationFrame(() => {
        this._redibujo = 0;
        this._render({ fijo: true });
      });
    }

    _initGestos() {
      const st = this.el.stage;
      this._ptrs = new Map();
      this._pan = null;
      this._pinch = null;
      this._huboArrastre = false;
      const rect = () => st.getBoundingClientRect();

      st.addEventListener("wheel", e => {
        e.preventDefault();
        const r = rect();
        this._zoomEn(e.clientX - r.left, e.clientY - r.top, this.zoom * Math.exp(-e.deltaY * 0.002));
      }, { passive: false });

      st.addEventListener("pointerdown", e => {
        if (e.target.closest(".np-zoombtns")) return;
        this._ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this._ptrs.size === 1) {
          this._huboArrastre = false;
          this._pan = { id: e.pointerId, x0: e.clientX, y0: e.clientY, tx0: this.tx, ty0: this.ty, activo: false };
        } else if (this._ptrs.size === 2) {
          const [a, b] = Array.from(this._ptrs.values());
          const r = rect();
          this._pan = null;
          this._huboArrastre = true;
          this._pinch = {
            d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: this.zoom,
            cx: (a.x + b.x) / 2 - r.left, cy: (a.y + b.y) / 2 - r.top,
          };
        }
      });

      st.addEventListener("pointermove", e => {
        if (!this._ptrs.has(e.pointerId)) return;
        this._ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (this._pinch && this._ptrs.size >= 2) {            // pellizco
          const [a, b] = Array.from(this._ptrs.values());
          const r = rect(), p = this._pinch;
          const cx = (a.x + b.x) / 2 - r.left, cy = (a.y + b.y) / 2 - r.top;
          this.tx += cx - p.cx; this.ty += cy - p.cy; p.cx = cx; p.cy = cy;
          this._zoomEn(cx, cy, p.z0 * (Math.hypot(a.x - b.x, a.y - b.y) / p.d0));
          this._aplicarTransform();
          return;
        }

        const p = this._pan;                                    // arrastre
        if (!p || p.id !== e.pointerId || this.zoom <= ZOOM_MIN) return;
        const dx = e.clientX - p.x0, dy = e.clientY - p.y0;
        if (!p.activo) {
          if (Math.hypot(dx, dy) < 5) return;                   // umbral: así un clic normal no se confunde con arrastre
          p.activo = true;
          this._huboArrastre = true;
          st.setPointerCapture(e.pointerId);
          st.classList.add("np-arrastrando");
        }
        this.tx = p.tx0 + dx; this.ty = p.ty0 + dy;
        this._aplicarTransform();
      });

      const fin = e => {
        this._ptrs.delete(e.pointerId);
        if (this._pan && this._pan.id === e.pointerId) { this._pan = null; st.classList.remove("np-arrastrando"); }
        if (this._ptrs.size < 2) this._pinch = null;
      };
      st.addEventListener("pointerup", fin);
      st.addEventListener("pointercancel", fin);

      // después de arrastrar o pellizcar no debe contarse como clic sobre un punto del plano
      st.addEventListener("click", e => {
        if (this._huboArrastre) { e.stopPropagation(); e.preventDefault(); this._huboArrastre = false; }
      }, true);
    }

    /* ---------- carga de plano y grafo ---------- */
    _estado(txt) { this.el.status.textContent = txt; }

    _mostrarPlano() {
      const img = this.el.img;
      img.onload = () => {
        img.style.display = "block";
        if (!this.grafo && img.naturalWidth) {
          this.ratio = img.naturalWidth / img.naturalHeight;
          this.resize();
        }
      };
      img.onerror = () => this._estado("no se encontró el plano " + this.opt.planoUrl);
      img.src = this.opt.planoUrl;
    }

    async _cargarGrafo() {
      try {
        let data = this.opt.grafoData;
        if (!data) {
          const url = this.opt.grafoUrl;
          if (/\.js(\?.*)?$/i.test(url)) {
            data = await cargarScriptDatos(url);
          } else {
            const r = await fetch(url);
            if (!r.ok) throw new Error("HTTP " + r.status);
            data = await r.json();
          }
        }
        this._aplicar(data);
      } catch (err) {
        this._estado("no se pudo cargar el grafo: " + err.message);
      }
    }

    _aplicar(data) {
      this.grafo = GrafoCore.normalizar(data);
      this.byId = GrafoCore.indice(this.grafo.nodes);
      const vb = this.grafo.viewBox;
      this.el.overlay.setAttribute("viewBox", vb.join(" "));
      this.ratio = vb[2] / vb[3];
      this.resize();

      const pois = this.grafo.nodes.filter(n => n.type === "poi");
      const partes = GrafoCore.componentes(this.grafo);
      this._estado(this.grafo.nodes.length + " nodos · " + pois.length + " puntos de interés" +
        (partes > 1 ? " · ⚠ grafo con " + partes + " partes desconectadas" : ""));

      const ordenados = pois.slice().sort((a, b) => etiqueta(a).localeCompare(etiqueta(b), "es"));
      [this.el.origen, this.el.destino].forEach(sel => {
        sel.innerHTML = '<option value="">— elegir —</option>';
        ordenados.forEach(n => {
          const o = document.createElement("option");
          o.value = n.id; o.textContent = etiqueta(n);
          sel.appendChild(o);
        });
      });

      this.origin = null; this.destination = null;
      this._render();
    }

    /* ---------- selección ---------- */
    _elegirPunto(id) {
      if (!this.origin || (this.origin && this.destination)) {
        this.origin = id; this.destination = null;
      } else if (id === this.origin) {
        this.el.hint.textContent = "Ese punto ya es tu origen. Elegí un destino distinto.";
        return;
      } else {
        this.destination = id;
      }
      this.el.origen.value = this.origin || "";
      this.el.destino.value = this.destination || "";
      this._render();
    }

    /* ---------- animaciones ---------- */
    _cancelarAnimaciones() {
      this._token++;
      this._timers.forEach(clearInterval);
      this._timers = [];
      cancelAnimationFrame(this._raf);
    }

    _animarRuta(route, token) {
      cancelAnimationFrame(this._raf);
      this.el.path.innerHTML = "";
      const vbW = this.grafo.viewBox[2];
      const pts = route.path.map(id => this.byId[id]);
      const d = "M " + pts.map(p => p.x + " " + p.y).join(" L ");
      const pathEl = svgEl("path", { d, class: "path-line", "stroke-width": Math.max(2, vbW / 220) / this.zoom });
      this.el.path.appendChild(pathEl);
      const total = pathEl.getTotalLength();
      if (!total) return;

      pathEl.setAttribute("stroke-dasharray", total);
      pathEl.setAttribute("stroke-dashoffset", total);
      pathEl.getBoundingClientRect(); // fuerza reflow para que la transición arranque
      const seg = Math.min(1.8, 0.5 + total / vbW);
      pathEl.style.transition = "stroke-dashoffset " + seg + "s ease-in-out";

      const walker = svgEl("circle", { r: Math.max(4, vbW / 140) / this.zoom, "stroke-width": Math.max(1.5, vbW / 500) / this.zoom, class: "walker" });
      this.el.path.appendChild(walker);
      const p0 = pathEl.getPointAtLength(0);
      walker.setAttribute("cx", p0.x); walker.setAttribute("cy", p0.y);
      requestAnimationFrame(() => pathEl.setAttribute("stroke-dashoffset", "0"));

      const ms = seg * 1000, t0 = performance.now();
      const paso = now => {
        if (token !== this._token) return;
        const t = Math.min(1, (now - t0) / ms);
        const p = pathEl.getPointAtLength(t * total);
        walker.setAttribute("cx", p.x); walker.setAttribute("cy", p.y);
        if (t < 1) this._raf = requestAnimationFrame(paso);
      };
      this._raf = requestAnimationFrame(paso);
    }

    _rutaFija(route) {
      const vbW = this.grafo.viewBox[2];
      const d = "M " + route.path.map(id => this.byId[id].x + " " + this.byId[id].y).join(" L ");
      this.el.path.innerHTML = "";
      this.el.path.appendChild(svgEl("path", { d, class: "path-line", "stroke-width": Math.max(2, vbW / 220) / this.zoom }));
    }

    _destellar(visitados, luego, token) {
      if (!this.el.toggle.checked || !visitados.length) { luego(); return; }
      // duración total acotada (~1,2 s) sin importar cuántos nodos se visiten
      const cada = Math.max(6, Math.min(40, 1200 / visitados.length));
      let i = 0;
      const iv = setInterval(() => {
        if (token !== this._token) { clearInterval(iv); return; }
        if (i >= visitados.length) { clearInterval(iv); luego(); return; }
        const g = this.el.nodes.querySelector('[data-id="' + CSS.escape(visitados[i]) + '"]');
        if (g) g.classList.add("visited");
        i++;
      }, cada);
      this._timers.push(iv);
    }

    /* ---------- dibujo ---------- */
    _marcador(id, tipo, k) {
      const n = this.byId[id];
      const g = svgEl("g", {});
      g.appendChild(svgEl("circle", { cx: n.x, cy: n.y, r: 14 * k, "stroke-width": 2.5 * k, class: "marker-ring " + tipo }));
      g.appendChild(svgEl("circle", { cx: n.x, cy: n.y, r: 8 * k, class: "marker-dot " + tipo }));
      const t = svgEl("text", { x: n.x, y: n.y, class: "marker-letter", style: "font-size:" + 12 * k + "px" });
      t.textContent = tipo === "origin" ? "A" : "B";
      g.appendChild(t);
      this.el.markers.appendChild(g);
    }

    _render(opts) {
      opts = opts || {};
      this._cancelarAnimaciones();
      const token = this._token;
      const { edges, nodes, path, markers } = this.el;
      edges.innerHTML = ""; nodes.innerHTML = ""; path.innerHTML = ""; markers.innerHTML = "";
      this.el.instr.hidden = true;
      this.el.replay.hidden = true;
      this.el.summary.innerHTML = "";
      if (!this.grafo) return;

      const { viewBox } = this.grafo;
      const verGrafo = this.el.toggle.checked;
      const k = viewBox[2] / 800 / this.zoom; // tamaño visual constante en pantalla, aunque se haga zoom

      if (verGrafo) {
        this.grafo.edges.forEach(([a, b]) => {
          edges.appendChild(svgEl("line", {
            x1: this.byId[a].x, y1: this.byId[a].y, x2: this.byId[b].x, y2: this.byId[b].y,
            class: "graph-edge", "stroke-width": 2 * k,
          }));
        });
      }

      this.grafo.nodes.forEach(n => {
        const poi = n.type === "poi";
        if (!poi && !verGrafo) return;
        const g = svgEl("g", { class: "graph-node " + n.type, "data-id": n.id });
        if (poi) g.appendChild(svgEl("circle", { class: "hit", cx: n.x, cy: n.y, r: 16 * k }));
        g.appendChild(svgEl("circle", { class: "base", cx: n.x, cy: n.y, r: (poi ? 7 : 4) * k, "stroke-width": 2 * k }));
        if (poi) {
          // cerca del borde derecho la etiqueta se escribe hacia la izquierda para que no se corte
          const alDerecho = n.x > viewBox[0] + viewBox[2] * 0.75;
          const t = svgEl("text", {
            x: n.x + (alDerecho ? -10 : 10) * k, y: n.y - 10 * k,
            "text-anchor": alDerecho ? "end" : "start",
            style: "font-size:" + 12 * k + "px; stroke-width:" + 3 * k + "px",
          });
          t.textContent = etiqueta(n);
          g.appendChild(t);
          g.addEventListener("click", () => this._elegirPunto(n.id));
        }
        nodes.appendChild(g);
      });

      if (this.origin) this._marcador(this.origin, "origin", k);
      if (this.destination) this._marcador(this.destination, "dest", k);

      if (!this.origin) {
        this.el.hint.textContent = "Elegí un origen tocando un punto del plano o desde la lista, y después un destino.";
        return;
      }
      if (!this.destination) {
        this.el.hint.textContent = "Origen: " + etiqueta(this.byId[this.origin]) + ". Ahora elegí el destino.";
        return;
      }

      const res = GrafoCore.aEstrella(this.grafo, this.origin, this.destination);
      if (!res) {
        this.el.hint.textContent = "No hay camino entre esos puntos: revisá que el grafo esté bien conectado.";
        return;
      }
      this.el.hint.textContent = "Ruta calculada con A* sobre el grafo.";
      this.lastRoute = res;

      const metros = res.distance / this.grafo.scaleUnitsPerMeter;
      const seg = Math.round(metros / WALK_SPEED);
      const tiempo = seg < 60 ? seg + " s" : Math.round(seg / 60) + " min";
      this.el.summary.innerHTML =
        "<div><strong>" + metros.toFixed(1) + " m</strong>distancia total</div>" +
        '<div style="text-align:right;"><strong>' + tiempo + "</strong>caminando</div>";

      const pasos = GrafoCore.construirInstrucciones(
        this.grafo, res.path, etiqueta(this.byId[this.origin]), etiqueta(this.byId[this.destination]));
      this.el.steps.innerHTML = "";
      pasos.forEach(p => {
        const li = document.createElement("li");
        li.textContent = p;
        this.el.steps.appendChild(li);
      });
      this.el.instr.hidden = false;
      this.el.replay.hidden = false;

      if (opts.fijo) { this._rutaFija(res); return; } // redibujo por zoom: sin repetir la animación
      this._destellar(res.visitedOrder, () => this._animarRuta(res, token), token);
    }
  }

  global.NavegacionPlano = NavegacionPlano;
})(window);
