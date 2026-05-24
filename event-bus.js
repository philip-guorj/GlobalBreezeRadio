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

