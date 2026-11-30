/* editor.js — solo edición del grafo. Usa GrafoCore para formato y validación. */
(function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const el = (tag, attrs) => {
    const e = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  };

  const state = {
    tool: "add",
    grafo: { plano: "plano.svg", viewBox: [0, 0, 1000, 700], scaleUnitsPerMeter: 100, nodes: [], edges: [] },
    pending: null,
    dragId: null,
    hasSvg: false,
  };
  let nextNum = 1;
  const newId = () => {
    while (state.grafo.nodes.some(n => n.id === "n" + nextNum)) nextNum++;
    return "n" + nextNum++;
  };

  const $ = id => document.getElementById(id);
  const stage = $("stage"), svgHost = $("svgHost"), overlay = $("overlay");
  const edgeLayer = $("edgeLayer"), nodeLayer = $("nodeLayer");

  const toolHelp = {
    add: "Clic en el plano para agregar un nodo. Con nombre es un punto de interés (elegible en navegación); vacío es un punto de paso.",
    connect: "Clic en un nodo y luego en otro para conectarlos (o desconectarlos si ya estaban unidos).",
    move: "Arrastrá un nodo para reubicarlo. Útil cuando el plano cambia de versión.",
    delete: "Clic en un nodo o en una conexión para eliminarlos.",
  };


  /* Ajusta el escenario para que el plano entre completo en el espacio disponible
     (sin scroll), manteniendo la proporción del plano. */
  let ratio = 1000 / 700;
  function ajustarEscenario() {
    const wrap = stage.parentElement;
    const cs = getComputedStyle(wrap);
    const w = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const h = wrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (w <= 0 || h <= 0) return;
    const sw = Math.min(w, h * ratio);
    stage.style.width = sw + "px";
    stage.style.height = (sw / ratio) + "px";
    aplicarTransform();
  }
  window.addEventListener("resize", ajustarEscenario);
  if (window.ResizeObserver) new ResizeObserver(ajustarEscenario).observe(stage.parentElement);

  /* ---------- viewBox / tamaño del escenario ---------- */
  function aplicarViewBox() {
    const vb = state.grafo.viewBox;
    overlay.setAttribute("viewBox", vb.join(" "));
    ratio = vb[2] / vb[3];
    ajustarEscenario();
  }

  /* ---------- carga de SVG ---------- */
  $("svgInput").addEventListener("change", e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const doc = new DOMParser().parseFromString(reader.result, "image/svg+xml");
      const root = doc.documentElement;
      if (!root || root.nodeName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) {
        alert("No se pudo leer ese archivo como SVG válido.");
        return;
      }
      root.querySelectorAll("script").forEach(s => s.remove());
      const vb = root.getAttribute("viewBox");
      state.grafo.viewBox = vb
        ? vb.trim().split(/[\s,]+/).map(Number)
        : [0, 0, parseFloat(root.getAttribute("width")) || 1000, parseFloat(root.getAttribute("height")) || 700];
      svgHost.innerHTML = "";
      svgHost.appendChild(document.importNode(root, true));
      state.svgText = reader.result;
      state.grafo.plano = file.name;
      state.hasSvg = true;
      resetZoom();
      stage.classList.add("has-svg");
      $("placeholder").style.display = "none";
      aplicarViewBox();
      render();
    };
    reader.readAsText(file);
  });

  /* ---------- importar / exportar ---------- */
  $("jsonInput").addEventListener("change", e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const g = GrafoCore.normalizar(JSON.parse(reader.result));
        // si ya hay un SVG cargado, se conserva su viewBox y su nombre
        if (state.hasSvg) { g.viewBox = state.grafo.viewBox; g.plano = state.grafo.plano; }
        state.grafo = g;
        nextNum = 1;
        $("scaleInput").value = g.scaleUnitsPerMeter;
        aplicarViewBox();
        rebuildList();
        render();
      } catch (err) {
        alert("No se pudo importar: " + err.message);
      }
    };
    reader.readAsText(file);
  });

  function descargar(nombre, texto, tipo) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([texto], { type: tipo }));
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  $("saveJsonBtn").addEventListener("click", () => {
    descargar("grafo.json", JSON.stringify(GrafoCore.serializar(state.grafo), null, 2), "application/json");
  });
  $("saveJsBtn").addEventListener("click", () => {
    const js = "window.GRAFO_DATA = " + JSON.stringify(GrafoCore.serializar(state.grafo), null, 2) + ";\n";
    descargar("grafo-data.js", js, "text/javascript");
  });

  /* ---------- herramientas ---------- */
  document.querySelectorAll(".tool-grid button").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tool-grid button").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.tool = btn.dataset.tool;
      state.pending = null;
      $("toolHelp").textContent = toolHelp[state.tool];
      render();
    });
  });
  $("toolHelp").textContent = toolHelp.add;

  $("scaleInput").addEventListener("input", e => {
    const v = parseFloat(e.target.value);
    if (v > 0) state.grafo.scaleUnitsPerMeter = v;
  });

  /* ---------- coordenadas del SVG ---------- */
  function puntoSvg(evt) {
    const pt = overlay.createSVGPoint();
    pt.x = evt.clientX; pt.y = evt.clientY;
    const ctm = overlay.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }

  /* ---------- interacción ---------- */
  overlay.querySelector(".bg-hit").addEventListener("click", evt => {
    if (state.tool !== "add") return;
    const p = puntoSvg(evt);
    const nombre = (window.prompt("Nombre del punto (vacío = nodo de paso):", "") || "").trim();
    state.grafo.nodes.push({ id: newId(), x: p.x, y: p.y, name: nombre || undefined, type: nombre ? "poi" : "hub" });
    rebuildList();
    render();
  });

  function borrarNodo(id) {
    state.grafo.nodes = state.grafo.nodes.filter(n => n.id !== id);
    state.grafo.edges = state.grafo.edges.filter(([a, b]) => a !== id && b !== id);
    rebuildList();
    render();
  }

  function onNodeClick(node, evt) {
    evt.stopPropagation();
    if (state.tool === "connect") {
      if (state.pending === null) state.pending = node.id;
      else if (state.pending === node.id) state.pending = null;
      else {
        const a = state.pending, b = node.id, E = state.grafo.edges;
        const i = E.findIndex(([x, y]) => (x === a && y === b) || (x === b && y === a));
        if (i >= 0) E.splice(i, 1); else E.push([a, b]);
        state.pending = null;
      }
      render();
    } else if (state.tool === "delete") {
      if (window.confirm('¿Eliminar "' + (node.name || node.id) + '" y sus conexiones?')) borrarNodo(node.id);
    }
  }

  function onEdgeClick(edge, evt) {
    evt.stopPropagation();
    if (state.tool !== "delete") return;
    if (window.confirm("¿Eliminar esta conexión?")) {
      state.grafo.edges = state.grafo.edges.filter(e => e !== edge);
      render();
    }
  }

  overlay.addEventListener("pointermove", evt => {
    if (!state.dragId) return;
    const node = state.grafo.nodes.find(n => n.id === state.dragId);
    if (!node) return;
    const p = puntoSvg(evt);
    node.x = p.x; node.y = p.y;
    // actualización en vivo sin redibujar todo
    const g = nodeLayer.querySelector('[data-id="' + CSS.escape(node.id) + '"]');
    if (g) {
      g.querySelectorAll("circle").forEach(c => { c.setAttribute("cx", p.x); c.setAttribute("cy", p.y); });
      const t = g.querySelector("text");
      if (t) { t.setAttribute("x", p.x + 10 * state.k); t.setAttribute("y", p.y - 10 * state.k); }
    }
    edgeLayer.querySelectorAll("line").forEach(l => {
      if (l.dataset.a === node.id) { l.setAttribute("x1", p.x); l.setAttribute("y1", p.y); }
      if (l.dataset.b === node.id) { l.setAttribute("x2", p.x); l.setAttribute("y2", p.y); }
    });
  });
  overlay.addEventListener("pointerup", () => {
    if (state.dragId) { state.dragId = null; render(); }
  });

  /* ---------- lista lateral de nodos ---------- */
  function rebuildList() {
    const list = $("nodeList");
    list.innerHTML = "";
    $("nodeCount").textContent = state.grafo.nodes.length;
    state.grafo.nodes.forEach(node => {
      const row = document.createElement("div");
      row.className = "node-row";

      const input = document.createElement("input");
      input.type = "text";
      input.placeholder = "(punto de paso)";
      input.value = node.name || "";

      const sel = document.createElement("select");
      sel.innerHTML = '<option value="hub">Paso</option><option value="poi">Punto de interés</option>';
      sel.value = node.type;

      input.addEventListener("input", () => {
        node.name = input.value.trim() || undefined;
        node.type = node.name ? "poi" : "hub";
        sel.value = node.type;
        render();
      });
      sel.addEventListener("change", () => {
        node.type = sel.value;
        if (node.type === "hub") node.name = undefined;
        else if (!node.name) node.name = "Punto " + node.id;
        input.value = node.name || "";
        render();
      });

      const del = document.createElement("button");
      del.className = "del"; del.textContent = "✕"; del.title = "Eliminar";
      del.addEventListener("click", () => borrarNodo(node.id));

      row.append(input, sel, del);
      list.appendChild(row);
    });
  }

  /* ---------- zoom y desplazamiento ---------- */
  const ZOOM_MIN = 1, ZOOM_MAX = 8;
  const zoomLayer = $("zoomLayer");
  state.zoom = 1; state.tx = 0; state.ty = 0; state.k = 1;
  let redibujoPendiente = 0;

  function limitarPan() {
    const w = stage.clientWidth, h = stage.clientHeight;
    state.tx = Math.min(0, Math.max(w - w * state.zoom, state.tx));
    state.ty = Math.min(0, Math.max(h - h * state.zoom, state.ty));
  }
  function aplicarTransform() {
    limitarPan();
    zoomLayer.style.transform = "translate(" + state.tx + "px," + state.ty + "px) scale(" + state.zoom + ")";
    $("zoomIn").disabled = state.zoom >= ZOOM_MAX - 0.001;
    $("zoomOut").disabled = state.zoom <= ZOOM_MIN + 0.001;
    $("zoomReset").textContent = Math.round(state.zoom * 100) + "%";
    stage.classList.toggle("zoomed", state.zoom > ZOOM_MIN + 0.001);
  }
  // los nodos, etiquetas y conexiones se redibujan para conservar su tamaño en pantalla
  function programarRedibujo() {
    if (redibujoPendiente) return;
    redibujoPendiente = requestAnimationFrame(() => { redibujoPendiente = 0; render(); });
  }
  // zoom manteniendo fijo el punto (cx, cy), en px respecto del escenario
  function zoomEn(cx, cy, nuevo) {
    nuevo = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, nuevo));
    if (Math.abs(nuevo - state.zoom) < 0.0001) return;
    const r = nuevo / state.zoom;
    state.tx = cx - (cx - state.tx) * r;
    state.ty = cy - (cy - state.ty) * r;
    state.zoom = nuevo;
    aplicarTransform();
    programarRedibujo();
  }
  function zoomBoton(factor) { zoomEn(stage.clientWidth / 2, stage.clientHeight / 2, state.zoom * factor); }
  function resetZoom() {
    state.zoom = 1; state.tx = 0; state.ty = 0;
    aplicarTransform();
    programarRedibujo();
  }
  $("zoomIn").addEventListener("click", () => zoomBoton(1.5));
  $("zoomOut").addEventListener("click", () => zoomBoton(1 / 1.5));
  $("zoomReset").addEventListener("click", resetZoom);

  (function gestos() {
    const ptrs = new Map();
    let pan = null, pinch = null, huboArrastre = false;
    const rect = () => stage.getBoundingClientRect();

    stage.addEventListener("wheel", ev => {
      ev.preventDefault();
      const r = rect();
      zoomEn(ev.clientX - r.left, ev.clientY - r.top, state.zoom * Math.exp(-ev.deltaY * 0.002));
    }, { passive: false });

    stage.addEventListener("pointerdown", ev => {
      if (ev.target.closest(".zoombtns")) return;
      ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (ptrs.size === 1) {
        huboArrastre = false;
        pan = { id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, tx0: state.tx, ty0: state.ty, activo: false };
      } else if (ptrs.size === 2) {
        const [a, b] = Array.from(ptrs.values());
        const r = rect();
        pan = null; huboArrastre = true;
        pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: state.zoom,
                  cx: (a.x + b.x) / 2 - r.left, cy: (a.y + b.y) / 2 - r.top };
      }
    });

    stage.addEventListener("pointermove", ev => {
      if (!ptrs.has(ev.pointerId)) return;
      ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

      if (pinch && ptrs.size >= 2) {                       // pellizco
        const [a, b] = Array.from(ptrs.values());
        const r = rect();
        const cx = (a.x + b.x) / 2 - r.left, cy = (a.y + b.y) / 2 - r.top;
        state.tx += cx - pinch.cx; state.ty += cy - pinch.cy; pinch.cx = cx; pinch.cy = cy;
        zoomEn(cx, cy, pinch.z0 * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0));
        aplicarTransform();
        return;
      }
      if (!pan || pan.id !== ev.pointerId || state.zoom <= ZOOM_MIN) return;   // arrastre
      const dx = ev.clientX - pan.x0, dy = ev.clientY - pan.y0;
      if (!pan.activo) {
        if (Math.hypot(dx, dy) < 5) return;                // umbral: un clic normal no es un arrastre
        pan.activo = true; huboArrastre = true;
        stage.setPointerCapture(ev.pointerId);
        stage.classList.add("arrastrando");
      }
      state.tx = pan.tx0 + dx; state.ty = pan.ty0 + dy;
      aplicarTransform();
    });

    const fin = ev => {
      ptrs.delete(ev.pointerId);
      if (pan && pan.id === ev.pointerId) { pan = null; stage.classList.remove("arrastrando"); }
      if (ptrs.size < 2) pinch = null;
    };
    stage.addEventListener("pointerup", fin);
    stage.addEventListener("pointercancel", fin);

    // después de arrastrar o pellizcar no debe contarse como clic (agregar nodo, conectar, borrar…)
    stage.addEventListener("click", ev => {
      if (huboArrastre) { ev.stopPropagation(); ev.preventDefault(); huboArrastre = false; }
    }, true);
  })();

  /* ---------- render ---------- */
  function render() {
    const { nodes, edges } = state.grafo;
    edgeLayer.innerHTML = "";
    nodeLayer.innerHTML = "";
    const byId = GrafoCore.indice(nodes);
    const k = state.grafo.viewBox[2] / 700 / state.zoom; // tamaño visual constante en pantalla
    state.k = k;

    edges.forEach(edge => {
      const a = byId[edge[0]], b = byId[edge[1]];
      if (!a || !b) return;
      const line = el("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: "graph-edge", style: "stroke-width:" + 2 * k });
      line.dataset.a = edge[0]; line.dataset.b = edge[1];
      line.addEventListener("click", evt => onEdgeClick(edge, evt));
      edgeLayer.appendChild(line);
    });

    nodes.forEach(node => {
      const g = el("g", { class: "graph-node " + node.type, "data-id": node.id });
      if (state.pending === node.id) g.classList.add("pending");
      g.appendChild(el("circle", { class: "hit", cx: node.x, cy: node.y, r: 16 * k }));
      g.appendChild(el("circle", { class: "base", cx: node.x, cy: node.y, r: (node.type === "poi" ? 7 : 5) * k, style: "stroke-width:" + 2 * k }));
      if (node.name) {
        const t = el("text", { x: node.x + 10 * k, y: node.y - 10 * k, style: "font-size:" + 12 * k + "px; stroke-width:" + 3 * k + "px" });
        t.textContent = node.name;
        g.appendChild(t);
      }
      g.addEventListener("click", evt => onNodeClick(node, evt));
      g.addEventListener("pointerdown", evt => {
        if (state.tool !== "move") return;
        evt.stopPropagation();
        state.dragId = node.id;
        overlay.setPointerCapture(evt.pointerId);
      });
      nodeLayer.appendChild(g);
    });

    // resumen + validación de conectividad
    $("fileInfo").textContent =
      (state.hasSvg ? state.grafo.plano : "sin plano (cuadrícula)") +
      " · " + nodes.length + " nodos · " + edges.length + " conexiones";
    const partes = nodes.length ? GrafoCore.componentes(state.grafo) : 0;
    $("checkMsg").textContent = partes > 1
      ? "⚠ El grafo tiene " + partes + " partes desconectadas: no habrá ruta entre ellas."
      : "";
  }

  // API mínima para páginas que combinan editor y navegación (editor-y-navegacion.html)
  window.EditorGrafo = {
    obtenerGrafo: () => GrafoCore.serializar(state.grafo),
    svgTexto: () => state.svgText || null,
    ajustar: () => ajustarEscenario(),
    resetZoom: () => resetZoom(),
  };

  aplicarViewBox();
  rebuildList();
  render();
})();
