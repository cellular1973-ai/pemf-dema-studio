const scalarTypes = new Map([
  [2, [1, "getUint8"]], [4, [2, "getInt16"]], [8, [4, "getInt32"]],
  [16, [4, "getFloat32"]], [256, [1, "getInt8"]], [512, [2, "getUint16"]], [768, [4, "getUint32"]],
]);
const maxVoxels = 160_000_000;

function orientedAxes(header, little, shape, spacing, factor) {
  const fallback = () => ({ anatomical: false, axes: spacing.map((size, index) => ({ index, sign: 1, size, origin: 0 })) });
  const float = offset => header.getFloat32(offset, little);
  let matrix;
  let origin;
  if (header.getInt16(254, little) > 0) {
    matrix = Array.from({ length: 3 }, (_, row) => Array.from({ length: 3 }, (_, col) => factor * float(280 + row * 16 + col * 4)));
    origin = [292, 308, 324].map(offset => factor * float(offset));
  } else if (header.getInt16(252, little) > 0) {
    let [b, c, d] = [256, 260, 264].map(float);
    const magnitude = Math.hypot(b, c, d);
    if (!Number.isFinite(magnitude)) return fallback();
    const a = Math.sqrt(Math.max(0, 1 - magnitude * magnitude));
    if (magnitude > 1) [b, c, d] = [b / magnitude, c / magnitude, d / magnitude];
    const widths = [spacing[0], spacing[1], spacing[2] * (float(76) < 0 ? -1 : 1)];
    matrix = [
      [a*a + b*b - c*c - d*d, 2*(b*c - a*d), 2*(b*d + a*c)],
      [2*(b*c + a*d), a*a + c*c - b*b - d*d, 2*(c*d - a*b)],
      [2*(b*d - a*c), 2*(c*d + a*b), a*a + d*d - b*b - c*c],
    ].map(row => row.map((value, index) => value * widths[index]));
    origin = [268, 272, 276].map(offset => factor * float(offset));
  } else {
    return fallback();
  }
  const axes = [];
  for (const [rowIndex, row] of matrix.entries()) {
    const index = row.reduce((largest, value, position) => Math.abs(value) > Math.abs(row[largest]) ? position : largest, 0);
    const step = row[index];
    const size = Math.abs(step);
    if (!Number.isFinite(size) || size < 1e-8 || !Number.isFinite(origin[rowIndex]) ||
        row.some((value, position) => position !== index && !(Math.abs(value) <= 1e-4 * size)) ||
        axes.some(axis => axis.index === index)) return fallback();
    axes.push({ index, size, sign: Math.sign(step), origin: origin[rowIndex] + (step < 0 ? step * (shape[index] - 1) : 0) });
  }
  return { anatomical: true, axes };
}

export async function readNiftiLabels(stream) {
  const reader = stream.getReader();
  let chunk = new Uint8Array();
  let start = 0;
  async function read(target) {
    let filled = 0;
    while (filled < target.length) {
      if (start === chunk.length) {
        const next = await reader.read();
        if (next.done) throw Error("NIfTI dosyası eksik veya kesilmiş.");
        chunk = next.value;
        start = 0;
      }
      const length = Math.min(chunk.length - start, target.length - filled);
      target.set(chunk.subarray(start, start + length), filled);
      start += length;
      filled += length;
    }
  }
  try {
    const bytes = new Uint8Array(352);
    await read(bytes);
    const header = new DataView(bytes.buffer);
    const little = header.getInt32(0, true) === 348;
    if (header.getInt32(0, little) !== 348 || bytes[344] !== 110 || bytes[345] !== 43 || bytes[346] !== 49) {
      throw Error("Tek dosyalı NIfTI-1 biçiminde bir .nii veya .nii.gz seçin.");
    }
    const shape = [42, 44, 46].map(offset => header.getInt16(offset, little));
    const count = shape.reduce((product, size) => product * size, 1);
    if (header.getInt16(40, little) !== 3 || shape.some(size => size < 1 || size > 2048) || count > maxVoxels) {
      throw Error("Bir 3B etiket hacmi seçin. En fazla 160 milyon voksel desteklenir.");
    }
    const units = bytes[123] & 7;
    const factor = [undefined, 1000, 1, 0.001][units];
    const spacing = [80, 84, 88].map(offset => factor * Math.abs(header.getFloat32(offset, little)));
    if (spacing.some(size => !Number.isFinite(size) || size <= 0)) throw Error("Fiziksel voksel aralığı dosyada bulunamadı.");
    const offset = header.getFloat32(108, little);
    const type = scalarTypes.get(header.getInt16(70, little));
    if (!type || header.getInt16(72, little) !== 8 * type[0]) throw Error("NIfTI veri türü desteklenmiyor.");
    const [width, getter] = type;
    const slope = header.getFloat32(112, little);
    if (slope !== 0 && (slope !== 1 || header.getFloat32(116, little) !== 0)) throw Error("Ölçeklenmemiş bir doku etiket haritası seçin.");
    if (!Number.isInteger(offset) || offset < bytes.length || offset > 16 * 1024 * 1024) throw Error("NIfTI veri konumu geçersiz.");

    const block = new Uint8Array(65536 * width);
    for (let remaining = offset - bytes.length; remaining > 0;) {
      const skip = Math.min(remaining, block.length);
      await read(block.subarray(0, skip));
      remaining -= skip;
    }
    const view = new DataView(block.buffer);
    const volume = new Uint8Array(count);
    const counts = new Uint32Array(256);
    const lower = shape.slice();
    const upper = [-1, -1, -1];
    const row = shape[0];
    const plane = row * shape[1];
    for (let begin = 0; begin < count; begin += 65536) {
      const length = Math.min(count - begin, 65536);
      await read(block.subarray(0, length * width));
      for (let i = 0; i < length; i++) {
        const value = view[getter](i * width, little);
        if (value === 0) continue;
        if (!Number.isInteger(value) || value < 0 || value > 255) throw Error("Doku etiketleri 0–255 arasında tam sayı olmalıdır.");
        const index = begin + i;
        volume[index] = value;
        counts[value]++;
        const x = index % row;
        const y = Math.floor(index / row) % shape[1];
        const z = Math.floor(index / plane);
        if (x < lower[0]) lower[0] = x;
        if (y < lower[1]) lower[1] = y;
        if (z < lower[2]) lower[2] = z;
        if (x > upper[0]) upper[0] = x;
        if (y > upper[1]) upper[1] = y;
        if (z > upper[2]) upper[2] = z;
      }
    }
    // The gzip stream reaches EOF only after its checksum has been checked.
    if (start !== chunk.length || !(await reader.read()).done) throw Error("NIfTI boyutları dosya içeriğiyle uyuşmuyor.");
    const labels = Array.from(counts.keys()).filter(id => counts[id] > 0).map(id => ({ id, count: counts[id] }));
    if (!labels.length) throw Error("Hacimde arka plan dışında doku etiketi bulunamadı.");
    const { axes, anatomical } = orientedAxes(header, little, shape, spacing, factor);
    for (const axis of axes) {
      const max = shape[axis.index] - 1;
      const minLabel = axis.sign > 0 ? lower[axis.index] : max - upper[axis.index];
      const maxLabel = axis.sign > 0 ? upper[axis.index] : max - lower[axis.index];
      const padding = Math.max(1, Math.ceil(0.5 / axis.size));
      axis.low = Math.max(0, minLabel - padding);
      axis.high = Math.min(max, maxLabel + padding);
    }
    return { volume, shape, spacing, axes, anatomical, labels };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export const slicePlanes = [[0, 1, 2], [0, 2, 1], [1, 2, 0]];

export function voxelSlice(study, plane, position) {
  const { volume, shape, axes } = study;
  const [horizontal, vertical, depth] = slicePlanes[plane].map(axis => axes[axis]);
  if (!Number.isInteger(position) || position < depth.low || position > depth.high) throw Error("Kesit konumu geçersiz.");
  const strides = [1, shape[0], shape[0] * shape[1]];
  function offset(axis, index) {
    const voxel = axis.sign > 0 ? index : shape[axis.index] - 1 - index;
    return voxel * strides[axis.index];
  }
  const width = horizontal.high - horizontal.low + 1;
  const height = vertical.high - vertical.low + 1;
  const pixels = new Uint8Array(width * height);
  const depthOffset = offset(depth, position);
  const firstColumn = offset(horizontal, horizontal.low);
  const increment = strides[horizontal.index] * horizontal.sign;
  for (let y = 0; y < height; y++) {
    let index = depthOffset + offset(vertical, vertical.high - y) + firstColumn;
    for (let x = 0; x < width; x++, index += increment) pixels[y * width + x] = volume[index];
  }
  return { pixels, width, height, spacing: [horizontal.size, vertical.size], mm: depth.origin + position * depth.size };
}
