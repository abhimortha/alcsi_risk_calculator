"use strict";

/* ==========================================================================
   1. CONFIGURATION & STATE
   ========================================================================== */
const CONFIG = {
  sheetsWebhook:
    "https://script.google.com/macros/s/AKfycby_qA7jwdeBGCy-xCMseTXZ1M_pvPv6rwWpguEz7hnfDkd1PfugYeGTFvc9L5CJ_rM/exec",
  censusApiKey: "ec5fd36353c75b8763b49a347ed5641d7243c365",
  censusYear: "2023",
  placesDataset: "kee5-23sr",
  // Point this to your LungCoach Cloudflare Worker URL (or override via window.LUNGCOACH_ENDPOINT)
  lungCoachEndpoint: window.LUNGCOACH_ENDPOINT || "https://lungcoach.pmantri1016.workers.dev"
};

// Paste your base64 PNG string from the previous index.html here to embed the QR code in printed flyers.
const QR_CODE_BASE64 = "";

const EQUITY_WEIGHTS = {
  poverty: 0.22,
  income: 0.20,
  uninsured: 0.22,
  smoking: 0.24,
  aqi: 0.12
};

const clamp01 = (x) => Math.max(0, Math.min(1, x));

const BURDEN = {
  poverty: (pct) => clamp01(pct / 35),
  income: (usd) => clamp01((85000 - usd) / 55000),
  uninsured: (pct) => clamp01(pct / 30),
  smoking: (pct) => clamp01((pct - 8) / 20),
  aqi: (aqi) => clamp01(aqi / 150)
};

const QUIZ_SUBMITTED_KEY = "lungiq_quiz_submitted";

function hasRecordedQuiz() {
  try {
    return window.localStorage.getItem(QUIZ_SUBMITTED_KEY) === "1";
  } catch {
    return false;
  }
}

function markQuizRecorded() {
  try {
    window.localStorage.setItem(QUIZ_SUBMITTED_KEY, "1");
  } catch {}
}

function createSessionId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

const initialQuizRecorded = hasRecordedQuiz();

const state = {
  sessionId: createSessionId(),
  hasCompletedQuiz: initialQuizRecorded,
  allowNextSheetLog: !initialQuizRecorded,
  tracking: {
    phone: "",
    downloads: [],
    aiMsgCount: 0
  },
  userRiskData: null,
  zipCache: new Map(),
  chatHistory: []
};

const $ = (id) => document.getElementById(id);

/* ==========================================================================
   2. ANALYTICS / GOOGLE SHEETS LOGGING
   ========================================================================== */
function logToSheets(payload) {
  if (!CONFIG.sheetsWebhook) return;
  fetch(CONFIG.sheetsWebhook, {
    method: "POST",
    mode: "no-cors",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).catch(() => {});
}

function sendTrackingUpdate() {
  logToSheets({
    action: "update_tracking",
    session_id: state.sessionId,
    phone_number: state.tracking.phone,
    toolkits_downloaded: state.tracking.downloads.join(", "),
    ai_messages_sent: state.tracking.aiMsgCount
  });
}

/* ==========================================================================
   3. NAVIGATION, MOBILE DRAWER & BACK-TO-TOP
   ========================================================================== */
function setMobileMenu(open) {
  const btn = $("mobileMenuBtn");
  const drawer = $("mobileNav");
  if (!btn || !drawer) return;
  btn.setAttribute("aria-expanded", String(open));
  btn.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
  drawer.hidden = !open;
}

function switchView(viewId) {
  const target = $(viewId);
  if (!target || !target.classList.contains("view-section")) return;

  document.querySelectorAll(".view-section").forEach((sec) => {
    const active = sec.id === viewId;
    sec.classList.toggle("is-active", active);
    sec.hidden = !active;
  });

  document.querySelectorAll(".nav-link, .mobile-nav-link").forEach((btn) => {
    const active = btn.dataset.view === viewId;
    btn.classList.toggle("is-active", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });

  setMobileMenu(false);

  const chatLauncher = $("ai-chat-btn");
  const chatBox = $("ai-chat-box");
  if (chatLauncher) {
    const onChatTab = viewId === "chatbot";
    chatLauncher.hidden = onChatTab;
    if (onChatTab && chatBox) {
      chatBox.hidden = true;
      chatLauncher.setAttribute("aria-expanded", "false");
    }
  }

  if (viewId === "calculator") {
    syncRetakePrompt();
  }

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });

  const main = $("main-content");
  if (main) main.focus({ preventScroll: true });
}

function initNavigation() {
  document.addEventListener("click", (e) => {
    const viewTrigger = e.target.closest("[data-view]");
    if (viewTrigger) {
      switchView(viewTrigger.dataset.view);
      return;
    }

    const toolkitBtn = e.target.closest("[data-toolkit]");
    if (toolkitBtn) {
      downloadToolkit(toolkitBtn.dataset.toolkit, toolkitBtn);
    }
  });

  const menuBtn = $("mobileMenuBtn");
  if (menuBtn) {
    menuBtn.addEventListener("click", () => {
      const isOpen = menuBtn.getAttribute("aria-expanded") === "true";
      setMobileMenu(!isOpen);
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      setMobileMenu(false);
      const helpBtn = $("copdHelpBtn");
      const helpText = $("copdHelpText");
      if (helpBtn && helpText && !helpText.hidden) {
        helpText.hidden = true;
        helpBtn.setAttribute("aria-expanded", "false");
      }
      const chatBox = $("ai-chat-box");
      const chatLauncher = $("ai-chat-btn");
      if (chatBox && !chatBox.hidden) {
        chatBox.hidden = true;
        if (chatLauncher) {
          chatLauncher.setAttribute("aria-expanded", "false");
          chatLauncher.focus();
        }
      }
    }
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth >= 960) setMobileMenu(false);
  });

  const btt = $("backToTop");
  if (btt) {
    let ticking = false;
    window.addEventListener(
      "scroll",
      () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
          btt.hidden = window.scrollY <= 400;
          ticking = false;
        });
      },
      { passive: true }
    );

    btt.addEventListener("click", () => {
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });
    });
  }
}

/* ==========================================================================
   4. PLCOm2012 CLINICAL MODEL
   ========================================================================== */
function logistic(x) {
  const clamped = Math.max(-500, Math.min(500, x));
  return 1 / (1 + Math.exp(-clamped));
}

function plcoM2012(
  age,
  education,
  bmi,
  copd,
  cancerHist,
  familyHist,
  smokingStatus,
  smokingIntensity,
  durationSmoking,
  smokingQuitTime
) {
  let m =
    0.0778868 * (age - 62) -
    0.0812744 * (education - 4) -
    0.0274194 * (bmi - 27) +
    0.3553063 * copd +
    0.4589971 * cancerHist +
    0.587185 * familyHist +
    0.2597431 * smokingStatus +
    0.0317321 * (durationSmoking - 27) -
    0.0308572 * (smokingQuitTime - 10) -
    4.532506;

  if (smokingStatus === 1 && smokingIntensity > 0) {
    m += -1.822606 * (Math.pow(smokingIntensity / 10, -1) - 0.4021541613);
  }
  return logistic(m);
}

function extrapolateRisk(
  age,
  education,
  bmi,
  copd,
  cancerHist,
  familyHist,
  smokingStatus,
  smokingIntensity,
  durationSmoking,
  smokingQuitTime
) {
  if (age < 40) {
    const base = plcoM2012(
      40,
      education,
      bmi,
      copd,
      cancerHist,
      familyHist,
      smokingStatus,
      smokingIntensity,
      durationSmoking,
      smokingQuitTime
    );
    return base * Math.exp(-0.065 * (40 - age));
  }
  const boundedAge = age > 80 ? 80 : age;
  return plcoM2012(
    boundedAge,
    education,
    bmi,
    copd,
    cancerHist,
    familyHist,
    smokingStatus,
    smokingIntensity,
    durationSmoking,
    smokingQuitTime
  );
}

function getRiskCategory(riskPct) {
  if (riskPct >= 3.0) return "high";
  if (riskPct >= 1.3) return "moderate";
  return "low";
}

function lungAgeFromRisk(actualAge, riskPct) {
  let offset;
  if (riskPct <= 0.1) offset = -8;
  else if (riskPct <= 0.5) offset = -4;
  else if (riskPct < 1.3) offset = 0;
  else if (riskPct < 3.0) offset = Math.floor((riskPct - 1.3) * 6);
  else if (riskPct < 6.0) offset = Math.floor(10 + (riskPct - 3.0) * 4);
  else offset = Math.floor(22 + (riskPct - 6.0) * 2);
  return Math.max(10, Math.min(100, actualAge + offset));
}

function checkUspstf(age, smokingStatus, packYears, yearsQuit) {
  if (smokingStatus === "never") {
    return {
      qualifies: false,
      msg: "USPSTF annual low-dose CT guidelines apply to current or former smokers."
    };
  }
  if (age < 50 || age > 80) {
    return {
      qualifies: false,
      msg: `USPSTF guidelines apply to adults ages 50 to 80 (your age: ${age}).`
    };
  }
  if (smokingStatus === "former" && yearsQuit > 15) {
    return {
      qualifies: false,
      msg: `USPSTF guidelines cover former smokers who quit within the past 15 years (yours: ${yearsQuit} years).`
    };
  }
  if (packYears < 20) {
    return {
      qualifies: false,
      msg: `USPSTF guidelines require at least 20 pack-years (yours: ${packYears.toFixed(1)}).`
    };
  }
  return {
    qualifies: true,
    msg: "You meet USPSTF 2021 criteria for annual low-dose CT (LDCT) lung cancer screening."
  };
}

/* ==========================================================================
   5. CALCULATOR FORM VALIDATION & PROGRESS
   ========================================================================== */
function setFieldError(inputEl, errorEl, message, isWarning = false) {
  if (!errorEl) return;
  if (!message) {
    errorEl.textContent = "";
    errorEl.hidden = true;
    errorEl.classList.remove("is-warning");
    if (inputEl) inputEl.removeAttribute("aria-invalid");
    return;
  }
  errorEl.textContent = message;
  errorEl.hidden = false;
  errorEl.classList.toggle("is-warning", isWarning);
  if (inputEl) {
    if (isWarning) inputEl.removeAttribute("aria-invalid");
    else inputEl.setAttribute("aria-invalid", "true");
  }
}

function updateFormProgress() {
  const barrierChecked = document.querySelector('input[name="barrier"]:checked');
  const checks = [
    /^\d{5}$/.test($("zipCode").value),
    $("areaType").value !== "",
    $("insurance").value !== "",
    $("age").value !== "" && Number($("age").value) >= 15 && Number($("age").value) <= 90,
    $("smokingStatus").value !== "",
    Boolean(barrierChecked)
  ];

  const completed = checks.filter(Boolean).length;
  const pct = Math.round((completed / checks.length) * 100);
  $("fieldsComplete").textContent = `${completed} of ${checks.length} required fields complete`;
  $("formProgressBar").setAttribute("aria-valuenow", String(completed));
  $("formProgressFill").style.width = `${pct}%`;
}

function validateAgeField() {
  const input = $("age");
  const err = $("ageError");
  const raw = input.value.trim();
  if (!raw) {
    setFieldError(input, err, "Enter your age.");
    return false;
  }
  const age = parseInt(raw, 10);
  if (Number.isNaN(age) || age < 15) {
    setFieldError(input, err, "You must be at least 15 years old to use this calculator.");
    return false;
  }
  if (age > 90) {
    setFieldError(input, err, "Enter an age between 15 and 90.");
    return false;
  }
  if (age < 40) {
    setFieldError(
      input,
      err,
      "Note: PLCOm2012 was clinically validated for ages 40 and older; results under 40 are extrapolated.",
      true
    );
    return true;
  }
  setFieldError(input, err, "");
  return true;
}

function validateCalculatorForm() {
  let valid = true;
  let firstInvalid = null;
  const markInvalid = (el) => {
    valid = false;
    if (!firstInvalid) firstInvalid = el;
  };

  const zipEl = $("zipCode");
  zipEl.value = zipEl.value.replace(/\D/g, "").slice(0, 5);
  if (zipEl.value.length !== 5) {
    setFieldError(zipEl, $("zipCodeError"), "Enter a valid 5-digit US zip code.");
    markInvalid(zipEl);
  } else {
    setFieldError(zipEl, $("zipCodeError"), "");
  }

  const areaEl = $("areaType");
  if (!areaEl.value) {
    setFieldError(areaEl, $("areaTypeError"), "Select an area type.");
    markInvalid(areaEl);
  } else {
    setFieldError(areaEl, $("areaTypeError"), "");
  }

  const insEl = $("insurance");
  if (!insEl.value) {
    setFieldError(insEl, $("insuranceError"), "Select your insurance status.");
    markInvalid(insEl);
  } else {
    setFieldError(insEl, $("insuranceError"), "");
  }

  if (!validateAgeField()) {
    markInvalid($("age"));
  }

  const ft = Number($("heightFt").value);
  const inch = Number($("heightIn").value);
  const lbs = Number($("weightLbs").value);
  if (
    Number.isNaN(ft) || ft < 3 || ft > 8 ||
    Number.isNaN(inch) || inch < 0 || inch > 11 ||
    Number.isNaN(lbs) || lbs < 50 || lbs > 600
  ) {
    setFieldError($("weightLbs"), $("bmiError"), "Enter valid height (3-8 ft, 0-11 in) and weight (50-600 lbs).");
    markInvalid($("heightFt"));
  } else {
    setFieldError($("weightLbs"), $("bmiError"), "");
  }

  const smokeEl = $("smokingStatus");
  if (!smokeEl.value) {
    setFieldError(smokeEl, $("smokingStatusError"), "Select your smoking status.");
    markInvalid(smokeEl);
  } else {
    setFieldError(smokeEl, $("smokingStatusError"), "");
  }

  if (smokeEl.value === "current" || smokeEl.value === "former") {
    const cigsEl = $("cigsPerDay");
    const cigs = Number(cigsEl.value);
    if (!cigsEl.value || Number.isNaN(cigs) || cigs < 1 || cigs > 100) {
      setFieldError(cigsEl, $("cigsPerDayError"), "Enter cigarettes per day (1 to 100).");
      markInvalid(cigsEl);
    } else {
      setFieldError(cigsEl, $("cigsPerDayError"), "");
    }

    const yrsEl = $("yearsSmoked");
    const yrs = Number(yrsEl.value);
    if (!yrsEl.value || Number.isNaN(yrs) || yrs < 1 || yrs > 70) {
      setFieldError(yrsEl, $("yearsSmokedError"), "Enter total years smoked (1 to 70).");
      markInvalid(yrsEl);
    } else {
      setFieldError(yrsEl, $("yearsSmokedError"), "");
    }

    if (smokeEl.value === "former") {
      const quitEl = $("yearsQuit");
      const quit = Number(quitEl.value);
      if (quitEl.value === "" || Number.isNaN(quit) || quit < 0 || quit > 60) {
        setFieldError(quitEl, $("yearsQuitError"), "Enter years since quitting (0 to 60).");
        markInvalid(quitEl);
      } else {
        setFieldError(quitEl, $("yearsQuitError"), "");
      }
    }
  }

  const barrierChecked = document.querySelector('input[name="barrier"]:checked');
  if (!barrierChecked) {
    setFieldError(null, $("barrierError"), "Select the option that best fits your situation.");
    markInvalid($("barrier-cost"));
  } else {
    setFieldError(null, $("barrierError"), "");
  }

  if (firstInvalid) firstInvalid.focus();
  return valid;
}

function resetCalculatorForm() {
  const form = $("lungRiskForm");
  if (!form) return;
  form.reset();

  $("smokingDetails").hidden = true;
  $("yearsQuitContainer").hidden = true;
  $("cigsPerDay").required = false;
  $("yearsSmoked").required = false;
  $("yearsQuit").required = false;
  $("uninsuredBanner").hidden = true;

  [
    [$("zipCode"), $("zipCodeError")],
    [$("areaType"), $("areaTypeError")],
    [$("insurance"), $("insuranceError")],
    [$("age"), $("ageError")],
    [$("cigsPerDay"), $("cigsPerDayError")],
    [$("yearsSmoked"), $("yearsSmokedError")],
    [$("yearsQuit"), $("yearsQuitError")],
    [$("smokingStatus"), $("smokingStatusError")],
    [null, $("barrierError")],
    [null, $("formGeneralError")],
    [null, $("bmiError")]
  ].forEach(([inputEl, errEl]) => setFieldError(inputEl, errEl, ""));

  updateFormProgress();
}

function syncRetakePrompt() {
  const card = $("retakePromptCard");
  const exploreBtn = $("retakeExploreBtn");
  const newBtn = $("retakeNewPersonBtn");
  const statusEl = $("retakeStatusText");
  if (!card || !exploreBtn || !newBtn || !statusEl) return;

  card.hidden = !state.hasCompletedQuiz;
  if (!state.hasCompletedQuiz) return;

  const isNewPerson = state.allowNextSheetLog;
  exploreBtn.classList.toggle("is-selected", !isNewPerson);
  exploreBtn.setAttribute("aria-pressed", String(!isNewPerson));
  newBtn.classList.toggle("is-selected", isNewPerson);
  newBtn.setAttribute("aria-pressed", String(isNewPerson));

  statusEl.textContent = isNewPerson
    ? "Fresh form ready — this new person's assessment will be logged once anonymously when submitted."
    : "Your previous check was already logged once anonymously. Feel free to adjust answers and re-calculate—no duplicate entry will be sent.";
}

function initCalculator() {
  const form = $("lungRiskForm");
  if (!form) return;

  const exploreBtn = $("retakeExploreBtn");
  const newPersonBtn = $("retakeNewPersonBtn");
  if (exploreBtn) {
    exploreBtn.addEventListener("click", () => {
      state.allowNextSheetLog = false;
      syncRetakePrompt();
    });
  }
  if (newPersonBtn) {
    newPersonBtn.addEventListener("click", () => {
      state.sessionId = createSessionId();
      state.tracking = { phone: "", downloads: [], aiMsgCount: 0 };
      state.userRiskData = null;
      state.allowNextSheetLog = true;
      resetCalculatorForm();
      syncRetakePrompt();
      $("zipCode")?.focus();
    });
  }

  const sectionLabels = {
    "section-location": "Section 1 of 4: Location and coverage",
    "section-about": "Section 2 of 4: Personal profile",
    "section-medical": "Section 3 of 4: Medical and smoking history",
    "section-action": "Section 4 of 4: Barriers to care"
  };

  form.addEventListener("focusin", (e) => {
    const card = e.target.closest(".form-card");
    if (card && sectionLabels[card.id]) {
      $("formProgressText").textContent = sectionLabels[card.id];
    }
  });

  $("zipCode").addEventListener("input", (e) => {
    e.target.value = e.target.value.replace(/\D/g, "").slice(0, 5);
    if (e.target.value.length === 5) setFieldError(e.target, $("zipCodeError"), "");
    updateFormProgress();
  });

  $("insurance").addEventListener("change", (e) => {
    $("uninsuredBanner").hidden = e.target.value !== "uninsured";
    setFieldError(e.target, $("insuranceError"), "");
    updateFormProgress();
  });

  $("areaType").addEventListener("change", (e) => {
    setFieldError(e.target, $("areaTypeError"), "");
    updateFormProgress();
  });

  $("age").addEventListener("blur", validateAgeField);
  $("age").addEventListener("input", () => {
    if ($("age").value.length >= 2) validateAgeField();
    updateFormProgress();
  });

  $("copdHelpBtn").addEventListener("click", (e) => {
    const help = $("copdHelpText");
    const expanded = e.currentTarget.getAttribute("aria-expanded") === "true";
    help.hidden = expanded;
    e.currentTarget.setAttribute("aria-expanded", String(!expanded));
  });

  $("smokingStatus").addEventListener("change", (e) => {
    const val = e.target.value;
    const details = $("smokingDetails");
    const quitBox = $("yearsQuitContainer");
    const cigs = $("cigsPerDay");
    const yrs = $("yearsSmoked");
    const quit = $("yearsQuit");

    setFieldError(e.target, $("smokingStatusError"), "");

    if (val === "current" || val === "former") {
      details.hidden = false;
      cigs.required = true;
      yrs.required = true;
      const isFormer = val === "former";
      quitBox.hidden = !isFormer;
      quit.required = isFormer;
      if (!isFormer) setFieldError(quit, $("yearsQuitError"), "");
    } else {
      details.hidden = true;
      quitBox.hidden = true;
      cigs.required = false;
      yrs.required = false;
      quit.required = false;
      setFieldError(cigs, $("cigsPerDayError"), "");
      setFieldError(yrs, $("yearsSmokedError"), "");
      setFieldError(quit, $("yearsQuitError"), "");
    }
    updateFormProgress();
  });

  document.querySelectorAll('input[name="barrier"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      setFieldError(null, $("barrierError"), "");
      updateFormProgress();
    });
  });

  form.addEventListener("submit", handleCalculateRisk);
  $("simQuit").addEventListener("change", updateSimulator);
  $("simScreen").addEventListener("change", updateSimulator);
}

async function handleCalculateRisk(event) {
  event.preventDefault();
  setFieldError(null, $("formGeneralError"), "");

  if (!validateCalculatorForm()) return;

  const btn = $("submitBtn");
  const submitText = $("submitText");
  const zipCode = $("zipCode").value;

  btn.disabled = true;
  submitText.textContent = "Checking zip database...";

  const zipData = await fetchNationalData(zipCode);
  btn.disabled = false;
  submitText.textContent = "Calculate lung risk";

  if (zipData.error) {
    setFieldError($("zipCode"), $("zipCodeError"), "Could not find that US zip code. Check the digits and try again.");
    $("zipCode").focus();
    return;
  }

  const areaType = $("areaType").value;
  const age = parseInt($("age").value, 10);
  const race = $("raceInput").value;
  const educationEl = $("education");
  const educationVal = parseInt(educationEl.value, 10);
  const educationText = educationEl.options[educationEl.selectedIndex].text;

  const heightTotal = parseInt($("heightFt").value, 10) * 12 + parseInt($("heightIn").value, 10);
  const weightLbs = parseInt($("weightLbs").value, 10);
  const bmi = (weightLbs / (heightTotal * heightTotal)) * 703;

  const copd = parseInt($("copd").value, 10) || 0;
  const cancerHist = parseInt($("cancerHist").value, 10) || 0;
  const familyHist = parseInt($("familyHist").value, 10) || 0;

  const smokingStatus = $("smokingStatus").value;
  const smokingStatusVal = smokingStatus === "never" ? 0 : 1;
  const cigsPerDay = smokingStatusVal ? parseInt($("cigsPerDay").value, 10) || 0 : 0;
  const yearsSmoked = smokingStatusVal ? parseInt($("yearsSmoked").value, 10) || 0 : 0;
  const yearsQuit = smokingStatus === "former" ? parseInt($("yearsQuit").value, 10) || 0 : 0;
  const packYears = (cigsPerDay / 20) * yearsSmoked;

  const insurance = $("insurance").value;
  const barrier = document.querySelector('input[name="barrier"]:checked')?.value || "none";

  const risk = extrapolateRisk(
    age,
    educationVal,
    bmi,
    copd,
    cancerHist,
    familyHist,
    smokingStatusVal,
    cigsPerDay,
    yearsSmoked,
    yearsQuit
  );
  const riskPct = risk * 100;
  const category = getRiskCategory(riskPct);
  const lungAge = lungAgeFromRisk(age, riskPct);
  const uspstf = checkUspstf(age, smokingStatus, packYears, yearsQuit);

  state.userRiskData = {
    zipCode,
    city: zipData.city,
    stateCode: zipData.state,
    age,
    educationVal,
    bmi,
    copd,
    cancerHist,
    familyHist,
    smokingStatus,
    smokingStatusVal,
    cigsPerDay,
    yearsSmoked,
    yearsQuit,
    packYears,
    riskPct,
    category,
    lungAge,
    insurance,
    barrier,
    uspstf
  };

  if (state.allowNextSheetLog) {
    logToSheets({
      action: "submit_risk",
      session_id: state.sessionId,
      timestamp: new Date().toISOString(),
      zip: zipCode,
      area_type: areaType,
      state: zipData.state,
      age,
      race,
      education: educationText,
      bmi: Math.round(bmi * 10) / 10,
      smoking_status: smokingStatus,
      pack_years: Math.round(packYears * 10) / 10,
      copd,
      cancer_hist: cancerHist,
      family_hist: familyHist,
      risk_pct: Math.round(riskPct * 100) / 100,
      risk_group: category,
      lung_age: lungAge,
      uspstf_eligible: uspstf.qualifies,
      insurance,
      barrier
    });
    state.hasCompletedQuiz = true;
    state.allowNextSheetLog = false;
    markQuizRecorded();
  }

  renderResults(state.userRiskData);
  switchView("results");
}

/* ==========================================================================
   6. RESULTS, ACTION PLAN & SIMULATOR
   ========================================================================== */
function renderResults(d) {
  const header = $("resultHeader");
  header.className = `result-banner is-${d.category}`;

  if (d.category === "high") {
    $("resultCategoryLabel").textContent = "High 6-year risk";
    $("resultTitle").textContent = "Annual lung screening strongly recommended";
    $("resultDesc").textContent =
      "Your PLCOm2012 score is 3.0% or higher. Speak with a doctor about a low-dose CT scan. Caught at Stage I, lung cancer has over an 80% 5-year survival rate.";
  } else if (d.category === "moderate") {
    $("resultCategoryLabel").textContent = "Moderate 6-year risk";
    $("resultTitle").textContent = "Discuss lung screening with your doctor";
    $("resultDesc").textContent =
      "Your 6-year risk sits between 1.3% and 2.99%. Bring these numbers to your next clinic visit to review screening options.";
  } else {
    $("resultCategoryLabel").textContent = "Lower 6-year risk";
    $("resultTitle").textContent = "Routine screening not currently indicated";
    $("resultDesc").textContent =
      "Your estimated risk is below 1.3%. Maintain regular primary care visits and re-check if your age or health history changes.";
  }

  $("plcoStatsBar").hidden = false;
  $("plcoRiskPct").textContent = `${d.riskPct.toFixed(2)}%`;
  $("plcoLungAge").textContent = `${d.lungAge} yrs`;
  $("plcoPackYears").textContent = d.packYears > 0 ? d.packYears.toFixed(1) : "0";

  const uspstfBanner = $("uspstfBanner");
  uspstfBanner.hidden = false;
  uspstfBanner.className = d.uspstf.qualifies ? "callout callout-success" : "callout callout-info";
  $("uspstfTitle").textContent = d.uspstf.qualifies
    ? "Eligible under USPSTF 2021 guidelines"
    : "USPSTF 2021 screening eligibility";
  $("uspstfMsg").textContent = d.uspstf.msg;

  const showActionTools = d.category === "high" || d.category === "moderate";
  $("simulatorCard").hidden = !showActionTools;
  $("actionPlanContainer").hidden = !showActionTools;

  if (showActionTools) {
    $("simQuit").checked = false;
    $("simScreen").checked = false;
    updateSimulator();
    renderActionPlan(d.barrier, d.insurance, d.smokingStatus);
  }

  renderRiskBreakdown(d);

  const locationLabel = `${d.city}, ${d.stateCode}`;
  $("nearestZip").textContent = locationLabel;
  $("clinicCity1").textContent = `${d.city} Regional Hospital`;
  $("clinicCity2").textContent = `${d.stateCode} Diagnostic Imaging`;
  $("clinicCity3").textContent = `${d.city} Community Health (FQHC)`;

  const mapsQuery = encodeURIComponent(`low dose CT lung screening near ${d.zipCode}`);
  $("clinicLink2").href = `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`;
}

function renderActionPlan(barrier, insurance, smokeStatus) {
  const list = $("actionPlanList");
  list.textContent = "";
  $("actionPlanSuccess").hidden = true;

  const actions = [];

  if (insurance === "uninsured" || barrier === "cost") {
    actions.push({
      title: "Contact a local FQHC clinic",
      desc: "Federally Qualified Health Centers offer sliding-scale and $0 screening referrals regardless of insurance.",
      time: "10 min",
      cta: "Find FQHC",
      href: "https://findahealthcenter.hrsa.gov/"
    });
  } else if (insurance === "medicaid") {
    actions.push({
      title: "Request a Medicaid LDCT order",
      desc: "Ask your primary doctor for a written preventive low-dose CT order covered at $0 under Medicaid.",
      time: "5 min",
      cta: "Check coverage rules",
      view: "resources"
    });
  } else if (insurance === "medicare") {
    actions.push({
      title: "Request a Medicare Part B LDCT order",
      desc: "Medicare covers 100% of annual LDCT for eligible patients ages 50 to 77 with a written physician order.",
      time: "5 min",
      cta: "Check coverage rules",
      view: "resources"
    });
  } else {
    actions.push({
      title: "Confirm preventive LDCT coverage",
      desc: "Call member services to verify an in-network imaging center covers USPSTF preventive LDCT at $0 copay.",
      time: "10 min",
      cta: "Check coverage rules",
      view: "resources"
    });
  }

  if (smokeStatus === "current") {
    actions.push({
      title: "Enroll in the free state quitline",
      desc: "Call 1-800-QUIT-NOW or visit Smokefree.gov for free coaching and mailed nicotine patches.",
      time: "5 min",
      cta: "Visit Smokefree.gov",
      href: "https://smokefree.gov/"
    });
  }

  if (barrier === "transportation") {
    actions.push({
      title: "Book free medical transit (NEMT)",
      desc: "If on Medicaid, call the number on your card for free round-trip rides; otherwise ask hospital social work.",
      time: "5 min",
      cta: "Ask LungCoach",
      view: "chatbot"
    });
  }

  if (barrier === "time") {
    actions.push({
      title: "Plan around a 2-to-4 hour window",
      desc: "Ask imaging clinics for Saturday or early-morning slots to avoid losing a full work shift.",
      time: "3 min",
      cta: "Estimate lost wages",
      view: "resources"
    });
  }

  actions.forEach((step, idx) => {
    const row = document.createElement("div");
    row.className = "action-item";

    const checkWrap = document.createElement("div");
    checkWrap.className = "action-check-wrap";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = `actionStep-${idx}`;
    checkbox.addEventListener("change", () => {
      row.classList.toggle("is-done", checkbox.checked);
      const checkedCount = list.querySelectorAll('input[type="checkbox"]:checked').length;
      $("actionPlanSuccess").hidden = checkedCount !== actions.length;
    });

    const label = document.createElement("label");
    label.htmlFor = checkbox.id;

    const titleSpan = document.createElement("span");
    titleSpan.className = "action-label-title";
    titleSpan.textContent = `${idx + 1}. ${step.title}`;

    const descSpan = document.createElement("span");
    descSpan.className = "action-label-desc";
    descSpan.textContent = step.desc;

    const timeSpan = document.createElement("span");
    timeSpan.className = "action-time";
    timeSpan.textContent = `Est. time: ${step.time}`;

    label.append(titleSpan, descSpan, timeSpan);
    checkWrap.append(checkbox, label);

    let actionControl;
    if (step.href) {
      actionControl = document.createElement("a");
      actionControl.href = step.href;
      actionControl.target = "_blank";
      actionControl.rel = "noopener noreferrer";
      actionControl.className = "btn btn-secondary btn-sm";
      actionControl.textContent = step.cta;
    } else {
      actionControl = document.createElement("button");
      actionControl.type = "button";
      actionControl.className = "btn btn-secondary btn-sm";
      actionControl.dataset.view = step.view;
      actionControl.textContent = step.cta;
    }

    row.append(checkWrap, actionControl);
    list.append(row);
  });
}

function updateSimulator() {
  const res = $("simResult");
  const quit = $("simQuit").checked;
  const screen = $("simScreen").checked;
  const d = state.userRiskData;

  if (!d || (!quit && !screen)) {
    res.textContent = "Toggle either option above to compare projected outcomes.";
    return;
  }

  const notes = [];
  if (quit && d.smokingStatus !== "never") {
    const quitRisk =
      extrapolateRisk(
        d.age,
        d.educationVal,
        d.bmi,
        d.copd,
        d.cancerHist,
        d.familyHist,
        1,
        d.cigsPerDay,
        d.yearsSmoked,
        5
      ) * 100;
    const quitLungAge = lungAgeFromRisk(d.age, quitRisk);
    const gain = d.lungAge - quitLungAge;
    if (gain > 0) {
      notes.push(
        `Quitting today could lower estimated lung age by ${gain} years after 5 smoke-free years (${d.riskPct.toFixed(2)}% down to ${quitRisk.toFixed(2)}% 6-year risk).`
      );
    } else {
      notes.push(
        `Remaining smoke-free lowers projected 6-year risk from ${d.riskPct.toFixed(2)}% to ${quitRisk.toFixed(2)}% over 5 years.`
      );
    }
  } else if (quit) {
    notes.push("You reported never smoking, which keeps your baseline risk substantially lower.");
  }

  if (screen) {
    notes.push(
      "Annual low-dose CT screening catches most tumors at Stage I, where 5-year survival exceeds 80% versus roughly 20% at late stages."
    );
  }

  res.textContent = notes.join(" ");
}

function renderRiskBreakdown(d) {
  const container = $("riskBreakdownList");
  container.textContent = "";

  const factors = [];
  if (d.smokingStatus === "current") {
    factors.push({ name: "Active smoking", impact: "High impact", level: "high", width: 90 });
  } else if (d.smokingStatus === "former") {
    factors.push({ name: "Former smoking history", impact: "Moderate impact", level: "moderate", width: 60 });
  }
  if (d.age >= 50) {
    factors.push({ name: "Age 50 or older", impact: "Moderate impact", level: "moderate", width: 55 });
  }
  if (d.copd === 1) {
    factors.push({ name: "COPD diagnosis", impact: "High impact", level: "high", width: 75 });
  }
  if (d.cancerHist === 1) {
    factors.push({ name: "Personal history of cancer", impact: "High impact", level: "high", width: 70 });
  }
  if (d.familyHist === 1) {
    factors.push({ name: "Family history of lung cancer", impact: "Moderate impact", level: "moderate", width: 60 });
  }
  if (d.insurance === "uninsured") {
    factors.push({ name: "No active health insurance", impact: "Access barrier", level: "info", width: 100 });
  }

  if (factors.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No elevated clinical risk factors were flagged from your entries.";
    container.append(empty);
    return;
  }

  factors.forEach((f) => {
    const item = document.createElement("div");
    item.className = "factor-item";

    const head = document.createElement("div");
    head.className = "factor-head";

    const name = document.createElement("span");
    name.className = "factor-name";
    name.textContent = f.name;

    const impact = document.createElement("span");
    impact.className = `factor-impact is-${f.level}`;
    impact.textContent = f.impact;

    const track = document.createElement("div");
    track.className = "factor-bar";

    const fill = document.createElement("div");
    fill.className = `factor-bar-fill is-${f.level}`;
    fill.style.width = `${f.width}%`;

    head.append(name, impact);
    track.append(fill);
    item.append(head, track);
    container.append(item);
  });
}

/* ==========================================================================
   7. SMS REMINDER FORM
   ========================================================================== */
function formatPhone(raw) {
  const digits = raw.replace(/\D/g, "").slice(0, 10);
  if (digits.length > 6) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (digits.length > 3) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return digits;
}

function initSmsForm() {
  const form = $("smsForm");
  const input = $("smsInput");
  const status = $("smsStatus");
  const btn = $("smsBtn");
  if (!form) return;

  input.addEventListener("input", () => {
    input.value = formatPhone(input.value);
    input.removeAttribute("aria-invalid");
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const digits = input.value.replace(/\D/g, "");
    if (digits.length !== 10) {
      input.setAttribute("aria-invalid", "true");
      status.textContent = "Enter a valid 10-digit US mobile number.";
      input.focus();
      return;
    }

    input.disabled = true;
    btn.disabled = true;
    btn.textContent = "Reminder saved";
    status.textContent = `Registered ${input.value} for an annual check-in reminder.`;

    state.tracking.phone = input.value;
    sendTrackingUpdate();
  });
}

/* ==========================================================================
   8. NATIONAL EQUITY DATA (LIVE APIS + CACHING)
   ========================================================================== */
async function fetchJson(url) {
  if (!url) return null;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

async function fetchNationalData(zip) {
  if (state.zipCache.has(zip)) {
    return state.zipCache.get(zip);
  }

  const result = {
    error: false,
    zip,
    city: `Zip ${zip}`,
    state: "US",
    score: null,
    aqiText: "Not available",
    incomeText: "Not available",
    uninsuredText: "Not available",
    smokingText: "Not available",
    povertyText: "Not available",
    raw: {},
    available: [],
    missing: []
  };

  let lat = null;
  let lon = null;

  try {
    const zipData = await fetchJson(`https://api.zippopotam.us/us/${zip}`);
    const place = zipData?.places?.[0];
    if (!place) return { error: true };
    result.city = place["place name"];
    result.state = place["state abbreviation"];
    lat = place.latitude;
    lon = place.longitude;
  } catch {
    return { error: true };
  }

  const aqiUrl =
    lat && lon
      ? `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=us_aqi`
      : null;

  const censusVars = "DP03_0062E,DP03_0099PE,DP03_0128PE";
  const keyParam = CONFIG.censusApiKey ? `&key=${CONFIG.censusApiKey}` : "";
  const censusUrl = `https://api.census.gov/data/${CONFIG.censusYear}/acs/acs5/profile?get=${censusVars}&for=zip%20code%20tabulation%20area:${zip}${keyParam}`;
  const cdcUrl = `https://data.cdc.gov/resource/${CONFIG.placesDataset}.json?zcta5=${zip}`;

  const [aqiOut, censusOut, cdcOut] = await Promise.allSettled([
    fetchJson(aqiUrl),
    fetchJson(censusUrl),
    fetchJson(cdcUrl)
  ]);

  if (aqiOut.status === "fulfilled" && aqiOut.value?.current?.us_aqi != null) {
    const aqi = Number(aqiOut.value.current.us_aqi);
    if (!Number.isNaN(aqi)) {
      result.raw.aqi = aqi;
      result.aqiText = aqi <= 50 ? `Good (${aqi})` : aqi <= 100 ? `Moderate (${aqi})` : `Poor (${aqi})`;
    }
  }

  if (censusOut.status === "fulfilled" && Array.isArray(censusOut.value) && censusOut.value.length > 1) {
    const row = censusOut.value[1];
    const inc = parseInt(row[0], 10);
    const unin = parseFloat(row[1]);
    const pov = parseFloat(row[2]);
    if (!Number.isNaN(inc) && inc > 0) {
      result.raw.income = inc;
      result.incomeText = `$${inc.toLocaleString()}`;
    }
    if (!Number.isNaN(unin) && unin >= 0) {
      result.raw.uninsured = unin;
      result.uninsuredText = `${unin.toFixed(1)}%`;
    }
    if (!Number.isNaN(pov) && pov >= 0) {
      result.raw.poverty = pov;
      result.povertyText = `${pov.toFixed(1)}%`;
    }
  }

  if (cdcOut.status === "fulfilled" && Array.isArray(cdcOut.value) && cdcOut.value.length > 0) {
    const row = cdcOut.value[0];
    const sm = parseFloat(row.csmoking_crudeprev);
    if (!Number.isNaN(sm)) {
      result.raw.smoking = sm;
      result.smokingText = `${sm.toFixed(1)}%`;
    }
    if (result.raw.uninsured === undefined) {
      const acc = parseFloat(row.access2_crudeprev);
      if (!Number.isNaN(acc)) {
        result.raw.uninsured = acc;
        result.uninsuredText = `${acc.toFixed(1)}%`;
      }
    }
  }

  let weighted = 0;
  let totalWeight = 0;
  for (const factor of Object.keys(EQUITY_WEIGHTS)) {
    const val = result.raw[factor];
    if (val === undefined || Number.isNaN(val)) {
      result.missing.push(factor);
      continue;
    }
    const w = EQUITY_WEIGHTS[factor];
    weighted += w * BURDEN[factor](val);
    totalWeight += w;
    result.available.push(factor);
  }

  if (totalWeight > 0) {
    const burden = weighted / totalWeight;
    result.score = Math.round(Math.max(10, Math.min(99, 100 - 90 * burden)));
  }

  result.coverage = { have: result.available.length, total: Object.keys(EQUITY_WEIGHTS).length };
  state.zipCache.set(zip, result);
  return result;
}

function updateMetricCard(name, displayVal, level) {
  const valEl = $(`eq${name}`);
  const statusEl = $(`status${name}`);
  const isNA = displayVal === "Not available";

  if (valEl) valEl.textContent = isNA ? "—" : displayVal;
  if (!statusEl) return;

  if (isNA) {
    statusEl.textContent = "Unavailable";
    statusEl.className = "metric-status is-na";
  } else if (level === "bad") {
    statusEl.textContent = "High barrier";
    statusEl.className = "metric-status is-bad";
  } else if (level === "good") {
    statusEl.textContent = "Favorable";
    statusEl.className = "metric-status is-good";
  } else {
    statusEl.textContent = "Moderate";
    statusEl.className = "metric-status is-warn";
  }
}

function initEquityDashboard() {
  const form = $("equityForm");
  const input = $("equityZipInput");
  if (!form) return;

  input.addEventListener("input", () => {
    input.value = input.value.replace(/\D/g, "").slice(0, 5);
    if (input.value.length === 5) setFieldError(input, $("equityZipError"), "");
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const zip = input.value.replace(/\D/g, "").slice(0, 5);
    input.value = zip;

    if (zip.length !== 5) {
      setFieldError(input, $("equityZipError"), "Enter a valid 5-digit US zip code.");
      input.focus();
      return;
    }

    setFieldError(input, $("equityZipError"), "");
    $("equityEmpty").hidden = true;
    $("equityError").hidden = true;
    $("equityDashboardOutput").hidden = true;
    $("equitySkeleton").hidden = false;
    $("equitySubmitBtn").disabled = true;

    const data = await fetchNationalData(zip);

    $("equitySkeleton").hidden = true;
    $("equitySubmitBtn").disabled = false;

    if (data.error) {
      $("equityError").hidden = false;
      return;
    }

    $("equityDashboardOutput").hidden = false;
    $("eqZipDisplay").textContent = `Zip code: ${zip}`;
    $("eqNeighborhoodDisplay").textContent = `${data.city}, ${data.state}`;

    const circle = $("eqScoreCircle");
    if (data.score === null) {
      circle.style.strokeDasharray = "0, 100";
      circle.style.stroke = "#94a3b8";
      $("eqScoreDisplay").textContent = "—";
    } else {
      circle.style.strokeDasharray = `${data.score}, 100`;
      $("eqScoreDisplay").textContent = String(data.score);
      circle.style.stroke = data.score >= 70 ? "#34d399" : data.score < 45 ? "#fb7185" : "#fbbf24";
    }

    const pov = data.raw.poverty;
    const aqi = data.raw.aqi;
    const inc = data.raw.income;
    const unin = data.raw.uninsured;
    const sm = data.raw.smoking;

    updateMetricCard("Poverty", data.povertyText, pov > 20 ? "bad" : pov < 10 ? "good" : "warn");
    updateMetricCard("AQI", data.aqiText, aqi > 100 ? "bad" : aqi <= 50 ? "good" : "warn");
    updateMetricCard("Income", data.incomeText, inc < 40000 ? "bad" : inc > 75000 ? "good" : "warn");
    updateMetricCard("Uninsured", data.uninsuredText, unin > 15 ? "bad" : unin < 8 ? "good" : "warn");
    updateMetricCard("Smoking", data.smokingText, sm > 20 ? "bad" : sm < 12 ? "good" : "warn");

    $("barValUnins").textContent = unin !== undefined ? data.uninsuredText : "—";
    $("barZipUnins").style.width = unin !== undefined ? `${Math.min(100, unin)}%` : "0%";
    $("barValSmoke").textContent = sm !== undefined ? data.smokingText : "—";
    $("barZipSmoke").style.width = sm !== undefined ? `${Math.min(100, sm)}%` : "0%";

    const labels = {
      poverty: "poverty rate",
      income: "median income",
      uninsured: "uninsured rate",
      smoking: "smoking rate",
      aqi: "air quality"
    };
    const facts = [];
    if (data.score !== null) {
      facts.push(
        `${data.city} has a composite equity score of ${data.score}/100 across ${data.coverage.have} of ${data.coverage.total} public indicators.`
      );
    } else {
      facts.push(`No federal indicators are currently published for ${data.city}.`);
    }
    if (aqi > 100) facts.push("Elevated air pollution increases baseline respiratory risk.");
    if (inc < 40000) facts.push("Median household income indicates financial barriers to preventive scans.");
    if (unin > 15) facts.push("High uninsured rates signal a gap in standard coverage.");
    if (pov > 20) facts.push("More than 20% of residents live below the federal poverty level.");
    if (sm > 20) facts.push("Adult smoking prevalence exceeds the 11.5% national average.");
    if (data.missing.length > 0) {
      facts.push(`Not published for this zip code: ${data.missing.map((m) => labels[m]).join(", ")}.`);
    }
    $("eqNarrative").textContent = facts.join(" ");
  });
}

/* ==========================================================================
   9. FINANCIAL TOOLS
   ========================================================================== */
function initFinancialTools() {
  const costForm = $("costCalcForm");
  const costSelect = $("costCalcInsurance");
  const costCopy = {
    uhc: {
      cost: "$0",
      badge: "UnitedHealthcare (UHC) • Commercial, Exchange & Medicare Advantage",
      explain:
        "Covers annual preventive low-dose CT (LDCT) lung screening at $0 in-network for eligible members meeting clinical criteria.",
      eligibility:
        "Ages 50–80 (Commercial/ACA) or 50–77 (Medicare Advantage); 20+ pack-year smoking history; current smoker or quit within past 15 years; asymptomatic.",
      priorAuth:
        "Prior authorization / advance notification frequently applies on UHC Commercial, Individual Exchange, and Community Plans. Initial shared decision-making counseling visit (G0296) is required or enforced.",
      billing:
        "Standard CPT 71271 with tobacco history ICD-10 (Z87.891 / F17.2). Orders lacking asymptomatic screening documentation risk diagnostic cost-sharing.",
      action:
        "Ask your clinician's office to check the UHC Provider Portal Prior Authorization tool before scheduling your scan."
    },
    anthem_bcbs: {
      cost: "$0",
      badge: "Anthem / Elevance Health & BCBS • USPSTF Grade A/B Aligned",
      explain:
        "Non-grandfathered Anthem and regional Blue Cross Blue Shield plans cover annual preventive LDCT scans at $0 copay and $0 deductible in-network.",
      eligibility:
        "Ages 50–80 (Commercial/ACA) or 50–77 (Medicare Advantage); minimum 20 pack-years; current smoker or quit within 15 years; no lung cancer symptoms.",
      priorAuth:
        "Many regional BCBS/Anthem plans require outpatient imaging prior authorization (via Availity Interactive Care Reviewer) plus a documented Shared Decision-Making visit and exact pack-year calculation.",
      billing:
        "Billed under CPT 71271 or S8032 depending on the regional plan. For out-of-state BlueCard members, your Home Blue Cross plan's medical policy governs.",
      action:
        "Call Member Services on the back of your BCBS card to verify an in-network ACR screening site and whether prior authorization is required."
    },
    aetna: {
      cost: "$0",
      badge: "Aetna (CVS Health) • Clinical Policy Bulletin 0380",
      explain:
        "Under CPB 0380, Aetna covers annual preventive LDCT lung cancer screening at $0 out-of-pocket for eligible high-risk members using in-network facilities.",
      eligibility:
        "Ages 50–80 (50–77 for Medicare Advantage); 20+ pack-years; currently smoking or quit ≤15 years ago; asymptomatic and able to undergo curative treatment.",
      priorAuth:
        "Initial Shared Decision-Making counseling visit (G0296) and written physician order required. Annual screening discontinues after 15 smoke-free years or if a life-limiting condition develops.",
      billing:
        "Requires CPT 71271 paired with tobacco/screening ICD-10 codes (Z72.0 / F17.2 / Z87.891). Diagnostic chest CT deductibles apply if active symptoms are charted.",
      action:
        "Confirm your specific employer or Medicare plan tier on Aetna.com and ensure your radiology center is in-network."
    },
    cigna: {
      cost: "$0",
      badge: "Cigna Healthcare • USPSTF Preventive Benefit",
      explain:
        "Non-grandfathered Cigna commercial and ACA plans cover annual preventive LDCT screening with $0 copay, coinsurance, or deductible in-network.",
      eligibility:
        "Ages 50–80 (50–77 for Medicare Advantage); at least 20 pack-years; current smoker or quit within the past 15 years; asymptomatic.",
      priorAuth:
        "Many Cigna employer plans route outpatient imaging prior authorization through eviCore and require a documented shared decision-making counseling visit (G0296).",
      billing:
        "CPT 71271 must be ordered strictly as asymptomatic preventive screening—reporting cough or unexplained weight loss shifts the claim to diagnostic cost-sharing.",
      action:
        "Check myCigna or call customer service to confirm whether your employer plan uses eviCore pre-certification."
    },
    humana: {
      cost: "$0",
      badge: "Humana • Medicare Advantage & Commercial Plans",
      explain:
        "Humana covers annual preventive LDCT scans at $0 copay in-network across Medicare Advantage and commercial plans when clinical criteria and ordering rules are met.",
      eligibility:
        "Ages 50–77 (Medicare Advantage) or 50–80 (Commercial); 20+ pack-years; current smoker or quit within 15 years; no symptoms of lung cancer.",
      priorAuth:
        "Initial scan requires a written order from a Shared Decision-Making counseling visit (G0296). Some plan tiers require prior authorization—check Humana.com/PAL.",
      billing:
        "Uses CPT 71271 / G0297. Subsequent annual scans still require a written order from a wellness or primary care visit with updated smoking status.",
      action:
        "Check your Evidence of Coverage (EOC) or call the number on your Humana card to find an in-network radiology center."
    },
    kaiser: {
      cost: "$0",
      badge: "Kaiser Permanente • Integrated Preventive Screening",
      explain:
        "Kaiser Permanente covers annual preventive LDCT lung screening at $0 copay, coinsurance, and deductible when ordered by your Kaiser primary care physician.",
      eligibility:
        "Ages 50–80 (50–77 for Senior Advantage); 20+ pack-years; current smoker or quit within the past 15 years; asymptomatic.",
      priorAuth:
        "Shared decision-making counseling with your Kaiser PCP is required before the first scan. Because ordering and imaging stay in-house, external prior auth delays are minimal.",
      billing:
        "Orders remain inside Kaiser's radiology network; confirm with your care team that the order is entered as a preventive LDCT screening.",
      action:
        "Message your Kaiser primary care doctor on kp.org to request a lung screening eligibility and counseling visit."
    },
    centene_ambetter: {
      cost: "$0",
      badge: "Centene / Ambetter • ACA Marketplace & Managed Medicaid",
      explain:
        "Ambetter (ACA Marketplace) and Centene managed care plans cover preventive LDCT screening at $0 in-network when USPSTF or state Medicaid rules are met.",
      eligibility:
        "Ages 50–80 (Marketplace) or state-specific Medicaid age limits; 20+ pack-years; current smoker or quit within 15 years; asymptomatic.",
      priorAuth:
        "Centene frequently delegates advanced imaging review to Evolent (formerly eviCore). Providers should check Ambetter's Pre-Auth Needed tool and document SDM (G0296).",
      billing:
        "Billed via CPT 71271 or G0297 with ICD-10 Z12.2 / Z87.891. Incomplete pack-year notes are a common cause of claim denials.",
      action:
        "Verify your radiology facility is in-network using your state Ambetter or Centene plan directory before booking."
    },
    molina: {
      cost: "$0",
      badge: "Molina Healthcare • Medicaid, Marketplace & Dual Plans",
      explain:
        "Molina covers preventive LDCT lung screening at $0 copay for Marketplace plans and covered state Medicaid programs once clinical criteria are documented.",
      eligibility:
        "Ages 50–80 (Marketplace) or state Medicaid criteria (typically 50–77 or 50–80); 20+ pack-years; quit ≤15 years ago; asymptomatic.",
      priorAuth:
        "Prior authorization rules vary by state Medicaid contract. Providers should verify CPT 71271 / G0297 using Molina's Prior Authorization LookUp Tool or Availity.",
      billing:
        "Molina Medicaid plans also include Non-Emergency Medical Transportation (NEMT) for free round-trip rides to your screening appointment.",
      action:
        "Call Molina Member Services on your ID card to confirm state coverage and arrange a free NEMT ride if needed."
    },
    private: {
      cost: "$0",
      badge: "ACA Section 2713 Mandate • Private / Employer Plans",
      explain:
        "Federal law requires all non-grandfathered private and ACA Marketplace plans to cover USPSTF-recommended preventive LDCT scans with $0 copay and $0 deductible in-network.",
      eligibility:
        "Ages 50–80; at least 20 pack-year smoking history; current smoker or quit within the past 15 years; no active lung cancer symptoms.",
      priorAuth:
        "Most commercial insurers require an in-network referral, a documented Shared Decision-Making visit, and outpatient radiology prior authorization.",
      billing:
        "Rare pre-2010 'grandfathered' employer plans may still apply deductibles or coinsurance. Always confirm the imaging site is in-network.",
      action:
        "Call the member number on your card and ask: 'Is CPT 71271 covered at $0 preventive in-network, and is prior auth required?'"
    },
    medicare: {
      cost: "$0",
      badge: "CMS NCD 210.14 • Original Medicare Part B",
      explain:
        "Original Medicare Part B pays 100% of an annual preventive LDCT lung scan with $0 copay and $0 Part B deductible when ordered after a counseling visit.",
      eligibility:
        "Ages 50–77 (strictly capped at 77 under Medicare NCD 210.14); 20+ pack-years; current smoker or quit within 15 years; asymptomatic.",
      priorAuth:
        "No commercial prior auth required, but Medicare mandates an initial Shared Decision-Making counseling visit (G0296) and a written order documenting pack-years and quit status.",
      billing:
        "Imaging center must accept Medicare assignment (CPT 71271). Follow-up diagnostic scans for abnormal findings carry standard Part B 20% coinsurance.",
      action:
        "Schedule a brief Medicare lung screening counseling visit (G0296) with your primary care provider."
    },
    medicare_advantage: {
      cost: "$0",
      badge: "Medicare Advantage (Part C) • CMS Minimum Mandate",
      explain:
        "All Medicare Advantage (HMO/PPO) plans must cover at least what Original Medicare covers—$0 preventive LDCT screening at in-network imaging centers.",
      eligibility:
        "Ages 50–77 (some plans extend coverage through age 80); 20+ pack-years; current smoker or quit within 15 years; asymptomatic.",
      priorAuth:
        "Requires initial Shared Decision-Making visit (G0296) and written order. Unlike Original Medicare, many Part C plans require HMO referrals or imaging prior authorization.",
      billing:
        "Staying strictly in-network is critical on HMO plans—out-of-network scans may be denied or billed with high cost-sharing.",
      action:
        "Check your plan's Evidence of Coverage or call Member Services to confirm an in-network ACR-accredited imaging center."
    },
    medicaid: {
      cost: "$0",
      badge: "Medicaid • Expansion & State Rules + Free NEMT Transit",
      explain:
        "ACA Medicaid Expansion plans cover USPSTF preventive LDCT at $0 copay. Most traditional state Medicaid programs also cover screening, though exact age/PA rules vary by state.",
      eligibility:
        "Ages 50–80 in Expansion & most states (a few traditional state plans cap at 55–77 or 50–77); 20+ pack-years; quit ≤15 years ago; asymptomatic.",
      priorAuth:
        "Many state Medicaid programs and Managed Care plans require prior authorization for CPT 71271 and documented tobacco-cessation counseling.",
      billing:
        "Medicaid includes Non-Emergency Medical Transportation (NEMT) for free round-trip rides to your appointment, plus free quit-smoking medications.",
      action:
        "Ask your clinic or call your state Medicaid helpline to confirm state rules and book a free NEMT ride."
    },
    tricare: {
      cost: "$0",
      badge: "TRICARE Preventive Benefit • Military & Families",
      explain:
        "TRICARE covers annual LDCT lung cancer screening as a preventive service at $0 copay and $0 cost-share when rendered by a TRICARE-authorized network provider.",
      eligibility:
        "Ages 50–80; minimum 20 pack-year smoking history; current smoker or quit within the past 15 years; asymptomatic.",
      priorAuth:
        "Requires an order from a TRICARE-authorized provider; TRICARE Prime enrollees generally need a Primary Care Manager (PCM) referral for civilian imaging.",
      billing:
        "Using a non-network provider without authorization under TRICARE Select or Prime can trigger point-of-service deductibles.",
      action:
        "Contact your Military Treatment Facility (MTF) or TRICARE regional contractor (Humana Military / TriWest) to book."
    },
    va: {
      cost: "$0",
      badge: "VA Health Care • $0 Veteran Preventive Screening",
      explain:
        "Enrolled Veterans who meet clinical screening criteria receive annual LDCT lung cancer screening at $0 copay through the VA health care system.",
      eligibility:
        "Ages 50–80; 20+ pack-years; current smoker or quit within 15 years; asymptomatic; ≥5-year life expectancy and able/willing to undergo curative treatment.",
      priorAuth:
        "Ordered directly by your VA primary care team after shared decision-making; VA Community Care referrals require pre-approval when scanned outside a VA facility.",
      billing:
        "No VA copayment applies for eligible preventive lung screening. Ask your VA provider about PACT Act toxic exposure screening too.",
      action:
        "Message your VA Primary Care team on My HealtheVet or ask at your next VA appointment for an LDCT order."
    },
    uninsured: {
      cost: "Sliding scale",
      badge: "Uninsured / Self-Pay • FQHC & Hospital Charity Guide",
      explain:
        "Standard cash-pay LDCT scans typically run $200 to $1,000, but Federally Qualified Health Centers (FQHCs) and hospital charity programs often lower costs to $0–$50.",
      eligibility:
        "Clinical eligibility follows USPSTF guidelines (ages 50–80, 20+ pack-years, current or quit ≤15 years). FQHCs serve patients regardless of insurance or income.",
      priorAuth:
        "No insurance prior authorization needed—only a clinic referral order. Many ACR-accredited hospitals offer grant-funded free screening vouchers for uninsured adults.",
      billing:
        "Ask upfront for the 'self-pay preventive LDCT cash bundle' (often $150–$350) instead of standard hospital chargemaster billing.",
      action:
        "Find a local FQHC at findahealthcenter.hrsa.gov or ask a hospital financial counselor for Lung Screening Charity Care."
    }
  };

  const renderCoverageDetails = (val) => {
    const info = costCopy[val];
    if (!info) return;
    $("costResult").hidden = false;
    $("costAmount").textContent = info.cost;
    $("costProviderBadge").textContent = info.badge;
    $("costExplanation").textContent = info.explain;
    $("costEligibility").textContent = info.eligibility;
    $("costPriorAuth").textContent = info.priorAuth;
    $("costBilling").textContent = info.billing;
    $("costAction").textContent = info.action;
  };

  if (costForm) {
    costForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = costSelect.value;
      if (!val || !costCopy[val]) {
        setFieldError(costSelect, $("costCalcError"), "Select an insurance provider or coverage program first.");
        costSelect.focus();
        return;
      }
      setFieldError(costSelect, $("costCalcError"), "");
      renderCoverageDetails(val);
    });

    costSelect.addEventListener("change", () => {
      if (costSelect.value && costCopy[costSelect.value]) {
        setFieldError(costSelect, $("costCalcError"), "");
        if (!$("costResult").hidden) {
          renderCoverageDetails(costSelect.value);
        }
      }
    });
  }

  const wageForm = $("wageCalcForm");
  const calcWages = () => {
    const hourly = Math.max(0, parseFloat($("wageHourly").value) || 0);
    const hours = Math.max(0, parseFloat($("wageHours").value) || 0);
    const total = hourly * hours;
    $("lostWagesTotal").textContent = `$${total.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  };

  if (wageForm) {
    $("wageHourly").addEventListener("input", calcWages);
    $("wageHours").addEventListener("input", calcWages);
    wageForm.addEventListener("submit", (e) => {
      e.preventDefault();
      calcWages();
    });
    calcWages();
  }
}

/* ==========================================================================
   10. LUNGCOACH (CLOUDFLARE WORKER + FLOATING WIDGET + FULL TAB)
   ========================================================================== */
function appendChatMessage(type, text) {
  const thread = $("chatThread");
  const msg = document.createElement("div");
  msg.className = `chat-message chat-message-${type}`;
  const p = document.createElement("p");
  p.textContent = text;
  msg.append(p);
  thread.append(msg);
  thread.scrollTop = thread.scrollHeight;
  return msg;
}

function appendWidgetMessage(type, text) {
  const container = $("ai-chat-messages");
  if (!container) return null;
  const div = document.createElement("div");
  div.className = `ai-msg ${type === "user" ? "ai-user" : type === "error" ? "ai-bot-error" : "ai-bot"}`;
  div.textContent = text;
  container.append(div);
  container.scrollTop = container.scrollHeight;
  return div;
}

function buildLungCoachFallback(message, riskCtx) {
  const q = message.toLowerCase();
  const ctxPrefix =
    riskCtx && typeof riskCtx.riskPct === "number"
      ? `Based on your saved LungIQ estimate (${riskCtx.riskPct.toFixed(1)}% 6-year risk, ${riskCtx.packYears || 0} pack-years): `
      : "";

  if (q.includes("eligib") || q.includes("qualif") || q.includes("age") || q.includes("pack")) {
    return `${ctxPrefix}USPSTF 2021 guidelines recommend annual low-dose CT (LDCT) lung screening for adults ages 50–80 (50–77 for Original Medicare Part B) who have at least a 20 pack-year smoking history, currently smoke or quit within the last 15 years, and have no current symptoms.`;
  }
  if (q.includes("cost") || q.includes("copay") || q.includes("pay") || q.includes("insur") || q.includes("medicare") || q.includes("medicaid")) {
    return `${ctxPrefix}Eligible preventive LDCT scans are $0 copay and $0 deductible under Medicare Part B (50–77), Medicaid Expansion, and non-grandfathered ACA/employer plans when ordered in-network after a counseling visit (G0296). Uninsured patients can access sliding-scale or $0 referrals through FQHCs (findahealthcenter.hrsa.gov).`;
  }
  if (q.includes("clinic") || q.includes("free") || q.includes("near") || q.includes("fqhc") || q.includes("ride") || q.includes("transit")) {
    return "You can find ACR-accredited screening centers via the ACR Locator (acr.org) and sliding-scale or $0 clinics at findahealthcenter.hrsa.gov. If you have Medicaid, call the number on your card to book free Non-Emergency Medical Transportation (NEMT) rides.";
  }
  if (q.includes("quit") || q.includes("smok")) {
    return "Free coaching and mailed nicotine replacement are available 24/7 by calling 1-800-QUIT-NOW (1-800-784-8669) or visiting Smokefree.gov.";
  }
  return `${ctxPrefix}Annual low-dose CT screening takes ~10 minutes with no needles and raises Stage I 5-year survival above 80%. Use the Risk Calculator for your PLCOm2012 score or the Financial Guide to check your insurer's coverage rules.`;
}

async function requestLungCoachReply(message) {
  state.chatHistory.push({ role: "user", content: message });
  state.tracking.aiMsgCount += 1;
  sendTrackingUpdate();

  if (typeof window.LUNGCOACH_HANDLER === "function") {
    const reply = String(await window.LUNGCOACH_HANDLER(message, state.chatHistory, state.userRiskData));
    state.chatHistory.push({ role: "assistant", content: reply });
    return { reply, fromFallback: false };
  }

  if (!CONFIG.lungCoachEndpoint) {
    throw new Error("LungCoach endpoint is not configured.");
  }

  try {
    const res = await fetch(CONFIG.lungCoachEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message })
    });
    const data = await res.json().catch(() => ({}));
    const rawReply = data.reply || data.response || data.answer;
    if (!res.ok || !rawReply) {
      throw new Error(rawReply || `HTTP ${res.status}`);
    }
    const reply = String(rawReply);
    state.chatHistory.push({ role: "assistant", content: reply });
    return { reply, fromFallback: false };
  } catch (err) {
    console.warn("[LungCoach] Live worker error:", err);
    const fallback = buildLungCoachFallback(message, state.userRiskData);
    const reply = `(Offline LungIQ guide — live AI worker error) ${fallback}`;
    state.chatHistory.push({ role: "assistant", content: reply });
    return { reply, fromFallback: true };
  }
}

function initFloatingChatWidget() {
  const launcher = $("ai-chat-btn");
  const box = $("ai-chat-box");
  const closeBtn = $("ai-chat-close");
  const form = $("ai-chat-form");
  const input = $("ai-chat-input");
  const sendBtn = $("ai-chat-send");
  if (!launcher || !box || !form || !input) return;

  const setOpen = (open) => {
    box.hidden = !open;
    launcher.setAttribute("aria-expanded", String(open));
    if (open) input.focus();
  };

  launcher.addEventListener("click", () => setOpen(box.hidden));
  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      setOpen(false);
      launcher.focus();
    });
  }

  box.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-widget-suggestion]");
    if (!chip) return;
    input.value = chip.dataset.widgetSuggestion;
    form.requestSubmit();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const message = input.value.trim();
    if (!message) return;

    appendWidgetMessage("user", message);
    input.value = "";
    if (sendBtn) sendBtn.disabled = true;
    const thinking = appendWidgetMessage("bot", "Thinking...");

    try {
      const { reply } = await requestLungCoachReply(message);
      if (thinking) thinking.textContent = reply;
    } catch {
      if (thinking) {
        thinking.className = "ai-msg ai-bot-error";
        thinking.textContent = "Unable to reach LungCoach right now. Please try again.";
      }
    } finally {
      if (sendBtn) sendBtn.disabled = false;
      const container = $("ai-chat-messages");
      if (container) container.scrollTop = container.scrollHeight;
    }
  });
}

function initLungCoach() {
  initFloatingChatWidget();

  const form = $("chatForm");
  const input = $("chatInput");
  const sendBtn = $("chatSendBtn");
  const countEl = $("chatCharCount");
  const statusEl = $("chatStatus");
  const clearBtn = $("clearChatBtn");
  if (!form) return;

  const syncCounter = () => {
    const len = input.value.length;
    countEl.textContent = `${len}/500`;
    sendBtn.disabled = input.value.trim().length === 0;
  };

  input.addEventListener("input", syncCounter);

  $("suggestionChips").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-suggestion]");
    if (!chip) return;
    input.value = chip.dataset.suggestion;
    syncCounter();
    form.requestSubmit();
  });

  clearBtn.addEventListener("click", () => {
    state.chatHistory = [];
    const thread = $("chatThread");
    thread.textContent = "";
    const intro = document.createElement("div");
    intro.className = "chat-message chat-message-system";
    intro.id = "chatEmptyState";
    const p = document.createElement("p");
    p.textContent = "Ask a question about lung cancer risk, LDCT screening, coverage rules, or nearby clinics.";
    intro.append(p);
    thread.append(intro);
    statusEl.hidden = true;
    input.focus();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const message = input.value.trim();
    if (!message) return;

    appendChatMessage("user", message);
    input.value = "";
    syncCounter();

    statusEl.hidden = false;
    statusEl.textContent = "LungCoach is replying...";
    try {
      const { reply } = await requestLungCoachReply(message);
      statusEl.hidden = true;
      appendChatMessage("ai", reply);
    } catch {
      statusEl.hidden = true;
      appendChatMessage("error", "Connection to LungCoach failed. Check the API endpoint and try again.");
    }
  });
}

/* ==========================================================================
   11. REAL COMMUNITY TOOLKIT PDFs
   ========================================================================== */
const TOOLKIT_PDFS = {
  barbershop: {
    path: "kits/lungiq-barbershop-salon-kit.pdf",
    filename: "LungIQ-Barbershop-Salon-Kit.pdf"
  },
  church: {
    path: "kits/lungiq-faith-community-guide.pdf",
    filename: "LungIQ-Faith-Community-Guide.pdf"
  },
  school: {
    path: "kits/lungiq-schools-staff-kit.pdf",
    filename: "LungIQ-Schools-Staff-Kit.pdf"
  },
  publicspaces: {
    path: "kits/lungiq-public-spaces-poster.pdf",
    filename: "LungIQ-Public-Spaces-Poster.pdf"
  },
  factsheet: {
    path: "kits/lungiq-advocacy-fact-sheet.pdf",
    filename: "LungIQ-Advocacy-Fact-Sheet.pdf"
  }
};

function downloadToolkit(type, triggerEl) {
  const pdf = TOOLKIT_PDFS[type];
  if (!pdf) return;

  if (!state.tracking.downloads.includes(type)) {
    state.tracking.downloads.push(type);
    sendTrackingUpdate();
  }

  // Native <a> links handle download/preview directly; fallback for programmatic calls
  if (!triggerEl || triggerEl.tagName !== "A") {
    const link = document.createElement("a");
    link.href = pdf.path;
    link.download = pdf.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
}

/* ==========================================================================
   12. BOOTSTRAP
   ========================================================================== */
document.addEventListener("DOMContentLoaded", () => {
  initNavigation();
  initCalculator();
  initSmsForm();
  initEquityDashboard();
  initFinancialTools();
  initLungCoach();
  syncRetakePrompt();
  updateFormProgress();
});