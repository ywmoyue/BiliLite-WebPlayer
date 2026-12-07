import { emitEvent } from "../iframeEvents";

class ShakaMediaPlayer {
  constructor(elementRef, mediaType, shakaPlayer, config) {
    this.elementRef = elementRef;
    this.mediaType = mediaType;
    this.shakaPlayer = shakaPlayer;

    this.config = config;
    this.isEnabled = true;
    this.currentPlaybackRate = 1.0;
    this.loaded = false;
    this.loadedCallback = null;
    this.handleLoadedDataBind = this.handleLoadedData.bind(this);
  }

  async init(mediaData, loadedCallback = null) {
    if (!mediaData.url) {
      this.isEnabled = false;
      if (loadedCallback) loadedCallback();
      return;
    }

    this.loadedCallback = loadedCallback;
    this.elementRef.value.addEventListener(
      "loadeddata",
      this.handleLoadedDataBind
    );

    await this.shakaPlayer.attach(this.elementRef.value);
    this.shakaPlayer.configure(this.config);
    this.shakaPlayer.addEventListener("error", this.onErrorEvent);
    this.startFrozenCheckTimer();
    try {
      await this.shakaPlayer.load(mediaData.url, null, mediaData.contentType);
      console.log(`The ${this.mediaType} has now been loaded!`);
      // MSS/DASH 这类走 MSE 的清单，<video> 的 loadeddata 要等播放管线真正启动才会触发，
      // 而宿主是收到 loaded 才去播放 —— 只等 loadeddata 会互相等死（状态机卡在 Loading）。
      // 因此清单类型以 load() 完成作为就绪信号；loadeddata 仍然保留，触发后幂等补齐。
      if (this.isManifestType(mediaData.contentType)) {
        this.markLoaded();
      }
    } catch (e) {
      this.onError(e);
    }
  }

  isManifestType(contentType) {
    return (
      typeof contentType === "string" && /dash\+xml|mpegurl|manifest/i.test(contentType)
    );
  }

  markLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    if (this.loadedCallback) {
      this.loadedCallback();
    }
  }

  startFrozenCheckTimer() {
    if (this.mediaType != "video") return;
    if (this.frozenCheckTimer) {
      this.stopFrozenCheckTimer();
    }
    this.frozenCheckTimer = setInterval(() => {
      if (
        !this.elementRef.value.paused &&
        this.elementRef.value.currentTime == this.lastPlayTime
      ) {
        console.log("检测到视频冻结");
      }
      this.lastPlayTime = this.elementRef.value.currentTime;
    }, 1000);
  }

  stopFrozenCheckTimer() {
    if (this.frozenCheckTimer) clearInterval(this.frozenCheckTimer);
  }

  handleLoadedData() {
    this.markLoaded();
  }

  dispose() {
    try {
      this.elementRef.value.removeEventListener(
        "loadeddata",
        this.handleLoadedDataBind
      );
      this.loadedCallback = null;
      this.stopFrozenCheckTimer();
    } catch (ex) {
      console.warn(ex);
    }
  }

  onErrorEvent = (event) => {
    this.onError(event.detail);
  };

  onError(error) {
    console.error("Error code", error.code, "object", error);
    // 把加载/播放错误上报给应用，便于应用侧回退到分离模式
    try {
      emitEvent("error", {
        code: error?.code,
        message: String(error?.message || error || "unknown"),
        mediaType: this.mediaType,
      });
    } catch (ex) {
      console.warn("emit error event failed", ex);
    }
  }

  setCurrentTime(time) {
    this.elementRef.value.currentTime = time;
  }

  getCurrentTime() {
    return this.elementRef.value.currentTime;
  }

  setPlaybackRate(rate) {
    this.currentPlaybackRate = rate;
    this.elementRef.value.playbackRate = rate;
  }

  getPlaybackRate() {
    return this.elementRef.value.playbackRate;
  }

  play() {
    this.elementRef.value.play();
  }

  pause() {
    this.elementRef.value.pause();
  }

  setVolume(volume) {
    this.elementRef.value.volume = volume;
  }

  getVolume() {
    return this.elementRef.value.volume;
  }

  getStats() {
    const stats = this.shakaPlayer.getStats();
    return {
      width: stats.width,
      height: stats.height,
      decodedFrames: stats.decodedFrames,
      droppedFrames: stats.droppedFrames,
    };
  }
}

export default ShakaMediaPlayer;
