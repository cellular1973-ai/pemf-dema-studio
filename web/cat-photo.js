"use strict";

const photo = el("photo-canvas");
const fieldCanvas = el("cat-field-map");
const markNames = ["Omuz ucu", "Sağrı ucu", "Sırt seviyesi", "Karın seviyesi"];
const photoLength = new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 });
let catImage;
let photoBox;
let catMarks = [];
let markCursor = [0.5, 0.5];
let calibratedHeightRatio;
let catField;
let catFieldBusy = false;
let photoSelection = 0;

function fittedCat() {
  const span = (a, b) => Math.hypot((a[0] - b[0]) * catImage.width, (a[1] - b[1]) * catImage.height);
  const ratio = catMarks.length === 4
    ? span(catMarks[2], catMarks[3]) / span(catMarks[0], catMarks[1]) : calibratedHeightRatio;
  const length = el("cat-length").valueAsNumber * 10;
  const height = length * ratio;
  return length >= 150 && length <= 600 && height >= 60 && height <= 300
    ? { length, height } : null;
}

function updateFit() {
  const fit = fittedCat();
  el("solve-cat-field").disabled = !fit || catFieldBusy;
  const complete = catMarks.length === 4 || calibratedHeightRatio !== undefined;
  el("photo-fit").textContent = fit ? `Şablon gövdesi: ${photoLength.format(fit.length / 10)} × ${photoLength.format(fit.height / 10)} cm.` :
    complete ? "Ölçüyü ve noktaları kontrol edin. Model aralığı: 15–60 cm uzunluk, 6–30 cm yükseklik." :
      "Gövde yüksekliği fotoğraftaki işaretlerden yaklaşık hesaplanır.";
  el("cat-field-result").hidden = !catField || !fit ||
    Math.abs(catField.settings.length - fit.length) > 0.02 || Math.abs(catField.settings.height - fit.height) > 0.02;
  if (!el("cat-field-result").hidden) drawCatField();
}

function resetCatPhoto(fit) {
  photoSelection += 1;
  catImage?.close();
  catImage = undefined;
  catMarks = [];
  catField = undefined;
  photoBox = undefined;
  markCursor = [0.5, 0.5];
  el("cat-photo").value = "";
  photo.hidden = true;
  el("clear-marks").hidden = true;
  el("photo-marks").textContent = "";
  el("cat-field-status").textContent = "";
  el("cat-field-log").hidden = true;
  el("cat-length").value = fit ? fit.length / 10 : "";
  calibratedHeightRatio = fit ? fit.height / fit.length : undefined;
  updateFit();
}

function drawPhoto() {
  if (!catImage) return;
  const { width, height } = photo.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = window.devicePixelRatio || 1;
  photo.width = Math.round(width * dpr);
  photo.height = Math.round(height * dpr);
  const context = photo.getContext("2d");
  context.scale(dpr, dpr);
  const scale = Math.min(width / catImage.width, height / catImage.height);
  const w = catImage.width * scale, h = catImage.height * scale;
  const x = (width - w) / 2, y = (height - h) / 2;
  photoBox = { x, y, w, h };
  context.drawImage(catImage, x, y, w, h);
  for (const [i, [u, v]] of catMarks.entries()) {
    context.fillStyle = i < 2 ? "#8be9d3" : "#ffbe83";
    context.strokeStyle = "#101927";
    context.beginPath();
    context.arc(x + w * u, y + h * v, 12, 0, Math.PI * 2);
    context.fill();
    context.stroke();
    context.fillStyle = "#101927";
    context.font = "bold 13px system-ui";
    context.textAlign = "center";
    context.fillText(i + 1, x + w * u, y + h * v + 4);
  }
  if (catMarks.length < 4 && document.activeElement === photo) {
    const [u, v] = markCursor;
    context.strokeStyle = "white";
    context.strokeRect(x + w * u - 5, y + h * v - 5, 10, 10);
  }
}

function updateMarks() {
  el("photo-marks").textContent = catMarks.length === 4 ? "Dört ölçü noktası işaretlendi." :
    `${catMarks.length + 1}/4 · ${markNames[catMarks.length]} noktasını işaretleyin.`;
  drawPhoto();
  updateFit();
}

el("home-photo").addEventListener("click", () => {
  if (!catModel || catFieldBusy || el("solve").disabled) return;
  if (activeWorkspace !== "cat") {
    activateProject({ name: CAT_NAME, model: CAT_MODEL, placement: "coils", view: "side", region: "" }, undefined, false);
  } else {
    setPage("work");
  }
  el("photo-title").scrollIntoView({ block: "start" });
  el("cat-photo").focus({ preventScroll: true });
  el("cat-photo").click();
});

el("cat-photo").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const selection = ++photoSelection;
  const status = el("cat-field-status");
  try {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 12 * 1024 * 1024) {
      throw Error("12 MB’den küçük bir JPG, PNG veya WebP seçin.");
    }
    const image = await createImageBitmap(file);
    if (selection !== photoSelection) {
      image.close();
      return;
    }
    catImage?.close();
    catImage = image;
    catMarks = [];
    catField = undefined;
    calibratedHeightRatio = undefined;
    markCursor = [0.5, 0.5];
    photo.hidden = false;
    el("clear-marks").hidden = false;
    status.textContent = "";
    updateMarks();
  } catch (error) {
    if (selection === photoSelection) status.textContent = error.message;
  }
});

photo.addEventListener("click", (event) => {
  if (!photoBox || catMarks.length === 4) return;
  const { x, y, w, h } = photoBox;
  const u = (event.offsetX - x) / w, v = (event.offsetY - y) / h;
  if (u < 0 || u > 1 || v < 0 || v > 1) return;
  markCursor = [u, v];
  catMarks.push(markCursor);
  updateMarks();
});
photo.addEventListener("keydown", (event) => {
  if (catMarks.length === 4) return;
  const movement = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    catMarks.push(markCursor);
    updateMarks();
  } else if (movement[event.key]) {
    event.preventDefault();
    markCursor = markCursor.map((value, i) => Math.max(0, Math.min(1, value + movement[event.key][i] * 0.01)));
    drawPhoto();
  }
});
photo.addEventListener("focus", drawPhoto);
photo.addEventListener("blur", drawPhoto);
el("clear-marks").addEventListener("click", () => {
  catMarks = [];
  calibratedHeightRatio = undefined;
  updateMarks();
});
el("cat-length").addEventListener("input", updateFit);

function drawCatField() {
  if (!catField || !catModel) return;
  const { width, height } = fieldCanvas.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = window.devicePixelRatio || 1;
  fieldCanvas.width = Math.round(width * dpr);
  fieldCanvas.height = Math.round(height * dpr);
  const context = fieldCanvas.getContext("2d");
  context.scale(dpr, dpr);
  const grid = catField;
  const [xmin, xmax, ymin, ymax] = grid.extent;
  const lw = grid.settings.length / 300, lh = grid.settings.height / 144;
  const scale = Math.min((width - 100) / ((xmax - xmin) * lw), (height - 36) / ((ymax - ymin) * lh));
  const w = (xmax - xmin) * lw * scale, h = (ymax - ymin) * lh * scale;
  const left = (width - w - 46) / 2, top = (height - h) / 2;
  const raster = document.createElement("canvas");
  raster.width = grid.width;
  raster.height = grid.height;
  const rasterContext = raster.getContext("2d");
  const pixels = rasterContext.createImageData(grid.width, grid.height);
  const max = Math.max(...grid.values);
  grid.values.forEach((value, i) => pixels.data.set([...heatColor(value / max), 255], i * 4));
  rasterContext.putImageData(pixels, 0, 0);
  context.save();
  context.beginPath();
  for (const [, kind, parameters] of catModel.parts) {
    const outline = hull(catPrimitive(kind, parameters).map(([x, y]) => [x, -y]));
    outline.forEach(([px, py], i) => {
      const x = left + (px - xmin) * lw * scale, y = top + (py + ymax) * lh * scale;
      if (i) context.lineTo(x, y);
      else context.moveTo(x, y);
    });
    context.closePath();
  }
  context.clip();
  context.drawImage(raster, left, top, w, h);
  context.restore();
  const bar = context.createLinearGradient(0, top + h, 0, top);
  for (let i = 0; i < palette.length; i++) bar.addColorStop(i / (palette.length - 1), `rgb(${palette[i].join(",")})`);
  context.fillStyle = bar;
  context.fillRect(left + w + 14, top, 10, h);
  context.fillStyle = "#cbdbe4";
  context.font = "12px system-ui";
  context.fillText(`${number.format(max)} µT`, left + w + 28, top + 12);
  context.fillText("0", left + w + 28, top + h);
  el("cat-field-range").textContent = `Alan ölçeği: 0–${number.format(max)} µT. Referans: 100 mm yarıçaplı tek halka, 1 amper-sarım; şablonun altı bobin düzleminden 30 mm yukarıda.`;
}

new ResizeObserver(drawPhoto).observe(photo);
new ResizeObserver(drawCatField).observe(fieldCanvas);

el("cat-field-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const fit = fittedCat();
  if (!fit || catFieldBusy) return;
  const generation = photoSelection;
  catFieldBusy = true;
  catField = undefined;
  el("cat-field-log").hidden = true;
  updateFit();
  const status = el("cat-field-status");
  status.textContent = "Elmer hesabı hazırlanıyor…";
  try {
    const { id } = await api("/api/cat-runs", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fit),
    });
    const endpoint = `/api/runs/${id}`;
    for (;;) {
      const job = await api(endpoint);
      if (generation === photoSelection) status.textContent = job.message;
      if (job.state === "failed") {
        if (generation === photoSelection && job.log) {
          el("cat-field-log").href = endpoint + "/log";
          el("cat-field-log").hidden = false;
        }
        break;
      }
      if (job.state === "complete") {
        const result = await api(endpoint + "/result");
        if (generation === photoSelection) catField = result;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 750));
    }
  } catch (error) {
    if (generation === photoSelection) status.textContent = error.message;
  } finally {
    catFieldBusy = false;
    updateFit();
  }
});
