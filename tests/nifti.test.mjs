import assert from "node:assert/strict";
import { test } from "node:test";
import { readNiftiLabels, voxelSlice } from "../web/nifti.mjs";

function fixture({ little = true, qform = true } = {}) {
  const blob = new Uint8Array(352 + 12 * 4);
  const header = new DataView(blob.buffer);
  header.setInt32(0, 348, little);
  [3, 2, 3, 2].forEach((value, i) => header.setInt16(40 + i * 2, value, little));
  header.setInt16(70, 16, little);
  header.setInt16(72, 32, little);
  [-1, 0.5, 1, 2].forEach((value, i) => header.setFloat32(76 + i * 4, value, little));
  header.setFloat32(108, 352, little);
  blob[123] = 2;
  if (qform) {
    header.setInt16(252, 1, little);
    [-0.5, 0.5, -0.5, 10, 20, 30].forEach((value, i) => header.setFloat32(256 + i * 4, value, little));
  }
  blob.set([110, 43, 49, 0], 344);
  for (let i = 0; i < 12; i++) header.setFloat32(352 + i * 4, i + 1, little);
  return blob;
}

function stream(bytes) {
  const block = 17;
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) controller.close();
      else {
        controller.enqueue(bytes.subarray(offset, offset + block));
        offset += block;
      }
    },
  });
}

test("reads label IDs and preserves SPARC axis permutation, flips, and millimetre scale", async () => {
  const study = await readNiftiLabels(stream(fixture()));
  assert.deepEqual(study.shape, [2, 3, 2]);
  assert.deepEqual(study.spacing, [0.5, 1, 2]);
  assert.deepEqual(study.axes.map(({ index, sign, origin }) => [index, sign, origin]), [[2, -1, 8], [0, -1, 19.5], [1, -1, 28]]);
  assert.deepEqual(study.labels.map(({ id }) => id), Array.from({ length: 12 }, (_, i) => i + 1));
  const slice = voxelSlice(study, 0, 1);
  assert.deepEqual([...slice.pixels], [9, 3, 10, 4]);
  assert.deepEqual(slice.spacing, [2, 0.5]);
  assert.equal(slice.mm, 29);
});

test("uses voxel planes when anatomy orientation is unspecified and reads big-endian labels", async () => {
  const study = await readNiftiLabels(stream(fixture({ little: false, qform: false })));
  assert.equal(study.anatomical, false);
  assert.deepEqual([...voxelSlice(study, 0, 0).pixels], [5, 6, 3, 4, 1, 2]);
});

test("rejects truncated volumes and non-integer label values", async () => {
  const bytes = fixture();
  await assert.rejects(readNiftiLabels(stream(bytes.subarray(0, bytes.length - 2))), /kesilmiş/);
  new DataView(bytes.buffer).setFloat32(352, 1.5, true);
  await assert.rejects(readNiftiLabels(stream(bytes)), /tam sayı/);
});
