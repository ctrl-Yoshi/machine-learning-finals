window.APP_CONFIG = {
  SUPABASE_URL: "https://icvckyydzllihcisceug.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_Et6mac3gvDzhPpe9pRfnMw_5L56YoyR",

  // Verified Midterm Item 18 test-set evaluation metrics & Item 5/6 metadata
  MODEL_SPECS: [
    {
      code: "M1",
      id: "lighter",
      name: "Lighter Detector (YOLO11s)",
      classId: 0,
      className: "lighter",
      architecture: "YOLO11s (100 layers, 9.41M params, 320x320 ONNX FP32)",
      dataset: "Roboflow Universe + Self-Captured Test Split (381 train / 100 val / 19 test; 430 boxes)",
      precision: 0.983,
      recall: 0.625,
      f1: 0.764,
      map50: 0.695,
      map50_95: 0.323,
      limitations: "Small cylindrical lighters at long camera distances or low contrast can be missed; rectangular edges may trigger false positives at thresholds below 25%."
    },
    {
      code: "M2",
      id: "yoshi",
      name: "Yoshi Detector (YOLO11s)",
      classId: 0,
      className: "yoshi",
      architecture: "YOLO11s (100 layers, 9.41M params, 320x320 ONNX FP32)",
      dataset: "Roboflow Universe + Self-Captured Test Split (381 train / 100 val / 19 test; 197 boxes)",
      precision: 0.995,
      recall: 1.000,
      f1: 0.997,
      map50: 0.995,
      map50_95: 0.751,
      limitations: "Trained primarily on green Yoshi plush figures; heavy occlusion or extreme dim lighting can reduce confidence."
    },
    {
      code: "M3",
      id: "monitor",
      name: "Monitor Detector (YOLO11s)",
      classId: 0,
      className: "monitor",
      architecture: "YOLO11s (100 layers, 9.41M params, 320x320 ONNX FP32)",
      dataset: "Roboflow Universe + Self-Captured Test Split (381 train / 100 val / 19 test; 343 boxes)",
      precision: 0.0435,
      recall: 0.143,
      f1: 0.067,
      map50: 0.0297,
      map50_95: 0.00297,
      limitations: "Sensitive to domain shift when monitors are powered off with dark screens against cluttered room backgrounds."
    }
  ]
};