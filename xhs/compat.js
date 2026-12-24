/* Chrome 61 基线兼容层：Flex gap 行为检测 */
/* gap 语法检测无法证明 Flex 布局中真实生效，需实际测量一次 */
(function () {
  'use strict';
  function supportsFlexGap() {
    var flex = document.createElement('div');
    flex.style.position = 'absolute';
    flex.style.visibility = 'hidden';
    flex.style.display = 'flex';
    flex.style.flexDirection = 'column';
    flex.style.rowGap = '1px';
    flex.appendChild(document.createElement('div'));
    flex.appendChild(document.createElement('div'));
    document.body.appendChild(flex);
    var supported = flex.scrollHeight === 1;
    flex.parentNode.removeChild(flex);
    return supported;
  }
  try {
    if (supportsFlexGap()) {
      document.documentElement.classList.add('supports-flex-gap');
    }
  } catch (e) { /* 检测失败时保持 margin 基线 */ }
})();

/* =========================================================
   小工具容器顶部避让
   容器状态栏与原生按钮（返回/我/分享）会压在页面顶部，
   通过 getWindowInfo 读取真实 statusBarHeight、safeArea
   与顶部按钮矩形，动态写入 --safe-area-inset-top。
   非容器环境（普通浏览器）不注入，保持 env() 兜底。
   ========================================================= */
(function () {
  'use strict';

  function applyInsets(info) {
    if (!info) return;
    var root = document.documentElement;
    var top = 0;
    if (typeof info.statusBarHeight === 'number') top = info.statusBarHeight;
    var safe = info.safeArea;
    if (safe && typeof safe.top === 'number' && safe.top > top) top = safe.top;

    var winH = info.windowHeight || 0;
    var buttons = info.menuButtons;
    if (buttons) {
      ['back', 'me', 'share'].forEach(function (key) {
        var b = buttons[key];
        if (!b || typeof b.top !== 'number' || typeof b.bottom !== 'number') return;
        // 仅避让位于顶部导航区域的按钮，底部按钮不影响顶部留白
        if (winH && b.top < winH / 2 && b.bottom > top) top = b.bottom;
      });
    }

    if (top <= 0) return;
    root.style.setProperty('--safe-area-inset-top', Math.ceil(top + 8) + 'px');
  }

  function readWindowInfo() {
    var mt = window.xhs && window.xhs.miniTool;
    if (!mt || typeof mt.getWindowInfo !== 'function') return false;
    try {
      var ret = mt.getWindowInfo({ success: applyInsets, fail: function () {} });
      if (ret && typeof ret.then === 'function') { ret.then(applyInsets); }
    } catch (e) { /* 接口异常时保持 CSS 兜底值 */ }
    return true;
  }

  if (!readWindowInfo()) {
    // 客户端低于 9.49 未注入 getWindowInfo 时，按容器常见状态栏高度兜底
    if (window.xhs) {
      document.documentElement.style.setProperty('--safe-area-inset-top', '48px');
    }
    // 容器 API 可能晚于页面脚本就绪，加载完成后重试一次（成功则覆盖兜底值）
    if (document.readyState !== 'complete') {
      window.addEventListener('load', readWindowInfo);
    }
  }
})();
