function sleepAsync(time) {
  return new Promise((resolve) => {
    setTimeout(resolve, time);
  });
}

function captureVideoFrame(videoElement) {
  let canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  canvas.width = videoElement.videoWidth;
  canvas.height = videoElement.videoHeight;
  context.drawImage(videoElement, 0, 0, canvas.width, canvas.height);

  const imageData = canvas.toDataURL("image/png");
  return imageData;
}

/**
 * 强制视频元素重建渲染层。
 * WebView2 在窗口尺寸变化、或起播时机不对（宿主先按 0 高度加载、随后才恢复尺寸）时，
 * 视频层可能停留在旧的 0 尺寸状态，表现为"有声音但画面全黑"，重建一次布局即可恢复。
 */
function nudgeVideoLayout(element) {
  if (!element) return;
  try {
    const display = element.style.display;
    element.style.display = "none";
    // 读取 offsetWidth 触发同步布局，让浏览器丢掉旧的视频层
    void element.offsetWidth;
    element.style.display = display || "";
  } catch (ex) {
    console.warn("nudgeVideoLayout failed", ex);
  }
}

export { sleepAsync, captureVideoFrame, nudgeVideoLayout };
