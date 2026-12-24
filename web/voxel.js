"use strict";

(() => {
  const panel = el("cat-voxels");
  const toggle = el("cat-voxel-toggle");
  const status = el("voxel-status");
  const view = el("voxel-view");
  const fileInput = el("voxel-file");
  const canvas = el("voxel-slice");
  const slider = el("voxel-position");
  const planeButtons = [...panel.querySelectorAll("[data-voxel-plane]")];
  const anatomicalNames = ["Aksiyel", "Koronal", "Sagital"];
  const indexNames = ["I–J", "I–K", "J–K"];
  const directions = [["L", "R", "A", "P"], ["L", "R", "S", "I"], ["P", "A", "S", "I"]];
  const colors = [[236, 140, 179], [233, 240, 244], [87, 163, 245], [247, 200, 100], [100, 216, 148], [251, 116, 103]];
  const tissueNames = ["Gri madde", "Beyaz madde", "Beyin-omurilik sıvısı", "Epidural yağ", "Arka sinir kökleri", "Ön sinir kökleri"];
  const distance = new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 4 });
  const count = new Intl.NumberFormat("tr-TR");
  let worker;
  let study;
  let slice;
  let raster;
  let plane = 0;
  let request = 0;

  function labelColor(id) {
    return colors[(id - 1) % colors.length];
  }

  function paint() {
    if (!raster || !slice) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 70 || height < 70) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const context = canvas.getContext("2d");
    context.scale(dpr, dpr);
    const physicalWidth = slice.width * slice.spacing[0];
    const physicalHeight = slice.height * slice.spacing[1];
    const scale = Math.min((width - 64) / physicalWidth, (height - 66) / physicalHeight);
    const w = physicalWidth * scale;
    const h = physicalHeight * scale;
    const left = (width - w) / 2;
    const top = (height - 30 - h) / 2;
    context.imageSmoothingEnabled = false;
    context.drawImage(raster, left, top, w, h);
    context.fillStyle = "#c3d2db";
    context.strokeStyle = "#c3d2db";
    context.font = "12px system-ui";
    context.textAlign = "center";
    if (study.anatomical) {
      const [west, east, north, south] = directions[plane];
      context.fillText(west, left - 14, top + h / 2);
      context.fillText(east, left + w + 14, top + h / 2);
      context.fillText(north, width / 2, top - 5);
      context.fillText(south, width / 2, top + h + 15);
    }
    const rulerMm = [50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1].find(mm => mm <= physicalWidth / 3) ?? physicalWidth / 4;
    const barWidth = rulerMm * scale;
    const barY = height - 23;
    context.beginPath();
    context.moveTo(16, barY - 3);
    context.lineTo(16, barY);
    context.lineTo(16 + barWidth, barY);
    context.lineTo(16 + barWidth, barY - 3);
    context.stroke();
    context.fillText(`${distance.format(rulerMm)} mm`, 16 + barWidth / 2, barY + 15);
  }

  function showSlice(message) {
    slice = message;
    raster = document.createElement("canvas");
    raster.width = slice.width;
    raster.height = slice.height;
    const context = raster.getContext("2d");
    const image = context.createImageData(slice.width, slice.height);
    for (const [index, id] of slice.pixels.entries()) {
      if (!id) continue;
      const color = labelColor(id);
      const offset = index * 4;
      image.data[offset] = color[0];
      image.data[offset + 1] = color[1];
      image.data[offset + 2] = color[2];
      image.data[offset + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    const pos = slider.valueAsNumber;
    const caption = `${pos + 1}. kesit · ${distance.format(slice.mm)} mm`;
    el("voxel-position-text").textContent = caption;
    slider.setAttribute("aria-valuetext", caption);
    canvas.setAttribute("aria-label", `${(study.anatomical ? anatomicalNames : indexNames)[plane]} doku kesiti, ${caption}`);
    paint();
  }

  function requestSlice() {
    if (!study) return;
    worker.postMessage({ type: "slice", request: ++request, plane, position: slider.valueAsNumber });
  }

  function selectPlane(next) {
    if (!study) return;
    plane = next;
    raster = null;
    const axis = study.axes[2 - plane];
    slider.min = axis.low;
    slider.max = axis.high;
    slider.value = Math.floor((axis.low + axis.high) / 2);
    for (const [index, button] of planeButtons.entries()) button.setAttribute("aria-pressed", String(index === plane));
    requestSlice();
  }

  function showStudy(message, example) {
    study = message;
    status.textContent = example ? "SPARC CatSpine3 · Bel–sakrum bölgesi · Otomatik doku segmentasyonu" :
      "Yerel doku etiket haritası · Dosya tarayıcınızda işlendi.";
    el("voxel-size").textContent = `${study.shape.map(size => count.format(size)).join(" × ")} voksel`;
    el("voxel-spacing").textContent = `${study.spacing.map(size => distance.format(size)).join(" × ")} mm`;
    const names = study.anatomical ? anatomicalNames : indexNames;
    planeButtons.forEach((button, index) => { button.textContent = names[index]; });
    el("voxel-labels").replaceChildren(...study.labels.map(({ id, count: voxels }) => {
      const row = document.createElement("li");
      const swatch = document.createElement("span");
      row.title = `${count.format(voxels)} voksel`;
      swatch.className = "voxel-swatch";
      swatch.setAttribute("aria-hidden", "true");
      swatch.style.backgroundColor = `rgb(${labelColor(id).join(",")})`;
      row.append(swatch, example && tissueNames[id - 1] ? `${id} · ${tissueNames[id - 1]}` : `Etiket ${id}`);
      return row;
    }));
    el("voxel-credit").hidden = !example;
    view.hidden = false;
    selectPlane(0);
  }

  function load(file) {
    worker?.terminate();
    worker = null;
    study = null;
    raster = null;
    view.hidden = true;
    status.textContent = file ? "NIfTI etiketleri okunuyor…" : "SPARC örneği yükleniyor…";
    function fail(message) {
      status.textContent = message;
      view.hidden = true;
    }
    try {
      const task = new Worker("/voxel-worker.mjs", { type: "module" });
      worker = task;
      task.onmessage = ({ data }) => {
        if (worker !== task) return;
        if (data.type === "loaded") showStudy(data, !file);
        else if (data.type === "slice" && data.request === request) showSlice(data);
        else if (data.type === "error") fail(data.message);
      };
      task.onerror = () => { if (worker === task) fail("Voksel görüntüleyici başlatılamadı."); };
      task.postMessage({ type: "load", file });
    } catch {
      fail("Voksel görüntüleyici başlatılamadı.");
    }
  }

  toggle.addEventListener("click", () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (!open) return;
    if (!worker) load();
    el("cat-voxel-title").focus({ preventScroll: true });
    panel.scrollIntoView({ block: "start" });
  });
  el("voxel-example").addEventListener("click", () => load());
  el("voxel-open").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    if (file) load(file);
    fileInput.value = "";
  });
  for (const [index, button] of planeButtons.entries()) button.addEventListener("click", () => selectPlane(index));
  slider.addEventListener("input", requestSlice);
  new ResizeObserver(paint).observe(canvas);
})();
