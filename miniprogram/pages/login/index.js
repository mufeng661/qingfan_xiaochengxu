// 登录 / 注册（邮箱验证码，对齐鸿蒙/Web）
// 发送：auth.email.sendCode（云函数生成验证码并通过 SMTP 发邮件）
// 校验：auth.email.verify（云端严格匹配；未注册邮箱自动建号）
const { call } = require("../../utils/api");
const { setSession } = require("../../utils/auth");
const state = require("../../utils/state");

Page({
  data: {
    email: "",
    code: "",
    username: "",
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

  isEmailValid(v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || "").trim());
  },

  backAfterLogin() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: "/pages/index/index" });
    }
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

  doLogin() {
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
    if (!this.requireAgree()) return;
    this.setData({ loading: true });
    call("auth.email.verify", {
      email,
      code: String(this.data.code || "").trim(),
      username: String(this.data.username || "").trim(),
    })
      .then((data) => {
        setSession(data.token, data.user);
        state.pullCloud(true);
        this.setData({ loading: false });
        wx.showToast({ title: "登录成功" });
        setTimeout(() => this.backAfterLogin(), 600);
      })
      .catch((err) => {
        this.setData({ loading: false });
        wx.showToast({ title: err.message || "登录失败", icon: "none" });
      });
  },
});
