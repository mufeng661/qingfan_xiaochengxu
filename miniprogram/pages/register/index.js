// 注册（邮箱验证码 + 密码 + 昵称，对齐鸿蒙/Web）
// 发送：auth.email.sendCode；注册：auth.email.register（成功即登录）
const { call } = require("../../utils/api");
const { setSession } = require("../../utils/auth");
const state = require("../../utils/state");

Page({
  data: {
    email: "",
    code: "",
    username: "",
    password: "",
    confirm: "",
    agreed: false,
    loading: false,
    sending: false,
    countdown: 0,
  },

  onUnload() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  },

  toggleAgree() {
    this.setData({ agreed: !this.data.agreed });
  },

  goAgreement() {
    wx.navigateTo({ url: "/pages/agreement/index?type=user" });
  },

  goPrivacy() {
    wx.navigateTo({ url: "/pages/agreement/index?type=privacy" });
  },

  goLogin() {
    wx.navigateBack();
  },

  requireAgree() {
    if (this.data.agreed) return true;
    wx.showToast({ title: "请先阅读并勾选《用户协议》与《隐私政策》", icon: "none" });
    return false;
  },

  onEmail(e) {
    this.setData({ email: e.detail.value });
  },
  onCode(e) {
    this.setData({ code: e.detail.value });
  },
  onUsername(e) {
    this.setData({ username: e.detail.value });
  },
  onPassword(e) {
    this.setData({ password: e.detail.value });
  },
  onConfirm(e) {
    this.setData({ confirm: e.detail.value });
  },

  isEmailValid(v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || "").trim());
  },

  startCountdown() {
    if (this._timer) clearInterval(this._timer);
    this.setData({ countdown: 60 });
    this._timer = setInterval(() => {
      const n = this.data.countdown - 1;
      if (n <= 0) {
        clearInterval(this._timer);
        this._timer = null;
        this.setData({ countdown: 0 });
      } else {
        this.setData({ countdown: n });
      }
    }, 1000);
  },

  sendCode() {
    if (this.data.sending || this.data.countdown > 0) return;
    const email = String(this.data.email || "").trim();
    if (!this.isEmailValid(email)) {
      wx.showToast({ title: "请输入正确的邮箱地址", icon: "none" });
      return;
    }
    this.setData({ sending: true });
    call("auth.email.sendCode", { email })
      .then((data) => {
        this.setData({ sending: false });
        this.startCountdown();
        if (data && data.dev && data.code) {
          this.setData({ code: data.code });
          wx.showToast({ title: "验证码已发送（开发模式已填入）", icon: "none" });
        } else {
          wx.showToast({ title: "验证码已发送到邮箱", icon: "none" });
        }
      })
      .catch((err) => {
        this.setData({ sending: false });
        wx.showToast({ title: err.message || "发送失败", icon: "none" });
      });
  },

  finishRegister() {
    const pages = getCurrentPages();
    if (pages.length > 2) {
      wx.navigateBack({ delta: 2 });
    } else {
      wx.reLaunch({ url: "/pages/home/index" });
    }
  },

  doRegister() {
    if (this.data.loading) return;
    const email = String(this.data.email || "").trim();
    if (!this.isEmailValid(email)) {
      wx.showToast({ title: "请输入正确的邮箱地址", icon: "none" });
      return;
    }
    if (!/^\d{6}$/.test(String(this.data.code || "").trim())) {
      wx.showToast({ title: "请输入 6 位验证码", icon: "none" });
      return;
    }
    const username = String(this.data.username || "").trim();
    if (!username) {
      wx.showToast({ title: "请输入昵称", icon: "none" });
      return;
    }
    if (String(this.data.password || "").length < 6) {
      wx.showToast({ title: "密码至少 6 位", icon: "none" });
      return;
    }
    if (this.data.password !== this.data.confirm) {
      wx.showToast({ title: "两次输入的密码不一致", icon: "none" });
      return;
    }
    if (!this.requireAgree()) return;

    this.setData({ loading: true });
    call("auth.email.register", {
      email,
      code: String(this.data.code || "").trim(),
      username,
      password: String(this.data.password || ""),
    })
      .then((data) => {
        setSession(data.token, data.user);
        state.pullCloud(true);
        this.setData({ loading: false });
        wx.showToast({ title: "注册成功" });
        setTimeout(() => this.finishRegister(), 600);
      })
      .catch((err) => {
        this.setData({ loading: false });
        wx.showToast({ title: err.message || "注册失败", icon: "none" });
      });
  },
});
