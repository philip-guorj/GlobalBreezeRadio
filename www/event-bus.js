/**
 * BR Event Bus — 模块间解耦通信
 * 
 * 用法：
 *   import { eventBus } from './event-bus.js';
 *   eventBus.on('station-played', callback);
 *   eventBus.emit('station-played', station);
 */

const eventBus = {
  listeners: {},

  /**
   * 监听事件
   * @param {string} event - 事件名
   * @param {Function} callback - 回调函数
   * @returns {Function} 取消监听的函数
   */
  on(event, callback) {
    if (!this.listeners[event]) {
      this.listeners[event] = [];
    }
    this.listeners[event].push(callback);

    // 返回取消监听的函数
    return () => {
      this.off(event, callback);
    };
  },

  /**
   * 监听一次
   * @param {string} event - 事件名
   * @param {Function} callback - 回调函数
   */
  once(event, callback) {
    const wrapper = (data) => {
      callback(data);
      this.off(event, wrapper);
    };
    this.on(event, wrapper);
  },

  /**
   * 取消监听
   * @param {string} event - 事件名
   * @param {Function} callback - 要移除的回调函数
   */
  off(event, callback) {
    if (!this.listeners[event]) return;
    this.listeners[event] = this.listeners[event].filter(cb => cb !== callback);
    if (this.listeners[event].length === 0) {
      delete this.listeners[event];
    }
  },

  /**
   * 发射事件
   * @param {string} event - 事件名
   * @param {*} data - 事件数据
   */
  emit(event, data) {
    if (!this.listeners[event]) return;
    this.listeners[event].forEach(callback => {
      try {
        callback(data);
      } catch (e) {
        console.error(`[EventBus] Error in listener for "${event}":`, e);
      }
    });
  },

  /**
   * 清除所有监听（用于调试或重置）
   * @param {string} [event] - 可选，指定事件名
   */
  clear(event) {
    if (event) {
      delete this.listeners[event];
    } else {
      this.listeners = {};
    }
  }
};

// 导出（兼容 ES6 模块和全局变量）
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { eventBus };
}

// 暴露到全局，供非模块脚本使用
window.eventBus = eventBus;

/**
 * 是否运行在原生 App 容器内（iOS / Android），而非普通浏览器（网页访客）。
 *
 * - Android 原生壳：Java 通过 @JavascriptInterface 注入 window.RadioPlayer（ExoPlayer 桥）
 * - Capacitor 容器（iOS / Android）：原生注入 window.Capacitor，其 isNative === true
 *   （Web / PWA 也会加载 @capacitor/core，但 isNative === false，必须显式排除）
 *
 * ⚠️ 不能用 `window.Capacitor && window.RadioPlayer` 判定：RadioPlayer 是 Android 专有的
 * 原生桥接对象，iOS 上根本不存在，那样会把 iOS 原生 App 误判成"网页访客"
 * （后果：iOS 端「版本更新」卡不隐藏、反而渲染成"下载安卓 App 安装包"）。
 */
/**
 * 取翻译，缺键 / i18n 未就绪时回退到 fallback。
 * 用于历史硬编码中文文案的 i18n 化（window.t 缺键会返回键名本身）。
 */
window.brT = function (key, fallback) {
    try {
        if (typeof window.t === 'function') {
            var s = window.t(key);
            if (s && s !== key) return s;
        }
    } catch (e) { /* ignore */ }
    return fallback;
};

window.brIsNativeContainer = function () {
    try {
        if (window.RadioPlayer) return true;                       // Android 原生壳
        if (window.Capacitor) return window.Capacitor.isNative !== false;  // Capacitor 容器（web 端 isNative=false）
    } catch (e) { /* ignore */ }
    return false;
};

