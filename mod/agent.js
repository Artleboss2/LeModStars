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
  { id: "ui.menu", category: "UI", title: "Floating Menu", type: "bool", default: true, status: "ready", description: "Draggable in-game panel with all features." },
  { id: "ui.sliders", category: "UI", title: "Slider Controls", type: "bool", default: true, status: "ready", description: "Range controls for aim smoothing, FOV, opacity." },
  { id: "ui.save", category: "UI", title: "Save/Load Config", type: "bool", default: true, status: "ready", description: "Persist local settings to settings.local.json." },
  { id: "ui.button", category: "UI", title: "Show Menu Button", type: "bool", default: true, status: "ready", description: "Small floating toggle handle." },
  { id: "ui.search", category: "UI", title: "Search Features", type: "bool", default: false, status: "planned", description: "Text filter across the feature list." },
  { id: "ui.presets", category: "UI", title: "Presets/Profiles", type: "bool", default: false, status: "planned", description: "Named bundles of local settings." },
  { id: "ui.gesture", category: "UI", title: "Gesture Open", type: "bool", default: false, status: "planned", description: "Open the menu via input gesture." },
  { id: "ui.opacity", category: "UI", title: "Menu Opacity", type: "slider", default: 85, min: 20, max: 100, step: 5, status: "ready", description: "Background opacity of the menu panel." },

  // Visual / ESP
  { id: "esp.outlines", category: "Visual", title: "Player Outlines", type: "bool", default: false, status: "planned", description: "Highlight brawlers with a coloured outline." },
  { id: "esp.xray", category: "Visual", title: "X-Ray", type: "bool", default: false, status: "planned", description: "Render enemy outlines through walls." },
  { id: "esp.health", category: "Visual", title: "Enemy Health Bars", type: "bool", default: false, status: "planned", description: "HP bars above enemies with current/max." },
  { id: "esp.ammo", category: "Visual", title: "Enemy Ammo Indicator", type: "bool", default: false, status: "planned", description: "Show loaded shots/ammo state." },
  { id: "esp.super", category: "Visual", title: "Enemy Super Charge", type: "bool", default: false, status: "planned", description: "Indicator for enemies with super ready." },
  { id: "esp.gadget", category: "Visual", title: "Enemy Gadget State", type: "bool", default: false, status: "planned", description: "Small indicator for enemy gadget readiness." },
  { id: "esp.distance", category: "Visual", title: "Distance Indicators", type: "bool", default: false, status: "planned", description: "Distance from local player to enemies." },
  { id: "esp.aimline", category: "Visual", title: "Aim/Target Line", type: "bool", default: false, status: "planned", description: "Line from player to current aim-assist target." },
  { id: "esp.ball", category: "Visual", title: "Brawl Ball Indicator", type: "bool", default: false, status: "planned", description: "Show ball carrier and ball position." },
  { id: "esp.names", category: "Visual", title: "Names / Tags", type: "bool", default: false, status: "planned", description: "Show enemy names and team tags." },
  { id: "esp.stats", category: "Visual", title: "Brawler Stats Panel", type: "bool", default: false, status: "planned", description: "HP, damage, range, reload data." },
  { id: "esp.outlinecolor", category: "Visual", title: "Outline Colour", type: "color", default: 0xffff3030, status: "planned", description: "ARGB colour for enemy outlines." },
  { id: "cos.particles", category: "Visual", title: "Lobby Particles", type: "bool", default: false, status: "planned", description: "Snow, hearts, sparks background effect." },
  { id: "cos.skin", category: "Visual", title: "Skin Changer", type: "bool", default: false, status: "planned", description: "Show selected skins locally." },
  { id: "cos.theme", category: "Visual", title: "Theme Changer", type: "bool", default: false, status: "planned", description: "Local UI theme selection." },
  { id: "cos.font", category: "Visual", title: "Font Changer", type: "bool", default: false, status: "planned", description: "Use a bundled TTF/OTF font locally." },

  // Combat / movement assist
  { id: "aim.snap", category: "Combat", title: "Aim Assist (Snap)", type: "bool", default: false, status: "planned", description: "Turn aim toward a valid target." },
  { id: "aim.smooth", category: "Combat", title: "Aim Assist (Smooth)", type: "bool", default: false, status: "planned", description: "Interpolate aim toward the target over time." },
  { id: "aim.smoothness", category: "Combat", title: "Smoothness", type: "slider", default: 50, min: 0, max: 100, step: 5, status: "planned", description: "Aim interpolation factor." },
  { id: "aim.fov", category: "Combat", title: "FOV / Range Limit", type: "slider", default: 60, min: 10, max: 100, step: 1, status: "planned", description: "Maximum distance for aim assist." },
  { id: "aim.priority", category: "Combat", title: "Target Priority", type: "slider", default: 0, min: 0, max: 2, step: 1, status: "planned", description: "0 nearest, 1 lowest HP, 2 smallest angle." },
  { id: "aim.prediction", category: "Combat", title: "Target Prediction", type: "bool", default: false, status: "planned", description: "Lead moving targets linearly." },
  { id: "auto.dodge", category: "Combat", title: "Auto Dodge", type: "bool", default: false, status: "planned", description: "Small movement away from incoming projectiles." },
  { id: "auto.shoot", category: "Combat", title: "Auto Shoot", type: "bool", default: false, status: "planned", description: "Fire when target is in range and aligned." },
  { id: "auto.super", category: "Combat", title: "Auto Super", type: "bool", default: false, status: "planned", description: "Fire super when target is in range." },
  { id: "auto.gadget", category: "Combat", title: "Auto Gadget", type: "bool", default: false, status: "planned", description: "Trigger gadget when condition is met." },
  { id: "auto.trigger", category: "Combat", title: "Trigger Bot", type: "bool", default: false, status: "planned", description: "Auto-fire when crosshair is on target." },
  { id: "auto.teamhop", category: "Combat", title: "Move to Ally", type: "bool", default: false, status: "planned", description: "Private-test utility only." },

  // Farm / automation
  { id: "farm.playagain", category: "Automation", title: "Auto Play Again", type: "bool", default: false, status: "planned", description: "Press play-again after battle end." },
  { id: "farm.ready", category: "Automation", title: "Auto Ready", type: "bool", default: false, status: "planned", description: "Ready up in lobby." },
  { id: "farm.queue", category: "Automation", title: "Auto Queue", type: "bool", default: false, status: "planned", description: "Start selected mode from home." },
  { id: "farm.loop", category: "Automation", title: "Auto Farm Loop", type: "bool", default: false, status: "planned", description: "Repeat chosen test mode with a hard cap." },
  { id: "farm.afk", category: "Automation", title: "AFK Mode", type: "bool", default: false, status: "planned", description: "Keep session active during tests." },
  { id: "farm.claim", category: "Automation", title: "Auto Claim Rewards", type: "bool", default: false, status: "planned", description: "Claim reward popups once each." },
  { id: "farm.boxes", category: "Automation", title: "Auto Open Boxes", type: "bool", default: false, status: "planned", description: "Open boxes on a private test account." },

  // Info / HUD
  { id: "hud.fps", category: "HUD", title: "FPS Counter", type: "bool", default: true, status: "ready", description: "Render frames per second." },
  { id: "hud.ping", category: "HUD", title: "Ping/Latency", type: "bool", default: false, status: "planned", description: "Show current network latency." },
  { id: "hud.timer", category: "HUD", title: "Session Timer", type: "bool", default: true, status: "ready", description: "Elapsed mod-session time." },
  { id: "hud.battle", category: "HUD", title: "Battle Stats Panel", type: "bool", default: false, status: "planned", description: "Kills, damage, HP summary." },
  { id: "hud.team", category: "HUD", title: "Team Info Panel", type: "bool", default: false, status: "planned", description: "Ally names and brawlers." },
  { id: "hud.enemysuper", category: "HUD", title: "Enemy Super State", type: "bool", default: false, status: "planned", description: "List enemies with super ready." },
  { id: "hud.damage", category: "HUD", title: "Damage Numbers", type: "bool", default: false, status: "planned", description: "Local floating damage numbers." },

  // Social / utility
  { id: "chat.commands", category: "Social", title: "Chat Commands", type: "bool", default: false, status: "planned", description: "Local .help/.aim/.esp command parser." },
  { id: "chat.text", category: "Social", title: "Custom Chat Text", type: "bool", default: false, status: "planned", description: "Local custom message/spam, rate-limited." },
  { id: "chat.emote", category: "Social", title: "Pin/Spray/Emote Loop", type: "bool", default: false, status: "planned", description: "Loop selected emote on private server." },
  { id: "chat.gradient", category: "Social", title: "Gradient Nickname", type: "bool", default: false, status: "planned", description: "Client-side nickname styling." },
  { id: "chat.profile", category: "Social", title: "Profile Formatting", type: "bool", default: false, status: "planned", description: "Client-side tag formatting." }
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
    window.makeKeyAndVisible();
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
    this.scheduleMain(() => this.teardownUi());
  }

  status() {
    return {
      menuAvailable: this.menuAvailable,
      visible: this.visible,
      fps: this.displayLink ? this.fps : null,
      displayLink: !!this.displayLink,
      uptimeMs: Date.now() - this.startedAt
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
