/* ============================================================
   grafo-core.js — lógica compartida entre editor y navegación.
   No toca el DOM. Define el "contrato" (formato del grafo) y A*.

   Formato del grafo (datos/grafo.json):
   {
     "version": 1,
     "plano": "plano.svg",              // nombre del SVG dentro de /datos
     "viewBox": [0, 0, 1000, 700],      // mismo viewBox del SVG
     "scaleUnitsPerMeter": 100,         // unidades del SVG que equivalen a 1 m
     "nodes": [{ "id": "n1", "x": 10, "y": 20, "name": "Oficina 1", "type": "poi" }],
     "edges": [["n1", "n2"]]
   }
   type: "poi" (punto de interés, elegible) | "hub" (punto de paso)
   ============================================================ */
(function (global) {
  "use strict";

  const VERSION = 1;

  function normalizar(data) {
    if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
      throw new Error("El archivo no tiene el formato de grafo esperado (faltan nodes/edges).");
    }
    const nodes = data.nodes.map(n => ({
      id: String(n.id),
      x: Number(n.x),
      y: Number(n.y),
      name: n.name ? String(n.name) : undefined,
      type: n.type === "poi" ? "poi" : "hub",
    }));
    const ids = new Set(nodes.map(n => n.id));
    const edges = data.edges
      .filter(e => Array.isArray(e) && ids.has(e[0]) && ids.has(e[1]) && e[0] !== e[1])
      .map(e => [e[0], e[1]]);
    const vb = Array.isArray(data.viewBox) && data.viewBox.length === 4
      ? data.viewBox.map(Number) : [0, 0, 1000, 700];
    return {
      version: VERSION,
      plano: data.plano || "plano.svg",
      viewBox: vb,
      scaleUnitsPerMeter: data.scaleUnitsPerMeter > 0 ? Number(data.scaleUnitsPerMeter) : 100,
      nodes, edges,
    };
  }

  function serializar(g) {
    const r2 = v => Math.round(v * 100) / 100;
    return {
      version: VERSION,
      plano: g.plano,
      viewBox: g.viewBox,
      scaleUnitsPerMeter: g.scaleUnitsPerMeter,
      nodes: g.nodes.map(n => ({ id: n.id, x: r2(n.x), y: r2(n.y), name: n.name, type: n.type })),
      edges: g.edges,
    };
  }

  function indice(nodes) {
    const m = {};
    nodes.forEach(n => { m[n.id] = n; });
    return m;
  }

  function distancia(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  /* Cantidad de partes (componentes conexas) del grafo. 1 = todo conectado. */
  function componentes(g) {
    const parent = {};
    g.nodes.forEach(n => { parent[n.id] = n.id; });
    const find = x => (parent[x] === x ? x : (parent[x] = find(parent[x])));
    g.edges.forEach(([a, b]) => { parent[find(a)] = find(b); });
    return new Set(g.nodes.map(n => find(n.id))).size;
  }

  /* ------------------------- A* ------------------------- */
  function aEstrella(g, startId, goalId) {
    const byId = indice(g.nodes);
    if (!byId[startId] || !byId[goalId]) return null;
    if (startId === goalId) return { path: [startId], visitedOrder: [], distance: 0 };

    const adj = {};
    g.nodes.forEach(n => { adj[n.id] = []; });
    g.edges.forEach(([a, b]) => {
      const w = distancia(byId[a], byId[b]);
      adj[a].push({ to: b, weight: w });
      adj[b].push({ to: a, weight: w });
    });

    const h = id => distancia(byId[id], byId[goalId]); // heurística admisible
    const gScore = {}, fScore = {}, cameFrom = {};
    g.nodes.forEach(n => { gScore[n.id] = Infinity; fScore[n.id] = Infinity; });
    gScore[startId] = 0;
    fScore[startId] = h(startId);

    const open = new Set([startId]);
    const visitedOrder = [];

    while (open.size > 0) {
      let current = null, best = Infinity;
      for (const id of open) if (fScore[id] < best) { best = fScore[id]; current = id; }

      if (current === goalId) {
        const path = [current];
        while (cameFrom[current] !== undefined) { current = cameFrom[current]; path.unshift(current); }
        return { path, visitedOrder, distance: gScore[goalId] };
      }
      open.delete(current);
      visitedOrder.push(current);

      for (const e of adj[current]) {
        const tentative = gScore[current] + e.weight;
        if (tentative < gScore[e.to]) {
          cameFrom[e.to] = current;
          gScore[e.to] = tentative;
          fScore[e.to] = tentative + h(e.to);
          open.add(e.to);
        }
      }
    }
    return null; // no hay camino
  }

  /* ------------------- instrucciones de ruta ------------------- */
  function angulo(u, v) {
    const mu = Math.hypot(u.x, u.y), mv = Math.hypot(v.x, v.y);
    if (!mu || !mv) return 0;
    return Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / (mu * mv))));
  }

  function giro(prev, cur) {
    const cross = prev.x * cur.y - prev.y * cur.x;   // y hacia abajo: >0 = derecha
    const dot = prev.x * cur.x + prev.y * cur.y;
    if (dot < 0 && Math.abs(cross) < 0.001) return "vuelta";
    if (cross > 0.001) return "derecha";
    if (cross < -0.001) return "izquierda";
    return "recto";
  }

  function construirTramos(byId, path) {
    const dir = (a, b) => ({ x: byId[b].x - byId[a].x, y: byId[b].y - byId[a].y });
    const tramos = [];
    let inicio = 0;
    let dirActual = dir(path[0], path[1]);
    for (let i = 1; i < path.length - 1; i++) {
      const sig = dir(path[i], path[i + 1]);
      if (angulo(dirActual, sig) > 0.09) {           // ~5°: cambio de dirección
        tramos.push({ from: path[inicio], to: path[i], dir: dirActual });
        inicio = i; dirActual = sig;
      }
    }
    tramos.push({ from: path[inicio], to: path[path.length - 1], dir: dirActual });
    return tramos;
  }

  function construirInstrucciones(g, path, origenNombre, destinoNombre) {
    if (path.length < 2) return ["Ya estás en " + destinoNombre + "."];
    const byId = indice(g.nodes);
    const metros = u => (u / g.scaleUnitsPerMeter).toFixed(1);
    const tramos = construirTramos(byId, path);
    const pasos = ["Comenzá en " + origenNombre + "."];

    tramos.forEach((t, i) => {
      const m = metros(distancia(byId[t.from], byId[t.to]));
      const ultimo = i === tramos.length - 1;
      if (i === 0) {
        pasos.push(tramos.length === 1
          ? "Caminá directo hasta " + destinoNombre + " (" + m + " m)."
          : "Caminá " + m + " m.");
        return;
      }
      const g_ = giro(tramos[i - 1].dir, t.dir);
      const prefijo = g_ === "recto" ? "Seguí derecho"
        : g_ === "vuelta" ? "Date la vuelta"
        : "Girá a la " + g_;
      pasos.push(ultimo
        ? prefijo + " y entrá a " + destinoNombre + " (" + m + " m)."
        : prefijo + " y caminá " + m + " m.");
    });

    pasos.push("Llegaste a " + destinoNombre + ".");
    return pasos;
  }

  global.GrafoCore = {
    VERSION, normalizar, serializar, indice, distancia,
    componentes, aEstrella, construirInstrucciones,
  };
})(window);
