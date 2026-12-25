// "Kedi oyunu": a short game for cat owners. One second of play stands for one minute; nothing here is a simulation result.
import { catFigure, PICTURE } from "./cat-figure.mjs";

const STAGE = { width: 1120, height: 760, catTop: 48 };
const PETS_PER_HEART = 5;
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const stage = el("play-stage"), front = el("play-front"), back = el("play-back"), cat = el("play-cat");
const pose = { breath: 0, tilt: 0, tail: 0, lids: 0, smile: 0 };
const picture = new Image();
let figure, frame, last = 0, clock = 0;
let state = "idle", minutes = 0, pets = 0, stroke = 0, petted = -10, sparkle = 0;
let hearts = [], sound;

const choice = name => Number(document.querySelector(`input[name="${name}"]:checked`).value);
const catName = () => el("play-name").value.trim() || "Kediniz";
const earned = () => Math.min(3, 1 + Math.floor(pets / PETS_PER_HEART));

function say(title, text) {
  el("play-title").textContent = title;
  el("play-text").textContent = text;
}

function showProgress() {
  const total = choice("play-minutes"), done = Math.min(minutes, total);
  const seconds = Math.floor(done * 60);
  el("play-clock").textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  el("play-progress").value = state === "idle" ? 0 : done / total;
  el("play-pets").textContent = pets;
  const count = state === "idle" ? 0 : earned();
  el("play-hearts").textContent = "♥".repeat(count) + "♡".repeat(3 - count);
  el("play-hearts").setAttribute("aria-label", `3 kalpten ${count}`);
}

function setState(next) {
  state = next;
  stage.dataset.state = next;
  el("play-start").textContent = { idle: "Seansı başlat", running: "Durdur", done: "Tekrar oyna" }[next];
  el("play-options").disabled = next === "running";
  if (next === "idle") say("Hazır mısın?", "Seansı başlat, sonra kediyi okşayarak kalpleri topla.");
  if (next === "running") say(`${catName()} yerini aldı`, "Şimdi okşa! Fareyle veya parmağınla sırtını sev.");
  if (next === "done") {
    say(`${catName()} çok mutlu! Mırrr…`, `${choice("play-hz")} Hz, ${choice("play-minutes")} dakikalık oyun seansı bitti. ${pets
      ? `${pets} kez sevildi ve ${earned()} kalp topladı.` : "Hiç sevilmedi; bir dahaki sefere biraz okşa!"}`);
    for (let i = 0; i < 14; i++) addHeart(300 + 620 * Math.random(), 330 + 160 * Math.random());
  }
  showProgress();
}

function start() {
  if (state === "running") return setState("idle");
  minutes = pets = stroke = 0;
  setState("running");
}

function addHeart(x, y) {
  if (hearts.length < 60) hearts.push({ x, y, age: 0, drift: Math.random() * 60 - 30, size: 20 + 18 * Math.random(), mark: Math.random() < 0.16 ? "🐾" : "♥" });
}

function pet(x = 480 + 200 * Math.random(), y = 360) {
  petted = clock;
  addHeart(x, y - 25);
  if (state === "running") {
    pets++;
    showProgress();
  }
}

// Stage position of a pointer, and whether it is over the cat (body, head or forelegs).
function locate(event) {
  const box = stage.getBoundingClientRect();
  const x = (event.clientX - box.left) * STAGE.width / box.width, y = (event.clientY - box.top) * STAGE.height / box.height;
  const within = (cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - STAGE.catTop - cy) / ry) ** 2 < 1;
  return { x, y, over: within(390, 450, 370, 195) || within(870, 200, 145, 170) || within(800, 480, 290, 170) };
}

// Low-pass noise pulsed about 25 times a second sounds close enough to purring.
function startSound() {
  const context = new AudioContext(), buffer = context.createBuffer(1, 2 * context.sampleRate, context.sampleRate);
  const samples = buffer.getChannelData(0);
  let value = 0;
  for (let i = 0; i < samples.length; i++) {
    value += 0.06 * (Math.random() * 2 - 1 - value);
    samples[i] = value * (0.25 + Math.max(0, Math.sin(2 * Math.PI * 25 * i / context.sampleRate)) ** 2) * 3;
  }
  const source = context.createBufferSource(), filter = context.createBiquadFilter(), volume = context.createGain();
  Object.assign(source, { buffer, loop: true });
  filter.frequency.value = 320;
  volume.gain.value = 0;
  source.connect(filter).connect(volume).connect(context.destination);
  source.start();
  return { context, volume };
}

function purr(amount) {
  if (!sound) return;
  const breath = 0.7 + 0.3 * Math.sin(clock * 2.1);
  sound.volume.gain.setTargetAtTime(el("play-sound").getAttribute("aria-pressed") === "true" ? 0.5 * amount * breath : 0, sound.context.currentTime, 0.15);
}

function layer(canvas) {
  const context = canvas.getContext("2d");
  context.setTransform(canvas.width / STAGE.width, 0, 0, canvas.height / STAGE.height, 0, 0);
  context.clearRect(0, 0, STAGE.width, STAGE.height);
  return context;
}

const COIL = { x: 560, y: STAGE.catTop + 582 };

// The cat lies on the coil, so the whole ring is drawn behind it.
function drawCoil(context) {
  const { x, y } = COIL;
  const ring = (rx, ry) => {
    context.beginPath();
    context.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
  };
  context.fillStyle = "#0b1218";
  context.globalAlpha = 0.45;
  ring(536, 92);
  context.fill();
  context.globalAlpha = 1;
  for (const [width, color] of [[19, "#8a5632"], [12, state === "running" ? "#f3ab6c" : "#c98a58"], [3, "#ffd9ae"]]) {
    context.strokeStyle = color;
    context.lineWidth = width;
    ring(536, 92);
    context.stroke();
  }
  // Soft contact shadow under the body and paws.
  context.save();
  context.translate(x, STAGE.catTop + 628);
  context.scale(1, 0.075);
  const shadow = context.createRadialGradient(0, 0, 120, 0, 0, 530);
  shadow.addColorStop(0, "#000c");
  shadow.addColorStop(1, "#0000");
  context.fillStyle = shadow;
  context.fillRect(-540, -540, 1080, 1080);
  context.restore();
}

// Far or near half of the waves that rise from the coil while the session runs. Their speed is only illustrative.
function drawWaves(context, near) {
  if (state !== "running") return;
  const beat = calm.matches ? 0.5 : (clock * (0.45 + choice("play-hz") / 160)) % 1;
  context.strokeStyle = "#79ded0";
  context.lineWidth = 4;
  for (let i = 0; i < 4; i++) {
    const wave = (i + beat) / 4;
    context.globalAlpha = 0.55 * (1 - wave) * Math.min(1, wave * 6);
    context.beginPath();
    context.ellipse(COIL.x, COIL.y - 330 * wave, 536 - 130 * wave, 92 - 20 * wave, 0, near ? 0 : Math.PI, near ? Math.PI : 2 * Math.PI);
    context.stroke();
  }
  context.globalAlpha = 1;
}

function drawHearts(context, step) {
  context.textAlign = "center";
  hearts = hearts.filter(heart => (heart.age += step) < 2.4);
  for (const heart of hearts) {
    const t = heart.age / 2.4;
    context.globalAlpha = Math.min(1, 5 * t, 2.5 * (1 - t));
    context.font = `${heart.size}px "Segoe UI Emoji", "Segoe UI Symbol", sans-serif`;
    context.fillStyle = "#ff8fab";
    context.fillText(heart.mark, heart.x + heart.drift * Math.sin(3 * t), heart.y - (calm.matches ? 30 : 190) * t);
  }
  context.globalAlpha = 1;
}

function tick(now) {
  frame = requestAnimationFrame(tick);
  const step = Math.min(0.1, (now - last) / 1000);
  last = now;
  clock += step;
  if (state === "running") {
    minutes += step;
    showProgress();
    if (minutes >= choice("play-minutes")) setState("done");
  }
  const loved = clock - petted < 1.3, happy = state === "done", move = calm.matches ? 0 : 1;
  const blink = Math.max(0, 1 - Math.abs((clock % 5.2) - 0.18) / 0.18);
  const ease = (name, target, speed) => { pose[name] += (target - pose[name]) * Math.min(1, step * speed); };
  // Slow blinks: a happy cat keeps its eyes closed and opens them a little from time to time.
  const drowsy = state === "running" ? 0.35 * minutes / choice("play-minutes") : 0;
  if (happy) ease("lids", clock % 9 > 7.6 ? 0.55 : 1, 2.5);
  else if (loved) ease("lids", 0.9, 6);
  else if (blink > 0) pose.lids = Math.max(pose.lids, blink);
  else ease("lids", drowsy, 9);
  ease("smile", happy || loved ? 1 : 0, 4);
  ease("tilt", move * (happy ? 0.05 + 0.02 * Math.sin(clock * 1.1) : loved ? 0.06 : 0.018 * Math.sin(clock * 0.7)), 3);
  pose.breath = move * Math.sin(clock * (happy ? 1.5 : 2));
  pose.tail = move * Math.sin(clock * (happy ? 1.6 : 2.6));
  if (happy && (sparkle += step) > 0.55) {
    sparkle = 0;
    addHeart(280 + 640 * Math.random(), 380 + 80 * Math.random());
  }
  purr(happy ? 1 : loved ? 0.8 : 0);
  const behind = layer(back);
  drawCoil(behind);
  drawWaves(behind, false);
  figure?.(pose);
  const context = layer(front);
  drawWaves(context, true);
  drawHearts(context, step);
}

function resize() {
  const { width, height } = stage.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
  if (!width) return;
  for (const canvas of [front, back]) Object.assign(canvas, { width: Math.round(width * dpr), height: Math.round(height * dpr) });
  Object.assign(cat, { width: Math.round(width * dpr), height: Math.round(width * dpr * PICTURE.height / PICTURE.width) });
}

function show(visible) {
  cancelAnimationFrame(frame);
  if (!visible) {
    sound?.context.suspend();
    return;
  }
  if (!picture.src) {
    picture.onload = () => {
      figure = catFigure(cat, picture);
      el("play-still").hidden = Boolean(figure);
      cat.hidden = !figure;
    };
    picture.src = "cat-hero.webp";
  }
  sound?.context.resume();
  resize();
  last = performance.now();
  frame = requestAnimationFrame(tick);
}

stage.addEventListener("pointerdown", event => {
  const { x, y, over } = locate(event);
  if (over) pet(x, y);
});
stage.addEventListener("pointermove", event => {
  const { x, y, over } = locate(event);
  stage.classList.toggle("over", over);
  if (!over) return;
  stroke += Math.hypot(event.movementX, event.movementY);
  if (stroke > 170) {
    stroke = 0;
    pet(x, y);
  }
});
el("play-pet").addEventListener("click", () => pet());
el("play-start").addEventListener("click", start);
el("play-sound").addEventListener("click", ({ currentTarget }) => {
  sound ??= startSound();
  const on = currentTarget.getAttribute("aria-pressed") !== "true";
  currentTarget.setAttribute("aria-pressed", String(on));
  currentTarget.textContent = on ? "Mırıltı sesi açık" : "Mırıltı sesi kapalı";
});
el("play-form").addEventListener("submit", event => event.preventDefault());
el("play-options").addEventListener("change", () => { if (state === "done") setState("idle"); else showProgress(); });
new ResizeObserver(resize).observe(stage);
setState("idle");
window.catPlay = { show };
if (currentPage === "play") show(true);
