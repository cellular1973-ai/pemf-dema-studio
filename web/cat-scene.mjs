// Rotatable cat, cabinet and seven-coil scene. Uses el, api, number, heatColor, catModel and catView from workspace.js.
import { bodyGrid, cabinetToCat, combine, statistics, unitFields } from "/coil-field.mjs";

const COIL_NAMES = {
  coils: ["Alt, baş", "Alt, kuyruk", "Üst, kuyruk", "Üst, baş", "Yan", "Kuyruk ucu", "Baş ucu"],
  frame: ["Arka, alt", "Arka, üst", "Ön, üst", "Ön, alt", "Yan", "Üst", "Alt"],
};
const HOME = { yaw: -0.6, pitch: 0.32, zoom: 1 };
const SEGMENTS = 24;
const decimal = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const canvas = el("cat-scene");
const camera = { ...HOME };
let cabinet, body, grid, buffers, gl, program, drag;
let coils = defaultCoils();
let placed;

function defaultCoils() {
  return Array.from({ length: 7 }, () => ({ on: true, current: 1, phase: 0 }));
}

// Closed, finely divided surface of one body part. catPrimitive returns consecutive 24-point rings.
function partSurface([, kind, parameters, region]) {
  const flat = catPrimitive(kind, parameters);
  let rings = Array.from({ length: flat.length / SEGMENTS }, (_, i) => flat.slice(i * SEGMENTS, (i + 1) * SEGMENTS));
  if (rings.length === 2) {
    const [a, b] = rings;
    const steps = Math.ceil(Math.max(...a[0].map((v, i) => Math.abs(b[0][i] - v))) / 8);
    rings = Array.from({ length: steps + 1 }, (_, s) => a.map((p, i) => p.map((v, k) => v + (b[i][k] - v) * s / steps)));
    const cap = ring => {
      const middle = [0, 1, 2].map(k => ring.reduce((sum, p) => sum + p[k], 0) / SEGMENTS);
      return ring.map(() => middle);
    };
    rings = [cap(a), ...rings, cap(b)];
  }
  return { ...tube(rings, false), regions: Array(rings.length * SEGMENTS).fill(region) };
}

function tube(rings, closed) {
  const size = rings[0].length;
  const points = rings.flat(), indices = [];
  const normals = points.map(() => [0, 0, 0]);
  const triangle = (...corners) => {
    const [a, b, c] = corners.map(i => points[i]);
    const u = b.map((v, i) => v - a[i]), w = c.map((v, i) => v - a[i]);
    const normal = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (Math.hypot(...normal) < 1e-9) return;
    corners.forEach(i => normal.forEach((v, k) => { normals[i][k] += v; }));
    indices.push(...corners);
  };
  for (let r = 0; r < rings.length - (closed ? 0 : 1); r++) for (let i = 0; i < size; i++) {
    const next = (r + 1) % rings.length, j = (i + 1) % size;
    const [a, b, c, d] = [r * size + i, r * size + j, next * size + j, next * size + i];
    triangle(a, b, c);
    triangle(a, c, d);
  }
  return { points, normals, indices };
}

function coilSurface({ center, axis }) {
  const n = "xyz".indexOf(axis), u = (n + 1) % 3, w = (n + 2) % 3;
  return tube(Array.from({ length: 64 }, (_, i) => {
    const angle = 2 * Math.PI * i / 64;
    return Array.from({ length: 10 }, (_, j) => {
      const around = 2 * Math.PI * j / 10;
      const radius = cabinet.radius + cabinet.halfHeight * Math.cos(around);
      const point = center.slice();
      point[u] += radius * Math.cos(angle);
      point[w] += radius * Math.sin(angle);
      point[n] += cabinet.halfHeight * Math.sin(around);
      return cabinetToCat(placed, point);
    });
  }), true);
}

function beamLines() {
  return cabinet.beams.flatMap(box => {
    const corner = i => cabinetToCat(placed, [box[i & 1 ? 3 : 0], box[i & 2 ? 4 : 1], box[i & 4 ? 5 : 2]]);
    return [0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [1, 2, 4].filter(bit => !(i & bit)).flatMap(bit => [corner(i), corner(i | bit)]));
  });
}

function shader(type, source) {
  const item = gl.createShader(type);
  gl.shaderSource(item, source);
  gl.compileShader(item);
  if (!gl.getShaderParameter(item, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(item));
  return item;
}

function startGL() {
  gl = canvas.getContext("webgl", { antialias: true });
  if (!gl) return false;
  program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, `
    attribute vec3 position, normal, color;
    uniform mat3 rotation; uniform vec3 center; uniform vec2 scale;
    varying vec3 vNormal, vColor;
    void main() {
      vec3 p = rotation * (position - center);
      gl_Position = vec4(p.xy * scale, -p.z / 2500.0, 1.0);
      vNormal = rotation * normal; vColor = color;
    }`));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    varying vec3 vNormal, vColor; uniform float lit;
    void main() {
      vec3 n = length(vNormal) > 0.0 ? normalize(vNormal) : vec3(0.0, 0.0, 1.0);
      float light = 0.62 + 0.38 * abs(dot(n, normalize(vec3(0.3, 0.6, 0.75))));
      gl_FragColor = vec4(vColor * mix(1.0, light, lit), 1.0);
    }`));
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  return true;
}

function upload(points, normals, indices) {
  const make = (target, data) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(target, buffer);
    gl.bufferData(target, data, gl.DYNAMIC_DRAW);
    return buffer;
  };
  return {
    position: make(gl.ARRAY_BUFFER, new Float32Array(points.flat())),
    normal: make(gl.ARRAY_BUFFER, new Float32Array(normals.flat())),
    color: make(gl.ARRAY_BUFFER, new Float32Array(points.length * 3)),
    index: indices && make(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices)),
    size: indices ? indices.length : points.length, vertices: points.length,
  };
}

function paint(buffer, color) {
  const data = new Float32Array(buffer.vertices * 3);
  for (let i = 0; i < buffer.vertices; i++) data.set(color(i).map(v => v / 255), 3 * i);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer.color);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
}

function release(buffer) {
  for (const key of ["position", "normal", "color", "index"]) if (buffer[key]) gl.deleteBuffer(buffer[key]);
}

function place(placement) {
  if (placed === placement) return;
  placed = placement;
  if (buffers) [buffers.cat, buffers.frame, ...buffers.coils].forEach(release);
  if (!body) {
    body = { points: [], normals: [], indices: [], regions: [] };
    for (const part of catModel.parts) {
      const surface = partSurface(part), start = body.points.length;
      body.points.push(...surface.points);
      body.normals.push(...surface.normals);
      body.regions.push(...surface.regions);
      body.indices.push(...surface.indices.map(i => i + start));
    }
    grid = bodyGrid(catModel);
  }
  body.fields = unitFields(cabinet, placement, body.points);
  grid.fields = unitFields(cabinet, placement, grid.points);
  const lines = beamLines();
  buffers = {
    cat: upload(body.points, body.normals, body.indices),
    coils: cabinet.coils.map(coil => {
      const { points, normals, indices } = coilSurface(coil);
      return upload(points, normals, indices);
    }),
    frame: upload(lines, lines.map(() => [0, 0, 0])),
  };
  paint(buffers.frame, () => [83, 104, 118]);
  el("scene-labels").replaceChildren(...cabinet.coils.map((_, k) => {
    const label = document.createElement("span");
    label.textContent = k + 1;
    return label;
  }));
  el("coil-rows").querySelectorAll("[data-name]").forEach((name, k) => { name.textContent = `${k + 1} · ${COIL_NAMES[placement][k]}`; });
}

function recolor() {
  const region = el("cat-region").value;
  const surface = combine(body.fields, coils);
  const sorted = surface.slice().sort();
  // A few surface points next to a winding would otherwise darken the whole map.
  const limit = sorted[Math.floor(0.98 * (sorted.length - 1))] || 1;
  paint(buffers.cat, i => region && body.regions[i] !== region ? [52, 64, 74] : heatColor(surface[i] / limit));
  buffers.coils.forEach((buffer, k) => {
    const color = coils[k].on && coils[k].current ? [232, 158, 96] : [72, 84, 95];
    paint(buffer, () => color);
    el("scene-labels").children[k].classList.toggle("off", !coils[k].on);
  });
  const volume = combine(grid.fields, coils);
  for (const row of el("region-rows").children) {
    const { mean, max } = statistics(volume, grid.regions, row.dataset.region);
    row.cells[1].textContent = decimal.format(mean);
    row.cells[2].textContent = decimal.format(max);
    row.classList.toggle("selected", row.dataset.region === region);
    row.querySelector("button").setAttribute("aria-pressed", String(row.dataset.region === region));
  }
  const active = coils.some(coil => coil.on && coil.current);
  el("scene-max").textContent = active ? `≥ ${number.format(limit)} mT` : "—";
}

function draw() {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height || !buffers) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(17 / 255, 26 / 255, 35 / 255, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const [cy, sy, cp, sp] = [Math.cos(camera.yaw), Math.sin(camera.yaw), Math.cos(camera.pitch), Math.sin(camera.pitch)];
  const rows = [[cy, 0, sy], [sp * sy, cp, -sp * cy], [-cp * sy, sp, cp * cy]];
  const centers = cabinet.coils.map(coil => cabinetToCat(placed, coil.center));
  const middle = [0, 1, 2].map(k => (Math.min(...centers.map(c => c[k])) + Math.max(...centers.map(c => c[k]))) / 2);
  const factor = camera.zoom * Math.min(width / 860, height / 760);
  const uniform = name => gl.getUniformLocation(program, name);
  gl.uniformMatrix3fv(uniform("rotation"), false, [0, 1, 2].flatMap(c => rows.map(row => row[c])));
  gl.uniform3fv(uniform("center"), middle);
  gl.uniform2f(uniform("scale"), 2 * factor / width, 2 * factor / height);
  const render = (buffer, mode, lit) => {
    for (const name of ["position", "normal", "color"]) {
      const location = gl.getAttribLocation(program, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer[name]);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 0, 0);
    }
    gl.uniform1f(uniform("lit"), lit);
    if (buffer.index) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer.index);
      gl.drawElements(mode, buffer.size, gl.UNSIGNED_SHORT, 0);
    } else gl.drawArrays(mode, 0, buffer.size);
  };
  render(buffers.cat, gl.TRIANGLES, 1);
  buffers.coils.forEach(buffer => render(buffer, gl.TRIANGLES, 1));
  if (el("scene-frame").checked) render(buffers.frame, gl.LINES, 0);
  centers.forEach((center, k) => {
    const offset = center.map((v, i) => v - middle[i]);
    const [x, y] = rows.map(row => row.reduce((sum, v, i) => sum + v * offset[i], 0));
    const label = el("scene-labels").children[k];
    label.style.left = `${width / 2 + factor * x}px`;
    label.style.top = `${height / 2 - factor * y}px`;
  });
}

function render() {
  if (catView !== "3d" || !cabinet || !catModel) return;
  if (!gl && !startGL()) {
    el("scene-status").textContent = "Bu tarayıcıda 3B görünüm (WebGL) açılamadı. Yan, üst ve ön görünümleri kullanabilirsiniz.";
    return;
  }
  place(el("cat-placement").value);
  recolor();
  draw();
}

function fillRows() {
  el("coil-rows").querySelectorAll("tr").forEach((row, k) => {
    const [on, current, phase] = row.querySelectorAll("input");
    on.checked = coils[k].on;
    current.value = coils[k].current;
    phase.value = coils[k].phase;
  });
}

function makeRegionRows() {
  el("region-rows").replaceChildren(...Array.from(el("cat-region").options, ({ value, textContent }) => {
    const row = document.createElement("tr"), name = document.createElement("th"), button = document.createElement("button");
    row.dataset.region = value;
    name.scope = "row";
    Object.assign(button, { type: "button", textContent });
    button.addEventListener("click", () => {
      el("cat-region").value = value;
      renderCat();
    });
    name.append(button);
    row.append(name, document.createElement("td"), document.createElement("td"));
    return row;
  }));
}

function makeRows() {
  el("coil-rows").replaceChildren(...coils.map((_, k) => {
    const row = document.createElement("tr");
    const input = (type, key, limits, label) => {
      const cell = document.createElement("td"), field = document.createElement("input");
      Object.assign(field, { type, ...limits });
      field.setAttribute("aria-label", `Bobin ${k + 1} ${label}`);
      field.addEventListener("input", () => {
        if (type === "checkbox") coils[k][key] = field.checked;
        else if (field.value !== "" && field.validity.valid) coils[k][key] = field.valueAsNumber;
        else return;
        render();
      });
      field.addEventListener("change", fillRows);
      return [cell, field];
    };
    const [first, on] = input("checkbox", "on", {}, "açık");
    const label = document.createElement("label"), name = document.createElement("span");
    name.dataset.name = "";
    name.textContent = k + 1;
    label.append(on, name);
    first.append(label);
    const [second, current] = input("number", "current", { min: 0, max: 10, step: "any" }, "tepe akımı (A)");
    const [third, phase] = input("number", "phase", { min: -360, max: 360, step: "any" }, "fazı (derece)");
    second.append(current);
    third.append(phase);
    row.append(first, second, third);
    return row;
  }));
  fillRows();
}

canvas.addEventListener("pointerdown", event => {
  canvas.setPointerCapture(event.pointerId);
  drag = [event.clientX, event.clientY];
});
canvas.addEventListener("pointermove", event => {
  if (!drag) return;
  turn((event.clientX - drag[0]) * 0.01, (event.clientY - drag[1]) * 0.01);
  drag = [event.clientX, event.clientY];
});
canvas.addEventListener("lostpointercapture", () => { drag = null; });
canvas.addEventListener("keydown", event => {
  const step = { ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, -0.15], ArrowDown: [0, 0.15] }[event.key];
  if (step) turn(...step);
  else if (event.key === "+" || event.key === "-") zoom(event.key === "+" ? 1.2 : 1 / 1.2);
  else return;
  event.preventDefault();
});

function turn(yaw, pitch) {
  camera.yaw += yaw;
  camera.pitch = Math.max(-1.57, Math.min(1.57, camera.pitch + pitch));
  draw();
}

function zoom(amount) {
  camera.zoom = Math.max(0.5, Math.min(5, camera.zoom * amount));
  draw();
}

el("scene-in").addEventListener("click", () => zoom(1.2));
el("scene-out").addEventListener("click", () => zoom(1 / 1.2));
el("scene-home").addEventListener("click", () => {
  Object.assign(camera, HOME);
  draw();
});
el("scene-frame").addEventListener("change", draw);
el("coil-equal").addEventListener("click", () => load());
new ResizeObserver(draw).observe(canvas);

function load(saved) {
  coils = saved ? saved.map(({ on, current, phase }) => ({ on, current, phase })) : defaultCoils();
  fillRows();
  render();
}

makeRows();
makeRegionRows();
window.catScene = { render, load, state: () => coils.map(coil => ({ ...coil })) };
api("/api/cabinet").then(data => {
  cabinet = data;
  render();
}).catch(error => { el("scene-status").textContent = error.message; });
