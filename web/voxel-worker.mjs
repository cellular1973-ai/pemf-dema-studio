import { readNiftiLabels, voxelSlice } from "./nifti.mjs";

let study;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      const { file } = data;
      const response = file ? null : await fetch("/model/CatSpine3_predicted.nii.gz");
      if (response && !response.ok) throw Error("SPARC örneği yüklenemedi.");
      const stream = file && !file.name.toLowerCase().endsWith(".gz") ? file.stream() :
        (file ? file.stream() : response.body).pipeThrough(new DecompressionStream("gzip"));
      study = await readNiftiLabels(stream);
      const { shape, spacing, axes, anatomical, labels } = study;
      self.postMessage({ type: "loaded", shape, spacing, axes, anatomical, labels });
    } else if (data.type === "slice" && study) {
      const slice = voxelSlice(study, data.plane, data.position);
      self.postMessage({ type: "slice", request: data.request, ...slice }, [slice.pixels.buffer]);
    }
  } catch (error) {
    self.postMessage({ type: "error", message: error.message });
  }
};
