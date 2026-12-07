// 播放器状态诊断：仅在打开「转发 WebView 日志」(?log=1) 时输出，
// 用来排查 MSE/DASH 模式下"卡住/进度异常"这类只看宿主日志判断不了的问题。
const FORWARD_PARAM = "log";

function isEnabled() {
  try {
    return new URLSearchParams(window.location.search).get(FORWARD_PARAM) === "1";
  } catch (ex) {
    return false;
  }
}

function formatRanges(buffered) {
  const ranges = [];
  try {
    for (let i = 0; i < buffered.length; i++) {
      ranges.push(`${buffered.start(i).toFixed(2)}-${buffered.end(i).toFixed(2)}`);
    }
  } catch (ex) {
    return "?";
  }
  return ranges.join(",");
}

/**
 * 给媒体元素挂诊断输出：关键事件各打一次，另外每 2 秒打一次快照。
 * @param {HTMLVideoElement} element 承载播放的元素
 * @param {string} tag 日志前缀，区分 video/audio
 */
export function attachPlayerDiagnostics(element, tag) {
  if (!element || !isEnabled()) return;

  const dump = (reason) => {
    try {
      console.log(
        `[diag:${tag}:${reason}] t=${element.currentTime.toFixed(2)} d=${element.duration} ` +
          `rs=${element.readyState} ns=${element.networkState} paused=${element.paused} ` +
          `seeking=${element.seeking} vw=${element.videoWidth}x${element.videoHeight} ` +
          `cw=${element.clientWidth}x${element.clientHeight} buf=[${formatRanges(element.buffered)}]`
      );
    } catch (ex) {
      console.warn(`[diag:${tag}:${reason}] dump failed`, ex);
    }
  };

  [
    "loadedmetadata",
    "durationchange",
    "seeked",
    "playing",
    "waiting",
    "stalled",
    "ended",
    "error",
  ].forEach((eventName) => {
    element.addEventListener(eventName, () => dump(eventName));
  });

  if (element.__bililiteDiagTimer) {
    clearInterval(element.__bililiteDiagTimer);
  }
  element.__bililiteDiagTimer = setInterval(() => dump("tick"), 2000);
}
