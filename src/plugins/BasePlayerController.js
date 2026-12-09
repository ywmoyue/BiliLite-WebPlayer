import { captureVideoFrame } from "./commonUtils";
import { emitEvent } from "./iframeEvents";

class BasePlayerController {
  constructor(videoPlayer, audioPlayer, avSyncManager) {
    this.videoPlayer = videoPlayer;
    this.audioPlayer = audioPlayer;
    this.avSyncManager = avSyncManager;
    // 仅音频模式：video 被暂停并冻结，所有指令只下发给 audio
    this.audioOnly = false;
    this.transformState = {
      scale: 1,
      translateX: 0,
      translateY: 0,
      flipHorizontal: false,
      flipVertical: false,
    };
    this.reportStatsTimer = null;
  }

  /**
   * 当前实际承载播放的播放器：
   * - 常规模式为 video 播放器；
   * - 仅音频模式（audioOnly）下为 audio 播放器，即使 video 播放器仍然 enable 也不再用它；
   * - DASH(MPD) 模式下由 video 播放器独立承载音轨。
   * 进度/时长/音量/统计/截图都必须以它为准，否则仅音频模式进度会恒为 0。
   */
  getActivePlayer() {
    if (this.audioOnly && this.audioPlayer && this.audioPlayer.isEnabled) {
      return this.audioPlayer;
    }
    if (this.videoPlayer && this.videoPlayer.isEnabled) {
      return this.videoPlayer;
    }
    return this.audioPlayer;
  }

  getCurrentTime() {
    const player = this.getActivePlayer();
    return player ? player.getCurrentTime() : 0;
  }

  getDuration() {
    const player = this.getActivePlayer();
    const element = player?.elementRef?.value;
    const duration = element?.duration;
    if (!duration || !isFinite(duration)) return 0;
    return duration;
  }

  /**
   * 指令目标：仅音频模式下只作用于 audio（video 已冻结，不再下发任何指令）；
   * 其他模式下作用于所有已启用的播放器。
   */
  getControlTargets() {
    if (this.audioOnly) {
      return this.audioPlayer && this.audioPlayer.isEnabled
        ? [this.audioPlayer]
        : [];
    }
    return [this.videoPlayer, this.audioPlayer].filter(
      (player) => player && player.isEnabled
    );
  }

  forEachEnabledPlayer(callback) {
    this.getControlTargets().forEach(callback);
  }

  play() {
    console.log("play");
    this.forEachEnabledPlayer((player) => player.play());
    this.startReportStats();
  }

  pause() {
    console.log("pause");
    this.forEachEnabledPlayer((player) => player.pause());
    this.stopReportStats();
  }

  seek(time) {
    console.log("seek", time);
    this.forEachEnabledPlayer((player) => player.setCurrentTime(time));
  }

  setVolume(volume) {
    console.log("setVolume", volume);
    this.forEachEnabledPlayer((player) => player.setVolume(volume));
  }

  getVolume() {
    const player = this.getActivePlayer();
    return player ? player.getVolume() : 1;
  }

  setPlaybackRate(rate) {
    console.log("setPlaybackRate", rate);
    this.forEachEnabledPlayer((player) => player.setPlaybackRate(rate));
  }

  checkAVSync() {
    // 仅音频模式下 video 是冻结的，不能再拿它去对齐音频
    if (this.audioOnly) return;
    this.avSyncManager.checkSync();
  }

  reportStats() {
    const player = this.getActivePlayer();
    if (!player) return;
    try {
      emitEvent("stats", player.getStats());
    } catch (ex) {
      console.warn("reportStats error", ex);
    }
  }

  startReportStats() {
    this.reportStatsTimer = setInterval(() => {
      this.reportStats();
    }, 2000);
    console.log("startReportStats", this.reportStatsTimer);
  }

  stopReportStats() {
    console.log("stopReportStats", this.reportStatsTimer);
    if (this.reportStatsTimer) clearInterval(this.reportStatsTimer);
  }

  /**
   * 上下镜像翻转
   */
  flipVertical() {
    console.log("flipVertical");
    this.transformState.flipVertical = !this.transformState.flipVertical;
    this._applyTransforms();
  }

  /**
   * 左右镜像翻转
   */
  flipHorizontal() {
    console.log("flipHorizontal");
    this.transformState.flipHorizontal = !this.transformState.flipHorizontal;
    this._applyTransforms();
  }

  /**
   * 画面缩放
   * @param {number} scaleFactor 缩放比例 (1 = 100%)
   */
  zoom(scaleFactor) {
    console.log("zoom", scaleFactor);
    this.transformState.scale = Math.max(0.1, scaleFactor); // 限制最小缩放
    this._applyTransforms();
  }

  /**
   * 画面移动
   * @param {number} x 水平移动距离 (像素)
   * @param {number} y 垂直移动距离 (像素)
   */
  move(x, y) {
    console.log("move", x, y);
    this.transformState.translateX += x;
    this.transformState.translateY += y;
    this._applyTransforms();
  }

  /**
   * 重置所有变换
   */
  resetTransforms() {
    console.log("resetTransforms");
    this.transformState = {
      scale: 1,
      translateX: 0,
      translateY: 0,
      flipHorizontal: false,
      flipVertical: false,
    };
    this._applyTransforms();
  }

  /**
   * 打开/关闭画中画模式
   * @returns {Promise} 返回画中画操作的结果
   */
  async togglePictureInPicture() {
    console.log("togglePictureInPicture");
    const videoElement = this.videoPlayer.elementRef.value;

    if (!videoElement) {
      console.error("Video element not found");
      return;
    }

    try {
      if (document.pictureInPictureElement === videoElement) {
        // 如果已经是画中画模式，则退出
        await document.exitPictureInPicture();
        return { success: true, action: "exit" };
      } else {
        // 否则进入画中画模式
        await videoElement.requestPictureInPicture();
        return { success: true, action: "enter" };
      }
    } catch (error) {
      console.error("Picture-in-Picture error:", error);
      return { success: false, error: error.message };
    }
  }

  capture() {
    console.log("capture");
    // 仅音频模式 / video 播放器未启用时没有可截取的画面，直接回空数据（应用侧会提示截图失败）
    if (this.audioOnly || !this.videoPlayer || !this.videoPlayer.isEnabled) {
      console.warn("capture skipped: video is not active");
      emitEvent("captureImageData", { imageData: "" });
      return;
    }
    const videoElement = this.videoPlayer.elementRef.value;

    if (!videoElement) {
      console.error("Video element not found");
      emitEvent("captureImageData", { imageData: "" });
      return;
    }
    try {
      const imageData = captureVideoFrame(videoElement);

      console.log("captureImageData", { imageData });
      emitEvent("captureImageData", { imageData });
    } catch (ex) {
      console.error("capture error", ex);
      emitEvent("captureImageData", { imageData: "" });
    }
  }

  /**
   * 应用所有变换到视频元素
   */
  _applyTransforms() {
    const videoElement = this.videoPlayer.elementRef.value;
    if (!videoElement) return;

    const transforms = [];

    // 缩放
    transforms.push(`scale(${this.transformState.scale})`);

    // 位移
    transforms.push(
      `translate(${this.transformState.translateX}px, ${this.transformState.translateY}px)`
    );

    // 镜像翻转
    if (this.transformState.flipHorizontal) {
      transforms.push("scaleX(-1)");
    }
    if (this.transformState.flipVertical) {
      transforms.push("scaleY(-1)");
    }

    videoElement.style.transform = transforms.join(" ");
    videoElement.style.transformOrigin = "center center";
  }
}

export default BasePlayerController;
