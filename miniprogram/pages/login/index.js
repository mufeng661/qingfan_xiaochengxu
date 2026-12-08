// 登录（邮箱 + 密码，对齐鸿蒙/Web）
// 登录：auth.email.login；没有账号 → /pages/register/index（验证码 + 密码 + 昵称）
const { call } = require("../../utils/api");
const { setSession, isLoggedIn } = require("../../utils/auth");
const state = require("../../utils/state");

Page({
  data: {
    email: "",
    password: "",
    agreed: false,
    loading: false,
  },

  onShow() {
    // 已登录（例如注册成功返回）时直接退出登录页
    if (isLoggedIn()) {
      const pages = getCurrentPages();
      if (pages.length > 1) wx.navigateBack();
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

  goRegister() {
    wx.navigateTo({ url: "/pages/register/index" });
  },

  requireAgree() {
    if (this.data.agreed) return true;
    wx.showToast({ title: "请先阅读并勾选《用户协议》与《隐私政策》", icon: "none" });
    return false;
  },

  onEmail(e) {
    this.setData({ email: e.detail.value });
  },
  onPassword(e) {
    this.setData({ password: e.detail.value });
  },

  isEmailValid(v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || "").trim());
  },

  backAfterLogin() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: "/pages/home/index" });
    }
  },

  doLogin() {
    if (this.data.loading) return;
    const email = String(this.data.email || "").trim();
    if (!this.isEmailValid(email)) {
      wx.showToast({ title: "请输入正确的邮箱地址", icon: "none" });
      return;
    }
    if (String(this.data.password || "").length < 6) {
      wx.showToast({ title: "请输入密码（至少 6 位）", icon: "none" });
      return;
    }
    if (!this.requireAgree()) return;
    this.setData({ loading: true });
    call("auth.email.login", {
      email,
      password: String(this.data.password || ""),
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
