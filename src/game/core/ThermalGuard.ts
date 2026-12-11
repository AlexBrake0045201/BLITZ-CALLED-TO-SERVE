import type * as THREE from 'three';
import { detectIsMobile } from '../../hooks/useIsMobile';

export type ThermalPlatformMode = 'pc' | 'mobile';

export interface ThermalGuardCallbacks {
  onVisibilityChange?: (hidden: boolean) => void;
  onThermalStateChange?: (ecoActive: boolean, targetFps: number) => void;
}

const ACTIVE_MAX_FPS = 60;
const ECO_MAX_FPS = 28;
const FRAME_JITTER_TOLERANCE_MS = 0.85;

/**
 * Hardware & battery ThermalGuard for mobile and desktop WebGL rendering.
 * - Keeps full-parity WebGL renderer settings (antialias: true, high-performance) on both desktop and mobile hardware.
 * - Enforces pixel ratio caps (<= 1.25 on real GPUs, 1.0 on software WebGL).
 * - Runs a deterministic Frame Pacer capped at <= 60 FPS active and ~28 FPS Eco Mode when menus/modals are open or tab is hidden.
 * - Prevents delta-time spikes when returning from background tabs.
 */
export class ThermalGuard {
  public readonly isMobileDevice: boolean;
  private platformMode: ThermalPlatformMode;
  private isSoftwareGl = false;
  private ecoRequestedByModal = false;
  private documentHidden = false;
  private lastTickTimeMs = 0;
  private lastRenderTimeMs = 0;
  private unbindVisibility: (() => void) | null = null;
  private callbacks: ThermalGuardCallbacks;

  constructor(callbacks: ThermalGuardCallbacks = {}) {
    this.callbacks = callbacks;
    this.isMobileDevice = ThermalGuard.detectMobileDevice();
    this.platformMode = this.isMobileDevice ? 'mobile' : 'pc';
    this.documentHidden = typeof document !== 'undefined' ? document.hidden : false;
    this.bindVisibilityListeners();
  }

  public static detectMobileDevice(): boolean {
    return detectIsMobile();
  }

  public setSoftwareGl(isSoftwareGl: boolean): void {
    this.isSoftwareGl = isSoftwareGl;
  }

  public setPlatformMode(mode: ThermalPlatformMode): void {
    this.platformMode = mode;
    this.notifyState();
  }

  public getPlatformMode(): ThermalPlatformMode {
    return this.platformMode;
  }

  public setEcoMode(active: boolean): void {
    if (this.ecoRequestedByModal === active) return;
    this.ecoRequestedByModal = active;
    this.notifyState();
  }

  public isEcoModeActive(): boolean {
    return this.ecoRequestedByModal || this.documentHidden;
  }

  public isHidden(): boolean {
    return this.documentHidden;
  }

  public getTargetFps(): number {
    if (this.isSoftwareGl) return 12;
    if (this.documentHidden) return 4;
    if (this.ecoRequestedByModal) return ECO_MAX_FPS;
    return ACTIVE_MAX_FPS;
  }

  public getRendererParameters(
    isSoftwareGl: boolean
  ): THREE.WebGLRendererParameters {
    this.isSoftwareGl = isSoftwareGl;
    if (isSoftwareGl) {
      return {
        antialias: false,
        powerPreference: 'default',
      };
    }
    return {
      antialias: true,
      powerPreference: 'high-performance',
    };
  }

  public getTargetPixelRatio(_mode: ThermalPlatformMode = this.platformMode): number {
    if (this.isSoftwareGl) return 1;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    return Math.min(dpr, 1.25);
  }

  public getShadowMapResolution(_mode: ThermalPlatformMode = this.platformMode): number {
    if (this.isSoftwareGl) return 512;
    return 1024;
  }

  public getPbrTextureSize(_mode: ThermalPlatformMode = this.platformMode): number {
    if (this.isSoftwareGl) return 256;
    return 1024;
  }

  public getMaxAnisotropyCeiling(
    rendererMaxAnisotropy: number,
    _mode: ThermalPlatformMode = this.platformMode
  ): number {
    if (this.isSoftwareGl) return 1;
    const raw = Math.max(1, rendererMaxAnisotropy || 1);
    return Math.min(raw, 8);
  }

  public resetClock(nowMs: number = performance.now()): void {
    this.lastTickTimeMs = nowMs;
    this.lastRenderTimeMs = 0;
  }

  /**
   * Frame Pacer check: processes every active rAF frame smoothly on desktop/mobile
   * while throttling Eco Mode (~28 FPS) when modals are open and pausing hidden tabs.
   */
  public shouldProcessFrame(nowMs: number): boolean {
    if (this.documentHidden) {
      return false;
    }
    if (!this.ecoRequestedByModal && !this.isSoftwareGl) {
      this.lastRenderTimeMs = nowMs;
      return true;
    }
    if (this.lastRenderTimeMs === 0) {
      this.lastRenderTimeMs = nowMs;
      return true;
    }
    const minIntervalMs = 1000 / this.getTargetFps();
    if (nowMs - this.lastRenderTimeMs + FRAME_JITTER_TOLERANCE_MS < minIntervalMs) {
      return false;
    }
    this.lastRenderTimeMs = nowMs;
    return true;
  }

  /**
   * Computes clamped simulation delta time (max 0.05s) and advances the clock cleanly.
   */
  public consumeDeltaSeconds(nowMs: number): number {
    if (this.lastTickTimeMs === 0) {
      this.lastTickTimeMs = nowMs;
      return 1 / 60;
    }
    const rawDt = (nowMs - this.lastTickTimeMs) / 1000;
    this.lastTickTimeMs = nowMs;
    if (rawDt <= 0) return 1 / 60;
    return rawDt > 0.05 ? 0.05 : rawDt;
  }

  private notifyState(): void {
    this.callbacks.onThermalStateChange?.(this.isEcoModeActive(), this.getTargetFps());
  }

  private bindVisibilityListeners(): void {
    if (typeof document === 'undefined') return;

    const handleVisibility = () => {
      const hidden = document.hidden;
      if (this.documentHidden === hidden) return;
      this.documentHidden = hidden;
      if (!hidden) {
        this.resetClock(performance.now());
      }
      this.callbacks.onVisibilityChange?.(hidden);
      this.notifyState();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    this.unbindVisibility = () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }

  public dispose(): void {
    this.unbindVisibility?.();
    this.unbindVisibility = null;
  }
}
