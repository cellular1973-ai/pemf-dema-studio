// Seven circular coils in air: thin current loops, exact elliptic-integral field, phasor superposition.
// Cat coordinates: x forward, y up, z lateral (mm). Cabinet coordinates follow the CST model.

export const REGIONS = ["ear", "head", "neck", "foreleg", "tail", "hindleg", "torso"];

export function catToCabinet(placement, [x, y, z]) {
  return placement === "coils" ? [y + 115, -x, z] : [x - 30, y, z];
}

export function cabinetToCat(placement, [x, y, z]) {
  return placement === "coils" ? [-y, x - 115, z] : [x + 30, y, z];
}

// Axial and radial flux density (mT) of one ampere in `turns` turns. Lengths in mm.
export function loopField(radius, turns, rho, z, halfHeight = 0) {
  const distance = Math.hypot(rho - radius, z);
  if (distance < halfHeight) {
    // Inside the winding the ideal wire diverges; scale the field at its edge down to zero at the centre.
    if (distance < 1e-9) return [0, 0];
    const grow = halfHeight / distance;
    const edge = loopField(radius, turns, radius + (rho - radius) * grow, z * grow);
    return edge.map(value => value / grow);
  }
  const outer = (radius + rho) ** 2 + z * z;
  const inner = (radius - rho) ** 2 + z * z;
  let a = 1, b = Math.sqrt(inner / outer), power = 1;
  let sum = (1 - inner / outer) / 2;
  for (let i = 0; i < 12 && Math.abs(a - b) > 1e-14; i++) {
    const c = (a - b) / 2;
    [a, b] = [(a + b) / 2, Math.sqrt(a * b)];
    sum += power * c * c;
    power *= 2;
  }
  const K = Math.PI / (2 * a);
  const E = K * (1 - sum);
  const scale = 0.2 * turns / Math.sqrt(outer);
  const axial = scale * (K + (radius * radius - rho * rho - z * z) / inner * E);
  const radial = rho < 1e-6 ? 0 : scale * z / rho * (-K + (radius * radius + rho * rho + z * z) / inner * E);
  return [axial, radial];
}

// Unit fields (mT per ampere) of every coil at cat points: Float32Array [coil][3 * point].
export function unitFields(cabinet, placement, points) {
  const positions = points.map(point => catToCabinet(placement, point));
  return cabinet.coils.map(({ center, axis, sign }) => {
    const n = "xyz".indexOf(axis), u = (n + 1) % 3, w = (n + 2) % 3;
    const field = new Float32Array(3 * points.length);
    positions.forEach((position, i) => {
      const du = position[u] - center[u], dw = position[w] - center[w];
      const rho = Math.hypot(du, dw);
      const [axial, radial] = loopField(cabinet.radius, cabinet.turns, rho, position[n] - center[n], cabinet.halfHeight);
      field[3 * i + n] = sign * axial;
      if (rho) {
        field[3 * i + u] = sign * radial * du / rho;
        field[3 * i + w] = sign * radial * dw / rho;
      }
    });
    return field;
  });
}

// Amplitude norm sqrt(|Bx|^2 + |By|^2 + |Bz|^2) in mT for sinusoidal peak currents and phases.
export function combine(fields, coils) {
  const count = fields[0].length / 3;
  const real = new Float64Array(3 * count), imaginary = new Float64Array(3 * count);
  coils.forEach(({ on, current, phase }, k) => {
    if (!on || !current) return;
    const re = current * Math.cos(phase * Math.PI / 180), im = current * Math.sin(phase * Math.PI / 180);
    fields[k].forEach((value, i) => {
      real[i] += re * value;
      imaginary[i] += im * value;
    });
  });
  return Float64Array.from({ length: count }, (_, i) =>
    Math.hypot(real[3 * i], real[3 * i + 1], real[3 * i + 2], imaginary[3 * i], imaginary[3 * i + 1], imaginary[3 * i + 2]));
}

function inside(kind, parameters, point) {
  if (kind === "sphere") return Math.hypot(...point.map((v, i) => v - parameters[0][i])) <= parameters[1];
  const [axis, center, span, lower, upper] = kind === "cone" ? ["y", ...parameters] : parameters;
  const n = "xyz".indexOf(axis);
  const across = point.filter((_, i) => i !== n);
  if (kind === "spheroid") {
    const middle = center.filter((_, i) => i !== n);
    return ((point[n] - center[n]) / lower) ** 2 +
      ((across[0] - middle[0]) ** 2 + (across[1] - middle[1]) ** 2) / span ** 2 <= 1;
  }
  const t = (point[n] - span[0]) / (span[1] - span[0]);
  return t >= 0 && t <= 1 && Math.hypot(across[0] - center[0], across[1] - center[1]) <= lower + ((upper ?? lower) - lower) * t;
}

// Regular grid inside the parametric cat, each point assigned to a single body region.
export function bodyGrid(model, step = 6) {
  const points = [], regions = [];
  for (let x = -157; x <= 235; x += step) for (let y = -267; y <= -48; y += step) for (let z = -117; z <= 117; z += step) {
    const hits = new Set(model.parts.filter(([, kind, parameters]) => inside(kind, parameters, [x, y, z])).map(part => part[3]));
    const region = REGIONS.find(name => hits.has(name));
    if (region) {
      points.push([x, y, z]);
      regions.push(region);
    }
  }
  return { points, regions };
}

export function statistics(values, regions, region = "") {
  let sum = 0, max = 0, count = 0;
  values.forEach((value, i) => {
    if (region && regions[i] !== region) return;
    sum += value;
    max = Math.max(max, value);
    count++;
  });
  return { mean: count ? sum / count : 0, max, count };
}
