(() => {
  const { SUPABASE_URL, SUPABASE_ANON_KEY, MODEL_SPECS } = window.APP_CONFIG;
  const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  let currentUser = null;
  let currentProfile = null;
  let modelsList = [];
  let cachedHistory = [];
  let lastSavedDetectionId = null;
  let classChart = null;
  let timelineChart = null;

  const $ = id => document.getElementById(id);

  // ---------- AUTHENTICATION & ROLE GUARD (#2, #3) ----------
  async function initAuth() {
    const { data: { session } } = await db.auth.getSession();
    await handleSession(session);
    db.auth.onAuthStateChange((_event, newSession) => handleSession(newSession));
  }

  async function handleSession(session) {
    if (!session) {
      currentUser = null;
      currentProfile = null;
      VisionDetector.stopCamera();
      $("auth-screen").classList.remove("hidden");
      $("app-shell").classList.add("hidden");
      return;
    }

    currentUser = session.user;
    const { data: profile } = await db.from("profiles").select("*").eq("id", currentUser.id).single();
    currentProfile = profile || { id: currentUser.id, email: currentUser.email, role: "user" };

    $("user-badge").textContent = `${currentProfile.email} (${currentProfile.role})`;
    document.querySelectorAll(".admin-only").forEach(el => {
      el.classList.toggle("hidden", currentProfile.role !== "admin");
    });

    $("auth-screen").classList.add("hidden");
    $("app-shell").classList.remove("hidden");
    await bootstrapApp();
  }

  $("tab-login").onclick = () => {
    $("tab-login").classList.add("active");
    $("tab-register").classList.remove("active");
    $("login-form").classList.remove("hidden");
    $("register-form").classList.add("hidden");
  };

  $("tab-register").onclick = () => {
    $("tab-register").classList.add("active");
    $("tab-login").classList.remove("active");
    $("register-form").classList.remove("hidden");
    $("login-form").classList.add("hidden");
  };

  $("login-form").onsubmit = async e => {
    e.preventDefault();
    $("auth-message").textContent = "Signing in...";
    const { error } = await db.auth.signInWithPassword({
      email: $("login-email").value.trim(),
      password: $("login-password").value
    });
    $("auth-message").textContent = error ? error.message : "";
  };

  $("register-form").onsubmit = async e => {
    e.preventDefault();
    $("auth-message").textContent = "Creating account...";
    const { error } = await db.auth.signUp({
      email: $("reg-email").value.trim(),
      password: $("reg-password").value,
      options: { data: { full_name: $("reg-name").value.trim() } }
    });
    $("auth-message").textContent = error
      ? error.message
      : "Account registered! If email confirmation is disabled in Supabase, you are signed in.";
  };

  $("logout-btn").onclick = () => db.auth.signOut();

  // ---------- NAVIGATION ----------
  document.querySelectorAll(".nav-btn").forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll(".nav-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.dataset.view;
      document.querySelectorAll(".view").forEach(v => v.classList.add("hidden"));
      $(`view-${target}`).classList.remove("hidden");
      if (target !== "detector") VisionDetector.stopCamera();
      if (target === "history") loadHistory();
      if (target === "analytics") renderAnalytics();
      if (target === "admin") loadAdminPanel();
    };
  });

  // ---------- BOOTSTRAP & STATIC MODEL PAGES (#1, #14, #23) ----------
  async function bootstrapApp() {
    if (!modelsList.length) {
      modelsList = await VisionDetector.loadModels();
      const sel = $("model-select");
      sel.innerHTML = modelsList.map(m => `<option value="${m.id}">${m.title} (${m.labels.join(", ")})</option>`).join("")
        + `<option value="all">All listed detectors (M1 + M2 + M3)</option>`;
    }

    $("dashboard-models").innerHTML = MODEL_SPECS.map(m => `
      <div class="card">
        <h4>${m.code}: ${m.name}</h4>
        <p class="muted small-text">${m.architecture}</p>
        <p><strong>Class:</strong> ${m.className} | <strong>mAP@0.50:</strong> ${m.map50}</p>
      </div>
    `).join("");

    $("performance-tbody").innerHTML = MODEL_SPECS.map(m => `
      <tr>
        <td><strong>${m.code}</strong> (${m.id})</td>
        <td>${m.className}</td>
        <td>${m.precision}</td>
        <td>${m.recall}</td>
        <td>${m.f1}</td>
        <td>${m.map50}</td>
        <td>${m.map50_95}</td>
      </tr>
    `).join("");

    $("model-info-cards").innerHTML = MODEL_SPECS.map(m => `
      <div class="card">
        <h3>${m.code} — ${m.name}</h3>
        <p><strong>Supported Class:</strong> <code>${m.className}</code> (ID 0)</p>
        <p><strong>Dataset:</strong> ${m.dataset}</p>
        <p><strong>Architecture:</strong> ${m.architecture}</p>
        <p><strong>Known Limitations:</strong> ${m.limitations}</p>
      </div>
    `).join("");

    await loadHistory();
  }

  // ---------- DETECTOR MODES & CONTROLS (#4–#10, #15, #16, #18, #19, #22) ----------
  function showDetectorError(msg) {
    const el = $("detector-error");
    el.textContent = msg;
    el.classList.toggle("hidden", !msg);
  }

  function validateImageFile(file) {
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!file) return "Please select an image file first.";
    if (!allowed.includes(file.type)) return `Unsupported file "${file.name}". Upload JPG, PNG, or WebP only.`;
    if (file.size > 15 * 1024 * 1024) return `File "${file.name}" exceeds 15 MB limit.`;
    return null;
  }

  document.querySelectorAll(".mode-btn").forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll(".mode-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      const mode = btn.dataset.mode;
      ["single", "batch", "camera"].forEach(m => {
        $(`mode-${m}`).classList.toggle("hidden", m !== mode);
        $(`${m}-output-area`).classList.toggle("hidden", m !== mode);
      });
      if (mode !== "camera") VisionDetector.stopCamera();
      showDetectorError("");
    };
  });

  function updateDetectionUI(result, threshold) {
    $("inference-time-text").textContent = `${result.inferenceMs} ms`;
    $("class-counts-box").innerHTML = Object.entries(result.counts)
      .map(([k, v]) => `<span class="count-pill">${k}: ${v}</span>`).join("");

    const banner = $("no-object-banner");
    if (result.visible.length === 0) {
      banner.textContent = `No objects detected above ${Math.round(threshold * 100)}% confidence threshold.`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }

    $("detection-list").innerHTML = result.visible.length
      ? result.visible.map(b => `<li><span><strong>${b.label}</strong> (${b.modelId})</span><span>${Math.round(b.score * 100)}%</span></li>`).join("")
      : `<li class="muted">0 objects displayed</li>`;
  }

  async function saveDetectionRecord({ modelId, mode, imageName, threshold, inferenceMs, visible, counts }) {
    const modelObj = modelsList.find(m => m.id === modelId);
    const payload = {
      user_id: currentUser.id,
      model_id: modelId,
      model_title: modelObj ? modelObj.title : "All Detectors",
      input_mode: mode,
      image_name: imageName,
      confidence_threshold: threshold,
      inference_ms: inferenceMs,
      total_objects: visible.length,
      class_counts: counts,
      boxes: visible.map(b => ({ label: b.label, score: +b.score.toFixed(3), modelId: b.modelId }))
    };
    const { data, error } = await db.from("detections").insert(payload).select().single();
    if (!error && data) {
      lastSavedDetectionId = data.id;
      $("open-feedback-btn").disabled = false;
      await loadHistory();
    }
  }

  // Single Image Detection (#5)
  $("run-single-btn").onclick = async () => {
    showDetectorError("");
    const file = $("single-file-input").files[0];
    const err = validateImageFile(file);
    if (err) return showDetectorError(err);

    const url = URL.createObjectURL(file);
    const img = $("original-preview");
    img.src = url;
    await img.decode();

    try {
      const thresh = Number($("threshold-slider").value) / 100;
      const modelId = $("model-select").value;
      const res = await VisionDetector.detectSingleImage(img, file.name, modelId, thresh);
      updateDetectionUI(res, thresh);
      $("download-img-btn").disabled = false;
      await saveDetectionRecord({ ...res, modelId, mode: "single", threshold: thresh });
    } catch (e) {
      showDetectorError(`Model processing failed: ${e.message}. Refresh or retry.`);
    }
  };

  // Live Threshold Slider (#9)
  $("threshold-slider").oninput = () => {
    const pct = Number($("threshold-slider").value);
    $("threshold-label").textContent = `${pct}%`;
    const updated = VisionDetector.reapplyThreshold(pct / 100);
    if (updated) updateDetectionUI(updated, pct / 100);
  };

  // Batch Multi-Image Detection (#7)
  $("run-batch-btn").onclick = async () => {
    showDetectorError("");
    const files = Array.from($("batch-file-input").files || []);
    if (!files.length) return showDetectorError("Select at least two images for batch processing.");

    const grid = $("batch-grid");
    grid.innerHTML = "";
    const thresh = Number($("threshold-slider").value) / 100;
    const modelId = $("model-select").value;

    for (const file of files) {
      const err = validateImageFile(file);
      if (err) {
        grid.innerHTML += `<div class="card alert error">${err}</div>`;
        continue;
      }
      const img = new Image();
      img.src = URL.createObjectURL(file);
      await img.decode();

      const raw = await VisionDetector.runInferenceOnElement(img, modelId);
      const card = document.createElement("div");
      card.className = "card";
      const cvs = document.createElement("canvas");
      cvs.className = "preview-media";
      const rendered = VisionDetector.renderDetections(cvs, img, raw.candidates, thresh, true);

      card.innerHTML = `<strong>${file.name}</strong><p class="muted small-text">${raw.inferenceMs} ms | ${rendered.visible.length} object(s)</p>`;
      card.prepend(cvs);
      if (!rendered.visible.length) {
        card.innerHTML += `<p class="muted">No objects detected above ${Math.round(thresh * 100)}%.</p>`;
      }
      grid.appendChild(card);

      await saveDetectionRecord({
        modelId, mode: "batch", imageName: file.name, threshold: thresh,
        inferenceMs: raw.inferenceMs, visible: rendered.visible, counts: rendered.counts
      });
    }
  };

  // Live Camera Detection (#6)
  $("start-cam-btn").onclick = async () => {
    showDetectorError("");
    try {
      await VisionDetector.startCamera(
        $("webcam-video"),
        $("camera-canvas"),
        () => $("model-select").value,
        () => Number($("threshold-slider").value) / 100,
        metrics => updateDetectionUI(metrics, Number($("threshold-slider").value) / 100)
      );
      $("start-cam-btn").disabled = true;
      $("stop-cam-btn").disabled = false;
      $("capture-cam-btn").disabled = false;
    } catch {
      showDetectorError("Camera access denied or unavailable. Enable camera permission in browser settings or switch to Single Image upload.");
    }
  };

  $("stop-cam-btn").onclick = () => {
    VisionDetector.stopCamera();
    $("start-cam-btn").disabled = false;
    $("stop-cam-btn").disabled = true;
    $("capture-cam-btn").disabled = true;
  };

  $("capture-cam-btn").onclick = async () => {
    const state = VisionDetector.getLastState();
    if (!state) return;
    const thresh = Number($("threshold-slider").value) / 100;
    const off = document.createElement("canvas");
    const rendered = VisionDetector.renderDetections(off, state.imgEl, state.candidates, thresh, true);
    await saveDetectionRecord({
      modelId: state.selectedModelId, mode: "camera", imageName: state.imageName,
      threshold: thresh, inferenceMs: state.inferenceMs, visible: rendered.visible, counts: rendered.counts
    });
    alert("Camera detection frame saved to History!");
  };

  // Download Annotated PNG (#16)
  $("download-img-btn").onclick = () => {
    const a = document.createElement("a");
    a.href = $("output-canvas").toDataURL("image/png");
    a.download = `detection_${Date.now()}.png`;
    a.click();
  };

  // ---------- HISTORY, SEARCH, REPORTS & FEEDBACK (#11, #12, #17, #18) ----------
  async function loadHistory() {
    const { data } = await db.from("detections").select("*").order("created_at", { ascending: false });
    cachedHistory = data || [];
    updateDashboardStats(cachedHistory);
    renderHistoryTable(getFilteredHistory());
  }

  function updateDashboardStats(rows) {
    $("stat-total-runs").textContent = rows.length;
    const totals = { lighter: 0, yoshi: 0, monitor: 0 };
    let sum = 0;
    for (const r of rows) {
      sum += r.total_objects || 0;
      for (const k of Object.keys(totals)) totals[k] += (r.class_counts?.[k] || 0);
    }
    $("stat-total-objects").textContent = sum;
    $("stat-class-breakdown").textContent = `lighter: ${totals.lighter} | yoshi: ${totals.yoshi} | monitor: ${totals.monitor}`;
  }

  function getFilteredHistory() {
    const q = $("filter-search").value.trim().toLowerCase();
    const m = $("filter-model").value;
    const cls = $("filter-class").value;
    const dt = $("filter-date").value;

    return cachedHistory.filter(r => {
      if (q && !r.image_name.toLowerCase().includes(q)) return false;
      if (m && r.model_id !== m) return false;
      if (cls && !(r.class_counts?.[cls] > 0)) return false;
      if (dt && !r.created_at.startsWith(dt)) return false;
      return true;
    });
  }

  $("apply-filters-btn").onclick = () => renderHistoryTable(getFilteredHistory());

  function renderHistoryTable(rows) {
    $("history-tbody").innerHTML = rows.map(r => {
      const countsStr = Object.entries(r.class_counts || {}).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v}`).join(", ") || "none";
      return `
        <tr>
          <td>${new Date(r.created_at).toLocaleString()}</td>
          <td>${r.model_id}</td>
          <td>${r.input_mode}</td>
          <td>${r.image_name}</td>
          <td>${Math.round(r.confidence_threshold * 100)}%</td>
          <td>${countsStr}</td>
          <td>${r.inference_ms}</td>
          <td>
            <button class="btn small" onclick="window.openRecordModal('${r.id}')">Inspect / Feedback</button>
          </td>
        </tr>
      `;
    }).join("");
  }

  window.openRecordModal = recordId => {
    const rec = cachedHistory.find(r => r.id === recordId);
    if (!rec) return;
    $("modal-title").textContent = `Record: ${rec.image_name}`;
    $("modal-body").innerHTML = `
      <p><strong>ID:</strong> <code>${rec.id}</code></p>
      <p><strong>Model:</strong> ${rec.model_title} | <strong>Date:</strong> ${new Date(rec.created_at).toLocaleString()}</p>
      <p><strong>Counts:</strong> ${JSON.stringify(rec.class_counts)} | <strong>Inference:</strong> ${rec.inference_ms} ms</p>
      <hr />
      <h4>Report Incorrect Detection (#18)</h4>
      <form id="feedback-form" class="stack">
        <label>Issue Type
          <select id="fb-type">
            <option value="wrong_label">Wrong Label</option>
            <option value="false_positive">False Positive (Extra Box)</option>
            <option value="missed_object">Missed Object (False Negative)</option>
          </select>
        </label>
        <label>Description <textarea id="fb-notes" required placeholder="Describe what happened..."></textarea></label>
        <button type="submit" class="btn primary">Submit Feedback</button>
      </form>
    `;
    $("modal-backdrop").classList.remove("hidden");

    $("feedback-form").onsubmit = async e => {
      e.preventDefault();
      await db.from("feedback").insert({
        detection_id: rec.id,
        user_id: currentUser.id,
        issue_type: $("fb-type").value,
        notes: $("fb-notes").value.trim()
      });
      $("modal-backdrop").classList.add("hidden");
      alert("Feedback saved to database!");
    };
  };

  $("open-feedback-btn").onclick = () => { if (lastSavedDetectionId) window.openRecordModal(lastSavedDetectionId); };
  $("close-modal-btn").onclick = () => $("modal-backdrop").classList.add("hidden");

  // CSV & PDF Report Export (#17)
  $("export-csv-btn").onclick = () => {
    const rows = getFilteredHistory();
    const header = "id,created_at,model_id,mode,image_name,threshold,total_objects,lighter,yoshi,monitor,inference_ms\n";
    const body = rows.map(r => [
      r.id, r.created_at, r.model_id, r.input_mode, `"${r.image_name}"`,
      r.confidence_threshold, r.total_objects,
      r.class_counts?.lighter || 0, r.class_counts?.yoshi || 0, r.class_counts?.monitor || 0, r.inference_ms
    ].join(",")).join("\n");
    const blob = new Blob([header + body], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `detection_report_${Date.now()}.csv`;
    a.click();
  };

  $("export-pdf-btn").onclick = () => {
    const rows = getFilteredHistory();
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();
    doc.setFontSize(14);
    doc.text("Object Detection History Report", 14, 16);
    doc.setFontSize(9);
    let y = 26;
    rows.slice(0, 35).forEach((r, idx) => {
      const line = `${idx + 1}. ${new Date(r.created_at).toLocaleDateString()} | ${r.model_id} | ${r.image_name} | Total: ${r.total_objects} | ${r.inference_ms}ms`;
      doc.text(line, 14, y);
      y += 7;
      if (y > 280) { doc.addPage(); y = 16; }
    });
    doc.save(`detection_report_${Date.now()}.pdf`);
  };

  // ---------- ANALYTICS CHARTS (#13) ----------
  function renderAnalytics() {
    const clsFilter = $("analytics-class-filter").value;
    const days = Number($("analytics-days-filter").value);
    const cutoff = days ? Date.now() - days * 86400000 : 0;

    const filtered = cachedHistory.filter(r => !cutoff || new Date(r.created_at).getTime() >= cutoff);
    const totals = { lighter: 0, yoshi: 0, monitor: 0 };
    const byDate = {};

    for (const r of filtered) {
      const day = r.created_at.slice(0, 10);
      byDate[day] = (byDate[day] || 0) + (clsFilter === "all" ? r.total_objects : (r.class_counts?.[clsFilter] || 0));
      for (const k of Object.keys(totals)) totals[k] += (r.class_counts?.[k] || 0);
    }

    const reconciledSum = clsFilter === "all"
      ? totals.lighter + totals.yoshi + totals.monitor
      : totals[clsFilter];
    $("analytics-reconcile-text").textContent = `Reconciled total across ${filtered.length} saved runs: ${reconciledSum} object(s)`;

    if (classChart) classChart.destroy();
    classChart = new Chart($("chart-classes"), {
      type: "bar",
      data: {
        labels: ["lighter", "yoshi", "monitor"],
        datasets: [{ label: "Detected Objects", data: [totals.lighter, totals.yoshi, totals.monitor], backgroundColor: ["#eab308", "#16a34a", "#2563eb"] }]
      }
    });

    if (timelineChart) timelineChart.destroy();
    const dates = Object.keys(byDate).sort();
    timelineChart = new Chart($("chart-timeline"), {
      type: "line",
      data: {
        labels: dates,
        datasets: [{ label: `Detections (${clsFilter})`, data: dates.map(d => byDate[d]), borderColor: "#1b5e20", tension: 0.2 }]
      }
    });
  }

  $("analytics-class-filter").onchange = renderAnalytics;
  $("analytics-days-filter").onchange = renderAnalytics;

  // ---------- ADMIN USER MANAGEMENT (#3) ----------
  async function loadAdminPanel() {
    if (currentProfile?.role !== "admin") {
      $("admin-denied").classList.remove("hidden");
      $("admin-content").classList.add("hidden");
      return;
    }
    $("admin-denied").classList.add("hidden");
    $("admin-content").classList.remove("hidden");

    const { data: users } = await db.from("profiles").select("*").order("created_at", { ascending: false });
    $("admin-users-tbody").innerHTML = (users || []).map(u => `
      <tr>
        <td>${u.full_name || "—"}</td>
        <td>${u.email}</td>
        <td><strong>${u.role}</strong></td>
        <td>
          <button class="btn small" onclick="window.toggleUserRole('${u.id}', '${u.role}')">
            Set as ${u.role === "admin" ? "user" : "admin"}
          </button>
        </td>
      </tr>
    `).join("");

    const { data: fb } = await db.from("feedback").select("*").order("created_at", { ascending: false });
    $("admin-feedback-tbody").innerHTML = (fb || []).map(f => `
      <tr>
        <td>${new Date(f.created_at).toLocaleString()}</td>
        <td><code>${f.detection_id.slice(0, 8)}...</code></td>
        <td>${f.issue_type}</td>
        <td>${f.notes}</td>
      </tr>
    `).join("");
  }

  window.toggleUserRole = async (userId, currentRole) => {
    const nextRole = currentRole === "admin" ? "user" : "admin";
    await db.from("profiles").update({ role: nextRole }).eq("id", userId);
    await loadAdminPanel();
  };

  initAuth();
})();