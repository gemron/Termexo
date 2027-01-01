import {
  AfterViewInit,
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';

import type { HeliFlightMood } from '../core/models/floating-widget.models';
import type { TerminalStatus } from '../core/models/workspace.models';

export interface HeliSatellite {
  status: TerminalStatus;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface ProjectedPoint {
  x: number;
  y: number;
  z: number;
  scale: number;
}

interface Palette {
  primary: [number, number, number];
  secondary: [number, number, number];
  tertiary: [number, number, number];
  visor: string;
  glow: string;
}

interface Spring {
  value: number;
  velocity: number;
}

interface Shockwave {
  radius: number;
  alpha: number;
  color: [number, number, number];
}

interface BurstSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  size: number;
  color: [number, number, number];
}

interface FlameEmber {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  kind: 'flame' | 'spark';
  seed: number;
}

interface RotorThermal {
  primary: [number, number, number];
  secondary: [number, number, number];
  rim: [number, number, number];
  core: [number, number, number];
  glow: string;
  /** 0 = calm ice-blue, 0.35 = emerald cruise, 0.70 = molten amber, 1.0 = blazing fire */
  heat: number;
  /** 0..1 intensity of flame wisps & flying hot sparks */
  fire: number;
}

const THERMAL_COOL_PRIMARY: [number, number, number] = [108, 214, 250];
const THERMAL_COOL_SECONDARY: [number, number, number] = [74, 168, 238];
const THERMAL_COOL_RIM: [number, number, number] = [96, 198, 246];

const THERMAL_CRUISE_PRIMARY: [number, number, number] = [56, 236, 178];
const THERMAL_CRUISE_SECONDARY: [number, number, number] = [56, 214, 224];
const THERMAL_CRUISE_RIM: [number, number, number] = [90, 244, 196];

const THERMAL_TURBO_PRIMARY: [number, number, number] = [248, 194, 72];
const THERMAL_TURBO_SECONDARY: [number, number, number] = [242, 146, 56];
const THERMAL_TURBO_RIM: [number, number, number] = [248, 166, 58];

const THERMAL_FIRE_PRIMARY: [number, number, number] = [246, 132, 68];
const THERMAL_FIRE_SECONDARY: [number, number, number] = [252, 214, 148];
const THERMAL_FIRE_RIM: [number, number, number] = [238, 86, 52];

/**
 * Floor between rendered frames to prevent 120–240Hz displays from double-rendering the small HUD
 * canvas while preserving full 60–82 FPS smoothness across all refresh rates (60Hz never skips).
 */
const MIN_FRAME_INTERVAL_MS = 11.5;

function computeRotorThermal(absOmega: number, sustainedFire: number): RotorThermal {
  if (absOmega <= 12.5) {
    const k = Math.max(0, Math.min(1, absOmega / 12.5));
    const primary = mixRgb(THERMAL_COOL_PRIMARY, THERMAL_CRUISE_PRIMARY, k * 0.25);
    const secondary = mixRgb(THERMAL_COOL_SECONDARY, THERMAL_CRUISE_SECONDARY, k * 0.22);
    const rim = mixRgb(THERMAL_COOL_RIM, THERMAL_CRUISE_RIM, k * 0.22);
    return {
      primary,
      secondary,
      rim,
      core: [228, 250, 255],
      glow: rgba(primary, 0.32 + k * 0.18),
      heat: k * 0.18,
      fire: 0,
    };
  }
  if (absOmega <= 21.5) {
    const k = (absOmega - 12.5) / 9.0;
    const primary = mixRgb(
      mixRgb(THERMAL_COOL_PRIMARY, THERMAL_CRUISE_PRIMARY, 0.25),
      THERMAL_CRUISE_PRIMARY,
      k,
    );
    const secondary = mixRgb(
      mixRgb(THERMAL_COOL_SECONDARY, THERMAL_CRUISE_SECONDARY, 0.22),
      THERMAL_CRUISE_SECONDARY,
      k,
    );
    const rim = mixRgb(
      mixRgb(THERMAL_COOL_RIM, THERMAL_CRUISE_RIM, 0.22),
      THERMAL_CRUISE_RIM,
      k,
    );
    return {
      primary,
      secondary,
      rim,
      core: [232, 255, 246],
      glow: rgba(primary, 0.52 + k * 0.14),
      heat: 0.18 + k * 0.3,
      fire: 0,
    };
  }
  if (absOmega <= 32.0 && sustainedFire <= 0.01) {
    const k = Math.min(1, (absOmega - 21.5) / 10.5);
    const primary = mixRgb(THERMAL_CRUISE_PRIMARY, THERMAL_TURBO_PRIMARY, k);
    const secondary = mixRgb(THERMAL_CRUISE_SECONDARY, THERMAL_TURBO_SECONDARY, k);
    const rim = mixRgb(THERMAL_CRUISE_RIM, THERMAL_TURBO_RIM, k);
    const core = mixRgb([232, 255, 246], [255, 244, 212], k);
    return {
      primary,
      secondary,
      rim,
      core,
      glow: rgba(rim, 0.62 + k * 0.12),
      heat: 0.48 + k * 0.32,
      fire: 0,
    };
  }
  const k = Math.max(0, Math.min(1, sustainedFire));
  const primary = mixRgb(THERMAL_TURBO_PRIMARY, THERMAL_FIRE_PRIMARY, k * 0.85);
  const secondary = mixRgb(THERMAL_TURBO_SECONDARY, THERMAL_FIRE_SECONDARY, k * 0.72);
  const rim = mixRgb(THERMAL_TURBO_RIM, THERMAL_FIRE_RIM, k * 0.82);
  const core = mixRgb([255, 244, 212], [255, 248, 224], k);
  return {
    primary,
    secondary,
    rim,
    core,
    glow: rgba(rim, 0.72 + k * 0.12),
    heat: 0.8 + k * 0.2,
    fire: k,
  };
}

const MOOD_PALETTES: Record<HeliFlightMood, Palette> = {
  idle: {
    primary: [88, 211, 170],
    secondary: [102, 201, 189],
    tertiary: [104, 169, 232],
    visor: '#dffcf0',
    glow: 'rgba(88, 211, 170, 0.3)',
  },
  active: {
    primary: [58, 236, 174],
    secondary: [62, 216, 224],
    tertiary: [96, 175, 255],
    visor: '#ecfff7',
    glow: 'rgba(58, 236, 174, 0.54)',
  },
  attention: {
    primary: [247, 188, 66],
    secondary: [255, 154, 72],
    tertiary: [98, 220, 188],
    visor: '#fff5d6',
    glow: 'rgba(247, 188, 66, 0.54)',
  },
  danger: {
    primary: [244, 108, 96],
    secondary: [255, 152, 88],
    tertiary: [104, 169, 232],
    visor: '#ffe8e5',
    glow: 'rgba(244, 108, 96, 0.54)',
  },
};

function rgba(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function stepSpring(spring: Spring, target: number, stiffness: number, damping: number, dt: number): number {
  const force = (target - spring.value) * stiffness;
  spring.velocity = (spring.velocity + force * dt) * Math.exp(-damping * dt);
  spring.value += spring.velocity * dt;
  return spring.value;
}

function statusPipColor(status: TerminalStatus): [number, number, number] {
  switch (status) {
    case 'WAITING_APPROVAL':
    case 'WAITING_INPUT':
      return [247, 188, 66];
    case 'FAILED':
    case 'RATE_LIMITED':
      return [244, 108, 96];
    case 'THINKING':
      return [72, 214, 240];
    case 'RUNNING':
    case 'STARTING':
      return [62, 234, 168];
    case 'COMPLETED':
      return [110, 216, 152];
    default:
      return [142, 168, 160];
  }
}

/**
 * Renders the Termexo logo (top 3-node circuit rotor + mast + rounded `>_` terminal body)
 * as a spring-damped 3D cyber-helicopter drone:
 * - Rotor speed scales dynamically with active running agent count AND real-time token burn rate.
 * - Spools smoothly all the way down to 0 RPM (aligned horizontally in iconic Termexo logo pose)
 *   when all agents are idle.
 * - Lively cursor interaction: gaze-tracking `>_` visor, buoyant hover wake-up, playful click/poke
 *   squash-bounce + 360° pirouette + happy `^ ^` visor blink + shockwave sparkles, and wheel flicks.
 */
@Component({
  selector: 'app-termexo-heli-canvas',
  template: `
    <canvas
      #canvas
      class="heli-canvas"
      [style.width.px]="size()"
      [style.height.px]="size()"
      aria-hidden="true"
    ></canvas>
  `,
  styles: `
    :host {
      display: inline-grid;
      place-items: center;
      flex: none;
      line-height: 0;
    }

    .heli-canvas {
      display: block;
      user-select: none;
      pointer-events: none;
    }
  `,
})
export class TermexoHeliCanvasComponent implements AfterViewInit {
  readonly size = input(98);
  readonly mood = input<HeliFlightMood>('idle');
  readonly activeCount = input(0);
  readonly tokensPerSec = input(0);
  readonly satellites = input<readonly HeliSatellite[]>([]);
  readonly pointerTiltX = input(0);
  readonly pointerTiltY = input(0);
  readonly hovered = input(false);
  readonly pokeNonce = input(0);
  readonly wheelImpulse = input<{ nonce: number; delta: number }>({ nonce: 0, delta: 0 });
  readonly liveRpm = output<number>();

  private readonly canvasRef = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly destroyRef = inject(DestroyRef);

  private rafId = 0;
  private lastTimestamp = 0;
  private elapsed = 0;
  private featherCache?: {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
    horiz: CanvasGradient;
    vert: CanvasGradient;
  };
  private rotorAngle = 0;
  private angularVelocity = 0;
  private manualSpinImpulse = 0;
  private downwashAlpha = 0;
  private lastReportedRpm = -1;
  private lastRpmEmitAt = 0;

  // Spring-damper physical state for bouncy, alive cursor reactions.
  private tiltXSpring: Spring = { value: 0, velocity: 0 };
  private tiltYSpring: Spring = { value: 0, velocity: 0 };
  private hoverLiftSpring: Spring = { value: 0, velocity: 0 };
  private scaleSpring: Spring = { value: 1, velocity: 0 };
  private pirouetteSpring: Spring = { value: 0, velocity: 0 };
  private happyTimer = 0;

  private lastPokeNonce = 0;
  private lastWheelNonce = 0;
  private reducedMotion = false;
  private appliedCssSize = 0;
  private appliedDpr = 0;
  private shockwaves: Shockwave[] = [];
  private burstSparks: BurstSpark[] = [];
  private flameEmbers: FlameEmber[] = [];
  private emberSpawnCarry = 0;
  private sustainedFire = 0;
  private particles: Array<{
    angle: number;
    radius: number;
    y: number;
    speed: number;
    life: number;
    size: number;
  }> = [];

  constructor() {
    effect(() => {
      this.size();
      this.syncCanvasDimensions();
    });

    // React to playful click/poke on the drone logo.
    effect(() => {
      const nonce = this.pokeNonce();
      if (nonce > this.lastPokeNonce) {
        this.lastPokeNonce = nonce;
        this.triggerPoke();
      }
    });

    // React to mouse-wheel kinetic flick over the drone.
    effect(() => {
      const kick = this.wheelImpulse();
      if (kick.nonce > this.lastWheelNonce) {
        this.lastWheelNonce = kick.nonce;
        const direction = kick.delta >= 0 ? 1 : -1;
        this.manualSpinImpulse = Math.max(-18, Math.min(22, this.manualSpinImpulse + direction * 7.5));
        this.scaleSpring.velocity += 0.9;
      }
    });
  }

  ngAfterViewInit(): void {
    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    this.reducedMotion = media?.matches ?? false;
    const onMotionChange = (event: MediaQueryListEvent) => {
      this.reducedMotion = event.matches;
      this.schedule();
    };
    media?.addEventListener('change', onMotionChange);

    const onVisibility = () => {
      if (document.hidden) {
        this.stop();
      } else {
        this.lastTimestamp = 0;
        this.schedule();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    this.particles = Array.from({ length: 18 }, (_, index) => ({
      angle: (index / 18) * Math.PI * 2,
      radius: 0.25 + (index % 5) * 0.14,
      y: 0.45 + (index % 7) * 0.16,
      speed: 0.35 + (index % 4) * 0.14,
      life: (index % 9) / 9,
      size: 1.1 + (index % 3) * 0.45,
    }));

    this.syncCanvasDimensions();
    this.schedule();

    this.destroyRef.onDestroy(() => {
      this.featherCache = undefined;
      this.stop();
      media?.removeEventListener('change', onMotionChange);
      document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  private triggerPoke(): void {
    const palette = MOOD_PALETTES[this.mood()];
    // Squash-and-stretch spring impulse + buoyant hop + 360° celebratory yaw pirouette!
    this.scaleSpring.value = 0.84;
    this.scaleSpring.velocity = 5.4;
    this.hoverLiftSpring.velocity -= 2.6;
    this.pirouetteSpring.value -= Math.PI * 2;
    this.manualSpinImpulse = Math.min(24, this.manualSpinImpulse + 14.5);
    this.happyTimer = 0.62;

    const cx = this.size() * 0.5;
    const cy = this.size() * 0.54;
    this.shockwaves.push(
      { radius: 8, alpha: 0.85, color: palette.primary },
      { radius: 3, alpha: 0.65, color: palette.tertiary },
    );

    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.random() * 0.35;
      const spd = 48 + Math.random() * 68;
      this.burstSparks.push({
        x: cx,
        y: cy,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 14,
        life: 1,
        size: 1.4 + Math.random() * 1.4,
        color: i % 2 === 0 ? palette.primary : palette.tertiary,
      });
    }
  }

  private syncCanvasDimensions(): void {
    const canvas = this.canvasRef()?.nativeElement;
    if (!canvas) return;
    const cssSize = this.size();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const target = Math.max(1, Math.round(cssSize * dpr));
    const scale = target / cssSize;
    if (
      canvas.width !== target ||
      canvas.height !== target ||
      this.appliedCssSize !== cssSize ||
      this.appliedDpr !== dpr
    ) {
      canvas.width = target;
      canvas.height = target;
      this.appliedCssSize = cssSize;
      this.appliedDpr = dpr;
    }
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
    }
    if (this.reducedMotion) {
      this.renderFrame(0.016);
    }
  }

  private stop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private schedule(): void {
    if (document.hidden) return;
    if (this.reducedMotion) {
      this.stop();
      this.renderFrame(0);
      return;
    }
    if (this.rafId) return;
    const tick = (now: number) => {
      this.rafId = 0;
      if (document.hidden || this.reducedMotion) return;
      const elapsedMs = this.lastTimestamp ? now - this.lastTimestamp : Infinity;
      if (elapsedMs < MIN_FRAME_INTERVAL_MS) {
        this.rafId = requestAnimationFrame(tick);
        return;
      }
      const dt = this.lastTimestamp ? Math.min(0.05, elapsedMs / 1000) : 0.016;
      this.lastTimestamp = now;
      this.renderFrame(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private renderFrame(dt: number): void {
    const canvas = this.canvasRef()?.nativeElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = this.size();
    const h = this.size();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const target = Math.max(1, Math.round(w * dpr));
    const scale = target / w;
    if (
      canvas.width !== target ||
      canvas.height !== target ||
      this.appliedCssSize !== w ||
      this.appliedDpr !== dpr
    ) {
      canvas.width = target;
      canvas.height = target;
      this.appliedCssSize = w;
      this.appliedDpr = dpr;
    }
    const mood = this.mood();
    const activeCount = this.activeCount();
    const tps = Math.max(0, this.tokensPerSec());
    const hovered = this.hovered();
    const palette = MOOD_PALETTES[mood];

    this.elapsed += dt;
    if (this.happyTimer > 0) {
      this.happyTimer = Math.max(0, this.happyTimer - dt);
    }

    // ── Aerodynamic Rotor Engine ──────────────────────────────────────────
    // Driven ONLY by genuinely active agents & live token burn rate.
    // When idle (0 active & 0 tok/s), spools down cleanly to 0 RPM and parks horizontally!
    const powered = activeCount > 0 || tps >= 0.5;
    const tokenTurbo = tps >= 0.5 ? Math.min(16.0, Math.log1p(tps / 45) * 3.25) : 0;
    const agentBoost = activeCount > 0 ? 5.5 + Math.min(activeCount, 8) * 2.5 : 0;
    const baseTargetOmega = powered ? Math.max(6.2, agentBoost + tokenTurbo) : 0;

    // Decay playful mouse-poke/wheel spin impulse gracefully with aerodynamic drag.
    this.manualSpinImpulse *= Math.exp(-dt * 2.1);
    if (Math.abs(this.manualSpinImpulse) < 0.04) {
      this.manualSpinImpulse = 0;
    }

    const desiredOmega = baseTargetOmega + this.manualSpinImpulse;
    const responseRate = desiredOmega > Math.abs(this.angularVelocity) ? 3.8 : 2.3;
    this.angularVelocity += (desiredOmega - this.angularVelocity) * Math.min(1, dt * responseRate);

    if (!powered && Math.abs(this.manualSpinImpulse) < 0.05 && Math.abs(this.angularVelocity) < 0.95) {
      // Gently park the rotor cleanly in the iconic horizontal Termexo logo alignment (0 or PI).
      const normalized = ((this.rotorAngle % Math.PI) + Math.PI) % Math.PI;
      const distToHorizontal = normalized <= Math.PI / 2 ? -normalized : Math.PI - normalized;
      if (Math.abs(distToHorizontal) < 0.015 && Math.abs(this.angularVelocity) < 0.12) {
        this.rotorAngle = Math.round(this.rotorAngle / Math.PI) * Math.PI;
        this.angularVelocity = 0;
      } else {
        this.angularVelocity *= Math.exp(-dt * 5.2);
        this.rotorAngle += (this.angularVelocity + distToHorizontal * 4.5) * dt;
      }
    } else {
      this.rotorAngle = (this.rotorAngle + this.angularVelocity * dt) % (Math.PI * 2);
    }

    const absOmega = Math.abs(this.angularVelocity);
    // Reserve ember ignition strictly for sustained extreme workload (5+ active agents & heavy burn),
    // ramping gently so brief bursts or casual pokes never ignite the rotor.
    const sustainedLoadExcess = Math.max(0, Math.min(1, (baseTargetOmega - 32.5) / 6.5));
    const targetFire = absOmega > 31.8 && sustainedLoadExcess > 0 ? sustainedLoadExcess : 0;
    const fireRate = targetFire > this.sustainedFire ? 0.5 : 2.4;
    this.sustainedFire += (targetFire - this.sustainedFire) * Math.min(1, dt * fireRate);
    if (this.sustainedFire < 0.01) {
      this.sustainedFire = 0;
    }

    const thermal = computeRotorThermal(absOmega, this.sustainedFire);
    const rpm = absOmega < 0.08 ? 0 : Math.round(absOmega * 95);
    const nowMs = performance.now();
    if (rpm !== this.lastReportedRpm && nowMs - this.lastRpmEmitAt > 180) {
      this.lastReportedRpm = rpm;
      this.lastRpmEmitAt = nowMs;
      this.liveRpm.emit(rpm);
    }

    // Smoothly fade downwash thrust rings in/out with rotor speed.
    const targetDownwash = absOmega > 1.2 ? Math.min(1, absOmega / 14) : 0;
    this.downwashAlpha += (targetDownwash - this.downwashAlpha) * Math.min(1, dt * 4.5);
    if (targetDownwash === 0 && this.downwashAlpha < 0.005) {
      this.downwashAlpha = 0;
    }

    // ── Spring-Damper Attitude & Cursor Tracking ──────────────────────────
    const tiltX = stepSpring(this.tiltXSpring, this.pointerTiltX(), 110, 11, dt);
    const tiltY = stepSpring(this.tiltYSpring, this.pointerTiltY(), 110, 11, dt);
    const hoverLift = stepSpring(this.hoverLiftSpring, hovered ? -0.085 : 0, 140, 12, dt);
    const popScale = stepSpring(this.scaleSpring, hovered ? 1.032 : 1.0, 220, 13, dt);
    const pirouetteYaw = stepSpring(this.pirouetteSpring, 0, 95, 11, dt);

    const t = this.elapsed;
    const cx = w * 0.5;
    const cy = h * 0.59;
    const unit = w * 0.218 * popScale;

    // Gentle buoyant hover while flying; serene poised stillness (only subtle breathing) when parked.
    const flightFactor = Math.min(1, absOmega / 8);
    const hoverAmp =
      flightFactor * (mood === 'attention' ? 0.085 : 0.068) +
      (mood === 'attention' ? 0.03 : 0.012);
    const hoverFreq = flightFactor > 0.2 ? 3.2 : 1.6;
    const hoverY = Math.sin(t * hoverFreq) * hoverAmp + hoverLift;

    // Slight top-down camera elevation (`pitch < 0`) places the front rotor lip cleanly ABOVE
    // the terminal body while the rear rotor arcs higher behind it — eliminating rotor/body clipping.
    const rawPitch =
      -(0.21 + flightFactor * 0.045) +
      Math.sin(t * 1.4) * (0.012 + flightFactor * 0.022) +
      tiltY * 0.14;
    const pitch = Math.max(-0.34, Math.min(-0.06, rawPitch));
    const roll =
      Math.sin(t * 1.15 + 0.6) * (0.014 + flightFactor * 0.068) + tiltX * 0.28;
    const yaw =
      Math.sin(t * 0.72) * (0.055 + flightFactor * 0.14) + tiltX * 0.36 + pirouetteYaw;

    const project = (p: Vec3): ProjectedPoint => {
      const cr = Math.cos(roll);
      const sr = Math.sin(roll);
      let x = p.x * cr - p.y * sr;
      let y = p.x * sr + p.y * cr;
      let z = p.z;

      const cyaw = Math.cos(yaw);
      const syaw = Math.sin(yaw);
      const x1 = x * cyaw + z * syaw;
      const z1 = -x * syaw + z * cyaw;
      x = x1;
      z = z1;

      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      const y2 = y * cp - z * sp;
      const z2 = y * sp + z * cp;
      y = y2;
      z = z2;

      const cameraZ = 5.4;
      const scale = cameraZ / (cameraZ - z);
      return {
        x: cx + x * unit * scale,
        y: cy + (y + hoverY) * unit * scale,
        z,
        scale,
      };
    };

    // Clear the full physical backing store in identity coordinates so fractional DPI scaling
    // (e.g. 125% / 175% where Math.round(w * dpr) > w * dpr) never leaves an uncleared 1px
    // residual strip along the right/bottom canvas edges when particles reach the perimeter.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    // 1. Ambient atmospheric aura (gently warms at extreme sustained overdrive)
    const auraColor =
      thermal.fire > 0.1
        ? mixRgb(palette.primary, thermal.rim, thermal.fire * 0.34)
        : mixRgb(palette.primary, thermal.primary, flightFactor * 0.35);
    const rawAuraRadius = w * (hovered ? 0.48 : 0.44 + thermal.fire * 0.015);
    // Keep the radial glow strictly inside the canvas bounds so its alpha fades to zero before
    // hitting the bottom/left edges (otherwise CSS drop-shadow accentuates a straight clip line).
    const maxSafeAuraRadius = Math.max(w * 0.1, Math.min(cx - 1, cy - 1, w - cx - 1, h - cy - 1));
    const auraRadius = Math.min(rawAuraRadius, maxSafeAuraRadius);
    const aura = ctx.createRadialGradient(cx, cy, w * 0.04, cx, cy, auraRadius);
    const pulse = 0.85 + Math.sin(t * (thermal.fire > 0.35 ? 5.5 : mood === 'attention' ? 5.2 : 2.2)) * 0.15;
    const auraStrength = (hovered ? 0.28 : 0.15) + flightFactor * 0.15 + thermal.fire * 0.05;
    aura.addColorStop(0, rgba(auraColor, auraStrength * pulse));
    aura.addColorStop(0.55, rgba(thermal.secondary, auraStrength * 0.38 * pulse));
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(cx, cy, auraRadius, 0, Math.PI * 2);
    ctx.fill();

    // 2. Holographic downwash thrust rings (fades out cleanly to invisible when idle/parked)
    if (this.downwashAlpha > 0.02) {
      this.drawDownwash(ctx, project, t, absOmega, palette, thermal, dt);
    }

    // 3. Orbiting agent satellites (back hemisphere)
    const sats = this.satellites().slice(0, 6);
    const orbitSpeed = 0.55 + flightFactor * 0.9;
    const projectedSats = sats.map((sat, idx) => {
      const orbitAngle =
        t * (orbitSpeed + idx * 0.1) + (idx / Math.max(1, sats.length)) * Math.PI * 2;
      const rx = 1.48;
      const rz = 1.05;
      const sy = 0.16 + Math.sin(orbitAngle * 2 + idx) * 0.14;
      const pt = project({
        x: Math.cos(orbitAngle) * rx,
        y: sy,
        z: Math.sin(orbitAngle) * rz,
      });
      return { pt, color: statusPipColor(sat.status) };
    });

    for (const sat of projectedSats) {
      if (sat.pt.z < 0) this.drawSatellite(ctx, sat.pt, sat.color);
    }

    // 4. Back-hemisphere rotor pass (strict Z-order behind fuselage — zero clipping!)
    const rotorGeom = this.computeRotorGeometry(project);
    this.drawRotorBackPass(ctx, project, rotorGeom, unit, t, mood, activeCount, absOmega, thermal);

    // 5. Sculpted 3D Termexo Terminal Cockpit / Fuselage + Landing Skids
    this.drawLandingSkids(ctx, project, unit, palette);
    this.drawFuselage(ctx, project, unit, t, mood, hovered, tiltX, tiltY, palette);

    // 6. Front-hemisphere rotor mast, disc, hub, front blade & blazing fire particles
    this.drawRotorFrontPass(ctx, project, rotorGeom, unit, t, mood, activeCount, absOmega, thermal);
    this.stepAndDrawFlameEmbers(ctx, dt, rotorGeom, unit, absOmega, thermal);

    // 7. Front-hemisphere orbiting agent satellites
    for (const sat of projectedSats) {
      if (sat.pt.z >= 0) this.drawSatellite(ctx, sat.pt, sat.color);
    }

    // 8. Click/poke holographic shockwave ripples & burst sparkles
    this.drawInteractions(ctx, dt, cx, cy);

    // 9. Softly fade diffusing particles/glows before the perimeter and clear the outer 1px
    // device ring so fractional DPI compositing or CSS drop-shadow never outlines the box.
    this.featherCanvasEdges(ctx, w, h, canvas.width, canvas.height);
  }

  private featherCanvasEdges(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    pixelW: number,
    pixelH: number,
  ): void {
    let cache = this.featherCache;
    if (!cache || cache.ctx !== ctx || cache.w !== w || cache.h !== h) {
      const feather = Math.min(6, Math.max(3, w * 0.08));
      const stopLow = Math.min(0.25, feather / w);
      const stopHigh = 1 - stopLow;

      const horiz = ctx.createLinearGradient(0, 0, w, 0);
      horiz.addColorStop(0, 'rgba(0, 0, 0, 0)');
      horiz.addColorStop(stopLow, 'rgba(0, 0, 0, 1)');
      horiz.addColorStop(stopHigh, 'rgba(0, 0, 0, 1)');
      horiz.addColorStop(1, 'rgba(0, 0, 0, 0)');

      const vert = ctx.createLinearGradient(0, 0, 0, h);
      vert.addColorStop(0, 'rgba(0, 0, 0, 0)');
      vert.addColorStop(stopLow, 'rgba(0, 0, 0, 1)');
      vert.addColorStop(stopHigh, 'rgba(0, 0, 0, 1)');
      vert.addColorStop(1, 'rgba(0, 0, 0, 0)');

      cache = { ctx, w, h, horiz, vert };
      this.featherCache = cache;
    }

    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = cache.horiz;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = cache.vert;
    ctx.fillRect(0, 0, w, h);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, pixelW, 1);
    ctx.clearRect(0, pixelH - 1, pixelW, 1);
    ctx.clearRect(0, 0, 1, pixelH);
    ctx.clearRect(pixelW - 1, 0, 1, pixelH);
    ctx.restore();
  }

  private drawDownwash(
    ctx: CanvasRenderingContext2D,
    project: (p: Vec3) => ProjectedPoint,
    t: number,
    absOmega: number,
    palette: Palette,
    thermal: RotorThermal,
    dt: number,
  ): void {
    const ringCount = absOmega > 13 ? 3 : 2;
    const speed = 0.85 + Math.min(1.6, absOmega * 0.08);
    const intensity = this.downwashAlpha;
    const primaryRing = mixRgb(palette.primary, thermal.primary, 0.55 + thermal.fire * 0.35);
    const secondaryRing = mixRgb(palette.tertiary, thermal.rim, 0.5 + thermal.fire * 0.4);

    for (let i = 0; i < ringCount; i++) {
      const phase = (t * speed + i / ringCount) % 1;
      const y = 0.92 + phase * 0.68;
      const radius = 0.34 + phase * 0.76;
      const alpha = (1 - phase) * (0.44 + thermal.fire * 0.2) * intensity;
      const center = project({ x: 0, y, z: 0 });
      const edgeX = project({ x: radius, y, z: 0 });
      const rx = Math.max(4, Math.hypot(edgeX.x - center.x, edgeX.y - center.y));
      const ry = rx * 0.32;

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(mixRgb(primaryRing, secondaryRing, phase), alpha);
      ctx.lineWidth = Math.max(0.8, (1 - phase) * 1.9);
      ctx.stroke();
      ctx.restore();
    }

    for (const p of this.particles) {
      p.life = (p.life + dt * p.speed * (0.9 + intensity)) % 1;
      const angle = p.angle + t * (1.2 + intensity * 1.4);
      const r = p.radius + p.life * 0.72;
      const pt = project({
        x: Math.cos(angle) * r,
        y: 0.78 + p.life * 0.78,
        z: Math.sin(angle) * r,
      });
      const fade = Math.sin(p.life * Math.PI) * intensity;
      ctx.fillStyle = rgba(mixRgb(palette.secondary, thermal.primary, 0.5 + thermal.fire * 0.4), fade * 0.58);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, p.size * pt.scale * 0.75, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawLandingSkids(
    ctx: CanvasRenderingContext2D,
    project: (p: Vec3) => ProjectedPoint,
    unit: number,
    palette: Palette,
  ): void {
    const drawSkid = (side: number) => {
      const strutTop = project({ x: side * 0.44, y: 0.62, z: 0 });
      const strutBot = project({ x: side * 0.52, y: 0.84, z: 0 });
      const rear = project({ x: side * 0.54, y: 0.85, z: -0.34 });
      const front = project({ x: side * 0.54, y: 0.82, z: 0.4 });
      const tip = project({ x: side * 0.54, y: 0.75, z: 0.48 });

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = rgba(palette.secondary, 0.42);
      ctx.lineWidth = Math.max(1.2, unit * 0.065);
      ctx.beginPath();
      ctx.moveTo(strutTop.x, strutTop.y);
      ctx.lineTo(strutBot.x, strutBot.y);
      ctx.stroke();

      ctx.strokeStyle = rgba(palette.primary, 0.52);
      ctx.lineWidth = Math.max(1.3, unit * 0.07);
      ctx.beginPath();
      ctx.moveTo(rear.x, rear.y);
      ctx.lineTo(front.x, front.y);
      ctx.lineTo(tip.x, tip.y);
      ctx.stroke();
      ctx.restore();
    };
    drawSkid(-1);
    drawSkid(1);
  }

  private roundedBoxPoints(
    halfW: number,
    halfH: number,
    centerY: number,
    z: number,
    cornerR: number,
  ): Vec3[] {
    const pts: Vec3[] = [];
    const steps = 4;
    const corners = [
      { cx: halfW - cornerR, cy: centerY - halfH + cornerR, start: -Math.PI / 2, end: 0 },
      { cx: halfW - cornerR, cy: centerY + halfH - cornerR, start: 0, end: Math.PI / 2 },
      { cx: -halfW + cornerR, cy: centerY + halfH - cornerR, start: Math.PI / 2, end: Math.PI },
      { cx: -halfW + cornerR, cy: centerY - halfH + cornerR, start: Math.PI, end: Math.PI * 1.5 },
    ];
    for (const c of corners) {
      for (let i = 0; i <= steps; i++) {
        const a = c.start + ((c.end - c.start) * i) / steps;
        pts.push({
          x: c.cx + Math.cos(a) * cornerR,
          y: c.cy + Math.sin(a) * cornerR,
          z,
        });
      }
    }
    return pts;
  }

  private traceLoop(ctx: CanvasRenderingContext2D, points: ProjectedPoint[]): void {
    if (!points.length) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.closePath();
  }

  private drawFuselage(
    ctx: CanvasRenderingContext2D,
    project: (p: Vec3) => ProjectedPoint,
    unit: number,
    t: number,
    mood: HeliFlightMood,
    hovered: boolean,
    tiltX: number,
    tiltY: number,
    palette: Palette,
  ): void {
    const halfW = 0.78;
    const halfH = 0.62;
    const centerY = 0.16;
    const cornerR = 0.28;
    const depth = 0.30;
    const layers = 6;

    for (let i = 0; i < layers; i++) {
      const ratio = i / (layers - 1);
      const z = -depth + ratio * (depth * 2);
      const inset = i === 0 || i === layers - 1 ? 0.94 : 1.0;
      const pts = this.roundedBoxPoints(
        halfW * inset,
        halfH * inset,
        centerY,
        z,
        cornerR * inset,
      ).map(project);

      this.traceLoop(ctx, pts);
      const shade = Math.round(11 + ratio * 16);
      ctx.fillStyle = `rgb(${shade}, ${shade + 10}, ${shade + 7})`;
      ctx.fill();

      if (i > 0 && i < layers - 1) {
        ctx.strokeStyle = rgba(palette.secondary, 0.14 + ratio * 0.18);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    const frontPts = this.roundedBoxPoints(halfW, halfH, centerY, depth + 0.02, cornerR).map(
      project,
    );
    const tl = project({ x: -halfW, y: centerY - halfH, z: depth + 0.02 });
    const br = project({ x: halfW, y: centerY + halfH, z: depth + 0.02 });

    const faceGrad = ctx.createLinearGradient(tl.x, tl.y, br.x, br.y);
    faceGrad.addColorStop(0, hovered ? '#183028' : '#13221d');
    faceGrad.addColorStop(0.5, '#0b1411');
    faceGrad.addColorStop(1, '#091118');

    this.traceLoop(ctx, frontPts);
    ctx.fillStyle = faceGrad;
    ctx.fill();

    // Specular glass sheen sweeps smoothly across canopy
    ctx.save();
    this.traceLoop(ctx, frontPts);
    ctx.clip();
    const sheenPos = ((t * 0.45) % 2.4) - 0.7;
    const sheenGrad = ctx.createLinearGradient(
      tl.x + (br.x - tl.x) * sheenPos,
      tl.y,
      tl.x + (br.x - tl.x) * (sheenPos + 0.45),
      br.y,
    );
    sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    sheenGrad.addColorStop(0.5, rgba(palette.primary, hovered ? 0.24 : 0.14));
    sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sheenGrad;
    ctx.fillRect(tl.x - 10, tl.y - 10, br.x - tl.x + 20, br.y - tl.y + 20);
    ctx.restore();

    const borderGrad = ctx.createLinearGradient(tl.x, tl.y, br.x, br.y);
    borderGrad.addColorStop(0, rgba(palette.primary, 0.98));
    borderGrad.addColorStop(0.52, rgba(palette.secondary, 0.96));
    borderGrad.addColorStop(1, rgba(palette.tertiary, 0.96));

    ctx.save();
    this.traceLoop(ctx, frontPts);
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = Math.max(2.1, unit * 0.115);
    ctx.shadowColor = palette.glow;
    ctx.shadowBlur = hovered ? 14 : mood === 'idle' ? 5 : 11;
    ctx.stroke();
    ctx.restore();

    // Gaze-tracking visor parallax: `>_` subtly looks toward your mouse cursor!
    const gazeX = tiltX * 0.11;
    const gazeY = tiltY * 0.08;
    const zVisor = depth + 0.05;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = palette.visor;
    ctx.lineWidth = Math.max(2, unit * 0.11);
    ctx.shadowColor = rgba(palette.primary, hovered ? 1 : 0.85);
    ctx.shadowBlur = hovered ? 11 : 7;

    if (this.happyTimer > 0) {
      // Playful happy `^ ^` eyes when poked!
      const l1 = project({ x: -0.4 + gazeX, y: centerY + 0.04 + gazeY, z: zVisor });
      const l2 = project({ x: -0.22 + gazeX, y: centerY - 0.16 + gazeY, z: zVisor });
      const l3 = project({ x: -0.04 + gazeX, y: centerY + 0.04 + gazeY, z: zVisor });
      const r1 = project({ x: 0.08 + gazeX, y: centerY + 0.04 + gazeY, z: zVisor });
      const r2 = project({ x: 0.26 + gazeX, y: centerY - 0.16 + gazeY, z: zVisor });
      const r3 = project({ x: 0.44 + gazeX, y: centerY + 0.04 + gazeY, z: zVisor });
      ctx.beginPath();
      ctx.moveTo(l1.x, l1.y);
      ctx.lineTo(l2.x, l2.y);
      ctx.lineTo(l3.x, l3.y);
      ctx.moveTo(r1.x, r1.y);
      ctx.lineTo(r2.x, r2.y);
      ctx.lineTo(r3.x, r3.y);
      ctx.stroke();
    } else {
      const chevTop = project({ x: -0.34 + gazeX, y: centerY - 0.21 + gazeY, z: zVisor });
      const chevMid = project({ x: -0.06 + gazeX, y: centerY + 0.02 + gazeY, z: zVisor });
      const chevBot = project({ x: -0.34 + gazeX, y: centerY + 0.25 + gazeY, z: zVisor });
      const barLeft = project({ x: 0.08 + gazeX, y: centerY + 0.25 + gazeY, z: zVisor });
      const barRight = project({ x: 0.42 + gazeX, y: centerY + 0.25 + gazeY, z: zVisor });

      ctx.beginPath();
      ctx.moveTo(chevTop.x, chevTop.y);
      ctx.lineTo(chevMid.x, chevMid.y);
      ctx.lineTo(chevBot.x, chevBot.y);
      ctx.stroke();

      const blinkRate = mood === 'active' ? 6.2 : mood === 'attention' ? 8.0 : hovered ? 4.5 : 1.8;
      const cursorAlpha = 0.42 + (Math.sin(t * blinkRate) * 0.5 + 0.5) * 0.58;
      ctx.strokeStyle = rgba(palette.primary, cursorAlpha);
      ctx.beginPath();
      ctx.moveTo(barLeft.x, barLeft.y);
      ctx.lineTo(barRight.x, barRight.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private computeRotorGeometry(project: (p: Vec3) => ProjectedPoint): {
    rotorY: number;
    rotorRadius: number;
    mastBottom: ProjectedPoint;
    mastTop: ProjectedPoint;
    tipA: ProjectedPoint;
    tipB: ProjectedPoint;
    farTip: ProjectedPoint;
    nearTip: ProjectedPoint;
  } {
    const rotorY = -1.1;
    const rotorRadius = 1.14;
    const mastBottom = project({ x: 0, y: -0.46, z: 0 });
    const mastTop = project({ x: 0, y: rotorY, z: 0 });
    const tipA = project({
      x: Math.cos(this.rotorAngle) * rotorRadius,
      y: rotorY,
      z: Math.sin(this.rotorAngle) * rotorRadius,
    });
    const tipB = project({
      x: -Math.cos(this.rotorAngle) * rotorRadius,
      y: rotorY,
      z: -Math.sin(this.rotorAngle) * rotorRadius,
    });
    const farTip = tipA.z < tipB.z ? tipA : tipB;
    const nearTip = tipA.z < tipB.z ? tipB : tipA;
    return { rotorY, rotorRadius, mastBottom, mastTop, tipA, tipB, farTip, nearTip };
  }

  private drawRotorBladeHalf(
    ctx: CanvasRenderingContext2D,
    mastTop: ProjectedPoint,
    end: ProjectedPoint,
    unit: number,
    isNear: boolean,
    thermal: RotorThermal,
  ): void {
    ctx.save();
    ctx.lineCap = 'round';
    const grad = ctx.createLinearGradient(mastTop.x, mastTop.y, end.x, end.y);
    grad.addColorStop(0, rgba(thermal.secondary, isNear ? 0.98 : 0.8));
    grad.addColorStop(0.55, rgba(thermal.primary, isNear ? 1 : 0.84));
    grad.addColorStop(1, rgba(thermal.fire > 0.25 ? thermal.core : thermal.rim, isNear ? 1 : 0.82));
    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(2.0, unit * (isNear ? 0.118 : 0.098) * end.scale);
    ctx.shadowColor = thermal.glow;
    ctx.shadowBlur = (isNear ? 8 : 4) + thermal.fire * 4;
    ctx.beginPath();
    ctx.moveTo(mastTop.x, mastTop.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    // Subtle warm inner filament at sustained peak overdrive
    if (thermal.fire > 0.35) {
      ctx.strokeStyle = rgba(thermal.core, thermal.fire * (isNear ? 0.36 : 0.22));
      ctx.lineWidth = Math.max(0.8, unit * 0.032 * end.scale);
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.moveTo(mastTop.x, mastTop.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawRotorOrb(
    ctx: CanvasRenderingContext2D,
    pt: ProjectedPoint,
    unit: number,
    radiusFactor: number,
    isHub: boolean,
    t: number,
    mood: HeliFlightMood,
    thermal: RotorThermal,
  ): void {
    const r = Math.max(2.5, unit * radiusFactor * pt.scale);
    ctx.save();
    const strobe = !isHub && mood === 'attention' ? 0.5 + 0.5 * Math.sin(t * 10) : 0;
    const fireFlicker = thermal.fire > 0.2 ? 0.78 + 0.22 * Math.sin(t * 28 + pt.x) : 0;

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = thermal.fire > 0.55 ? '#26100a' : '#0d1512';
    ctx.shadowColor =
      thermal.fire > 0.3
        ? rgba(thermal.rim, 0.72)
        : strobe > 0.4
          ? 'rgba(255, 200, 72, 0.95)'
          : thermal.glow;
    ctx.shadowBlur = (isHub ? 9 : 7 + strobe * 7) + thermal.fire * 4.5 * fireFlicker;
    ctx.fill();

    ctx.lineWidth = Math.max(1.7, r * 0.45);
    ctx.strokeStyle = rgba(isHub ? thermal.secondary : thermal.primary, 0.98);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(pt.x - r * 0.2, pt.y - r * 0.2, r * (0.34 + thermal.fire * 0.06), 0, Math.PI * 2);
    ctx.fillStyle = rgba(thermal.core, isHub ? 0.88 : 0.72 + strobe * 0.28 + thermal.fire * 0.12);
    ctx.fill();
    ctx.restore();
  }

  /**
   * Draws only the rear-hemisphere rotor elements (`z < 0`, behind the fuselage) so spinning
   * blades and back disc arcs can NEVER clip over the `>_` terminal cockpit.
   */
  private drawRotorBackPass(
    ctx: CanvasRenderingContext2D,
    project: (p: Vec3) => ProjectedPoint,
    geom: ReturnType<TermexoHeliCanvasComponent['computeRotorGeometry']>,
    unit: number,
    t: number,
    mood: HeliFlightMood,
    activeCount: number,
    absOmega: number,
    thermal: RotorThermal,
  ): void {
    const speedFactor = Math.min(1, Math.max(0, (absOmega - 2.0) / 16.0));
    if (speedFactor > 0.04) {
      // Rear semi-disc (angles PI..2*PI where sin(a) <= 0 => behind fuselage)
      const segs = 20;
      const rearPts: ProjectedPoint[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = Math.PI + (i / segs) * Math.PI;
        rearPts.push(
          project({
            x: Math.cos(a) * geom.rotorRadius,
            y: geom.rotorY,
            z: Math.sin(a) * geom.rotorRadius,
          }),
        );
      }
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(geom.mastTop.x, geom.mastTop.y);
      for (const p of rearPts) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      const grad = ctx.createRadialGradient(
        geom.mastTop.x,
        geom.mastTop.y,
        unit * 0.08,
        geom.mastTop.x,
        geom.mastTop.y,
        unit * 1.38,
      );
      grad.addColorStop(0, rgba(thermal.primary, 0.03));
      grad.addColorStop(0.58, rgba(thermal.secondary, (0.1 + thermal.fire * 0.08) * speedFactor));
      grad.addColorStop(0.92, rgba(thermal.rim, (0.24 + thermal.fire * 0.16) * speedFactor));
      grad.addColorStop(1, rgba(thermal.rim, 0.01));
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();
    }

    // Rear harmonic ghost blade half
    if ((activeCount >= 2 || absOmega >= 15.5) && speedFactor > 0.3) {
      const ghostA = this.rotorAngle + Math.PI / 2;
      const gA = project({
        x: Math.cos(ghostA) * geom.rotorRadius * 0.94,
        y: geom.rotorY,
        z: Math.sin(ghostA) * geom.rotorRadius * 0.94,
      });
      const gB = project({
        x: -Math.cos(ghostA) * geom.rotorRadius * 0.94,
        y: geom.rotorY,
        z: -Math.sin(ghostA) * geom.rotorRadius * 0.94,
      });
      const rearGhost = gA.z < gB.z ? gA : gB;
      if (rearGhost.z < geom.mastTop.z) {
        ctx.save();
        ctx.strokeStyle = rgba(thermal.rim, (0.36 + thermal.fire * 0.25) * speedFactor);
        ctx.lineWidth = Math.max(1.5, unit * 0.082);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(geom.mastTop.x, geom.mastTop.y);
        ctx.lineTo(rearGhost.x, rearGhost.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Rear main blade half & tip orb (when clearly behind the mast plane)
    if (geom.farTip.z < geom.mastTop.z - 0.01) {
      this.drawRotorBladeHalf(ctx, geom.mastTop, geom.farTip, unit, false, thermal);
      this.drawRotorOrb(ctx, geom.farTip, unit, 0.195, false, t, mood, thermal);
    }
  }

  /**
   * Draws the vertical mast, front-hemisphere motion-blur / fiery afterburner trails, central hub,
   * and front blade half cleanly above/in front of the cockpit.
   */
  private drawRotorFrontPass(
    ctx: CanvasRenderingContext2D,
    project: (p: Vec3) => ProjectedPoint,
    geom: ReturnType<TermexoHeliCanvasComponent['computeRotorGeometry']>,
    unit: number,
    t: number,
    mood: HeliFlightMood,
    activeCount: number,
    absOmega: number,
    thermal: RotorThermal,
  ): void {
    // 1. Vertical Rotor Mast (transitions into heated collar near hub at overdrive)
    ctx.save();
    ctx.lineCap = 'round';
    const mastGrad = ctx.createLinearGradient(
      geom.mastBottom.x,
      geom.mastBottom.y,
      geom.mastTop.x,
      geom.mastTop.y,
    );
    mastGrad.addColorStop(0, rgba(thermal.secondary, 0.88));
    mastGrad.addColorStop(1, rgba(thermal.primary, 0.98));
    ctx.strokeStyle = mastGrad;
    ctx.lineWidth = Math.max(2.3, unit * 0.118);
    ctx.beginPath();
    ctx.moveTo(geom.mastBottom.x, geom.mastBottom.y);
    ctx.lineTo(geom.mastTop.x, geom.mastTop.y);
    ctx.stroke();
    ctx.restore();

    // 2. Front semi-disc & speed-tiered motion/fire trails
    const speedFactor = Math.min(1, Math.max(0, (absOmega - 2.0) / 16.0));
    if (speedFactor > 0.04) {
      const segs = 20;
      const frontPts: ProjectedPoint[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI;
        frontPts.push(
          project({
            x: Math.cos(a) * geom.rotorRadius,
            y: geom.rotorY,
            z: Math.sin(a) * geom.rotorRadius,
          }),
        );
      }

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(geom.mastTop.x, geom.mastTop.y);
      for (const p of frontPts) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      const discGrad = ctx.createRadialGradient(
        geom.mastTop.x,
        geom.mastTop.y,
        unit * 0.08,
        geom.mastTop.x,
        geom.mastTop.y,
        unit * 1.4,
      );
      discGrad.addColorStop(0, rgba(thermal.primary, 0.05));
      discGrad.addColorStop(0.55, rgba(thermal.secondary, (0.13 + thermal.fire * 0.05) * speedFactor));
      discGrad.addColorStop(0.92, rgba(thermal.rim, (0.25 + thermal.fire * 0.09) * speedFactor));
      discGrad.addColorStop(1, rgba(thermal.rim, 0.02));
      ctx.fillStyle = discGrad;
      ctx.fill();

      const spinSign = this.angularVelocity >= 0 ? 1 : -1;
      const trailSpan = (0.48 + speedFactor * 1.12 + thermal.fire * 0.14) * spinSign;
      for (const offset of [0, Math.PI]) {
        const startA = this.rotorAngle + offset;
        const steps = 12;

        // Swept sector wake
        ctx.beginPath();
        ctx.moveTo(geom.mastTop.x, geom.mastTop.y);
        for (let s = 0; s <= steps; s++) {
          const a = startA - (trailSpan * s) / steps;
          const pt = project({
            x: Math.cos(a) * geom.rotorRadius,
            y: geom.rotorY,
            z: Math.sin(a) * geom.rotorRadius,
          });
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        ctx.fillStyle = rgba(thermal.primary, (0.15 + thermal.fire * 0.06) * speedFactor);
        ctx.fill();

        // Outer tip arc (softly warms into a subtle ember edge only under sustained peak load)
        ctx.beginPath();
        for (let s = 0; s <= steps; s++) {
          const a = startA - (trailSpan * s) / steps;
          const flutter =
            thermal.fire > 0.25
              ? Math.sin(t * 24 + s * 1.3 + offset) * 0.016 * thermal.fire
              : 0;
          const pt = project({
            x: Math.cos(a) * (geom.rotorRadius + flutter),
            y: geom.rotorY - Math.abs(flutter) * 0.45,
            z: Math.sin(a) * (geom.rotorRadius + flutter),
          });
          if (s === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.strokeStyle = rgba(
          thermal.fire > 0.25 ? thermal.rim : thermal.secondary,
          (0.46 + thermal.fire * 0.18) * speedFactor,
        );
        ctx.lineWidth = Math.max(1.2, unit * (0.08 + thermal.fire * 0.02));
        if (thermal.fire > 0.25) {
          ctx.shadowColor = rgba(thermal.rim, 0.55);
          ctx.shadowBlur = 4.5 * thermal.fire;
        }
        ctx.stroke();

        // Delicate warm highlight along the leading tip edge at sustained high overdrive
        if (thermal.fire > 0.55) {
          ctx.beginPath();
          for (let s = 0; s <= 6; s++) {
            const a = startA - (trailSpan * 0.34 * s) / 6;
            const pt = project({
              x: Math.cos(a) * geom.rotorRadius * 0.99,
              y: geom.rotorY,
              z: Math.sin(a) * geom.rotorRadius * 0.99,
            });
            if (s === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          }
          ctx.strokeStyle = rgba(thermal.core, (thermal.fire - 0.55) * 0.72);
          ctx.lineWidth = Math.max(0.8, unit * 0.028);
          ctx.shadowBlur = 2;
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Front harmonic ghost blade half
    if ((activeCount >= 2 || absOmega >= 15.5) && speedFactor > 0.3) {
      const ghostA = this.rotorAngle + Math.PI / 2;
      const gA = project({
        x: Math.cos(ghostA) * geom.rotorRadius * 0.94,
        y: geom.rotorY,
        z: Math.sin(ghostA) * geom.rotorRadius * 0.94,
      });
      const gB = project({
        x: -Math.cos(ghostA) * geom.rotorRadius * 0.94,
        y: geom.rotorY,
        z: -Math.sin(ghostA) * geom.rotorRadius * 0.94,
      });
      const frontGhost = gA.z >= gB.z ? gA : gB;
      ctx.save();
      ctx.strokeStyle = rgba(thermal.primary, (0.42 + thermal.fire * 0.3) * speedFactor);
      ctx.lineWidth = Math.max(1.6, unit * 0.088);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(geom.mastTop.x, geom.mastTop.y);
      ctx.lineTo(frontGhost.x, frontGhost.y);
      ctx.stroke();
      ctx.restore();
    }

    // 3. When parked horizontally (farTip.z ~ mastTop.z), draw farTip cleanly right before hub
    if (geom.farTip.z >= geom.mastTop.z - 0.01) {
      this.drawRotorBladeHalf(ctx, geom.mastTop, geom.farTip, unit, false, thermal);
      this.drawRotorOrb(ctx, geom.farTip, unit, 0.2, false, t, mood, thermal);
    }

    // 4. Central Hub + Front Blade Half + Near Orb
    this.drawRotorOrb(ctx, geom.mastTop, unit, 0.23, true, t, mood, thermal);
    this.drawRotorBladeHalf(ctx, geom.mastTop, geom.nearTip, unit, true, thermal);
    this.drawRotorOrb(ctx, geom.nearTip, unit, 0.21, false, t, mood, thermal);
  }

  /**
   * Emits & animates restrained heat wisps and occasional delicate micro-sparks ONLY under
   * sustained extreme workload (`thermal.fire > 0.15`), staying subtle and cooling smoothly to zero.
   */
  private stepAndDrawFlameEmbers(
    ctx: CanvasRenderingContext2D,
    dt: number,
    geom: ReturnType<TermexoHeliCanvasComponent['computeRotorGeometry']>,
    unit: number,
    absOmega: number,
    thermal: RotorThermal,
  ): void {
    if (thermal.fire > 0.15) {
      const intensity = (thermal.fire - 0.15) / 0.85;
      const spawnRate = intensity * 11; // restrained: up to ~11 subtle wisps/sparks per second
      this.emberSpawnCarry += spawnRate * dt;
      while (this.emberSpawnCarry >= 1 && this.flameEmbers.length < 12) {
        this.emberSpawnCarry -= 1;
        const fromTipA = Math.random() < 0.5;
        const tip = fromTipA ? geom.tipA : geom.tipB;
        const dx = tip.x - geom.mastTop.x;
        const dy = tip.y - geom.mastTop.y;
        const len = Math.max(1, Math.hypot(dx, dy));
        const spinDir = this.angularVelocity >= 0 ? 1 : -1;
        const tx = (-dy / len) * spinDir;
        const ty = (dx / len) * spinDir;

        const isSpark = Math.random() < 0.65;
        if (isSpark) {
          const speed = 18 + absOmega * 0.7 + Math.random() * 14;
          this.flameEmbers.push({
            x: tip.x + (Math.random() - 0.5) * 2,
            y: tip.y + (Math.random() - 0.5) * 1.5,
            vx: tx * speed + (dx / len) * (6 + Math.random() * 8),
            vy: ty * speed * 0.35 - 10 - Math.random() * 12,
            life: 1,
            maxLife: 0.2 + Math.random() * 0.16,
            size: 0.75 + Math.random() * 0.65,
            kind: 'spark',
            seed: Math.random() * Math.PI * 2,
          });
        } else {
          // Subtle warm heat wisp hugging the rotor tips
          const mix = 0.55 + Math.random() * 0.45;
          const sx = geom.mastTop.x + dx * mix + (Math.random() - 0.5) * 3;
          const sy = geom.mastTop.y + dy * mix + (Math.random() - 0.5) * 1.5;
          this.flameEmbers.push({
            x: sx,
            y: sy,
            vx: tx * (8 + Math.random() * 8) + (Math.random() - 0.5) * 6,
            vy: -12 - intensity * 12 - Math.random() * 8,
            life: 1,
            maxLife: 0.22 + Math.random() * 0.14,
            size: Math.max(1.4, unit * (0.065 + Math.random() * 0.05) * (0.7 + intensity * 0.35)),
            kind: 'flame',
            seed: Math.random() * Math.PI * 2,
          });
        }
      }
    }

    if (this.flameEmbers.length === 0) return;

    ctx.save();
    for (let i = this.flameEmbers.length - 1; i >= 0; i--) {
      const e = this.flameEmbers[i];
      e.life -= dt / e.maxLife;
      if (e.life <= 0) {
        this.flameEmbers.splice(i, 1);
        continue;
      }
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      if (e.kind === 'flame') {
        e.vx = e.vx * Math.exp(-dt * 4.0) + Math.sin(this.elapsed * 16 + e.seed) * 10 * dt;
        e.vy -= 8 * dt;
        const color =
          e.life > 0.6
            ? mixRgb([246, 152, 68], [254, 232, 182], (e.life - 0.6) / 0.4)
            : mixRgb([214, 72, 46], [244, 138, 60], e.life / 0.6);
        const r = e.size * (0.45 + e.life * 0.55);
        const grad = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, r * 1.35);
        grad.addColorStop(0, rgba(color, e.life * 0.4));
        grad.addColorStop(0.6, rgba([240, 108, 52], e.life * 0.18));
        grad.addColorStop(1, 'rgba(235, 76, 40, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(e.x, e.y, r * 0.9, r * 1.2, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        e.vx *= Math.exp(-dt * 2.8);
        e.vy += 20 * dt;
        const color =
          e.life > 0.5
            ? mixRgb([246, 154, 68], [255, 240, 198], (e.life - 0.5) * 2)
            : mixRgb([228, 86, 52], [246, 154, 68], e.life * 2);
        ctx.strokeStyle = rgba(color, e.life * 0.58);
        ctx.lineWidth = Math.max(0.75, e.size * e.life);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(e.x, e.y);
        ctx.lineTo(e.x - e.vx * 0.022, e.y - e.vy * 0.022);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawSatellite(
    ctx: CanvasRenderingContext2D,
    pt: ProjectedPoint,
    color: [number, number, number],
  ): void {
    const r = Math.max(2.1, 3.2 * pt.scale);
    ctx.save();
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = rgba(color, pt.z >= 0 ? 0.95 : 0.45);
    ctx.shadowColor = rgba(color, 0.85);
    ctx.shadowBlur = pt.z >= 0 ? 7 : 3;
    ctx.fill();
    ctx.restore();
  }

  private drawInteractions(
    ctx: CanvasRenderingContext2D,
    dt: number,
    cx: number,
    cy: number,
  ): void {
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const wave = this.shockwaves[i];
      wave.radius += dt * 76;
      wave.alpha -= dt * 1.85;
      if (wave.alpha <= 0) {
        this.shockwaves.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, wave.radius, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(wave.color, wave.alpha);
      ctx.lineWidth = Math.max(1, wave.alpha * 2.4);
      ctx.stroke();
      ctx.restore();
    }

    for (let i = this.burstSparks.length - 1; i >= 0; i--) {
      const s = this.burstSparks[i];
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vx *= Math.exp(-dt * 3.2);
      s.vy *= Math.exp(-dt * 3.2);
      s.life -= dt * 1.65;
      if (s.life <= 0) {
        this.burstSparks.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size * s.life, 0, Math.PI * 2);
      ctx.fillStyle = rgba(s.color, s.life);
      ctx.shadowColor = rgba(s.color, s.life * 0.9);
      ctx.shadowBlur = 6;
      ctx.fill();
      ctx.restore();
    }
  }
}
