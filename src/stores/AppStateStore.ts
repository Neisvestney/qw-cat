import React from "react";
import {makeAutoObservable, runInAction, toJS} from "mobx";
import {
  CustomExportPreset,
  detectHwEncoders,
  FfmpegSettings,
  FfmpegSettingsState,
  getCustomExportPresets,
  getFfmpegSettings,
  getGpuVendors,
  getIntegratedServerState,
  GpuAcceleration,
  getRecentVideos,
  getRecordingSettings,
  setRecordingSettings,
  RecordingSettings,
  Recording,
  getRecordings,
  recordingThumbnail,
  openRecording,
  openRecentVideo,
  RecentVideo,
  removeRecentVideo,
  saveCustomExportPresets,
  selectNewVideoFile,
  setFfmpegSettings,
} from "../generated";
import VideoEditorStore from "./VideoEditorStore.ts";
import {SelectNewVideoFileEvent} from "../generated/bindings/SelectNewVideoFileEvent.ts";
import FfmpegTasksQueue from "./FfmpegTasksQueue.ts";
import {IntegratedServerStarted} from "../generated/bindings/IntegratedServerStarted.ts";
import {emit} from "@tauri-apps/api/event";
import {AsyncEventsDisposer, createAsyncEventsDisposer} from "../lib/createAsyncEventsDisposer.ts";
import {EXPORT_PRESETS, fromCustomExportPreset} from "../lib/exportPresets.ts";

const RECORDINGS_KEY = "recordings.hasRecordings";
const PREFER_GPU_KEY = "export.preferGpu";
const LAST_PRESET_KEY = "export.lastPreset";

function readStorage(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Settings just won't persist
  }
}

class AppStateStore {
  currentVideo: VideoEditorStore | null = null;
  ffmpegTasksQueue = new FfmpegTasksQueue();

  filePickingInProgress = false;
  fileProcessingInfo = false;

  integratedServerStatus: IntegratedServerStarted | null = null;

  // null until the first detection finishes
  hwEncoders: string[] | null = null;

  // GPU vendors that exist on this OS, null until loaded or when the backend can't tell
  gpuVendors: GpuAcceleration[] | null = null;

  preferGpuEncoding = readStorage(PREFER_GPU_KEY) == "true";

  // May point to a deleted custom preset, so it's resolved on use
  lastExportPreset: string | null = readStorage(LAST_PRESET_KEY);

  customExportPresets: CustomExportPreset[] = [];

  recentVideos: RecentVideo[] = [];

  recordings: (Recording & {failed?: boolean})[] = [];
  recordingSettings: RecordingSettings | null = null;
  showRecordingSkeleton = !["false", "disabled"].includes(readStorage(RECORDINGS_KEY) ?? "");
  private recordingLimit = 0;
  private recordingGeneration = 0;

  async loadRecordingSettings() {
    const settings = await getRecordingSettings();
    runInAction(() => {
      this.recordingSettings = settings;
      if (!settings.enabled) this.showRecordingSkeleton = false;
    });
  }

  async saveRecordingSettings(settings: RecordingSettings) {
    await setRecordingSettings({settings});
    runInAction(() => {
      if (!settings.enabled) {
        writeStorage(RECORDINGS_KEY, "disabled");
      } else if (
        !this.recordingSettings?.enabled ||
        settings.folder != this.recordingSettings.folder
      ) {
        writeStorage(RECORDINGS_KEY, "unknown");
      }
      this.recordingSettings = settings;
      this.recordings = [];
      this.showRecordingSkeleton = settings.enabled && readStorage(RECORDINGS_KEY) != "false";
    });
    void this.refreshRecordings(this.recordingLimit);
  }

  refreshVisibleRecordings() {
    return this.refreshRecordings(this.recordingLimit);
  }

  async refreshRecordings(limit: number) {
    this.recordingLimit = limit;
    const generation = ++this.recordingGeneration;
    if (!limit) return;
    try {
      if (!this.recordingSettings) await this.loadRecordingSettings();
      if (generation != this.recordingGeneration || !this.recordingSettings?.enabled) return;
      const videos = await getRecordings({limit});
      if (generation != this.recordingGeneration) return;
      const present = String(videos.length > 0);
      if (readStorage(RECORDINGS_KEY) != present) writeStorage(RECORDINGS_KEY, present);
      runInAction(() => {
        this.recordings = videos;
        this.showRecordingSkeleton = false;
      });
      for (const video of this.recordings) {
        if (!video.thumbnail) void this.loadRecordingThumbnail(video, generation);
      }
    } catch (e) {
      console.error("Can't scan recordings", e);
      if (generation == this.recordingGeneration)
        runInAction(() => {
          this.showRecordingSkeleton = false;
        });
    }
  }

  private async loadRecordingThumbnail(video: Recording & {failed?: boolean}, generation: number) {
    const {path, modifiedAt} = video;
    try {
      const thumbnail = await recordingThumbnail({path, modifiedAt});
      runInAction(() => {
        video.thumbnail = thumbnail;
      });
    } catch {
      runInAction(() => {
        video.failed = true;
      });
      if (generation == this.recordingGeneration && Math.abs(Date.now() - modifiedAt) < 5000) {
        setTimeout(() => {
          if (generation == this.recordingGeneration && !this.currentVideo)
            void this.refreshRecordings(this.recordingLimit);
        }, 2000);
      }
    }
  }

  openRecording(path: string) {
    return this.openListedVideo(path, true);
  }

  get exportPresets() {
    return [...EXPORT_PRESETS, ...this.customExportPresets.map(fromCustomExportPreset)];
  }

  private hwEncodersRequest: Promise<string[]> | null = null;

  // Detected once per session; retried only while ffmpeg is not installed yet
  private hwEncodersFinal = false;

  // Bumped when ffmpeg changes, so a detection still running for the old one is discarded
  private hwEncodersGeneration = 0;

  loadHwEncoders(): Promise<string[]> {
    if (this.hwEncodersFinal && this.hwEncoders) return Promise.resolve(this.hwEncoders);

    const generation = this.hwEncodersGeneration;
    this.hwEncodersRequest ??= detectHwEncoders()
      .catch(() => ({encoders: [], ffmpegInstalled: false}))
      .then((result) => {
        if (generation != this.hwEncodersGeneration) return this.loadHwEncoders();
        runInAction(() => {
          this.hwEncoders = result.encoders;
          this.hwEncodersFinal = result.ffmpegInstalled;
          this.hwEncodersRequest = null;
        });
        return result.encoders;
      });
    return this.hwEncodersRequest;
  }

  async loadGpuVendors() {
    // On failure nothing is filtered and the encoder probe alone decides
    const vendors = await getGpuVendors().catch((e): null => {
      console.error("Can't load GPU vendors", e);
      return null;
    });
    runInAction(() => {
      this.gpuVendors = vendors;
    });
  }

  setPreferGpuEncoding(preferGpu: boolean) {
    this.preferGpuEncoding = preferGpu;
    writeStorage(PREFER_GPU_KEY, String(preferGpu));
  }

  setLastExportPreset(preset: string) {
    this.lastExportPreset = preset;
    writeStorage(LAST_PRESET_KEY, preset);
  }

  async loadCustomExportPresets() {
    const presets = await getCustomExportPresets();
    runInAction(() => {
      this.customExportPresets = presets;
    });
  }

  addCustomExportPreset(preset: CustomExportPreset) {
    this.customExportPresets.push(preset);
    return this.persistCustomExportPresets();
  }

  renameCustomExportPreset(id: string, title: string) {
    const preset = this.customExportPresets.find((p) => p.id == id);
    if (!preset) return Promise.resolve();
    preset.title = title;
    return this.persistCustomExportPresets();
  }

  deleteCustomExportPreset(id: string) {
    this.customExportPresets = this.customExportPresets.filter((p) => p.id != id);
    if (this.currentVideo?.exportPreset == id) this.currentVideo.setExportPreset("custom");
    return this.persistCustomExportPresets();
  }

  exportPresetsSaveError: string | null = null;

  clearExportPresetsSaveError() {
    this.exportPresetsSaveError = null;
  }

  private persistCustomExportPresets() {
    return saveCustomExportPresets({presets: toJS(this.customExportPresets)}).catch((e) => {
      console.error("Can't save custom export presets", e);
      runInAction(() => {
        this.exportPresetsSaveError = String(e);
      });
    });
  }

  ffmpegSettings: FfmpegSettingsState | null = null;
  settingsDialogOpen = false;

  get ffmpegSourceRequired() {
    return this.ffmpegSettings != null && this.ffmpegSettings.settings.source == null;
  }

  async loadFfmpegSettings() {
    const settings = await getFfmpegSettings();
    runInAction(() => {
      this.ffmpegSettings = settings;
    });
  }

  // Throws when the chosen ffmpeg isn't usable, the caller shows the message
  async saveFfmpegSettings(settings: FfmpegSettings) {
    await setFfmpegSettings({settings});
    runInAction(() => {
      // Another ffmpeg build may support other encoders
      this.hwEncoders = null;
      this.hwEncodersFinal = false;
      this.hwEncodersRequest = null;
      this.hwEncodersGeneration++;
    });
    await this.loadFfmpegSettings();
  }

  openSettingsDialog() {
    this.settingsDialogOpen = true;
    if (!this.recordingSettings) void this.loadRecordingSettings().catch(console.error);
    this.loadFfmpegSettings().catch((e) => console.error("Can't load ffmpeg settings", e));
  }

  closeSettingsDialog() {
    this.settingsDialogOpen = false;
  }

  private disposer: AsyncEventsDisposer | null = null;

  get selectNewVideoFileDisabled() {
    return this.filePickingInProgress || this.fileProcessingInfo;
  }

  async selectNewVideoFile() {
    if (this.selectNewVideoFileDisabled) return;

    this.filePickingInProgress = true;
    await selectNewVideoFile();
  }

  async loadRecentVideos() {
    const videos = await getRecentVideos();
    runInAction(() => {
      this.recentVideos = videos;
    });
  }

  async removeRecentVideo(path: string) {
    this.recentVideos = this.recentVideos.filter((v) => v.path != path);
    try {
      await removeRecentVideo({path});
    } catch (e) {
      console.error("Can't remove recent video", e);
      await this.loadRecentVideos();
    }
  }

  openRecentVideo(path: string) {
    return this.openListedVideo(path, false);
  }

  private async openListedVideo(path: string, recording: boolean) {
    if (this.selectNewVideoFileDisabled) return;

    this.filePickingInProgress = true;
    try {
      await (recording ? openRecording({path}) : openRecentVideo({path}));
    } catch (e) {
      console.error("Can't open video", e);
      runInAction(() => {
        this.filePickingInProgress = false;
        this.fileProcessingInfo = false;
      });
      if (recording) await this.refreshRecordings(this.recordingLimit);
      else await this.loadRecentVideos();
    }
  }

  closeCurrentVideo() {
    this.currentVideo = null;
  }

  async init() {
    const disposer = createAsyncEventsDisposer();
    this.disposer = disposer;
    this.loadCustomExportPresets().catch((e) =>
      console.error("Can't load custom export presets", e),
    );
    this.loadFfmpegSettings().catch((e) => console.error("Can't load ffmpeg settings", e));
    // Before frontend-initialized, so a video opened from CLI args already sees every vendor
    await this.loadGpuVendors();
    await this.subscribeToIntegratedServerEvents(disposer);
    await this.subscribeToVideoSelectionEvent(disposer);
    await this.ffmpegTasksQueue.listenToFfmpegEvents(disposer);
    await emit("frontend-initialized").then(() => {
      console.log("Frontend initialized");
    });
  }

  dispose() {
    this.disposer?.dispose();
  }

  async subscribeToVideoSelectionEvent(disposer: AsyncEventsDisposer) {
    await disposer.addListener<SelectNewVideoFileEvent>("select-new-video-file-event", (e) => {
      runInAction(() => {
        console.log("select-new-video-file-event", e.payload);
        switch (e.payload.event) {
          case "videoFilePicked":
            this.filePickingInProgress = false;
            this.fileProcessingInfo = true;
            break;
          case "videoFileInfoReady":
            if (e.payload.videoFile != null) {
              this.currentVideo = new VideoEditorStore(
                this,
                e.payload.videoFile.path,
                e.payload.videoFile.audio_steams,
                e.payload.videoFile.video_stream,
              );
            }
            this.fileProcessingInfo = false;
            break;
          case "videoAudioSteamsReady":
            if (!this.currentVideo) return;
            if (this.currentVideo.path != e.payload.videoFile) return;
            this.currentVideo.updateAudioStreamsFilePaths(e.payload.audioStreams);
            break;
        }
      });
    });
  }

  async subscribeToIntegratedServerEvents(disposer: AsyncEventsDisposer) {
    await disposer.addListener<IntegratedServerStarted>("integrated-server-started", (e) => {
      runInAction(() => {
        this.integratedServerStatus = e.payload;
      });
    });
    const integratedServerState = await getIntegratedServerState();
    if (integratedServerState) {
      runInAction(() => {
        this.integratedServerStatus = integratedServerState;
      });
    }
  }

  constructor() {
    makeAutoObservable(this, {}, {autoBind: true});
  }
}

export const AppStateStoreContext = React.createContext<AppStateStore>(null!);

export default AppStateStore;
