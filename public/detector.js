window.VisionDetector = (() => {
  const sessions = {};
  let modelRegistry = [];
  let lastRunState = null; // Stores raw boxes (>= 0.05) so slider updates instantaneously
  let cameraStream = null;
  let cameraTimer = null;

  const COLORS = { lighter: "#eab308", yoshi: "#16a34a", monitor: "#2563eb" };

  async function loadModels() {
    try {
      const res = await fetch("/api/models");
      modelRegistry = res.ok ? await res.json() : await (await fetch("/models.json")).json();
    } catch {
      const res = await fetch("/models.json");
      modelRegistry = await res.json();
    }
    return modelRegistry;
  }

  async function getSession(model) {
    if (!sessions[model.id]) {
      sessions[model.id] = await ort.InferenceSession.create(model.file, {
        executionProviders: ["wasm"]
      });
    }
    return sessions[model.id];
  }

  // Resize & center-pad image into [1, 3, size, size] float32 RGB tensor
  function preprocess(sourceEl, size = 320) {
    const srcW = sourceEl.videoWidth || sourceEl.naturalWidth || sourceEl.width;
    const srcH = sourceEl.videoHeight || sourceEl.naturalHeight || sourceEl.height;
    const scale = Math.min(size / srcW, size / srcH);
    const newW = Math.round(srcW * scale);
    const newH = Math.round(srcH * scale);
    const padX = Math.floor((size - newW) / 2);
    const padY = Math.floor((size - newH) / 2);

    const off = document.createElement("canvas");
    off.width = size;
    off.height = size;
    const ctx = off.getContext("2d");
    ctx.fillStyle = "#727272";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(sourceEl, padX, padY, newW, newH);

    const imgData = ctx.getImageData(0, 0, size, size).data;
    const floatData = new Float32Array(3 * size * size);
    const plane = size * size;
    for (let i = 0; i < plane; i++) {
      floatData[i] = imgData[i * 4] / 255.0;
      floatData[plane + i] = imgData[i * 4 + 1] / 255.0;
      floatData[2 * plane + i] = imgData[i * 4 + 2] / 255.0;
    }

    return {
      tensor: new ort.Tensor("float32", floatData, [1, 3, size, size]),
      scale, padX, padY, srcW, srcH, size
    };
  }

  function iou(a, b) {
    const x1 = Math.max(a.x1, b.x1), y1 = Math.max(a.y1, b.y1);
    const x2 = Math.min(a.x2, b.x2), y2 = Math.min(a.y2, b.y2);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    const areaA = (a.x2 - a.x1) * (a.y2 - a.y1);
    const areaB = (b.x2 - b.x1) * (b.y2 - b.y1);
    return inter / (areaA + areaB - inter + 1e-6);
  }

  function nms(boxes, iouThresh = 0.45) {
    boxes.sort((a, b) => b.score - a.score);
    const kept = [];
    for (const box of boxes) {
      if (!kept.some(k => k.label === box.label && iou(k, box) > iouThresh)) {
        kept.push(box);
      }
    }
    return kept;
  }

  // Decode YOLO11 [1, 4 + numClasses, 2100] output tensor
  function decodeOutput(outputTensor, prep, model, floorScore = 0.05) {
    const [, channels, numBoxes] = outputTensor.dims;
    const data = outputTensor.data;
    const numClasses = channels - 4;
    const rawBoxes = [];

    for (let i = 0; i < numBoxes; i++) {
      let bestClass = 0;
      let bestScore = -1;
      for (let c = 0; c < numClasses; c++) {
        const s = data[(4 + c) * numBoxes + i];
        if (s > bestScore) { bestScore = s; bestClass = c; }
      }
      if (bestScore < floorScore) continue;

      let cx = data[0 * numBoxes + i];
      let cy = data[1 * numBoxes + i];
      let w = data[2 * numBoxes + i];
      let h = data[3 * numBoxes + i];
      if (cx <= 1.5 && w <= 1.5) { cx *= prep.size; cy *= prep.size; w *= prep.size; h *= prep.size; }

      const x1 = Math.max(0, (cx - w / 2 - prep.padX) / prep.scale);
      const y1 = Math.max(0, (cy - h / 2 - prep.padY) / prep.scale);
      const x2 = Math.min(prep.srcW, (cx + w / 2 - prep.padX) / prep.scale);
      const y2 = Math.min(prep.srcH, (cy + h / 2 - prep.padY) / prep.scale);

      rawBoxes.push({
        label: model.labels[bestClass] || model.id,
        score: bestScore,
        modelId: model.id,
        x1, y1, x2, y2
      });
    }
    return nms(rawBoxes, 0.45);
  }

  async function runInferenceOnElement(sourceEl, selectedModelId) {
    const targets = selectedModelId === "all"
      ? modelRegistry
      : modelRegistry.filter(m => m.id === selectedModelId);

    const prep = preprocess(sourceEl, targets[0]?.size || 320);
    let allCandidates = [];
    let totalInferenceMs = 0;

    for (const model of targets) {
      const session = await getSession(model);
      const t0 = performance.now();
      const outMap = await session.run({ [session.inputNames[0]]: prep.tensor });
      totalInferenceMs += performance.now() - t0;

      const outTensor = outMap[session.outputNames[0]];
      allCandidates = allCandidates.concat(decodeOutput(outTensor, prep, model, 0.05));
    }

    return {
      candidates: allCandidates,
      inferenceMs: +totalInferenceMs.toFixed(2),
      srcW: prep.srcW,
      srcH: prep.srcH
    };
  }

  function renderDetections(canvas, sourceEl, candidates, threshold, drawBackground = true) {
    const srcW = sourceEl.videoWidth || sourceEl.naturalWidth || sourceEl.width;
    const srcH = sourceEl.videoHeight || sourceEl.naturalHeight || sourceEl.height;
    canvas.width = srcW;
    canvas.height = srcH;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, srcW, srcH);
    if (drawBackground) ctx.drawImage(sourceEl, 0, 0, srcW, srcH);

    const visible = candidates.filter(b => b.score >= threshold);
    const lineWidth = Math.max(2, Math.round(srcW / 240));
    const fontSize = Math.max(14, Math.round(srcW / 38));
    ctx.font = `bold ${fontSize}px sans-serif`;

    for (const box of visible) {
      const color = COLORS[box.label] || "#16a34a";
      const text = `${box.label} ${Math.round(box.score * 100)}%`;
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.strokeRect(box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1);

      const textW = ctx.measureText(text).width + 10;
      const textH = fontSize + 8;
      const labelY = Math.max(0, box.y1 - textH);
      ctx.fillStyle = color;
      ctx.fillRect(box.x1, labelY, textW, textH);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(text, box.x1 + 5, labelY + fontSize);
    }

    const counts = { lighter: 0, yoshi: 0, monitor: 0 };
    for (const b of visible) counts[b.label] = (counts[b.label] || 0) + 1;
    return { visible, counts };
  }

  async function detectSingleImage(imgEl, imageName, selectedModelId, threshold) {
    const res = await runInferenceOnElement(imgEl, selectedModelId);
    lastRunState = { imgEl, imageName, selectedModelId, ...res };
    const canvas = document.getElementById("output-canvas");
    const rendered = renderDetections(canvas, imgEl, res.candidates, threshold, true);
    return { ...res, ...rendered, imageName, selectedModelId };
  }

  function reapplyThreshold(threshold) {
    if (!lastRunState) return null;
    const canvas = document.getElementById("output-canvas");
    const rendered = renderDetections(canvas, lastRunState.imgEl, lastRunState.candidates, threshold, true);
    return { ...lastRunState, ...rendered };
  }

  async function startCamera(videoEl, canvasEl, getModelId, getThreshold, onFrameMetrics) {
    stopCamera();
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false
    });
    videoEl.srcObject = cameraStream;
    await videoEl.play();

    let busy = false;
    cameraTimer = setInterval(async () => {
      if (busy || videoEl.readyState < 2) return;
      busy = true;
      try {
        const res = await runInferenceOnElement(videoEl, getModelId());
        const rendered = renderDetections(canvasEl, videoEl, res.candidates, getThreshold(), false);
        lastRunState = { imgEl: videoEl, imageName: `camera_${Date.now()}.png`, selectedModelId: getModelId(), ...res };
        onFrameMetrics({ ...res, ...rendered });
      } finally {
        busy = false;
      }
    }, 180);
  }

  function stopCamera() {
    if (cameraTimer) { clearInterval(cameraTimer); cameraTimer = null; }
    if (cameraStream) { cameraStream.getTracks().forEach(t => t.stop()); cameraStream = null; }
  }

  return {
    loadModels,
    runInferenceOnElement,
    renderDetections,
    detectSingleImage,
    reapplyThreshold,
    startCamera,
    stopCamera,
    getLastState: () => lastRunState
  };
})();