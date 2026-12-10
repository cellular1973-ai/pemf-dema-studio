"use strict";

const photo = el("photo-canvas");
const fieldCanvas = el("cat-field-map");
const catWaveCanvas = el("cat-wave-plot");
const markNames = ["Omuz ucu", "Sağrı ucu", "Sırt seviyesi", "Karın seviyesi"];
const photoLength = new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 });
const defaultCatDrive = { ...DEFAULT_PULSE, kind: "sine", frequency: 100, current: 1 };
const catDriveInputs = { kind: "cat-wave", frequency: "cat-frequency", current: "cat-current", duty: "cat-duty", rise: "cat-rise", fall: "cat-fall" };
let catImage;
let photoBox;
let catMarks = [];
let markCursor = [0.5, 0.5];
let calibratedHeightRatio;
let catField;
let catFieldBusy = false;
let photoSelection = 0;

function getCatDrive() {
  return Object.fromEntries(Object.entries(catDriveInputs).map(([key, id]) => [
    key, key === "kind" ? el(id).value : el(id).valueAsNumber,
  ]));
}

function catDriveValid(drive) {
  if (!validDrive(drive) || !Number.isFinite(drive.frequency) || drive.frequency < 1 || drive.frequency > 10000 ||
      !Number.isFinite(drive.current) || drive.current < 0.01 || drive.current > 10) return false;
  if (drive.kind === "sine") return true;
  const { rise, fall, on } = pulseTimings(drive, drive.frequency);
  return rise + fall <= on * (1 + 1e-12);
}

function savedCatDrive() {
  const drive = getCatDrive();
  if (drive.kind === "sine") {
    return { ...defaultCatDrive, frequency: drive.frequency, current: drive.current };
  }
  return drive;
}

function catCurrent(drive, fraction) {
  if (drive.kind === "sine") return drive.current * Math.sin(2 * Math.PI * fraction);
  return pulseSample(fraction / drive.frequency, pulseTimings(drive, drive.frequency), drive.kind === "bipolar", drive.current).i;
}

function catPeakPhase(drive) {
  if (drive.kind === "sine") return 0.25;
  const { rise, on, fall, period } = pulseTimings(drive, drive.frequency);
  return (rise + on - fall) / (2 * period);
}

function showCatPeak() {
  const drive = savedCatDrive();
  if (catDriveValid(drive)) el("cat-field-phase").value = catPeakPhase(drive);
  drawCatWave();
  if (!el("cat-field-result").hidden) drawCatField();
}

function setCatDrive(drive) {
  for (const [key, id] of Object.entries(catDriveInputs)) el(id).value = drive[key];
  el("cat-field-phase").value = catPeakPhase(drive);
}

function updateCatDrive() {
  const drive = savedCatDrive();
  const pulse = drive.kind !== "sine";
  el("cat-pulse-controls").hidden = !pulse;
  for (const id of ["cat-duty", "cat-rise", "cat-fall"]) el(id).disabled = !pulse;
  let message = "Frekans 1–10.000 Hz.";
  if (!catDriveValid(drive)) {
    message = pulse ? "Sürüşü kontrol edin. İki kenarın toplamı darbe süresini aşamaz." : message;
  } else if (pulse) {
    const timing = pulseTimings(drive, drive.frequency);
    message = `Periyot ${number.format(timing.period * 1000)} ms · Darbe ${number.format(timing.on * 1000)} ms`;
    if (drive.kind === "bipolar") message += " · Doluluk yarım periyot başına";
  } else {
    message += ` Periyot ${number.format(1000 / drive.frequency)} ms.`;
  }
  el("cat-drive-message").textContent = message;
  drawCatWave();
  return catDriveValid(drive);
}

function drawCatWave() {
  const { width, height } = catWaveCanvas.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = window.devicePixelRatio || 1;
  catWaveCanvas.width = Math.round(width * dpr);
  catWaveCanvas.height = Math.round(height * dpr);
  const context = catWaveCanvas.getContext("2d");
  context.scale(dpr, dpr);
  const drive = savedCatDrive();
  if (!catDriveValid(drive)) return;
  const px = phase => 12 + phase * (width - 24);
  const py = value => height / 2 - value / drive.current * (height / 2 - 14);
  context.strokeStyle = "#405361";
  context.beginPath();
  context.moveTo(px(0), py(0));
  context.lineTo(px(1), py(0));
  context.stroke();
  const samples = Array.from({ length: 201 }, (_, i) => i / 200);
  if (drive.kind !== "sine") {
    const { period, slot, rise, on, fall } = pulseTimings(drive, drive.frequency);
    for (const start of drive.kind === "bipolar" ? [0, slot] : [0]) {
      for (const t of [start, start + rise, start + on - fall, start + on]) samples.push(t / period);
    }
    samples.sort((a, b) => a - b);
  }
  context.strokeStyle = "#79ded0";
  context.lineWidth = 2;
  context.beginPath();
  samples.forEach((phase, i) => {
    const y = py(catCurrent(drive, phase));
    if (i) context.lineTo(px(phase), y);
    else context.moveTo(px(phase), y);
  });
  context.stroke();
  const phase = el("cat-field-phase").valueAsNumber;
  context.fillStyle = "#ffb47a";
  context.beginPath();
  context.arc(px(phase), py(catCurrent(drive, phase)), 3.5, 0, 2 * Math.PI);
  context.fill();
}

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
  const validSignal = updateCatDrive();
  el("solve-cat-field").disabled = !fit || !validSignal || catFieldBusy;
  const complete = catMarks.length === 4 || calibratedHeightRatio !== undefined;
  el("photo-fit").textContent = fit ? `Şablon gövdesi: ${photoLength.format(fit.length / 10)} × ${photoLength.format(fit.height / 10)} cm.` :
    complete ? "Ölçüyü ve noktaları kontrol edin. Model aralığı: 15–60 cm uzunluk, 6–30 cm yükseklik." :
      "Gövde yüksekliği fotoğraftaki işaretlerden yaklaşık hesaplanır.";
  el("cat-field-result").hidden = !catField || !fit || !validSignal ||
    Math.abs(catField.settings.length - fit.length) > 0.02 || Math.abs(catField.settings.height - fit.height) > 0.02;
  if (!el("cat-field-result").hidden) drawCatField();
}

function resetCatPhoto(fit, drive = defaultCatDrive) {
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
  setCatDrive(drive);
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
el("cat-drive-jump").addEventListener("click", () => {
  el("cat-drive-settings").scrollIntoView({ block: "center" });
  el("cat-wave").focus({ preventScroll: true });
});
for (const id of Object.values(catDriveInputs)) {
  el(id).addEventListener("input", () => {
    const drive = savedCatDrive();
    if (catDriveValid(drive)) el("cat-field-phase").value = catPeakPhase(drive);
    updateFit();
  });
}
el("cat-field-peak").addEventListener("click", showCatPeak);
el("cat-field-phase").addEventListener("input", () => {
  drawCatWave();
  drawCatField();
});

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
  const drive = savedCatDrive();
  if (!catDriveValid(drive)) return;
  const phase = el("cat-field-phase").valueAsNumber;
  const current = catCurrent(drive, phase);
  const phaseFraction = Math.abs(current) / drive.current;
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
  grid.values.forEach((value, i) => pixels.data.set([...heatColor(value / max * phaseFraction), 255], i * 4));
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
  context.fillText(`${number.format(max * drive.current)} µT`, left + w + 28, top + 12);
  context.fillText("0", left + w + 28, top + h);
  el("cat-field-time").textContent = `${number.format(1000 * phase / drive.frequency)} ms · ${number.format(current)} A·sarım`;
  el("cat-field-range").textContent = `Renk ölçeği tepe uyarımı için sabit: 0–${number.format(max * drive.current)} µT. Elmer birim alanı |anlık uyarım| ile ölçeklenir.`;
}

new ResizeObserver(drawPhoto).observe(photo);
new ResizeObserver(drawCatField).observe(fieldCanvas);
new ResizeObserver(drawCatWave).observe(catWaveCanvas);

el("cat-field-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const fit = fittedCat();
  if (!fit || !catDriveValid(savedCatDrive()) || catFieldBusy) return;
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
