const state = require("../../utils/state");
const store = require("../../utils/store");
const { call } = require("../../utils/api");

const BACKGROUNDS = [
  { key: "sky", name: "天空", from: "#3E7BB5", to: "#86BCE4" },
  { key: "mist", name: "晨雾", from: "#A9C79E", to: "#DCEBD2" },
  { key: "dusk", name: "夕阳", from: "#E8A98D", to: "#C9604F" },
];

const NOISES = [
  { key: "forest", name: "森林", icon: "🍃" },
  { key: "rain", name: "雨声", icon: "🌧" },
  { key: "wave", name: "海浪", icon: "🌊" },
  { key: "mute", name: "静音", icon: "🔇" },
];

// 未走「提前退出」弹窗、直接返回页面时的打断原因
const EXIT_REASON = "提前退出";

// 离开青番（小程序切后台 / 锁屏）累计超过该秒数时：
// - 回到前台会提示「这段时间算专注吗」
// - 到点时不再自动计入番茄，改为让用户自证
const AWAY_ASK_SEC = 60;

// 白噪音素材（雨声 / 森林）；小程序包内路径以 / 开头
const AUDIO_SRC = {
  rain: "/audio/rain.mp3",
  forest: "/audio/forest.mp3",
};
const AUDIO_VOLUME = 0.6;

Page({
  data: {
    taskId: "",
    taskTitle: "专注中",
    durationSec: 25 * 60,
    remainingSec: 25 * 60,
    timeText: "25:00",
    running: false,
    statusText: "准备开始",
    bgKey: "sky",
    bgFrom: "#3E7BB5",
    bgTo: "#86BCE4",
    isDark: true,
    ink: "#FFFFFF",
    dim: "rgba(255,255,255,0.72)",
    durations: [25, 15, 5, 1],
    lockDuration: false,
    durationMin: 25,
    backgrounds: BACKGROUNDS,
    noises: NOISES,
    noiseKey: "mute",
    showQuit: false,
    quitReason: "临时有事",
    reasons: ["临时有事", "手机打断", "失去状态", "饿了/累了", "其它"],
    pomodoroNo: 1,
    // 打开后 page-container 会拦住右滑手势 / 返回键，用于弹「提前退出」确认
    guardBack: false,
  },

  onLoad(options) {
    const taskId = (options && options.taskId) || "";
    const task = state.getTasks().find((t) => t.id === taskId);
    const durationMin = task ? task.durationMin : 25;
    const durationSec = durationMin * 60;
    this.elapsedSec = 0;
    this.startTs = 0;
    this.timerId = null;
    this.ctx = null;
    // 本次专注是否已经落库，避免「完成 / 主动退出」后 onUnload 再算一次
    this.finished = false;
    // 离开青番的累计秒数 + 本次进入后台的时刻
    this.awaySec = 0;
    this.awayStart = 0;
    // 到点后正在等用户确认「算不算数」
    this.pendingFinish = false;

    const stats = state.getStats();
    const today = stats[store.todayKey()];

    this.setData({
      taskId,
      taskTitle: task ? task.title : "专注中",
      durationSec,
      remainingSec: durationSec,
      timeText: store.formatMMSS(durationSec),
      lockDuration: Boolean(taskId),
      durationMin,
      pomodoroNo: (today ? today.pomodoroCount : 0) + 1,
    });
  },

  onReady() {
    wx.createSelectorQuery()
      .in(this)
      .select("#ring")
      .fields({ node: true, size: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) return;
        const canvas = res[0].node;
        const ctx = canvas.getContext("2d");
        const dpr = wx.getSystemInfoSync().pixelRatio || 2;
        canvas.width = res[0].width * dpr;
        canvas.height = res[0].height * dpr;
        ctx.scale(dpr, dpr);
        this.canvasSize = res[0].width;
        this.ctx = ctx;
        this.drawRing();
      });
  },

  onUnload() {
    // 兜底：万一页面仍被直接销毁（拦截被绕过、鸿蒙端不支持拦截等），
    // 这里补记一次「提前退出」，避免本次专注被静默丢弃。
    this.stopTimer();
    this.stopAudio();
    if (this.audio) {
      try { this.audio.destroy(); } catch (e) {}
      this.audio = null;
    }
    if (this.finished) return;
    if (this.data.running && this.startTs) {
      this.elapsedSec = Math.min(this.data.durationSec, Math.floor((Date.now() - this.startTs) / 1000));
    }
    if (this.elapsedSec > 0) {
      this.recordFocusResult(false, EXIT_REASON);
    }
  },

  // 小程序进入后台（切到其它 App / 锁屏）：微信会挂起小程序，JS 定时器暂停。
  // 这里只记下离开时刻，回前台用 Date.now() 一次性追平，不依赖定时器真的在跑。
  onHide() {
    if (this.data.running && !this.finished && !this.pendingFinish && !this.awayStart) {
      this.awayStart = Date.now();
    }
    // 小程序后台音频有类目限制，采用「前台播放、切后台暂停」策略
    this.pauseAudio();
  },

  onShow() {
    if (this.shouldGuardBack()) {
      this.setData({ guardBack: true });
    }
    if (this.data.running && AUDIO_SRC[this.data.noiseKey] && !this.audioInterrupted) {
      this.safePlayNoise();
    }
    if (!this.awayStart || this.finished) return;
    const away = Math.max(0, Math.floor((Date.now() - this.awayStart) / 1000));
    this.awayStart = 0;
    if (!away) return;
    this.awaySec = (this.awaySec || 0) + away;
    // 立刻追平计时（后台期间可能已经到点）
    this.tick();
    if (away >= AWAY_ASK_SEC && this.data.running && !this.pendingFinish && this.data.remainingSec > 0) {
      this.askAwayBack(away);
    }
  },

  // 离开较久后回来：让用户自证这段时间是否在专注
  askAwayBack(away) {
    const min = Math.max(1, Math.round(away / 60));
    wx.showModal({
      title: "欢迎回来",
      content: "你离开青番约 " + min + " 分钟。这段时间算专注吗？",
      confirmText: "继续专注",
      cancelText: "记为中断",
      success: (r) => {
        if (!r.confirm) this.finishFocus(false, "离开青番");
      },
    });
  },

  // ===== 白噪音（雨声 / 森林）=====
  // 注意：音频相关的任何异常都不能影响计时器，否则会出现「没声音 + 倒计时卡住」。
  ensureAudio() {
    if (this.audio) return this.audio;
    try {
      const a = wx.createInnerAudioContext();
      a.loop = true;
      a.volume = AUDIO_VOLUME;
      a.obeyMuteSwitch = false;
      a.onError((err) => {
        const key = this.audioKey || "";
        if (!AUDIO_SRC[key]) return;
        // 个别基础库对代码包路径解析不一致：失败时换相对路径再试一次
        if (!this.audioFallbackTried) {
          this.audioFallbackTried = true;
          try {
            a.src = "audio/" + key + ".mp3";
            a.play();
          } catch (e) {}
          return;
        }
        const msg = err && err.errMsg ? err.errMsg : "";
        wx.showToast({ title: "音频加载失败" + (msg ? "：" + msg : ""), icon: "none" });
      });
      // 这两个监听在部分基础库/平台上可能不存在，直接调用会抛异常
      if (typeof a.onInterruptionBegin === "function") {
        a.onInterruptionBegin(() => {
          this.audioInterrupted = true;
          try { a.pause(); } catch (e) {}
        });
      }
      if (typeof a.onInterruptionEnd === "function") {
        a.onInterruptionEnd(() => {
          this.audioInterrupted = false;
          if (this.data.running && AUDIO_SRC[this.data.noiseKey]) {
            try { a.play(); } catch (e) {}
          }
        });
      }
      this.audio = a;
      return a;
    } catch (e) {
      this.audio = null;
      return null;
    }
  },

  // 切换音源：同一上下文只改 src，避免叠音
  loadAudio(key) {
    const a = this.ensureAudio();
    if (!a) return null;
    const src = AUDIO_SRC[key];
    if (!src) return null;
    if (this.audioKey !== key) {
      this.audioKey = key;
      this.audioFallbackTried = false;
      try {
        a.stop();
        a.src = src;
      } catch (e) {
        return null;
      }
    }
    return a;
  },

  playNoise() {
    const key = this.data.noiseKey;
    if (!AUDIO_SRC[key]) return;
    const a = this.loadAudio(key);
    if (!a) return;
    try {
      a.play();
    } catch (e) {}
  },

  // 音频失败绝不影响计时
  safePlayNoise() {
    try {
      this.playNoise();
    } catch (e) {}
  },

  pauseAudio() {
    if (!this.audio) return;
    try { this.audio.pause(); } catch (e) {}
  },

  stopAudio() {
    if (!this.audio) return;
    try { this.audio.stop(); } catch (e) {}
  },

  noop() {},

  demoFinish() {
    if (this.data.running) this.pauseTimer();
    this.elapsedSec = this.data.durationSec;
    this.finishFocus(true, "");
  },

  ringTrack() {
    return this.data.isDark ? "rgba(255,255,255,0.22)" : "rgba(58,51,40,0.16)";
  },

  ringColor() {
    return this.data.isDark ? "#FFFFFF" : "#4C7A3E";
  },

  drawRing() {
    const ctx = this.ctx;
    if (!ctx || !this.canvasSize) return;
    const size = this.canvasSize;
    const cx = size / 2;
    const cy = size / 2;
    const r = size / 2 - 16;
    ctx.clearRect(0, 0, size, size);

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 11;
    ctx.strokeStyle = this.ringTrack();
    ctx.stroke();

    const frac = this.data.durationSec > 0 ? Math.min(1, this.elapsedSec / this.data.durationSec) : 0;
    if (frac > 0) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      ctx.lineWidth = 11;
      ctx.strokeStyle = this.ringColor();
      ctx.lineCap = "round";
      ctx.stroke();
    }
  },

  applyDuration(e) {
    if (this.data.running) return;
    if (this.data.lockDuration) return;
    const min = Number(e.currentTarget.dataset.d);
    const durationSec = min * 60;
    this.elapsedSec = 0;
    this.setData({
      durationSec,
      remainingSec: durationSec,
      timeText: store.formatMMSS(durationSec),
      statusText: "准备开始",
    });
    this.drawRing();
  },

  toggleTimer() {
    if (this.data.running) {
      this.pauseTimer();
    } else {
      this.startTimer();
    }
  },

  // 返回拦截：page-container 是唯一能拦住「右滑手势」的方案
  // （wx.enableAlertBeforeUnload 官方明确「手势滑动返回时不做拦截」）。
  // 用户右滑 / 按安卓物理返回键 / 触发 navigateBack 时先走到这里，弹「提前退出」确认。
  onGuardBeforeLeave() {
    // 确认框已经弹着了，只需吃掉这一次返回动作，不重复弹
    if (this.data.showQuit) {
      this.setData({ guardBack: false });
      return;
    }
    this.requestExit();
  },

  startTimer() {
    if (this.data.running) return;
    this.setData({ running: true, statusText: "专注进行中", guardBack: true });
    this.reportRoomStart();
    this.startTs = Date.now() - this.elapsedSec * 1000;
    // 前台专注时尽量保持亮屏，减少锁屏导致的挂起（切到其它 App 仍会挂起）
    wx.setKeepScreenOn({ keepScreenOn: true, fail: () => {} });
    // 先启动计时，再尝试播放音频：音频异常不能拖垮倒计时
    this.timerId = setInterval(() => this.tick(), 250);
    if (AUDIO_SRC[this.data.noiseKey]) this.safePlayNoise();
  },

  // 以 startTs 为准计算进度：即使定时器在后台被挂起，回前台也能立刻追平
  tick() {
    if (!this.data.running) return;
    const elapsed = Math.floor((Date.now() - this.startTs) / 1000);
    this.elapsedSec = Math.min(this.data.durationSec, elapsed);
    const remaining = Math.max(0, this.data.durationSec - elapsed);
    this.setData({ remainingSec: remaining, timeText: store.formatMMSS(remaining) });
    this.drawRing();
    if (remaining <= 0 && !this.pendingFinish) {
      this.onDue();
    }
  },

  // 到点：若中途离开过较久，不自动计入番茄，先让用户自证
  onDue() {
    this.stopTimer();
    this.stopAudio();
    this.setData({ running: false, statusText: "已到点" });
    const away = this.awaySec || 0;
    if (away >= AWAY_ASK_SEC) {
      this.pendingFinish = true;
      const min = Math.max(1, Math.round(away / 60));
      wx.showModal({
        title: "这次专注算数吗？",
        content: "本次有约 " + min + " 分钟不在青番。",
        confirmText: "计入番茄",
        cancelText: "记为中断",
        success: (r) => {
          this.pendingFinish = false;
          if (r.confirm) {
            this.finishFocus(true, "");
          } else {
            this.finishFocus(false, "离开青番");
          }
        },
      });
      return;
    }
    this.finishFocus(true, "");
  },

  stopTimer() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    wx.setKeepScreenOn({ keepScreenOn: false, fail: () => {} });
  },

  pauseTimer() {
    this.stopTimer();
    this.pauseAudio();
    if (this.data.running) {
      this.setData({ running: false, statusText: this.elapsedSec > 0 ? "已暂停" : "准备开始" });
    }
  },

  reportRoomStart() {
    call("room.listMine")
      .then((data) => {
        const list = data.list || [];
        if (!list.length) return null;
        this._roomId = list[0].id;
        return call("focus.start", { roomId: this._roomId });
      })
      .catch(() => {});
  },

  reportRoomFocus(minutes) {
    const doRecord = (roomId) => call("focus.record", { roomId, minutes }).catch(() => {});
    if (this._roomId) {
      doRecord(this._roomId);
      return;
    }
    call("room.listMine")
      .then((data) => {
        const list = data.list || [];
        if (list.length) {
          this._roomId = list[0].id;
          doRecord(this._roomId);
        }
      })
      .catch(() => {});
  },

  pickBg(e) {
    const key = e.currentTarget.dataset.key;
    const bg = BACKGROUNDS.find((b) => b.key === key) || BACKGROUNDS[0];
    const isDark = key === "sky" || key === "dusk";
    this.setData({
      bgKey: key,
      bgFrom: bg.from,
      bgTo: bg.to,
      isDark,
      ink: isDark ? "#FFFFFF" : "#3A3328",
      dim: isDark ? "rgba(255,255,255,0.72)" : "rgba(58,51,40,0.72)",
    });
    this.drawRing();
  },

  pickNoise(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ noiseKey: key });
    if (AUDIO_SRC[key]) {
      if (this.data.running) this.safePlayNoise();
      return;
    }
    this.stopAudio();
    if (key !== "mute") {
      wx.showToast({ title: "该音效暂未添加，先试试雨声/森林", icon: "none" });
    }
  },

  requestExit() {
    if (this.elapsedSec === 0 && !this.data.running) {
      this.setData({ guardBack: false });
      setTimeout(() => wx.navigateBack(), 80);
      return;
    }
    // 弹确认框时先收起拦截层，避免它盖住弹窗
    this.setData({ showQuit: true, guardBack: false });
  },
  closeQuit() {
    // 选择继续专注：重新打开返回拦截，下次退出仍会先弹确认
    this.setData({ showQuit: false, guardBack: this.shouldGuardBack() });
  },
  pickReason(e) {
    this.setData({ quitReason: e.currentTarget.dataset.r });
  },
  confirmExit() {
    this.setData({ showQuit: false, guardBack: false });
    this.finishFocus(false, this.data.quitReason);
    wx.showToast({ title: "已提前退出，本次不计入番茄", icon: "none" });
  },

  // 有专注进度且尚未落库时才需要拦截返回
  shouldGuardBack() {
    return !this.finished && (this.data.running || this.elapsedSec > 0);
  },

  // 只落库、不跳转：完成弹窗、提前退出弹窗、直接返回页面都走这里
  recordFocusResult(success, reason) {
    this.finished = true;
    this.stopTimer();
    const elapsedMin = Math.floor(this.elapsedSec / 60);
    this.reportRoomFocus(elapsedMin);
    const today = store.todayKey();

    const stats = state.getStats();
    const s = stats[today] || { date: today, focusMinutes: 0, pomodoroCount: 0, doneTaskCount: 0, interruptCounts: {} };
    s.focusMinutes += elapsedMin;
    if (success) {
      s.pomodoroCount += 1;
    } else if (reason) {
      s.interruptCounts = s.interruptCounts || {};
      s.interruptCounts[reason] = (s.interruptCounts[reason] || 0) + 1;
    }
    stats[today] = s;
    state.saveStats(stats);

    const records = state.getRecords();
    records.push({
      id: store.genId("f"),
      taskId: this.data.taskId,
      taskTitle: this.data.taskTitle,
      startAt: this.startTs,
      endAt: Date.now(),
      durationSec: this.elapsedSec,
      finished: success,
      interruptReason: reason || "",
      backgroundKey: this.data.bgKey,
      whiteNoise: this.data.noiseKey,
      awaySec: this.awaySec || 0,
    });
    state.saveRecords(records);

    state.recomputeStreak();
  },

  finishFocus(success, reason) {
    // 先关掉返回拦截层，否则自己调用的 navigateBack 也会被拦下来
    this.stopAudio();
    this.setData({ guardBack: false, running: false });
    this.recordFocusResult(success, reason);
    if (success) {
      const tasks = state.getTasks();
      const idx = tasks.findIndex((t) => t.id === this.data.taskId);
      if (idx >= 0) {
        tasks[idx].status = "done";
        state.saveTasks(tasks);
      }
      state.addExp(20);
      wx.redirectTo({
        url: "/pages/complete/index?title=" + encodeURIComponent(this.data.taskTitle) + "&exp=20",
      });
    } else {
      // 等 page-container 真正关闭后再返回，避免被自身拦截
      setTimeout(() => wx.navigateBack(), 80);
    }
  },
});
