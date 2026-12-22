// Free private-server mod — independent implementation (v0.2).
// No external dependencies; runs as a single script in a Frida-compatible runtime.

const SETTINGS_FILE = "settings.local.json";
const SCHEMA_VERSION = 1;
const LOG_ENABLED = false;

function log() {
  if (!LOG_ENABLED) return;
  const args = Array.prototype.slice.call(arguments);
  console.log.apply(console, ["[mod]"].concat(args));
}

// ---------------------------------------------------------------------------
// Feature catalogue (matches roadmap.md)
// ---------------------------------------------------------------------------
const CATALOG = [
  // UI / menu
  { id: "ui.menu", category: "UI", title: "Floating Menu", type: "bool", default: true, status: "ready", description: "Draggable in-game panel." },
  { id: "ui.button", category: "UI", title: "Show Menu Button", type: "bool", default: true, status: "ready", description: "Small floating toggle handle." },
  { id: "ui.opacity", category: "UI", title: "Menu Opacity", type: "slider", default: 85, min: 20, max: 100, step: 5, status: "ready", description: "Background opacity of the menu panel." },

  // Combat assist
  { id: "aim.bot", category: "Combat", title: "Aimbot", type: "bool", default: false, status: "ready", description: "Drags the attack stick toward the best enemy and releases to fire." },
  { id: "aim.range", category: "Combat", title: "Aim Range", type: "slider", default: 900, min: 300, max: 1400, step: 50, status: "ready", description: "Maximum target distance in world units." },
  { id: "aim.priority", category: "Combat", title: "Target Priority", type: "slider", default: 0, min: 0, max: 2, step: 1, status: "ready", description: "0 nearest, 1 lowest HP, 2 smallest angle." },
  { id: "aim.jitter", category: "Combat", title: "Aim Jitter (deg)", type: "slider", default: 2, min: 0, max: 8, step: 1, status: "ready", description: "Random angular spread added to each shot." },
  { id: "aim.delay", category: "Combat", title: "Fire Delay (ms)", type: "slider", default: 650, min: 350, max: 1500, step: 50, status: "ready", description: "Minimum time between attack gestures." },
  { id: "auto.dodge", category: "Combat", title: "Auto Dodge", type: "bool", default: false, status: "ready", description: "Moves the movement stick away from incoming projectiles." },
  { id: "auto.dodgeRadius", category: "Combat", title: "Dodge Radius", type: "slider", default: 220, min: 120, max: 360, step: 20, status: "ready", description: "Projectile miss distance that triggers a dodge." },
  { id: "auto.dodgeHold", category: "Combat", title: "Dodge Hold (ms)", type: "slider", default: 140, min: 80, max: 300, step: 10, status: "ready", description: "How long the dodge gesture stays down." },
  { id: "auto.dodgeCooldown", category: "Combat", title: "Dodge Cooldown (ms)", type: "slider", default: 220, min: 120, max: 500, step: 20, status: "ready", description: "Minimum time between dodge gestures." },
  { id: "auto.dodgeEnemy", category: "Combat", title: "Dodge Enemy Aim", type: "bool", default: true, status: "ready", description: "Also strafe when a close enemy is facing you." },

  // HUD
  { id: "hud.fps", category: "HUD", title: "FPS Counter", type: "bool", default: true, status: "ready", description: "Render frames per second." },
  { id: "hud.timer", category: "HUD", title: "Session Timer", type: "bool", default: true, status: "ready", description: "Elapsed mod-session time." }
];

const byId = {};
for (const f of CATALOG) {
  if (byId[f.id]) throw new Error("duplicate feature id: " + f.id);
  byId[f.id] = f;
}

function cloneDefaults() {
  const enabled = {};
  const values = {};
  for (const f of CATALOG) {
    if (f.type === "bool") enabled[f.id] = !!f.default;
    else values[f.id] = f.default;
  }
  return { version: SCHEMA_VERSION, enabled, values };
}

function clamp(f, v) {
  if (f.type === "slider") {
    let x = Math.round((v - f.min) / f.step) * f.step + f.min;
    if (x < f.min) x = f.min;
    if (x > f.max) x = f.max;
    return x;
  }
  if (f.type === "color") return Math.floor(v) >>> 0;
  return v;
}

// ---------------------------------------------------------------------------
// Storage + config
// ---------------------------------------------------------------------------
function documentsDir() {
  if (typeof ObjC !== "undefined" && ObjC.classes.NSFileManager) {
    const urls = ObjC.classes.NSFileManager.defaultManager().URLsForDirectory_inDomains_(9, 1);
    return urls.objectAtIndex_(0).path().toString();
  }
  return ".";
}

function makeFileStore(dir) {
  const path = dir + "/" + SETTINGS_FILE;
  let mem = null;
  const hasFileApi = typeof File !== "undefined";
  return {
    path: path,
    read() {
      if (hasFileApi) {
        try { return File.readAllText(path); } catch (e) { return null; }
      }
      return mem;
    },
    write(text) {
      if (hasFileApi) {
        const tmp = path + ".tmp";
        try {
          const f = new File(tmp, "w");
          f.write(text);
          f.close();
          const rename = new NativeFunction(Module.getGlobalExportByName("rename"), "int", ["pointer", "pointer"]);
          rename(Memory.allocUtf8String(tmp), Memory.allocUtf8String(path));
        } catch (e) {
          try {
            const f2 = new File(path, "w");
            f2.write(text);
            f2.close();
          } catch (e2) { log("config write failed", String(e2)); }
        }
      } else {
        mem = text;
      }
    }
  };
}

class ConfigStore {
  constructor(store) {
    this.store = store;
    this.state = cloneDefaults();
    this.handlers = {};
  }

  load() {
    const raw = this.store.read();
    if (!raw) return;
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return; }
    if (!parsed || typeof parsed !== "object") return;
    const defaults = cloneDefaults();
    for (const id of Object.keys(defaults.enabled)) {
      if (parsed.enabled && typeof parsed.enabled[id] === "boolean") {
        defaults.enabled[id] = parsed.enabled[id];
      }
    }
    for (const id of Object.keys(defaults.values)) {
      const v = parsed.values ? parsed.values[id] : undefined;
      if (typeof v === "number" && isFinite(v)) {
        defaults.values[id] = clamp(byId[id], v);
      }
    }
    this.state = defaults;
  }

  save() { this.store.write(JSON.stringify(this.state)); }

  reset() { this.state = cloneDefaults(); this.save(); }

  setEnabled(id, enabled) {
    if (!byId[id] || byId[id].type !== "bool") return false;
    const next = !!enabled;
    this.state.enabled[id] = next;
    this.save();
    if (this.handlers[id]) {
      try { this.handlers[id](next); } catch (e) { log("handler error", String(e)); }
    }
    return true;
  }

  setValue(id, value) {
    const f = byId[id];
    if (!f || f.type === "bool") return false;
    if (typeof value !== "number" || !isFinite(value)) return false;
    this.state.values[id] = clamp(f, value);
    this.save();
    if (this.handlers[id]) {
      try { this.handlers[id](this.state.values[id]); } catch (e) { log("handler error", String(e)); }
    }
    return true;
  }

  registerHandler(id, fn) {
    if (!byId[id] || typeof fn !== "function") return false;
    this.handlers[id] = fn;
    return true;
  }
}

// ---------------------------------------------------------------------------
// Runtime + UIKit menu (only active when ObjC is available)
// ---------------------------------------------------------------------------
class Runtime {
  constructor(configStore) {
    this.config = configStore;
    this.startedAt = Date.now();
    this.fps = 0;
    this.frameCount = 0;
    this.lastFrameSample = 0;
    this.visible = false;
    this.menuAvailable = false;
    this.disposed = false;
    this.objc = typeof ObjC !== "undefined" && !!ObjC.classes;

    this.proxyPtr = null;
    this.target = null;
    this.window = null;
    this.panel = null;
    this.toggleButton = null;
    this.displayLink = null;
    this.timer = null;
    this.fpsLabel = null;
    this.timerLabel = null;
    this.switchRefs = [];
    this.sliderRefs = [];
    this.rowLabels = {};
    this.core = null;
    this.combatTimer = null;
    this.aimBusy = false;
    this.dodgeBusy = false;
    this.lastAimAt = 0;
    this.lastDodgeAt = 0;
    this.aimTargetId = null;
    this.aimSwitchUntil = 0;
  }

  scheduleMain(fn) {
    if (this.objc && typeof ObjC.schedule === "function") {
      try {
        ObjC.schedule(ObjC.mainQueue, fn);
        return;
      } catch (e) {
        log("ObjC.schedule failed", String(e));
      }
    }
    fn();
  }

  init() {
    this.registerHandlers();
    if (typeof lemodcore !== "undefined") {
      try {
        this.core = new lemodcore.FeatureKernel(this.config);
      } catch (e) {
        this.core = null;
        log("core init failed", String(e));
      }
    }
    this.syncCombat();
    if (!this.objc) return;
    this.scheduleMain(() => {
      if (this.disposed) return;
      try { this.buildUi(); } catch (e) { log("buildUi failed", String(e)); this.teardownUi(); }
    });
  }

  registerHandlers() {
    this.config.registerHandler("ui.menu", (enabled) => {
      this.scheduleMain(() => { this.setVisible(!!enabled); });
    });
    this.config.registerHandler("ui.button", (enabled) => {
      this.scheduleMain(() => {
        if (this.toggleButton) this.toggleButton.setHidden_(!enabled);
      });
    });
    this.config.registerHandler("ui.opacity", () => {
      this.scheduleMain(() => this.applyOpacity());
    });
    this.config.registerHandler("hud.fps", () => {
      this.scheduleMain(() => this.refreshHudLabels());
    });
    this.config.registerHandler("hud.timer", () => {
      this.scheduleMain(() => this.refreshHudLabels());
    });
    this.config.registerHandler("aim.bot", () => this.syncCombat());
    this.config.registerHandler("auto.dodge", () => this.syncCombat());
    this.config.registerHandler("auto.dodgeEnemy", () => this.syncCombat());
  }

  syncCombat() {
    const on = !!this.config.state.enabled["aim.bot"] || !!this.config.state.enabled["auto.dodge"];
    if (on && !this.combatTimer && typeof setInterval !== "undefined") {
      this.combatTimer = setInterval(() => this.combatTick(), 50);
    } else if (!on && this.combatTimer) {
      clearInterval(this.combatTimer);
      this.combatTimer = null;
      if (typeof LeModTouch !== "undefined") { try { LeModTouch.cancelAll(); } catch (e) {} }
      this.aimBusy = false;
      this.dodgeBusy = false;
    }
  }

  combatConfig() {
    const v = this.config.state.values;
    const e = this.config.state.enabled;
    return {
      aimEnabled: !!e["aim.bot"],
      dodgeEnabled: !!e["auto.dodge"],
      dodgeEnemy: !!e["auto.dodgeEnemy"],
      range: v["aim.range"],
      priority: v["aim.priority"],
      jitter: v["aim.jitter"],
      fireDelay: v["aim.delay"],
      dodgeRadius: v["auto.dodgeRadius"],
      dodgeHold: v["auto.dodgeHold"],
      dodgeCooldown: v["auto.dodgeCooldown"]
    };
  }

  sticks(screen) {
    const w = screen.w, h = screen.h;
    const landscape = w > h;
    return landscape
      ? { move: { x: w * 0.17, y: h * 0.72 }, aim: { x: w * 0.83, y: h * 0.70 }, radius: Math.min(w, h) * 0.10 }
      : { move: { x: w * 0.20, y: h * 0.80 }, aim: { x: w * 0.80, y: h * 0.80 }, radius: Math.min(w, h) * 0.11 };
  }

  combatTick() {
    if (this.disposed || this.combatTimer === null) return;
    if (typeof LeModWorld === "undefined" || typeof LeModTouch === "undefined" || typeof LeModCombat === "undefined") return;
    const cfg = this.combatConfig();
    if (!cfg.aimEnabled && !cfg.dodgeEnabled) return;
    if (!LeModTouch.probe()) return;
    const now = Date.now();
    if (!LeModWorld.resolve(false)) return;
    const snap = LeModWorld.read();
    if (!snap.ok || !snap.self || !snap.actors.length) return;
    const screen = snap.screen;
    const sticks = this.sticks(screen);
    const self = snap.self;

    if (cfg.aimEnabled && !this.aimBusy && now - this.lastAimAt >= cfg.fireDelay) {
      const target = LeModCombat.pickAimTarget(self, snap.actors, {
        range: cfg.range,
        priority: cfg.priority,
        currentTargetId: this.aimTargetId,
        switchLockUntil: this.aimSwitchUntil,
        now: now
      }, null);
      if (target) {
        if (this.aimTargetId !== target.id) {
          this.aimTargetId = target.id;
          this.aimSwitchUntil = now + 650;
        }
        const point = LeModCombat.predictAimPoint(self, target, 1200, { lead: 0.5, maxLead: 280 });
        const jitterRad = cfg.jitter * Math.PI / 180;
        const dir = LeModCombat.aimDirection(self, point, jitterRad, Math.random);
        const dx = dir.x * sticks.radius * 0.9;
        const dy = -dir.y * sticks.radius * 0.9;
        const hold = 380 + Math.floor(Math.random() * 220);
        this.aimBusy = true;
        this.lastAimAt = now + Math.floor(Math.random() * 80);
        const ok = LeModTouch.gesture(sticks.aim.x, sticks.aim.y, dx, dy, hold, 5, () => {
          this.aimBusy = false;
          this.lastAimAt = Date.now() + 40 + Math.floor(Math.random() * 100);
        });
        if (!ok) this.aimBusy = false;
      }
    }

    if (cfg.dodgeEnabled && !this.dodgeBusy && now - this.lastDodgeAt >= cfg.dodgeCooldown) {
      const dodgeCfg = { radius: cfg.dodgeRadius, horizon: 0.9, enemyRange: 750 };
      let vec = LeModCombat.computeDodge(self, snap.projectiles, dodgeCfg);
      if (!vec && cfg.dodgeEnemy) vec = LeModCombat.computeEnemyDodge(self, snap.actors, dodgeCfg);
      if (vec) {
        const dx = vec.x * sticks.radius * 0.8;
        const dy = -vec.y * sticks.radius * 0.8;
        const hold = cfg.dodgeHold + Math.floor(Math.random() * 40);
        this.dodgeBusy = true;
        this.lastDodgeAt = now + Math.floor(Math.random() * 30);
        const ok = LeModTouch.gesture(sticks.move.x, sticks.move.y, dx, dy, hold, 4, () => {
          this.dodgeBusy = false;
          this.lastDodgeAt = Date.now() + 20 + Math.floor(Math.random() * 40);
        });
        if (!ok) this.dodgeBusy = false;
      }
    }
  }

  // ---- UIKit construction (main thread only) ----
  buildUi() {
    if (!this.objc || this.window) return;
    const O = ObjC.classes;
    const sel = (s) => ObjC.selector(s);
    const proxyPtr = ObjC.registerProxy({
      methods: {
        "onFrame:": {
          retType: "void", argTypes: ["id"],
          callback: () => this.onFrame()
        },
        "onTimer:": {
          retType: "void", argTypes: ["id"],
          callback: () => this.onSlowTimer()
        },
        "onSwitch:": {
          retType: "void", argTypes: ["id"],
          callback: (self, s, senderPtr) => {
            try {
              const sender = new ObjC.Object(senderPtr);
              const tag = sender.tag();
              const ref = this.switchRefs[tag];
              if (!ref) return;
              this.config.setEnabled(ref.id, !!sender.isOn());
            } catch (e) { log("onSwitch error", String(e)); }
          }
        },
        "onSlider:": {
          retType: "void", argTypes: ["id"],
          callback: (self, s, senderPtr) => {
            try {
              const sender = new ObjC.Object(senderPtr);
              const tag = sender.tag();
              const ref = this.sliderRefs[tag];
              if (!ref) return;
              this.config.setValue(ref.id, Number(sender.value()));
              const v = this.config.state.values[ref.id];
              if (ref.label) ref.label.setText_(ref.title + ": " + v);
            } catch (e) { log("onSlider error", String(e)); }
          }
        },
        "onToggleMenu:": {
          retType: "void", argTypes: ["id"],
          callback: () => {
            try { this.setVisible(!this.visible); } catch (e) { log("onToggleMenu error", String(e)); }
          }
        },
        "onPan:": {
          retType: "void", argTypes: ["id"],
          callback: (self, s, panPtr) => {
            try {
              const pan = new ObjC.Object(panPtr);
              const header = pan.view();
              const panel = header.superview();
              const tr = pan.translationInView_(panel);
              const fr = panel.frame();
              panel.setFrame_([fr.origin.x + tr.x, fr.origin.y + tr.y, fr.size.width, fr.size.height]);
              pan.setTranslation_inView_([0, 0], panel);
            } catch (e) { log("onPan error", String(e)); }
          }
        }
      }
    });
    this.proxyPtr = proxyPtr;
    this.target = new ObjC.Object(proxyPtr);
    this.target.retain();

    const screen = O.UIScreen.mainScreen().bounds();
    const sw = screen.size.width;
    const sh = screen.size.height;
    const pw = Math.min(340, sw - 20);
    const ph = Math.min(500, sh - 100);
    const px = (sw - pw) / 2;
    const py = Math.max(40, (sh - ph) / 2);

    const clear = O.UIColor.clearColor();
    const window = O.UIWindow.alloc().initWithFrame_(screen);
    window.setBackgroundColor_(clear);
    window.setWindowLevel_(3000);
    const vc = O.UIViewController.alloc().init();
    window.setRootViewController_(vc);
    window.setHidden_(false);
    this.window = window;

    const panel = O.UIView.alloc().initWithFrame_([px, py, pw, ph]);
    panel.setBackgroundColor_(O.UIColor.colorWithRed_green_blue_alpha_(0.07, 0.08, 0.11, 0.94));
    panel.layer().setCornerRadius_(12);
    panel.layer().setMasksToBounds_(true);
    this.panel = panel;
    window.addSubview_(panel);

    // Header
    const headerH = 42;
    const header = O.UIView.alloc().initWithFrame_([0, 0, pw, headerH]);
    header.setBackgroundColor_(O.UIColor.colorWithRed_green_blue_alpha_(0.13, 0.15, 0.21, 0.96));
    panel.addSubview_(header);
    const pan = O.UIPanGestureRecognizer.alloc().initWithTarget_action_(this.target, sel("onPan:"));
    header.addGestureRecognizer_(pan);

    const title = O.UILabel.alloc().initWithFrame_([12, 8, 80, 26]);
    title.setText_("Menu");
    title.setTextColor_(O.UIColor.colorWithRed_green_blue_alpha_(0.95, 0.96, 1.0, 1.0));
    title.setFont_(O.UIFont.boldSystemFontOfSize_(15));
    header.addSubview_(title);

    const fpsLabel = O.UILabel.alloc().initWithFrame_([90, 8, 80, 26]);
    fpsLabel.setText_("FPS: --");
    fpsLabel.setTextColor_(O.UIColor.colorWithRed_green_blue_alpha_(0.65, 0.78, 0.95, 1.0));
    fpsLabel.setFont_(O.UIFont.systemFontOfSize_(11));
    header.addSubview_(fpsLabel);
    this.fpsLabel = fpsLabel;

    const timerLabel = O.UILabel.alloc().initWithFrame_([170, 8, 100, 26]);
    timerLabel.setText_("00:00");
    timerLabel.setTextColor_(O.UIColor.colorWithRed_green_blue_alpha_(0.65, 0.78, 0.95, 1.0));
    timerLabel.setFont_(O.UIFont.monospacedDigitSystemFontOfSize_weight_(11, 0));
    header.addSubview_(timerLabel);
    this.timerLabel = timerLabel;

    const closeBtn = O.UIButton.alloc().initWithFrame_([pw - 40, 5, 32, 32]);
    closeBtn.setTitle_forState_("x", 0);
    closeBtn.setTitleColor_forState_(O.UIColor.colorWithRed_green_blue_alpha_(0.95, 0.55, 0.55, 1.0), 0);
    closeBtn.titleLabel().setFont_(O.UIFont.boldSystemFontOfSize_(16));
    closeBtn.addTarget_action_forControlEvents_(this.target, sel("onToggleMenu:"), 1 << 6);
    header.addSubview_(closeBtn);
    this.closeButton = closeBtn;

    // Scrollable feature list
    const scroll = O.UIScrollView.alloc().initWithFrame_([0, headerH, pw, ph - headerH]);
    scroll.setBackgroundColor_(clear);
    scroll.setShowsVerticalScrollIndicator_(true);
    panel.addSubview_(scroll);

    const content = O.UIView.alloc().initWithFrame_([0, 0, pw, 1]);
    content.setBackgroundColor_(clear);
    scroll.addSubview_(content);

    const textColor = O.UIColor.colorWithRed_green_blue_alpha_(0.90, 0.92, 0.97, 1.0);
    const dimColor = O.UIColor.colorWithRed_green_blue_alpha_(0.60, 0.66, 0.78, 1.0);
    const accent = O.UIColor.colorWithRed_green_blue_alpha_(0.42, 0.66, 0.98, 1.0);
    let y = 8;
    let lastCat = null;
    let switchIdx = 0;
    let sliderIdx = 0;

    for (const f of CATALOG) {
      if (f.id === "ui.menu" || f.id === "ui.button") continue; // menu chrome itself
      if (f.category !== lastCat) {
        lastCat = f.category;
        const catLabel = O.UILabel.alloc().initWithFrame_([12, y, pw - 24, 20]);
        catLabel.setText_(f.category.toUpperCase());
        catLabel.setTextColor_(accent);
        catLabel.setFont_(O.UIFont.boldSystemFontOfSize_(10));
        content.addSubview_(catLabel);
        y += 24;
      }
      if (f.type === "bool") {
        const label = O.UILabel.alloc().initWithFrame_([12, y, pw - 78, 30]);
        label.setText_(f.title);
        label.setTextColor_(textColor);
        label.setFont_(O.UIFont.systemFontOfSize_(12));
        label.setAdjustsFontSizeToFitWidth_(true);
        content.addSubview_(label);

        const sw = O.UISwitch.alloc().initWithFrame_([pw - 62, y + 1, 51, 31]);
        sw.setOn_animated_(!!this.config.state.enabled[f.id], false);
        sw.setTag_(switchIdx);
        sw.setOnTintColor_(accent);
        sw.addTarget_action_forControlEvents_(this.target, sel("onSwitch:"), 4096);
        content.addSubview_(sw);
        this.switchRefs[switchIdx] = { id: f.id, view: sw, label: label };
        switchIdx++;
        y += 36;
      } else if (f.type === "slider") {
        const label = O.UILabel.alloc().initWithFrame_([12, y, pw - 24, 22]);
        const cur = this.config.state.values[f.id];
        label.setText_(f.title + ": " + cur);
        label.setTextColor_(textColor);
        label.setFont_(O.UIFont.systemFontOfSize_(12));
        content.addSubview_(label);

        const sl = O.UISlider.alloc().initWithFrame_([12, y + 24, pw - 24, 28]);
        sl.setMinimumValue_(f.min);
        sl.setMaximumValue_(f.max);
        sl.setValue_animated_(cur, false);
        sl.setMinimumTrackTintColor_(accent);
        sl.setTag_(sliderIdx);
        sl.addTarget_action_forControlEvents_(this.target, sel("onSlider:"), 4096);
        content.addSubview_(sl);
        this.sliderRefs[sliderIdx] = { id: f.id, view: sl, label: label, title: f.title };
        sliderIdx++;
        y += 56;
      }
    }
    const contentH = y + 10;
    content.setFrame_([0, 0, pw, contentH]);
    scroll.setContentSize_([pw, contentH]);
    this.content = content;

    // Toggle handle
    const handle = O.UIButton.alloc().initWithFrame_([sw - 54, 88, 44, 44]);
    handle.setTitle_forState_("M", 0);
    handle.setTitleColor_forState_(O.UIColor.colorWithRed_green_blue_alpha_(0.96, 0.96, 1.0, 1.0), 0);
    handle.setBackgroundColor_(O.UIColor.colorWithRed_green_blue_alpha_(0.10, 0.12, 0.18, 0.80));
    handle.layer().setCornerRadius_(22);
    handle.titleLabel().setFont_(O.UIFont.boldSystemFontOfSize_(17));
    handle.addTarget_action_forControlEvents_(this.target, sel("onToggleMenu:"), 1 << 6);
    window.addSubview_(handle);
    this.toggleButton = handle;

    this.menuAvailable = true;
    this.applyOpacity();
    this.setVisible(!!this.config.state.enabled["ui.menu"]);
    if (this.toggleButton) this.toggleButton.setHidden_(!this.config.state.enabled["ui.button"]);
    this.startFrameUpdates();
  }

  applyOpacity() {
    if (!this.panel || !this.objc) return;
    const val = this.config.state.values["ui.opacity"];
    const alpha = Math.max(0.2, Math.min(1, val / 100));
    this.panel.setBackgroundColor_(ObjC.classes.UIColor.colorWithRed_green_blue_alpha_(0.07, 0.08, 0.11, alpha));
  }

  setVisible(v) {
    this.visible = !!v;
    if (this.panel) this.panel.setHidden_(!this.visible);
    if (this.toggleButton) {
      this.toggleButton.setHidden_(!this.config.state.enabled["ui.button"]);
    }
    if (this.visible) this.refreshHudLabels();
  }

  startFrameUpdates() {
    if (!this.objc) return;
    try {
      const O = ObjC.classes;
      if (O.CADisplayLink) {
        const link = O.CADisplayLink.displayLinkWithTarget_selector_(this.target, ObjC.selector("onFrame:"));
        try { link.setPreferredFramesPerSecond_(60); } catch (e) {}
        let mode = null;
        const runLoop = O.NSRunLoop.mainRunLoop();
        for (const name of ["NSRunLoopCommonModes", "NSDefaultRunLoopMode"]) {
          if (O[name]) { mode = O[name]; break; }
        }
        if (!mode) {
          try { mode = runLoop.currentMode(); } catch (e) {}
        }
        if (mode) {
          link.addToRunLoop_forMode_(runLoop, mode);
          this.displayLink = link;
          this.lastFrameSample = Date.now();
          return;
        }
      }
    } catch (e) {
      log("CADisplayLink unavailable", String(e));
    }
    try {
      const timer = ObjC.classes.NSTimer.scheduledTimerWithTimeInterval_target_selector_userInfo_repeats_(
        0.5, this.target, ObjC.selector("onTimer:"), null, true
      );
      this.timer = timer;
    } catch (e) {
      log("NSTimer unavailable", String(e));
    }
  }

  onFrame() {
    if (this.disposed) return;
    this.frameCount++;
    const now = Date.now();
    const elapsed = now - this.lastFrameSample;
    if (elapsed >= 1000) {
      this.fps = Math.round((this.frameCount * 1000) / elapsed);
      this.frameCount = 0;
      this.lastFrameSample = now;
      this.refreshHudLabels();
    }
  }

  onSlowTimer() {
    if (this.disposed) return;
    // Fallback update path when CADisplayLink is unavailable on the runtime.
    this.refreshHudLabels();
  }

  refreshHudLabels() {
    if (!this.objc) return;
    try {
      if (this.fpsLabel) {
        if (this.config.state.enabled["hud.fps"]) {
          this.fpsLabel.setText_(this.displayLink ? ("FPS: " + this.fps) : "FPS: --");
        } else {
          this.fpsLabel.setText_("");
        }
      }
      if (this.timerLabel) {
        if (this.config.state.enabled["hud.timer"]) {
          const s = Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000));
          const mm = String(Math.floor(s / 60)).padStart(2, "0");
          const ss = String(s % 60).padStart(2, "0");
          this.timerLabel.setText_(mm + ":" + ss);
        } else {
          this.timerLabel.setText_("");
        }
      }
    } catch (e) { log("refreshHudLabels error", String(e)); }
  }

  teardownUi() {
    try {
      if (this.displayLink) { this.displayLink.invalidate(); this.displayLink = null; }
      if (this.timer) { this.timer.invalidate(); this.timer = null; }
      if (this.window) {
        this.window.setHidden_(true);
        this.window.release();
        this.window = null;
      }
      if (this.target) {
        try { this.target.release(); } catch (e) {}
        this.target = null;
      }
      this.proxyPtr = null;
      this.panel = null;
      this.toggleButton = null;
      this.fpsLabel = null;
      this.timerLabel = null;
      this.switchRefs = [];
      this.sliderRefs = [];
      this.menuAvailable = false;
      this.visible = false;
    } catch (e) { log("teardownUi error", String(e)); }
  }

  dispose() {
    this.disposed = true;
    if (this.combatTimer) { clearInterval(this.combatTimer); this.combatTimer = null; }
    if (typeof LeModTouch !== "undefined") { try { LeModTouch.cancelAll(); } catch (e) {} }
    if (typeof LeModWorld !== "undefined") { try { LeModWorld.reset(); } catch (e) {} }
    if (this.core) {
      try { this.core.dispose(); } catch (e) {}
      this.core = null;
    }
    this.scheduleMain(() => this.teardownUi());
  }

  status() {
    return {
      menuAvailable: this.menuAvailable,
      visible: this.visible,
      fps: this.displayLink ? this.fps : null,
      displayLink: !!this.displayLink,
      uptimeMs: Date.now() - this.startedAt,
      core: !!this.core,
      hooksAvailable: this.core ? this.core.hookManager.available() : false,
      activeHooks: this.core ? this.core.hookManager.active.length : 0,
      combatActive: !!this.combatTimer,
      world: (typeof LeModWorld !== "undefined") ? LeModWorld.status() : null
    };
  }
}

// ---------------------------------------------------------------------------
// Agent bootstrap
// ---------------------------------------------------------------------------
let config = null;
let runtime = null;

function ensureConfig() {
  if (!config) {
    config = new ConfigStore(makeFileStore(documentsDir()));
    config.load();
  }
  return config;
}

function ensureRuntime() {
  ensureConfig();
  if (!runtime) {
    runtime = new Runtime(config);
    runtime.init();
  }
  return runtime;
}

function publicFeatures() {
  const c = ensureConfig();
  return CATALOG.map(function (f) {
    const row = {
      id: f.id, category: f.category, title: f.title, type: f.type,
      status: f.status, description: f.description
    };
    if (f.type === "bool") row.value = c.state.enabled[f.id];
    else row.value = c.state.values[f.id];
    if (f.type === "slider") { row.min = f.min; row.max = f.max; row.step = f.step; }
    return row;
  });
}

const api = {
  init: function () {
    const c = ensureConfig();
    ensureRuntime();
    log("init", c.store.path);
    return { version: SCHEMA_VERSION, features: CATALOG.length, path: c.store.path };
  },
  listFeatures: function () { return JSON.stringify(publicFeatures()); },
  getState: function () { return JSON.stringify(ensureConfig().state); },
  setEnabled: function (id, enabled) { return ensureConfig().setEnabled(String(id), !!enabled); },
  setValue: function (id, value) { return ensureConfig().setValue(String(id), Number(value)); },
  reset: function () {
    const c = ensureConfig();
    c.reset();
    return true;
  },
  save: function () {
    const c = ensureConfig();
    c.save();
    return true;
  },
  reload: function () {
    const c = ensureConfig();
    c.load();
    if (runtime) { runtime.dispose(); runtime = null; }
    ensureRuntime();
    return true;
  },
  openMenu: function () {
    const c = ensureConfig();
    c.setEnabled("ui.menu", true);
    ensureRuntime();
    return true;
  },
  closeMenu: function () {
    const c = ensureConfig();
    c.setEnabled("ui.menu", false);
    return true;
  },
  unload: function () {
    if (runtime) { runtime.dispose(); runtime = null; }
    return true;
  },
  runtimeStatus: function () { return JSON.stringify(ensureRuntime().status()); },
  coreStatus: function () {
    const st = ensureRuntime().status();
    const c = (typeof lemodcore !== "undefined") ? lemodcore : null;
    return JSON.stringify({
      bundled: !!c,
      coreReady: !!st.core,
      hooksAvailable: !!st.hooksAvailable,
      activeHooks: st.activeHooks || 0
    });
  },
  serverInfo: function () {
    const out = { bundleId: null, officialClient: false, clientSideOnly: true };
    try {
      if (typeof ObjC !== "undefined" && ObjC.classes && ObjC.classes.NSBundle) {
        out.bundleId = ObjC.classes.NSBundle.mainBundle().bundleIdentifier().toString();
        out.officialClient = out.bundleId === "com.supercell.laser";
      }
    } catch (e) { log("serverInfo failed", String(e)); }
    return JSON.stringify(out);
  },
  combatStatus: function () { return JSON.stringify(ensureRuntime().status()); },
  worldResolve: function () {
    if (typeof LeModWorld === "undefined") return JSON.stringify({ resolved: false, error: "world module missing" });
    const ok = LeModWorld.resolve(true);
    const snap = ok ? LeModWorld.read() : null;
    return JSON.stringify({ resolved: ok, status: LeModWorld.status(), actors: snap ? snap.actors.length : 0, projectiles: snap ? snap.projectiles.length : 0 });
  },
  uptimeMs: function () { return ensureRuntime().status().uptimeMs; },
  _config: function () { return ensureConfig(); }
};

// Auto-start only inside a real Frida-like environment (not host tests with bare VM).
if (typeof rpc !== "undefined") {
  rpc.exports = api;
  try { api.init(); } catch (e) { log("auto-init failed", String(e)); }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { CATALOG: CATALOG, ConfigStore: ConfigStore, cloneDefaults: cloneDefaults, clamp: clamp, api: api };
}
